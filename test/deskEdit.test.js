const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');

test('В общей форме связанного заказа оплата остаётся прежней, для смены есть отдельное действие',()=>{
  const {editPaymentConfig}=require('../src/deskPayments');
  const payment='custom_r_1111111111111111', other='custom_r_2222222222222222', prepaid='custom_p_3333333333333333';
  const cfg={payments:['online',other,prepaid],customPayments:[
    {key:other,label:'Другой терминал',hint:''},{key:prepaid,label:'Предоплата',hint:''}
  ]};
  const edit=editPaymentConfig(cfg,{payment,paymentLabel:'Терминал при выдаче'},true);
  assert.deepEqual(edit.payments,[payment]);
  assert.equal(edit.customPayments.find(p=>p.key===payment).label,'Терминал при выдаче');
  assert.deepEqual(cfg.payments,['online',other,prepaid]);
  assert.equal(cfg.customPayments.length,2);
});

test('В проведённом заказе по ссылке способ оплаты закреплён, даже если его отключили в настройках',()=>{
  const {editPaymentConfig}=require('../src/deskPayments');
  const cfg={payments:['qr_cash']};
  assert.deepEqual(editPaymentConfig(cfg,{payment:'online'},true).payments,['online']);
  assert.deepEqual(editPaymentConfig(cfg,{payment:'online'},false).payments,['qr_cash','online']);
  assert.deepEqual(cfg.payments,['qr_cash']);
});

test('Правка существующего заказа в рабочем месте', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const user = (name, n, role = 'breeder') => one(`INSERT INTO users(name,phone,role,password_hash,referral_code)
    SELECT $1,$2,$3,password_hash,$4 FROM users WHERE is_admin LIMIT 1 RETURNING id,name,phone`,
    [name, '+790000000' + n, role, randomUUID()]);
  const manager = await one(`INSERT INTO users(name,staff_login,role,password_hash,referral_code)
    SELECT 'Менеджер','desk.edit','manager',password_hash,$1 FROM users WHERE is_admin LIMIT 1 RETURNING id,staff_login`,
    [randomUUID()]);
  const colleague = await user('Коллега', 82, 'manager');
  const lead = await user('Главный менеджер', 83, 'lead_manager');
  const buyer = await user('Покупатель', 84);
  const subject = 'u' + buyer.id;
  const assign = staff => db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')",
    [subject, staff.id]);
  await assign(manager);
  await db.query(`INSERT INTO settings(key,value) VALUES ('checkout',$1)
    ON CONFLICT (key) DO UPDATE SET value=excluded.value`, [JSON.stringify({
    pickup:true, pickup_points:['Москва'], courier_price:250, payments:['card','cash','online','invoice'],
  })]);
  const product = (sku, price) => one(`INSERT INTO products(brand,name,sku,price,stock)
    VALUES ('Тест','Корм',$1,$2,0) RETURNING id,sku,price,1 AS qty`, [sku,price]);
  const original = await product('1001', 351.15), added = await product('1002', 163.42);
  const addr = { city:'Москва', street:'Первая 1' };
  const day = require('../src/checkout').dayOptions({ days:2 })[1].value;
  async function seed(payment = 'cash', points = 0, status = 'new') {
    const details = { method:'courier', payment, addr, address:'Москва, Первая 1', date:day, slot:'9:00–14:00',
      delivery_price:123.45, name:buyer.name, phone:buyer.phone, contact:'call' };
    const items = [{ product_id:original.id, sku:original.sku, name:'Корм', qty:1, price:original.price }];
    return (await one(`INSERT INTO orders(user_id,items,total,address,details,points_used,status,checkout_key)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [buyer.id,JSON.stringify(items),original.price,details.address,details,points,status,randomUUID()])).id;
  }
  const read = id => one('SELECT * FROM orders WHERE id=$1', [id]);
  const events = id => db.query('SELECT actor,from_status,status,note FROM order_events WHERE order_id=$1 ORDER BY id', [id]);
  const denied = res => assert.ok([400,403,404,409].includes(res.status), 'Ожидался отказ, HTTP ' + res.status);
  const hidden = (body,key) => {
    const match = body.match(new RegExp('name="' + key + '" value="([^"]+)"'));
    assert.ok(match, 'Нет поля ' + key);
    return match[1];
  };
  async function login(phone, path = '/manager/orders') {
    let cookie = '';
    const request = async (uri, body, json = false) => {
      const headers = { cookie,origin:base };
      if (json) headers['content-type'] = 'application/json';
      const res = await fetch(base + uri, { redirect:'manual', headers,
        method:body ? 'POST' : 'GET', body:body && (json ? JSON.stringify(body) : new URLSearchParams(body)) });
      cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status:res.status, text:await res.text() };
    };
    assert.equal((await request('/login', { phone,password })).status,302);
    const token = hidden((await request(path + '/new')).text,'token');
    const url = id => path + '/' + id;
    const edit = (id, body) => request(url(id) + '/edit', body);
    const lock = (id,op,fields) => request(url(id) + '/lock',{ token,op,...fields });
    const unlock = (id,lock_id) => request(url(id) + '/unlock',{ token,lock_id });
    async function locks(...ids) {
      const res = await request(path + '/locks?ids=' + ids.join(','));
      assert.equal(res.status,200);
      return JSON.parse(res.text).items;
    }
    async function fields(id) {
      const { status,text } = await edit(id);
      assert.equal(status,200);
      assert.equal(hidden(text,'token'),token);
      return { token, version:hidden(text,'version'), revision:hidden(text,'revision'), subject,
        lines:JSON.stringify([original]), who:'me', name:buyer.name, phone:buyer.phone, contact:'call',
        method:'courier', ...addr, payment:text.match(/<select name="payment"[^>]*>([^]*?)<\/select>/)[1]
          .match(/<option value="([^"]+)"[^>]* selected>/)[1],
        expected_delivery:'250', comment:'Изменено в рабочем месте' };
    }
    async function form(id) {
      const body = await fields(id);
      const res = await lock(id,'acquire',{ version:body.version });
      assert.equal(res.status,200,res.text.slice(0,200));
      const { lease,ttl,warnAfter,idleLimit } = JSON.parse(res.text);
      assert.ok(lease);
      assert.equal(ttl,120);
      assert.equal(warnAfter,300);
      assert.equal(idleLimit,420);
      return { ...body,lease };
    }
    async function save(id, body) {
      const res = await edit(id,body);
      assert.equal(res.status,200,res.text.slice(0,200));
      assert.equal(new URL(JSON.parse(res.text).url,base).pathname,url(id));
      return read(id);
    }
    return { request, token, url, edit, fields, lock, locks, unlock, form, save };
  }
  const owner = await login(manager.staff_login), other = await login(colleague.phone);
  const head = await login(lead.phone), admin = await login(adminPhone,'/admin/desk');

  await t.test('Менеджер создаёт заказ и меняет только серию. В истории обе операции, внутренняя ссылка остаётся на сервере',async t=>{
    const D=require('../src/deskData'),edit=require('../src/deskEdit'),series=require('../src/deskSeries');
    const {checkoutConfig,checkoutRevision}=require('../src/services/checkoutConfig');
    const wh=randomUUID(),ref=randomUUID(),a=randomUUID(),b=randomUUID();
    const previous=process.env.ONEC_PICKUP_WAREHOUSES;
    process.env.ONEC_PICKUP_WAREHOUSES=JSON.stringify({Варшавка:wh});
    const sales={id:randomUUID(),name:'Доставка'};
    t.mock.method(require('../src/onec/orderRouting'),'directory',async()=>({
      divisions:[sales],defaults:{},courierDefaults:{Варшавка:sales.id}
    }));
    t.mock.method(require('../src/onec/intake'),'record',async()=>{});
    await db.query('BEGIN');
    try {
      await db.query(`UPDATE products SET onec_ref=$2,onec_pack=$3,onec_units=1,store_stock='{"Варшавка":5}'
         WHERE id=$1`,[original.id,ref,randomUUID()]);
      await db.query(`INSERT INTO onec_series(id,label,expiry) VALUES
        ($1,'[М] до 11.02.91 Первый','2091-02-11'),($2,'[М] до 11.02.91 Второй','2091-02-11')`,[a,b]);
      await db.query(`INSERT INTO onec_series_stock(item,variant,warehouse,tracked,lots,checked_at)
        VALUES($1,$2,$3,true,$4,now())`,[ref,require('../src/onec/identity').zero,wh,{[a]:2,[b]:3}]);
      const {items:[p]}=await series.search(db,{ids:String(original.id),store:'Варшавка'});
      const first=p.series.find(s=>s.label.includes('Первый')),second=p.series.find(s=>s.label.includes('Второй'));
      const lines=lot=>JSON.stringify([{...original,seriesChoice:[{key:lot.key,packs:1}]}]);
      const user=await one('SELECT id,role,is_admin,staff_epoch,access_epoch FROM users WHERE id=$1',[manager.id]);
      const body={key:randomUUID(),subject,method:'courier',...addr,orderWarehouse:'Варшавка',payment:'qr_cash',
        expected_delivery:'250',revision:checkoutRevision(await checkoutConfig(db),'desk'),lines:lines(first)};
      const req={user,body,session:{accessEpoch:user.access_epoch,staffEpoch:user.staff_epoch}};
      const id=await D.create(db,req,require('../src/input').normPhone);
      assert.deepEqual((await read(id)).details.division,sales);
      assert.equal((await read(id)).items[0].seriesChoice[0].id,a);
      const editor=(await edit.prepare(db,user,id,owner.url(id))).edit;
      assert.equal(editor.lines[0].seriesChoice[0].key,first.key);
      assert.ok(!JSON.stringify(editor).includes(a));
      req.params={id:String(id)};
      Object.assign(body,{op:'acquire',version:editor.version});
      body.lease=(await edit.lock(db,req)).lease;
      body.lines=lines(second);
      assert.equal(await edit.save(db,req),true);
      const saved=await read(id);
      assert.deepEqual(saved.details.division,sales);
      assert.equal(saved.total,original.price);
      assert.equal(saved.items[0].seriesChoice[0].id,b);
      const history=await D.history(db,id);
      assert.equal(history.length,2);
      assert.match(history[1].changes[0].to,/Первый/);
      assert.match(history[0].changes[0].to,/Второй/);
    } finally {
      await db.query('ROLLBACK');
      if(previous===undefined)delete process.env.ONEC_PICKUP_WAREHOUSES;
      else process.env.ONEC_PICKUP_WAREHOUSES=previous;
    }
  });

  await t.test('Изменение состава, количества, адреса, получателя и оплаты сохраняет номер и исходную цену', async () => {
    const id = await seed();
    const before = await read(id);
    await db.query('UPDATE products SET price=499 WHERE id=$1',[original.id]);
    const detail = await owner.request(owner.url(id));
    assert.ok(detail.text.includes('href="/app/product/'+original.id+'" target="_blank" rel="noopener"'));
    assert.ok(detail.text.includes(owner.url(id) + '/edit'));
    assert.match(detail.text,/Изменить заказ/);
    const body = await owner.form(id);
    const lines = [{ ...original,qty:2 },{ ...added,qty:3 }];
    const saved = await owner.save(id,{ ...body, lines:JSON.stringify(lines), payment:'qr_cash',
      city:'Тверь',street:'Вторая 2',flat:'3',addr_note:'Вход со двора',date:day,slot:'14:00–18:00',
      who:'other',r_name:'Получатель',r_phone:'+79000000085',contact:'telegram' });
    for (const key of ['user_id','created_by','checkout_key','created_at','status']) assert.deepEqual(saved[key],before[key]);
    assert.equal((await one('SELECT count(*)::int AS n FROM orders')).n,1);
    assert.deepEqual(saved.items.map(({ product_id:id,qty,sku,price }) => ({ id,qty,sku,price })),lines);
    assert.equal(saved.total,1192.56);
    assert.equal(saved.comment,body.comment);
    assert.equal(saved.address,'Тверь, Вторая 2, кв. 3');
    assert.equal(saved.details.address,saved.address);
    assert.equal(saved.details.addr_note,'Вход со двора');
    const afterEdit=await head.request(head.url(id));
    const map=afterEdit.text.match(/href="(https:\/\/yandex\.ru\/maps\/\?text=[^"]+)"\s+target="_blank" rel="noopener noreferrer">Адрес на карте/);
    assert.ok(map);
    assert.equal(new URL(map[1]).searchParams.get('text'),'Тверь, Вторая 2');
    assert.equal(saved.details.delivery_price,250);
    assert.equal(saved.details.payment,'qr_cash');
    assert.equal(saved.details.date,day);
    assert.equal(saved.details.slot,'14:00–18:00');
    assert.equal(saved.details.contact,'telegram');
    assert.equal(saved.details.name,'Получатель');
    assert.equal(saved.details.phone,'+79000000085');
    assert.equal(saved.details.buyer.phone,buyer.phone);
    assert.equal((await db.query('SELECT FROM user_addresses WHERE user_id=$1',[buyer.id])).rowCount,0);
    assert.equal((await owner.edit(id,body)).status,409);
    const stale = await owner.request(owner.url(id) + '/status',
      { token:owner.token,from:'new',status:'confirmed',edit_revision:before.edit_revision });
    assert.equal(stale.status,409);
    const oldAdminForm=await admin.request('/admin/orders/'+id,{ token:admin.token,from:'new',status:'confirmed',edit_revision:'0' });
    assert.equal(oldAdminForm.status,409);
    assert.deepEqual(await read(id),saved);
    const log = await events(id);
    assert.equal(log.rowCount,1);
    assert.equal(log.rows[0].actor,manager.id);
    assert.match(log.rows[0].note,/1001 · 1 → 2/);
    assert.doesNotMatch(log.rows[0].note,/7900000008|Вторая 2|Вход со двора|Изменено в рабочем месте/);
    const audit=await one('SELECT actor_name,changes FROM order_events WHERE order_id=$1',[id]);
    assert.equal(audit.actor_name,'Менеджер');
    const delta=label=>audit.changes.find(row=>row.label===label);
    assert.equal(delta('Адрес доставки').from,before.address);
    assert.equal(delta('Адрес доставки').to,saved.address);
    assert.equal(delta('Телефон получателя').to,saved.details.phone);
    assert.equal(delta('Оплата').from,'Наличными при получении');
    assert.equal(delta('Оплата').to,'QR или наличные при получении');
    assert.match(delta('Корм · 1001').to,/^2 шт/);
    assert.equal(delta('Комментарий к заказу').to,body.comment);
    assert.equal(delta('Комментарий к заказу').personal,true);

    const picked = await head.save(id,{ ...await head.form(id), lines:JSON.stringify([added]),
      method:'pickup',point:'0',expected_delivery:'0' });
    assert.equal(picked.total,added.price);
    assert.equal(picked.items.length,1);
    assert.equal(picked.items[0].product_id,added.id);
    assert.equal(picked.details.point,'Москва');
    assert.equal(picked.details.delivery_price,0);
    for (const k of ['addr','date','slot','delivery','buyer','for_other']) assert.equal(picked.details[k],undefined);
    assert.equal((await events(id)).rows[1].actor,lead.id);
    assert.equal((await owner.request(owner.url(id))).status,200);
    assert.equal((await one('SELECT manager FROM analytics_actions WHERE subject=$1 ORDER BY id DESC',[subject])).manager,manager.id);
  });

  await t.test('Без документа 1С общая форма не обходит ограничение, если обнаружена операция банка',async()=>{
    const id=await seed();
    const body=await owner.form(id);
    await db.query(`INSERT INTO order_payment_checks(order_id,bank_number,bank_id,edit_revision,amount_kopecks,state)
      VALUES ($1,$2,$3,0,47460,'paid')`,[id,randomUUID(),randomUUID()]);
    denied(await owner.edit(id,{...body,payment:'qr_cash'}));
    assert.equal((await read(id)).details.payment,'cash');
  });

  await t.test('Правка адреса сохраняет прежнюю оплату, при повторе доступны только новые варианты',async()=>{
    for (const payment of ['card','invoice','qr','cash','online','qr_cash']) {
      const id=await seed(payment);
      const body=await owner.form(id);
      assert.equal(body.payment,payment);
      for (const other of ['card','invoice','cash','qr']) {
        if (other!==payment) denied(await owner.edit(id,{...body,payment:other}));
      }
      const saved=await owner.save(id,{...body,flat:'21'});
      assert.equal(saved.details.payment,payment);
      assert.equal(saved.details.addr.flat,'21');
      const copy=await owner.request('/manager/orders/new?repeat='+id);
      assert.equal(copy.status,200);
      const select=copy.text.match(/<select name="payment"[^>]*>([^]*?)<\/select>/)[1];
      const choices=[...select.matchAll(/<option value="([^"]+)"[^>]*>/g)].map(m=>m[1]);
      assert.deepEqual(choices,['qr_cash','online']);
      const chosen=select.match(/<option value="([^"]*)"[^>]* selected>/)[1];
      assert.equal(chosen,['card','invoice'].includes(payment)?'':payment==='online'?'online':'qr_cash');
    }
  });

  await t.test('Правка сохраняет прежнее название и форму 1С. Смена оплаты попадает в историю по названиям',async t=>{
    const {value}=await one("SELECT value FROM settings WHERE key='checkout'");
    const replace=cfg=>db.query("UPDATE settings SET value=$1 WHERE key='checkout'",[cfg]);
    t.after(()=>replace(value));
    const payment='custom_r_0123456789abcdef', prepaid='custom_p_0123456789abcdef';
    const id=await seed(payment);
    const original={paymentLabel:'Старый терминал',onecPaymentForm:'ПлатежнаяКарта'};
    await db.query('UPDATE orders SET details=details || $2::jsonb WHERE id=$1',[id,original]);
    const cfg={
      ...JSON.parse(value),...require('../src/checkout').configFromForm({courier:'1',courier_price:'250',payments:'qr_cash'}),
      customPayments:[{key:payment,label:'Новый терминал',hint:''},{key:prepaid,label:'Банковский перевод',hint:''}],
      onecPaymentForms:{[payment]:'Наличная',[prepaid]:'Безналичная'}
    };
    for (const enabled of [true,false]) {
      await replace(JSON.stringify({...cfg,payments:enabled?['qr_cash',prepaid,payment]:['qr_cash',prepaid]}));
      const form=await owner.edit(id);
      assert.match(form.text,/data-payment-note="Старый терминал" selected>Старый терминал/);
      const body=await owner.form(id);
      assert.equal(body.payment,payment);
      const saved=await owner.save(id,{...body,flat:enabled?'21':'22'});
      assert.equal(saved.details.paymentLabel,original.paymentLabel);
      assert.equal(saved.details.onecPaymentForm,original.onecPaymentForm);
    }
    const repeat=await owner.request('/manager/orders/new?repeat='+id);
    const select=repeat.text.match(/<select name="payment"[^>]*>([^]*?)<\/select>/)[1];
    assert.doesNotMatch(select,/терминал/);
    assert.match(select,/value="" disabled selected>Выберите новый способ оплаты/);
    const saved=await owner.save(id,{...await owner.form(id),payment:prepaid});
    assert.equal(saved.details.paymentLabel,'Банковский перевод');
    assert.equal(saved.details.onecPaymentForm,'Безналичная');
    const event=await one('SELECT note,changes FROM order_events WHERE order_id=$1 ORDER BY id DESC LIMIT 1',[id]);
    assert.match(event.note,/Оплата · Старый терминал → Банковский перевод/);
    assert.deepEqual(event.changes.find(c=>c.label==='Оплата'),{label:'Оплата',from:'Старый терминал',to:'Банковский перевод'});
    denied(await owner.edit(id,{...await owner.form(id),payment}));
  });

  await t.test('Оповещение об отказе видно автору правки у чужого клиента и ответственному. Обычный опрос замков не меняется',async()=>{
    const id=await seed(),lot=randomUUID();
    const message='Осталась 1 упаковка из 3 <проверить>',at=new Date().toISOString();
    const issue={actor:colleague.id,edit:false,message,at,sku:original.sku,qty:3,store:'Варшавка',
      productId:original.id,choice:[{id:lot,label:'Партия',packs:3}]};
    await db.query('UPDATE orders SET series_alert=$2,onec_review=$3 WHERE id=$1',[id,issue,message]);
    const alerts=async who=>{
      const res=await who.request('/manager/orders/locks?alerts=1&ids=');
      assert.equal(res.status,200);
      return JSON.parse(res.text).alerts;
    };
    for(const who of [other,owner]){
      assert.deepEqual(await alerts(who),[{id,at,sku:original.sku}]);
      const page=await who.request('/manager/orders?view=series');
      assert.match(page.text,/Заменить серию/);
      assert.match(page.text,new RegExp('id="order-'+id+'"'));
    }
    assert.deepEqual(await alerts(head),[]);
    const locks=await other.request('/manager/orders/locks?alerts=1&ids='+id);
    assert.equal(JSON.parse(locks.text).items[0].series_message,message);
    assert.deepEqual(await other.locks(id),[{id,lock_name:null,lock_id:null}]);
    const card=(await other.request(other.url(id))).text;
    assert.match(card,/Осталась 1 упаковка из 3 &lt;проверить&gt;/);
    assert.match(card,/Подобрать замену/);
    assert.ok(!card.includes(lot));
    const editor=await other.edit(id);
    assert.match(editor.text,/df-series-notice/);
    assert.ok(!editor.text.includes(lot));
    await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[id]);
    assert.deepEqual(await alerts(other),[]);
    assert.doesNotMatch((await other.request(other.url(id))).text,/Осталась 1 упаковка/);
  });

  const snapshot=(b,seq,comment,lines=[original])=>({version:b.version,lease:b.lease,revision:b.revision,seq,
    draft:JSON.stringify({fields:{comment,street:'Дом 5',query:'Корм'},lines})});
  const draftRow=id=>one('SELECT * FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2',[id,manager.id]);
  const reopen=async id=>{
    const {version,revision}=await owner.fields(id);
    const result=await owner.lock(id,'acquire',{version,revision});
    assert.equal(result.status,200);
    return {...JSON.parse(result.text),version,revision};
  };
  await t.test('Черновик переживает закрытие вкладки, принадлежит автору и не правит заказ или журнал',async()=>{
    const id=await seed(), before=await read(id), b=await owner.form(id);
    const fields=snapshot(b,1,'В работе');
    const expiry=()=>one('SELECT expires_at,last_activity_at FROM order_edit_locks WHERE order_id=$1',[id]);
    const ttl=await expiry();
    assert.equal((await owner.edit(id)).status,200);
    denied(await owner.lock(id,'acquire',{version:b.version}));
    denied(await other.lock(id,'draft',fields));
    denied(await head.lock(id,'draft',fields));
    denied(await owner.lock(id,'draft',{...fields,token:''}));
    denied(await owner.lock(id,'draft',{...fields,version:'old'}));
    denied(await owner.lock(id,'draft',{...fields,draft:'{"fields":{"token":"нет"},"lines":[]}'}));
    denied(await owner.lock(id,'draft',{...fields,draft:'{"fields":{},"lines":[null]}'}));
    assert.equal(await draftRow(id),undefined);
    assert.equal((await owner.lock(id,'draft',fields)).status,200);
    assert.deepEqual(await expiry(),ttl);
    assert.equal((await owner.lock(id,'draft',snapshot(b,3,'Последний'))).status,200);
    denied(await owner.lock(id,'draft',snapshot(b,2,'Опоздал')));
    assert.equal((await draftRow(id)).payload.fields.comment,'Последний');
    const seriesChoice=[{key:'a'.repeat(32),packs:1},{key:'b'.repeat(32),packs:1}];
    denied(await owner.lock(id,'draft',snapshot(b,4,'Ошибка',[{...original,seriesChoice:[{key:'bad',packs:1}]}])));
    const final=snapshot(b,4,'При закрытии',[{...original,qty:2,customPrice:'0',seriesChoice},{...added,customPrice:'120,35'}]);
    assert.equal((await owner.lock(id,'release',final)).status,200);
    assert.match((await owner.request(owner.url(id))).text,/Мой черновик/);
    assert.doesNotMatch((await head.request(head.url(id))).text,/Мой черновик|При закрытии/);
    const second=JSON.parse((await head.lock(id,'acquire',{version:b.version,revision:b.revision})).text);
    assert.ok(second.lease);
    assert.equal(second.draft,undefined);
    await head.lock(id,'release',{lease:second.lease});
    assert.deepEqual(await read(id),before);
    assert.equal((await events(id)).rowCount,0);
    const fresh=await reopen(id);
    assert.equal(fresh.draft.stale,false);
    assert.equal(fresh.draft.fields.comment,'При закрытии');
    assert.equal(fresh.draft.lines[0].qty,2);
    assert.deepEqual(fresh.draft.lines[0].seriesChoice,seriesChoice);
    assert.equal(fresh.draft.lines[0].p.price,original.price);
    assert.equal(fresh.draft.lines[0].customPrice,'0');
    assert.equal(fresh.draft.lines[1].customPrice,'120,35');
    assert.equal(fresh.draft.lines[1].p.sku,added.sku);
    denied(await owner.lock(id,'release',snapshot(b,5,'Затереть')));
    denied(await owner.lock(id,'discard',{version:b.version,lease:b.lease}));
    denied(await owner.edit(id,{...b,lease:fresh.lease,street:''}));
    assert.equal((await draftRow(id)).payload.fields.comment,'При закрытии');
    await owner.save(id,{...b,lease:fresh.lease,comment:'Согласован'});
    assert.equal(await draftRow(id),undefined);
    denied(await owner.lock(id,'draft',snapshot(fresh,6,'Запоздалый')));
    assert.equal((await events(id)).rowCount,1);
  });

  await t.test('Перезагрузка при потерянном выходе, новая цена и явное удаление черновика',async()=>{
    const id=await seed(), b=await owner.form(id);
    const change=await product('1005',200);
    assert.equal((await owner.lock(id,'draft',snapshot(b,1,'Изменения',[change]))).status,200);
    await db.query('UPDATE products SET price=250 WHERE id=$1',[change.id]);
    const {version,revision,lease:departed}=b;
    denied(await head.lock(id,'acquire',{version,revision,departed}));
    const data=JSON.parse((await owner.lock(id,'acquire',{version,revision,departed})).text);
    assert.equal(data.draft.lines[0].p.price,250);
    assert.equal(data.draft.lines[0].previousPrice,200);
    denied(await owner.lock(id,'acquire',{version,revision,departed}));
    assert.equal((await owner.lock(id,'discard',{version,lease:data.lease})).status,200);
    assert.equal(await draftRow(id),undefined);
    assert.equal((await events(id)).rowCount,0);
  });

  await t.test('После правки коллеги старый черновик открывается только для сверки',async()=>{
    const id=await seed(), first=await owner.form(id);
    await owner.lock(id,'release',snapshot(first,1,'Прежний комментарий',[]));
    await head.save(id,{...await head.form(id),comment:'Другой комментарий'});
    const current=await reopen(id);
    assert.ok(current.draft.stale);
    assert.equal(current.draft.fields.comment,'Прежний комментарий');
    denied(await owner.lock(id,'draft',snapshot(current,1,'Нельзя автоматически заменить')));
    await owner.lock(id,'release',{lease:current.lease});
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'stop','')",[subject,manager.id]);
    try {
      const stopped=await reopen(id);
      assert.equal(stopped.draft.fields,undefined);
      assert.doesNotMatch((await owner.request(owner.url(id))).text,/Прежний комментарий|Дом 5/);
      await owner.lock(id,'discard',{version:stopped.version,lease:stopped.lease});
    } finally { await assign(manager); }
  });

  await t.test('История показывает старые и новые значения, автора правки и заметку без смены статуса',async()=>{
    const id=await seed();
    const response=await admin.request('/admin/orders/'+id,{token:admin.token,from:'new',status:'new',manager_note:'<b>Уточнить</b>'});
    assert.equal(response.status,303);
    const audit=await one('SELECT actor_name,changes FROM order_events WHERE order_id=$1',[id]);
    assert.ok(audit.actor_name);
    assert.equal(audit.changes[0].to,'<b>Уточнить</b>');
    const page=(await owner.request(owner.url(id))).text;
    assert.match(page,/Что изменилось/);
    assert.match(page,/&lt;b&gt;Уточнить&lt;\/b&gt;/);
    assert.doesNotMatch(page,/<b>Уточнить<\/b>/);
    await db.query("UPDATE orders SET details=details-'date'-'delivery_price' WHERE id=$1",[id]);
    const res=await owner.request(owner.url(id)+'/status',{token:owner.token,from:'new',status:'new',fee:'450',agreed_day:day});
    assert.equal(res.status,303);
    const last=await one('SELECT actor,changes FROM order_events WHERE order_id=$1 ORDER BY id DESC LIMIT 1',[id]);
    assert.equal(last.actor,manager.id);
    assert.ok(last.changes.some(c=>c.label==='Доставка' && c.from==='Уточнить' && c.to==='450 ₽'));
    assert.ok(last.changes.some(c=>c.label==='Дата доставки' && c.to===day.split('-').reverse().join('.')));
  });

  await t.test('Согласованные дата и стоимость сохраняются только для того же адреса и суммы', async () => {
    const id = await seed('cash',0,'confirmed');
    const body = { ...await admin.form(id),keep_delivery:'1',expected_delivery:'123.45',payment:'qr_cash' };
    for (const changes of [{ city:'Клин' },{ street:'Первая 2' },{ expected_delivery:'0' },
      { lines:JSON.stringify([{ ...original,qty:2 }]) }]) denied(await admin.edit(id,{ ...body,...changes }));
    const saved = await admin.save(id,body);
    assert.equal(saved.details.date,day);
    assert.equal(saved.details.slot,'9:00–14:00');
    assert.equal(saved.details.delivery_price,123.45);
    assert.equal(saved.status,'confirmed');
    assert.equal(saved.details.payment,'qr_cash');
  });

  await t.test('Права, подмена формы, цены или состава проверяются до записи', async () => {
    const id = await seed();
    const before = await read(id);
    const body = await owner.form(id);
    assert.equal((await other.edit(id)).status,409);
    denied(await other.edit(id,{ ...body,token:other.token }));
    denied(await owner.request(admin.url(id) + '/edit',body));
    for (const changes of [{ token:other.token },{ version:'' },{ revision:'old' },{ subject:'u' + colleague.id },
      { order_manager:colleague.id+':1' },{ total:1 },{ user_id:manager.id },{ status:'delivered' },{ points_used:1 },{ payment_review:'false' },
      { payment:'invalid' },{ street:'' },{ expected_delivery:'0' }]) denied(await owner.edit(id,{ ...body,...changes }));
    for (const lines of [[],[original,original],[{ ...original,price:1 }],[{ ...added,price:1 }],
      [{ ...original,qty:0 }],[{ ...original,qty:1.5 }],[{ ...original,sku:'подмена' }]]) {
      denied(await owner.edit(id,{ ...body,lines:JSON.stringify(lines) }));
    }
    await assign(await one('SELECT id FROM users WHERE is_admin LIMIT 1'));
    // При передаче администратору видимость сохраняется, но версия формы устаревает.
    assert.equal((await owner.edit(id,body)).status,409);
    assert.equal((await owner.lock(id,'renew',{lease:body.lease,version:body.version})).status,409);
    assert.equal((await owner.lock(id,'resume',{lease:body.lease,version:body.version,revision:body.revision})).status,409);
    assert.equal((await owner.locks(id))[0].id,id);
    assert.equal((await owner.request(owner.url(id))).status,200);
    // Заказ сотрудника остаётся скрытым даже при наличии старой блокировки.
    await db.query("UPDATE users SET role='manager' WHERE id=$1",[buyer.id]);
    try {
      denied(await owner.edit(id,body));
      assert.deepEqual(await owner.locks(id),[]);
    } finally {
      await db.query("UPDATE users SET role='breeder' WHERE id=$1",[buyer.id]);
    }
    await assign(manager);
    assert.deepEqual(await read(id),before);
    assert.equal((await events(id)).rowCount,0);
  });

  await t.test('Начало обмена с 1С, отгрузка, отмена и запрос на отмену блокируют правку', async () => {
    const changes = [
      ...['working','synced','error'].map(state => id => db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,$2,'{}')",[id,state])),
      ...['shipped','delivered','cancelled'].map(status => id => db.query('UPDATE orders SET status=$2 WHERE id=$1',[id,status])),
      id => db.query('UPDATE orders SET cancel_request_id=1 WHERE id=$1',[id]),
    ];
    for (const change of changes) {
      const id = await seed('cash',0,'confirmed');
      const body = await head.form(id);
      await change(id);
      const before = await read(id);
      denied(await head.edit(id));
      denied(await head.edit(id,body));
      assert.deepEqual(await read(id),before);
      assert.equal((await events(id)).rowCount,0);
    }
  });

  await t.test('Старый адрес виден до разбора. Снятую позицию можно сохранить, но нельзя увеличить', async () => {
    const id=await seed();
    await db.query("UPDATE orders SET details=details-'addr' WHERE id=$1",[id]);
    await db.query('UPDATE products SET active=false WHERE id=$1',[original.id]);
    try {
      const page=await owner.edit(id);
      assert.match(page.text,/Москва, Первая 1/);
      const body=await owner.form(id);
      denied(await owner.edit(id,{...body,lines:JSON.stringify([{...original,qty:2}])}));
      const changed=await owner.save(id,{...body,street:'Вторая 22'});
      assert.equal(changed.address,'Москва, Вторая 22');
      assert.equal(changed.items[0].price,original.price);
    } finally { await db.query('UPDATE products SET active=true WHERE id=$1',[original.id]); }
  });

  await t.test('Два сотрудника не могут одновременно перезаписать один и тот же заказ', async () => {
    const id = await seed();
    const first = await owner.fields(id), second = await other.fields(id);
    const acquired = await Promise.all([owner.lock(id,'acquire',{ version:first.version }),
      other.lock(id,'acquire',{ version:second.version })]);
    assert.deepEqual(acquired.map(r => r.status).sort(),[200,409]);
    const lease = JSON.parse(acquired.find(r => r.status===200).text).lease;
    // Даже с ключом победителя второй сотрудник не должен получить право на запись.
    const results = await Promise.all([owner.edit(id,{ ...first,lease,comment:'Первый' }),
      other.edit(id,{ ...second,lease,comment:'Второй' })]);
    assert.deepEqual(results.map(r => r.status).sort(),[200,409]);
    const byOwner = results[0].status === 200;
    assert.equal(byOwner,acquired[0].status===200);
    assert.equal((await read(id)).comment,byOwner ? 'Первый' : 'Второй');
    assert.deepEqual((await events(id)).rows.map(e => e.actor),[byOwner ? manager.id : colleague.id]);
    assert.equal((await head.locks(id))[0].lock_id,null);
    assert.equal((await head.lock(id,'acquire',{ version:second.version })).status,409);
  });

  await t.test('Блокировка видна только сотрудникам с доступом и защищает заказ во всех формах', async () => {
    const id = await seed(), before = await read(id);
    const body = await owner.fields(id);
    denied(await owner.edit(id,body));
    denied(await other.lock(id,'acquire',{ version:'stale' }));
    denied(await owner.lock(id,'acquire',{ version:body.version,token:'' }));
    assert.equal((await owner.locks(id))[0].lock_id,null);
    const { lease,version } = await owner.form(id);
    const [active] = await head.locks(id);
    assert.ok(active.lock_id && active.lock_id!==lease);
    assert.deepEqual(active,{ id,lock_name:'Менеджер',lock_id:active.lock_id });
    assert.deepEqual(await other.locks(id),[active]);
    assert.equal((await other.lock(id,'acquire',{version:body.version})).status,409);
    const page = await head.request(head.url(id));
    assert.equal(page.status,200);
    assert.match(page.text,/Редактирует/);
    assert.ok(page.text.includes('Менеджер') && !page.text.includes(lease));
    assert.ok(!page.text.includes(head.url(id)+'/edit') && !page.text.includes(head.url(id)+'/status'));
    assert.equal(hidden(page.text,'lock_id'),active.lock_id);
    assert.match((await head.request('/manager/orders?team=1&q='+id)).text,/Редактирует/);
    assert.equal((await head.edit(id)).status,409);
    assert.equal((await owner.lock(id,'acquire',{ version })).status,409);
    denied(await owner.edit(id,body));
    denied(await owner.edit(id,{ ...body,lease:active.lock_id }));
    denied(await head.lock(id,'renew',{ lease,version }));
    const status = { from:'new',status:'confirmed',edit_revision:before.edit_revision };
    for (const user of [head,admin]) {
      assert.equal((await user.request(user.url(id)+'/status',{ ...status,token:user.token })).status,409);
    }
    assert.equal((await admin.request('/admin/orders/'+id,{ ...status,token:admin.token })).status,409);
    assert.deepEqual(await read(id),before);
    assert.equal((await events(id)).rowCount,0);
    assert.equal((await owner.lock(id,'release',{ lease })).status,200);
    assert.equal((await head.request(head.url(id)+'/status',{ ...status,token:head.token })).status,303);
  });

  await t.test('Действующий ключ не отменяет проверку версии заказа', async () => {
    const id = await seed(), body = await owner.form(id);
    await db.query("UPDATE orders SET comment='Другая правка',edit_revision=edit_revision+1 WHERE id=$1",[id]);
    assert.equal((await owner.edit(id,body)).status,409);
    assert.equal((await read(id)).comment,'Другая правка');
    assert.equal((await events(id)).rowCount,0);
  });

  await t.test('Продление даёт ещё две минуты, истёкший ключ не позволяет сохранить или продлить правку', async () => {
    const id = await seed(), first = await owner.form(id);
    const { lease,version } = first;
    const setExpiry = seconds => db.query(
      "UPDATE order_edit_locks SET expires_at=now()+$2*interval '1 second' WHERE order_id=$1",[id,seconds]);
    await setExpiry(15);
    assert.equal((await owner.lock(id,'renew',{ lease,version })).status,200);
    const { remaining } = await one(
      'SELECT extract(epoch FROM expires_at-now()) AS remaining FROM order_edit_locks WHERE order_id=$1',[id]);
    assert.ok(remaining>110 && remaining<=120);
    await setExpiry(-1);
    assert.equal((await head.locks(id))[0].lock_id,null);
    assert.equal((await owner.lock(id,'renew',{ lease,version })).status,409);
    assert.equal((await owner.edit(id,first)).status,409);
    const second = await head.form(id);
    assert.equal((await owner.lock(id,'release',{ lease })).status,200);
    await head.save(id,second);
  });

  await t.test('Фоновое продление ограничено семью минутами с последнего действия', async () => {
    const id=await seed(), first=await owner.form(id);
    const {lease,version}=first;
    const renew=fields=>owner.lock(id,'renew',{lease,version,...fields});
    const left=()=>one(`SELECT extract(epoch FROM expires_at-last_activity_at) AS duration,
      extract(epoch FROM now()-last_activity_at) AS idle FROM order_edit_locks WHERE order_id=$1`,[id]);
    // После 6 минут бездействия обычный запрос и неверные данные не добавляют времени.
    await db.query("UPDATE order_edit_locks SET last_activity_at=now()-interval '6 minutes' WHERE order_id=$1",[id]);
    for (const fields of [{},{activityAgeMs:'-1'},{activityAgeMs:'bad'},{activityAgeMs:'370000'}]) {
      const res=await renew(fields);
      assert.equal(res.status,200);
      const {ttl}=JSON.parse(res.text);
      assert.ok(ttl>50 && ttl<=60);
      assert.equal(Number((await left()).duration),420);
    }
    // Учитываем время ввода, а не время следующего запроса.
    assert.equal(JSON.parse((await renew({activityAgeMs:'15000'})).text).ttl,120);
    const {idle}=await left();
    assert.ok(idle>=15 && idle<20);
    assert.equal((await renew({})).status,200);
    assert.ok((await left()).idle>=15);
    await db.query(`UPDATE order_edit_locks SET last_activity_at=now()-interval '421 seconds',
      expires_at=now()-interval '1 second' WHERE order_id=$1`,[id]);
    assert.equal((await renew({activityAgeMs:'0'})).status,409);
    const next=await head.form(id);
    assert.ok((await left()).idle<5);
    assert.equal((await owner.edit(id,first)).status,409);
    await head.save(id,next);
  });

  await t.test('Черновик можно продолжить после таймаута, если заказ не изменён', async () => {
    const id=await seed(), first=await owner.form(id);
    const {lease,version,revision}=first;
    await db.query("UPDATE order_edit_locks SET expires_at=now()-interval '1 second' WHERE order_id=$1",[id]);
    const expired=await owner.edit(id,first);
    assert.equal(expired.status,409);
    assert.equal(JSON.parse(expired.text).canResume,true);
    const wrong=await owner.lock(id,'resume',{lease,version,revision:'old'});
    assert.equal(wrong.status,409);
    assert.equal(JSON.parse(wrong.text).canResume,false);
    const second=await head.form(id);
    const busy=await owner.lock(id,'resume',{lease,version,revision});
    assert.equal(busy.status,409);
    assert.equal(JSON.parse(busy.text).canResume,true);
    assert.match(JSON.parse(busy.text).error,/Главный менеджер/);
    await head.lock(id,'release',{lease:second.lease});
    const attempts=await Promise.all([1,2].map(()=>owner.lock(id,'resume',{lease,version,revision})));
    assert.deepEqual(attempts.map(r=>r.status).sort(),[200,409]);
    const fresh=JSON.parse(attempts.find(r=>r.status===200).text);
    assert.ok(fresh.lease && fresh.lease!==lease);
    assert.equal(fresh.warnAfter,300);
    assert.equal(fresh.idleLimit,420);
    assert.equal((await read(id)).edit_revision,0);
    assert.equal((await events(id)).rowCount,0);
    assert.equal((await owner.edit(id,first)).status,409);
    await owner.lock(id,'release',{lease});
    const saved=await owner.save(id,{...first,lease:fresh.lease,comment:'Продолженная правка'});
    assert.equal(saved.comment,'Продолженная правка');
    assert.equal(saved.edit_revision,1);
  });

  await t.test('Сохранённые изменения коллеги закрывают продолжение старого черновика', async () => {
    const id=await seed(), first=await owner.form(id);
    const {lease,version,revision}=first;
    await owner.lock(id,'release',{lease});
    const saved=await head.save(id,{...await head.form(id),comment:'Правка коллеги'});
    const stale=await owner.lock(id,'resume',{lease,version,revision});
    assert.equal(stale.status,409);
    assert.equal(JSON.parse(stale.text).canResume,false);
    assert.equal((await owner.locks(id))[0].lock_id,null);
    assert.deepEqual(await read(id),saved);
  });

  await t.test('Запоздалый выход из формы не снимает новую блокировку после продолжения', async () => {
    const id=await seed(), first=await owner.form(id);
    const {lease,version,revision}=first;
    const fresh=await owner.lock(id,'resume',{lease,version,revision});
    assert.equal(fresh.status,200);
    const renewed=JSON.parse(fresh.text).lease;
    assert.notEqual(renewed,lease);
    await owner.lock(id,'release',{lease});
    assert.equal((await owner.lock(id,'renew',{lease:renewed,version})).status,200);
    await owner.save(id,{...first,lease:renewed});
  });

  await t.test('Снятие руководителем и администратором защищено от запоздалых запросов старой вкладки', async () => {
    const id = await seed(), first = await owner.form(id);
    const [active] = await head.locks(id);
    denied(await owner.unlock(id,active.lock_id));
    denied(await other.unlock(id,active.lock_id));
    assert.equal((await head.unlock(id,active.lock_id)).status,303);
    const second = await owner.form(id);
    const [current] = await admin.locks(id);
    assert.notEqual(current.lock_id,active.lock_id);
    assert.notEqual(second.lease,first.lease);
    assert.equal((await head.unlock(id,active.lock_id)).status,409);
    assert.equal((await owner.lock(id,'renew',{ lease:first.lease,version:first.version })).status,409);
    assert.equal((await owner.lock(id,'release',{ lease:first.lease })).status,200);
    assert.equal((await owner.edit(id,first)).status,409);
    assert.equal((await admin.locks(id))[0].lock_id,current.lock_id);
    assert.equal((await admin.unlock(id,current.lock_id)).status,303);
    assert.equal((await owner.edit(id,second)).status,409);
    const audit=await events(id);
    assert.equal(audit.rowCount,2);
    assert.equal(audit.rows[0].actor,lead.id);
    assert.match(audit.rows[1].note,/снята блокировка/);
    await head.save(id,await head.form(id));
  });

  await t.test('Форма не раскрывает телефон клиента с запретом связи', async () => {
    const id = await seed();
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'stop','')",[subject,manager.id]);
    try {
      const page = await owner.edit(id);
      assert.equal(page.status,200);
      assert.ok(!page.text.includes(buyer.phone));
      const body = await owner.form(id);
      for (const key of ['name','phone','contact','who']) delete body[key];
      const saved = await owner.save(id,body);
      assert.equal(saved.details.phone,buyer.phone);
      assert.equal(saved.details.name,buyer.name);
    } finally { await assign(manager); }
  });

  await t.test('Правка не возвращает баллы и не снимает требование проверки оплаты при отмене', async () => {
    for (const payment of ['online','invoice']) {
      const id = await seed(payment);
      const saved = await owner.save(id,{...await owner.form(id),payment:'qr_cash'});
      assert.equal(saved.details.payment,'qr_cash');
      const cancel = { token:owner.token,from:'new',status:'cancelled',edit_revision:saved.edit_revision,note:'Отмена' };
      denied(await owner.request(owner.url(id) + '/status',cancel));
      assert.equal((await read(id)).status,'new');
      assert.equal((await owner.request(owner.url(id) + '/status',{ ...cancel,status:'request_cancel' })).status,303);
    }
    const id = await seed('cash',200);
    const before = await read(id);
    denied(await head.edit(id,{ ...await head.form(id),lines:JSON.stringify([added]) }));
    assert.deepEqual(await read(id),before);
    assert.equal((await db.query("SELECT FROM points WHERE reason='refund'")).rowCount,0);
  });

  await t.test('При правке нельзя изменить списание или оставить неделимую цену упаковки', async () => {
    const id = await seed('cash',100);
    const before = await read(id);
    const form = await head.form(id);
    denied(await head.edit(id,{ ...form,points:'0' }));
    denied(await head.edit(id,{ ...form,lines:JSON.stringify([{ ...original,qty:3 }]) }));
    assert.deepEqual(await read(id),before);
    const saved = await head.save(id,{ ...form,lines:JSON.stringify([{ ...original,qty:2 }]) });
    assert.equal(saved.points_used,100);
    assert.equal(saved.total,702.3);
  });

  await t.test('Главный менеджер меняет цену, менеджер сохраняет подарок и прежнюю цену при правке количества',async()=>{
    const id=await seed(), b=await head.form(id);
    denied(await head.edit(id,{...b,lines:JSON.stringify([{...original,customPrice:'0'}])}));
    const saved=await head.save(id,{...b,lines:JSON.stringify([{...original,customPrice:'150.55'},{...added,customPrice:'0'}])});
    assert.equal(saved.total,150.55);
    const event=await one('SELECT actor,changes FROM order_events WHERE order_id=$1',[id]);
    assert.equal(event.actor,lead.id);
    assert.ok(event.changes.some(c=>c.from.includes('351,15')&&c.to.includes('150,55')));
    const next=await owner.save(id,{...await owner.form(id),lines:JSON.stringify([
      {...original,qty:3,price:150.55},{...added,price:0}])});
    assert.equal(next.total,451.65);
    assert.equal(next.items[1].price,0);
    assert.equal(next.items[0].base_price,original.price);
  });

  await t.test('Заполнение питомников в правке меняет только профиль покупателя и не отправляет заказ в 1С',async t=>{
    const id=await seed();
    const before=await owner.save(id,await owner.form(id));
    const profile=async()=> (await one('SELECT kennel FROM users WHERE id=$1',[buyer.id])).kennel;
    const previous=await profile();
    t.after(()=>db.query('UPDATE users SET kennel=$1 WHERE id=$2',[previous,buyer.id]));
    const kennel='Северный Ветер; Южная Звезда';
    const body=await owner.form(id);
    denied(await owner.edit(id,{...body,kennel_names:kennel,lines:'[]'}));
    assert.equal(await profile(),previous);
    const saved=await owner.save(id,{...body,kennel_names:kennel});
    assert.equal(await profile(),kennel);
    assert.deepEqual(saved,before);
    assert.equal(await one('SELECT state FROM ut_orders WHERE order_id=$1',[id]),undefined);
    assert.equal((await owner.edit(id,{...await owner.form(id),kennel_names:'Другой питомник'})).status,409);
    assert.equal(await profile(),kennel);
    assert.deepEqual(await read(id),before);
  });

  await t.test('Менеджер без телефона пересчитывает рейс, подпись защищает сумму и адрес', async () => {
    const zone = { id:'test-run',name:'Рязанский рейс',warehouse:'Москва',active:true,days:[2],
      price:199.9,include:['Рязанская область / Рязань'] };
    await db.query("INSERT INTO settings(key,value) VALUES ('delivery_zones',$1)",
      [JSON.stringify({ enabled:true,zones:[zone] })]);
    const id = await seed();
    const address = { city:'Рязанская область, Рязань',street:'Ленина 10' };
    const res = await owner.request('/app/delivery/quote',{ ...address,goods:original.price },true);
    assert.equal(res.status,200);
    const { ticket,quote } = JSON.parse(res.text);
    assert.equal(quote.zoneId,zone.id);
    const {moscowDay}=require('../src/delivery/runs');
    const body = { ...await owner.form(id),...address,delivery_ticket:ticket,date:moscowDay(),expected_delivery:'199.9' };
    assert.ok(!quote.dates.includes(body.date));
    for (const changes of [{date:moscowDay(-1)},{date:'2099-02-29'},{date:''},{ street:'Ленина 12' },{ delivery_ticket:'' },{ lines:JSON.stringify([added]) }]) {
      denied(await owner.edit(id,{ ...body,...changes }));
    }
    const saved = await owner.save(id,body);
    assert.equal(saved.details.delivery.zoneId,zone.id);
    assert.equal(saved.details.delivery_price,zone.price);
    assert.equal(saved.details.date,body.date);
    const kept = await owner.save(id,{ ...await owner.form(id),...address,keep_delivery:'1',expected_delivery:'199.9',payment:'qr_cash' });
    assert.deepEqual(kept.details.delivery,saved.details.delivery);
    assert.equal(kept.details.date,saved.details.date);
    const move={...await owner.form(id),...address,keep_delivery:'1',expected_delivery:'199.9',payment:'qr_cash'};
    denied(await owner.edit(id,{...move,date:moscowDay(-1)}));
    const moved=await owner.save(id,{...move,date:moscowDay(180)});
    assert.equal(moved.details.date,moscowDay(180));
    assert.deepEqual(moved.details.delivery,saved.details.delivery);
    assert.equal(moved.details.delivery_price,zone.price);
  });
});
