const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const D = require('../src/deskData');

test('Фильтры очереди заказов', async t => {
  const { db, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const user = (n, name, role = 'breeder') => one(`INSERT INTO users(phone,name,role,password_hash,referral_code)
    SELECT $1,$2,$3,password_hash,$4 FROM users WHERE is_admin LIMIT 1 RETURNING id,role,'u'||id AS subject`,
    ['+790000000'+n, name, role, randomUUID()]);
  const me = await user(41,'Ирина','manager'), peer = await user(42,'Роман','manager');
  const lead = await user(43,'Ольга','lead_manager');
  const mine = await user(44,'Покупатель'), other = await user(45,'Клиент коллеги'), free = await user(46,'Без назначения');
  const assign = (client, staff) => db.query(`INSERT INTO analytics_actions(subject,manager,result,note)
    VALUES ($1,$2,'assigned','')`, [client.subject,staff.id]);
  await assign(mine,me);
  await assign(other,me);
  await assign(other,peer);

  async function order({client=mine, author, manager, total=100, points=0, status='new', stage,
    delivery, created, details={}, job, exchange='synced'} = {}) {
    const {id} = await one(`INSERT INTO orders(user_id,items,address,total,points_used,status,warehouse_status,
      delivery_status,created_by,onec_manager_id,onec_manager_ref,created_at,details)
      VALUES ($1,$2,'Тестовая 1',$3,$4,$5,$6,$7,$8,$9,$10,coalesce($11,now()),$12) RETURNING id`,
      [client.id, JSON.stringify([{name:'Корм',price:total,qty:1}]), total, points, status, stage, delivery,
        author?.id, manager?.id, manager && randomUUID(), created,
        {method:'courier',payment:'cash',delivery_price:0,...details}]);
    if (job) await db.query('INSERT INTO ut_orders(order_id,state,job) VALUES ($1,$2,$3)',[id,exchange,job]);
    return id;
  }
  const list = query => D.list(db,me,query);
  const ids = data => data.rows.map(o=>o.id);
  async function matches(query, expected, viewer=me) {
    const data = await D.list(db,viewer,query);
    const numeric = (a,b) => a-b;
    assert.deepEqual(ids(data).sort(numeric), [...expected].sort(numeric), JSON.stringify(query));
    assert.equal(data.counts[data.view],expected.length,JSON.stringify(query));
    return data;
  }
  const scenario = (name, fn) => t.test(name, async sub => {
    await db.query('BEGIN');
    sub.after(()=>db.query('ROLLBACK'));
    await fn();
  });

  await scenario('Ответственный за клиента, автор и менеджер заказа выбираются независимо', async () => {
    const site = await order();
    const authored = await order({client:other,author:me,manager:lead});
    const managed = await order({client:other,author:lead,manager:me});
    const colleague = await order({client:other,author:peer,manager:lead});
    const unassigned = await order({client:free});
    await order({client:peer,author:me,manager:me});
    const own = [site,authored,managed];
    const team = '1', owner = String(peer.id), author = String(me.id), manager = String(lead.id);
    assert.equal((await matches({},own)).view,'open');
    await matches({owner},own);
    await matches({manager},[authored]);
    await matches({team},[...own,colleague,unassigned]);
    await matches({team,owner},[authored,managed,colleague]);
    await matches({team,owner:'free'},[unassigned]);
    await matches({team,owner:[owner,author]},[...own,colleague]);
    await matches({team,manager},[authored,colleague]);
    await matches({team,author},[authored]);
    await matches({team,owner,author,manager},[authored]);
    await matches({team,owner,author,manager:author},[]);
    await matches({team,manager:[manager,author],author:[author,manager]},[authored,managed]);
    await matches({team,source:'site'},[site,unassigned]);
    await matches({team,source:'manager',subject:other.subject,q:'коллеги'},[authored,managed,colleague]);
    await matches({team,source:'site',subject:other.subject},[]);
  });

  await scenario('Заказы по любому питомнику — без дублей, с областью отдела и теми же итогами фильтров', async () => {
    await db.query("UPDATE users SET kennel='Радуга; Моя Роща' WHERE id=$1",[mine.id]);
    await db.query(`INSERT INTO kennel_sites(user_id,slug,title,published) VALUES
      ($1,'north-one','Северный   Мёд',true),($1,'north-two','Северный ветер',false),
      ($2,'north-three','Северный мёд',true)`,[mine.id,other.id]);
    const first=await order({total:110}),second=await order({client:other,author:peer,total:200});
    await order({client:free,details:{comment:'Северный Мёд'}});
    await matches({q:'МОЯ роща'},[first]);
    await matches({q:'еверный'},[first]);
    await matches({q:'ветер'},[first]);
    const query={team:'1',q:'ЕРНЫЙ  мед'};
    const found=await matches(query,[first,second]);
    assert.equal(found.totalAmount,310);
    assert.equal(found.facets.source.site,1);
    assert.equal(found.facets.source.manager,1);
    const preview=await D.list(db,me,query,{preview:true});
    assert.deepEqual([preview.total,preview.amount],[2,310]);
    assert.deepEqual(ids(await D.list(db,me,query,{compact:true})),ids(found));
    await matches({...query,owner:String(peer.id)},[second]);
    await matches({...query,subject:mine.subject},[first]);
    await matches(query,[first,second],lead);
    await matches({q:'СЕВЕРНЫЙ мед'},[first,second],await one('SELECT id,is_admin FROM users WHERE is_admin LIMIT 1'));
    const html=String(require('../src/deskView').queue('/manager/orders',found,null,[],1,me));
    assert.match(html,/Северный Мёд/);
    assert.doesNotMatch(html,/Северный ветер/);
    assert.match(html,/placeholder="[^"]*питомник[^"]*телефон"/);
    await db.query("UPDATE kennel_sites SET user_id=$1,title='Сосновый бор' WHERE slug='north-one'",[other.id]);
    await matches(query,[second]);
    await matches({q:'сосновый'},[]);
    await matches({q:'сосновый',team:'1'},[second]);
  });

  await scenario('Название архивной карточки ищется по привязке, а не совпадению телефона',async()=>{
    const c=await one(`INSERT INTO archive_contacts(phone,display_name,kennel,disposition)
      VALUES ('+79000000044','Контакт','Лесная Ёлка','customer') RETURNING id,'c'||id subject`);
    await assign(c,me);
    const guest=await one(`INSERT INTO users(phone,name,password_hash,referral_code,desk_guest,desk_contact_id)
      SELECT '79000000044','Гость',password_hash,$1,true,$2 FROM users WHERE is_admin LIMIT 1 RETURNING id`,
      [randomUUID(),c.id]);
    const linked=await order({client:guest});
    await order({client:mine});
    await matches({q:'лесная елка'},[linked]);
    await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES($1,'УТ-34567',now(),true,'Закрыт',100,'RUB',ARRAY['+79000000044'],'{"lines":[]}')`,[randomUUID()]);
    const buyer=await D.client(db,me,c.subject);
    for(const q of ['лесная елка','0-44','8 (900) 00','№ 4567'])
      assert.equal((await D.archive(db,me,buyer,null,1,{q})).length,1,q);
    assert.equal((await D.archive(db,me,buyer,null,1,{q:'№ 044'})).length,0);
    await db.query("UPDATE archive_contacts SET disposition='service' WHERE id=$1",[c.id]);
    await matches({q:'лесная елка',team:'1'},[]);
  });

  await scenario('Ищем непрерывный фрагмент телефона в профиле, у заказчика или получателя, номера с № ищут только заказ',async()=>{
    await db.query("UPDATE users SET phone='+79181230123' WHERE id=$1",[mine.id]);
    const first=await order({details:{for_other:true,phone:'8 (965) 483‑27‑09',buyer:{phone:'+7 943 290 67 31'}}});
    const second=await order({client:other,job:{number:'00УТ-014832'},details:{phone:'+79081234567'}});
    await order({client:free,details:{comment:'4832',phone:'+79000000483',buyer:{phone:'2709111111'}}});
    for(const q of ['123','1-2-3','3012','8 (918) 123','4832','48‑32','709','+7 965 48','9067','67 31','89432906731']) {
      await matches({q},[first]);
    }
    await matches({q:'4832',team:'1'},[first,second]);
    await matches({q:'№ 4832',team:'1'},[second]);
    await matches({q:'№ 00ут-014832',team:'1'},[second]);
    await matches({q:'№ 4832'},[]);
    await matches({q:'№'+first,team:'1'},[first]);
    await matches({q:'123',team:'1',owner:String(peer.id)},[second]);
    await matches({q:'48-32',team:'1'},[first]);
    await matches({q:'(0-0)'},[]);
    await matches({q:'9а065'},[]);
    const preview=await D.list(db,me,{q:'906-7'},{preview:true});
    assert.equal(preview.total,1);
  });

  await scenario('Возврат по серии виден автору правки, пока замена актуальна', async () => {
    const id = await order({client:other,author:peer});
    await db.query('UPDATE orders SET series_alert=$2 WHERE id=$1',[id,{sku:'A-1',actor:me.id}]);
    await matches({view:'series'},[id]);
    await matches({issue:'series',source:'manager'},[id]);
    await matches({issue:'series',author:String(me.id)},[]);
    await db.query('UPDATE orders SET series_alert=NULL WHERE id=$1',[id]);
    await matches({view:'all'},[]);
    await matches({team:'1'},[id]);
  });

  await scenario('Ошибочные параметры не открывают чужие заказы и не увеличивают итог', async () => {
    const own = await order();
    const outside = await order({client:other,total:800,details:{delivery:{route:'Чужой'}}});
    const hidden = await order({client:peer,total:900,author:me,details:{delivery:{route:'Закрытый'}}});
    const invalid = {view:'constructor',sort:'__proto__',from:'2030-02-31',end:'нет',min:'NaN',
      manager:'99999999999999999',author:'0',stage:['invalid'],wh:'нет',owner:'неизвестно'};
    const personal = await matches({...invalid,team:['1','1']},[own]);
    assert.equal(personal.team,false);
    assert.equal(personal.view,'open');
    assert.equal(personal.totalAmount,100);
    assert.equal(personal.facets.route['Чужой'],undefined);
    const department = await matches({...invalid,team:'1'},[own,outside]);
    assert.equal(department.totalAmount,900);
    assert.equal(department.facets.route['Чужой'],1);
    assert.equal(department.facets.route['Закрытый'],undefined);
    await matches({owner:String(peer.id),q:'№'+outside},[]);
    const denied = await matches({...invalid,team:'1',q:'№'+hidden},[]);
    assert.equal(denied.totalAmount,0);
    await db.query("UPDATE users SET role='breeder' WHERE id=$1",[me.id]);
    await matches({team:'1',view:'all'},[]);
  });

  await scenario('Склад, маршрут, способ получения, этап и оплата сочетаются с поиском', async () => {
    const north = {route:'Север',warehouse:'Москва'};
    const a = await order({stage:'shipped',delivery:'courier',job:{number:'00УТ-017459'},
      details:{orderWarehouse:'СПБ',delivery:north}});
    const b = await order({stage:'prepared',details:{payment:'qr',delivery:north,date:'2030-01-03'}});
    const c = await order({stage:'shipped',details:{payment:'card',orderWarehouse:'СПБ',delivery:{route:'Юг'}}});
    const pickup = await order({status:'confirmed',details:{method:'pickup',orderWarehouse:'Краснодар',payment:'qr'}});
    const done = await order({status:'delivered',stage:'shipped',details:{method:'pickup'}});
    const cancelled = await order({status:'cancelled',stage:'prepared'});
    await matches({wh:'Варшавка'},[b]);
    await matches({wh:['СПБ','Краснодар']},[a,c,pickup]);
    await matches({route:'Север'},[a,b]);
    await matches({route:['Север','Юг'],pay:['qr','card']},[b,c]);
    const {facets} = await matches({route:'Север',pay:'qr'},[b]);
    assert.equal(facets.pay.cash,1);
    assert.equal(facets.pay.qr,1);
    assert.equal(facets.pay.card,0);
    assert.equal(facets.route['Юг'],0);
    await matches({method:'pickup',pay:'qr'},[pickup]);
    await matches({stage:['prepared','shipped'],pay:['qr','cash'],wh:['Варшавка','СПБ']},[a,b]);
    await matches({q:'№7459',method:'courier',stage:'shipped',delivery:'courier',pay:'cash'},[a]);
    await matches({q:'№7459',pay:'qr'},[]);
    await matches({view:'shipped'},[a,c]);
    await matches({view:'all',stage:'shipped'},[a,c]);
    await matches({view:'all',stage:['delivered','cancelled']},[done,cancelled]);
    await matches({view:'all',delivery:'received'},[done]);
  });

  await scenario('Способы оплаты из заказов сохраняются в фильтрах и видны только в своей очереди', async () => {
    const receive='custom_r_0123456789abcdef',prepay='custom_p_fedcba9876543210';
    const first=await order({details:{payment:receive,paymentLabel:'Старая подпись'}});
    const last=await order({details:{payment:receive,paymentLabel:'Оплата <курьеру>'}});
    const hidden=await order({client:other,details:{payment:prepay,paymentLabel:'Перевод отдела'}});
    const legacy=await order({details:{payment:'cash',paymentLabel:'Подмена наличных'}});
    const controls=require('../src/deskOrderControls');
    const render=data=>String(controls('/manager/orders',data,require('../src/deskView').search));
    const team=await matches({team:'1',pay:[receive,prepay]},[first,last,hidden]);
    assert.equal(team.paymentLabels[prepay],'Перевод отдела');
    assert.match(render(team),/Перевод отдела/);
    const personal=await matches({pay:[receive,'custom_r_bad','cash']},[first,last,legacy]);
    assert.deepEqual(personal.extra.pay,[receive,'cash']);
    assert.deepEqual(personal.paymentLabels,{[receive]:'Оплата <курьеру>'});
    assert.equal(personal.facets.pay[receive],2);
    const page=render(personal);
    assert.match(page,/Оплата &lt;курьеру&gt;/);
    assert.doesNotMatch(page,/<курьеру>|Старая подпись|Перевод отдела|Подмена наличных/);
    assert.ok(page.includes('name="pay" value="'+receive+'" checked'));
    const saved=await matches({pay:prepay},[]);
    assert.deepEqual(saved.extra.pay,[prepay]);
    assert.match(render(saved),/Другой способ оплаты/);
    assert.doesNotMatch(render(saved),/Сотрудник № custom_|Перевод отдела/);
    const preview=await D.list(db,me,{pay:receive},{preview:true});
    assert.equal(preview.total,2);
    assert.equal(preview.facets.pay.cash,1);
    assert.equal(require('../src/deskFilterFields').options.pay[receive],undefined);
  });

  await scenario('Даты доставки и создания включают обе границы по Москве', async () => {
    await db.query("SET LOCAL TIME ZONE 'America/New_York'");
    const a = await order({created:'2030-01-01T20:59:59.999Z',details:{date:'2030-01-04'}});
    const b = await order({created:'2030-01-01T21:00:00Z',details:{date:'2030-01-05'}});
    const c = await order({created:'2030-01-02T20:59:59.999Z',details:{date:'2030-01-06'}});
    const d = await order({created:'2030-01-02T21:00:00Z',details:{date:''}});
    const created = {start:'2030-01-02',end:'2030-01-02'};
    await matches(created,[b,c]);
    await matches({from:'2030-01-04',to:'2030-01-05'},[a,b]);
    await matches({...created,from:'2030-01-04',to:'2030-01-05'},[b]);
    await matches({day:'none'},[d]);
  });

  await scenario('Сегодня, завтра и без даты охватывают в том числе самовывоз', async () => {
    const { today, tomorrow } = await one(`SELECT d::text AS today,(d+1)::text AS tomorrow
      FROM (SELECT (now() AT TIME ZONE 'Europe/Moscow')::date AS d) days`);
    const a = await order({details:{date:today}}), b = await order({details:{date:tomorrow}});
    const c = await order({details:{date:''}}), d = await order({details:{method:'pickup'}});
    const {counts} = await matches({day:'today'},[a]);
    assert.equal(counts.today,1);
    assert.equal(counts.tomorrow,1);
    await matches({day:'tomorrow'},[b]);
    await matches({day:'none'},[c,d]);
  });

  await scenario('Сортировки учитывают плановую дату, сумму после баллов, номер 1С и этап склада', async () => {
    const a = await order({created:'2030-01-03',total:120,points:30,stage:'partial',job:{number:'УТ-003'},
      details:{date:'2030-01-04',delivery:{route:'Север'},delivery_price:1.55}});
    const b = await order({created:'2030-01-01',total:90,stage:'shipped',job:{number:'УТ-001'},
      details:{date:'2030-01-03',delivery:{route:'Запад'},delivery_price:20}});
    const c = await order({created:'2030-01-02',status:'confirmed',details:{delivery:{route:'Восток'}}});
    const d = await order({created:'2030-01-04',total:115,job:{number:'УТ-002'},
      details:{date:'2030-01-02',delivery:{route:'Юг'}}});
    for (const query of [{},{team:'1'},{view:'all'},{sort:'invalid'}]) {
      assert.deepEqual(ids(await list(query)),[d,a,c,b]);
    }
    const admin=await one('SELECT id,is_admin FROM users WHERE is_admin LIMIT 1');
    assert.deepEqual(ids(await D.list(db,admin,{})),[d,a,c,b]);
    assert.equal((await list({sort:'date'})).extra.sort,'date');
    assert.equal((await list({sort:'newest'})).extra.sort,undefined);
    for (const [sort, expected] of Object.entries({
      date:[d,b,a,c], newest:[d,a,c,b], oldest:[b,c,a,d], high:[d,b,c,a], low:[a,c,b,d],
      route:[c,b,a,d], stage:[d,c,a,b], number:[b,d,a,c],
    })) assert.deepEqual(ids(await list({sort})),expected,sort);
    assert.equal((await matches({min:'91.55',max:'100'},[a,c])).totalAmount,191.55);
  });

  await scenario('Свежие заказы первыми при отборе новых и при одинаковом времени создания', async () => {
    const a=await order({created:'2030-01-03',details:{date:'2030-01-10'}});
    const b=await order({created:'2030-01-01',details:{date:'2030-01-07'}});
    const c=await order({created:'2030-01-03',details:{date:'2030-01-10'}});
    assert.deepEqual(ids(await list({view:'new'})),[c,a,b]);
    assert.deepEqual(ids(await list({view:'new',sort:'date'})),[b,a,c]);
    assert.deepEqual(ids(await list({view:'new',sort:'oldest'})),[b,a,c]);
  });

  await scenario('Ошибки обмена, расхождения сумм и ручная проверка отбираются только администратором',async()=>{
    const admin=await one('SELECT id,is_admin FROM users WHERE is_admin LIMIT 1');
    // У менеджера клиент, у руководителя заказ. В личной очереди обоих одни и те же заказы.
    const add=opts=>order({manager:lead,...opts});
    const amounts=await add({job:{shipment:{warning:{kind:'mismatch'}}}});
    const error=await add({exchange:'error',job:{}});
    const manual=await add();
    await db.query("UPDATE orders SET onec_review='Проверить вручную' WHERE id=$1",[manual]);
    const shipment=await add({job:{shipment:{uncertain:true}}});
    const clean=await add(), open=[amounts,error,manual,shipment,clean];
    await add({status:'delivered'});
    const restricted={amounts,error,manual};
    for (const viewer of [me,lead]) for (const team of ['','1']) {
      for (const issue of Object.keys(restricted)) {
        const data=await matches({team,view:issue,issue},open,viewer);
        assert.equal(data.view,'open');
        assert.equal(data.extra.issue,undefined);
        assert.equal(data.filters[issue],undefined);
        assert.equal(data.facets.issue[issue],undefined);
        assert.equal(data.counts[issue],undefined);
        assert.equal(data.counts.attention,1);
      }
      const selected=await matches({team,issue:['error','shipment','amounts','manual']},[shipment],viewer);
      assert.deepEqual(selected.extra.issue,['shipment']);
      await matches({team,attention:'1'},[shipment],viewer);
    }
    for (const [issue,id] of Object.entries(restricted)) {
      const data=await matches({view:issue},[id],admin);
      assert.equal(data.view,issue);
      assert.ok(data.filters[issue]);
      assert.equal(data.facets.issue[issue],1);
      await matches({issue},[id],admin);
    }
    const all=await matches({attention:'1'},[amounts,error,manual,shipment],admin);
    assert.equal(all.counts.attention,4);
  });

  await scenario('Проблемы и сверка платежа выделяют нужные заказы без дублей', async () => {
    const job = {shipment:{warning:{kind:'mismatch'},uncertain:true}};
    const warning = await order({job});
    await order({job,status:'delivered'});
    await order({exchange:'error',job:{}});
    const delivery = await order({details:{delivery_price:null}});
    const manual = await order(), series = await order(), review = await order();
    await db.query("UPDATE orders SET onec_review='Проверить' WHERE id=$1",[manual]);
    await db.query('UPDATE orders SET series_alert=$2 WHERE id=$1',[series,{sku:'A-1',actor:me.id}]);
    await db.query('UPDATE orders SET cancel_request_id=1 WHERE id=$1',[review]);
    const paid = await order({details:{payment:'online',delivery_price:0.25},points:10});
    const payment = await order({details:{payment:'online'}});
    for (const id of [paid,payment]) await db.query(`INSERT INTO order_payment_checks
      (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state) VALUES ($1,$2,$3,0,9025,'paid')`,
      [id,randomUUID(),'B'+id]);
    await matches({pay:'online',check:'paid'},[paid]);
    await matches({check:'review'},[payment]);
    const issues = {shipment:warning,delivery,series,review,payment};
    for (const [issue,id] of Object.entries(issues)) await matches({issue},[id]);
    await matches({view:'all',issue:['amounts','shipment','error']},[warning]);
    await matches({attention:'1'},[warning,delivery,series,review,payment]);
    await matches({attention:'1',pay:'online'},[payment]);
  });

  async function settlement(state,opts={}, {total=10000,stale=false,minutes=5}={}){
    const ref=randomUUID();
    const id=await order({...opts,job:{ref}});
    const paid={paid:total,unpaid:0,partial:3001,extra:total+5,review:null}[state];
    await db.query(`INSERT INTO ut_payment_snapshots(ref,object,state,total,paid,due,stale,checked_at,next_check)
      VALUES ($1,$2,$3,$4,$5,$6,$7,now()-interval '30 minutes',now()+$8::int * interval '1 minute')`,
      [ref,randomUUID(),state,total,paid,paid==null?null:total-paid,stale,minutes]);
    return id;
  }

  await scenario('Статус расчётов 1С и онлайн-платёж фильтруются независимо с учётом доступа к заказам',async()=>{
    const bank=await order({details:{payment:'online'}});
    const noSnapshot=await order({job:{ref:randomUUID()}});
    const badRef=await order({job:{ref:'не ссылка'}});
    const paid=await settlement('paid',{details:{payment:'online',delivery_price:0.25},points:10},{total:9025});
    const unpaid=await settlement('unpaid');
    const partial=await settlement('partial',{details:{payment:'qr'}});
    const extra=await settlement('extra');
    const review=await settlement('review');
    const colleague=await settlement('paid',{client:other,author:peer});
    await settlement('paid',{client:peer,author:me});
    for (const [id,state,amount] of [[bank,'paid',10000],[paid,'pending',9025]]){
      await db.query(`INSERT INTO order_payment_checks
        (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state) VALUES($1,$2,$3,0,$4,$5)`,
        [id,randomUUID(),'B'+id,amount,state]);
    }
    await matches({settlement:'unknown'},[bank,noSnapshot,badRef]);
    await matches({check:'paid',settlement:'unknown'},[bank]);
    await matches({check:'paid',settlement:'paid'},[]);
    await matches({check:'pending',settlement:'paid'},[paid]);
    const personal=await matches({settlement:'paid'},[paid]);
    assert.equal(personal.totalAmount,90.25);
    assert.deepEqual(personal.facets.settlement,{unknown:3,paid:1,unpaid:1,partial:1,extra:1,review:1});
    assert.equal(personal.facets.issue.payment,0);
    assert.equal(personal.rows[0].ut_payment.paid,'9025');
    const department=await matches({team:'1',settlement:'paid'},[paid,colleague]);
    assert.equal(department.totalAmount,190.25);
    assert.equal(department.facets.settlement.paid,2);
    await matches({team:'1',owner:String(peer.id),settlement:'paid'},[colleague]);
    for(const [state,id] of Object.entries({unpaid,partial,extra,review})){
      await matches({settlement:state},[id]);
    }
    const debts=await matches({settlement:['partial','unpaid']},[partial,unpaid]);
    assert.equal(debts.totalAmount,200);
    await matches({settlement:['partial','unpaid'],pay:'qr'},[partial]);
    await matches({issue:'payment'},[review,extra]);
    await matches({view:'payment'},[review,extra]);
    await matches({attention:'1',settlement:'partial'},[]);
    const conflict=await settlement('unpaid',{details:{payment:'online'}});
    await db.query(`INSERT INTO order_payment_checks
      (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state) VALUES($1,$2,'collision',0,10000,'paid')`,
      [conflict,randomUUID()]);
    await matches({check:'paid',issue:'payment',settlement:'review'},[conflict]);
  });

  await scenario('Расхождение на копейку, неизвестная доставка и просроченные данные направляют оплату на сверку',async()=>{
    const opts={points:10,details:{delivery_price:1.55}};
    const grace=await settlement('paid',opts,{total:9155,minutes:-15});
    const mismatch=await settlement('paid',opts,{total:9154});
    const missingFee=await settlement('paid',{details:{delivery_price:null}});
    const stale=await settlement('unpaid',{},{stale:true});
    const overdue=await settlement('paid',{},{minutes:-16});
    const completed=await settlement('review',{status:'delivered'});
    const issues=[mismatch,missingFee,stale,overdue];
    await matches({settlement:'paid'},[grace]);
    await matches({settlement:'unpaid'},[]);
    const review=await matches({settlement:'review'},issues);
    assert.equal(review.totalAmount,391.55);
    assert.equal(review.facets.issue.payment,4);
    assert.deepEqual(review.rows.filter(o=>o.ut_payment.stale).map(o=>o.id).sort(),[stale,overdue].sort());
    await matches({view:'all',settlement:'review'},[...issues,completed]);
    await matches({view:'all',issue:'payment'},issues);
    await matches({issue:'payment',max:'91.55'},[mismatch]);
  });

  await scenario('Итог включает все 27 совпадений независимо от страницы', async () => {
    const selected = [];
    for (let n=1; n<=27; n++) selected.push(await order({total:110.19,points:10,
      details:{payment:'qr',delivery_price:0.02,date:'2030-05-'+String(n).padStart(2,'0')}}));
    await order({total:100.21,details:{payment:'qr'},status:'cancelled'});
    await order({total:100.21,details:{payment:'qr'},client:other});
    await order({total:100.21,details:{payment:'cash'}});
    await order({total:100.20,details:{payment:'qr'}});
    const query = {pay:'qr',min:'100.21',max:'100.21'};
    for (const page of [1,2]) {
      const data = await list({...query,page:String(page)});
      assert.equal(data.page,page);
      assert.equal(data.pages,2);
      assert.equal(data.counts[data.view],27);
      assert.equal(data.totalAmount,2705.67);
      assert.deepEqual(ids(data),[...selected].reverse().slice((page-1)*25,page*25));
    }
    assert.equal((await list({...query,page:'999'})).page,2);
    assert.equal((await matches({min:'120'},[])).totalAmount,0);
  });
});
