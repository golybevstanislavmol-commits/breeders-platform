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
  async function matches(query, expected) {
    const data = await list(query);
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

  await scenario('Проблемы и сверка платежа выделяют нужные заказы без дублей', async () => {
    const job = {shipment:{warning:{kind:'mismatch'},uncertain:true}};
    const warning = await order({job});
    await order({job,status:'delivered'});
    const error = await order({exchange:'error',job:{}});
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
    const issues = {amounts:warning,shipment:warning,error,delivery,manual,series,review,payment};
    for (const [issue,id] of Object.entries(issues)) await matches({issue},[id]);
    await matches({view:'all',issue:['amounts','shipment','error']},[warning,error]);
    await matches({attention:'1'},[warning,error,delivery,manual,series,review,payment]);
    await matches({attention:'1',pay:'online'},[payment]);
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
