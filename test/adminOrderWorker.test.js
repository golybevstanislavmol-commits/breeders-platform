const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const telegram = require('../src/telegram');
const { schedule, drain } = require('../src/adminOrderWorker');
const { record } = require('../src/orderAudit');

test('Само предупреждение об отгрузке не выдаём за изменение заказа',()=>{
  const {message,shipmentWarning}=require('../src/adminOrderAlerts');
  const row={kind:'change',origin:'1С',order_id:19,num:'00УТ-000019',parts:[shipmentWarning],amount:120};
  assert.equal(message(row),'Заказ № 19 · 1С № 00УТ-000019\n1С · 120 ₽\nНе удалось подтвердить отгрузку 3 раза подряд');
  assert.match(message({...row,parts:['Расходный ордер',shipmentWarning]}),/^Изменён заказ № 19[^]*Расходный ордер · Не удалось подтвердить/);
});

test('Личные сообщения администратору о заказах', async t => {
  const {db,close} = await startLocal();
  t.after(close);
  for (const [k,v] of Object.entries({TELEGRAM_BOT_TOKEN:'test',PUBLIC_URL:'https://shop.example'})) {
    const old=process.env[k];
    process.env[k]=v;
    t.after(()=>{ if (old===undefined) delete process.env[k]; else process.env[k]=old; });
  }
  const one=async (sql,args)=>(await db.query(sql,args)).rows[0];
  const admin=await one("UPDATE users SET tg_chat_id=201,tg_freq='off' WHERE is_admin RETURNING id");
  await db.query(`INSERT INTO users(name,phone,password_hash,role,is_admin,tg_chat_id,referral_code)
    SELECT 'Тест','+79000000'||chat::text,password_hash,kind,adm,chat,'test'||chat::text FROM users
    CROSS JOIN (VALUES (202,'breeder',true),(203,'manager',false),(204,'breeder',false),
      (205,'staff_disabled',true),(-206,'breeder',true)) v(chat,kind,adm) WHERE id=$1`,[admin.id]);
  const order=await one(`INSERT INTO orders(user_id,total,details,address,items,points_used)
    VALUES ($1,131,'{"delivery_price":10.25}','Секрет','[]',25) RETURNING *`,[admin.id]);
  await db.query(`INSERT INTO ut_orders(order_id,state,job)
    VALUES ($1,'synced','{"number":"00УТ-019777"}')`,[order.id]);

  let failed=false;
  const out=[];
  t.mock.method(telegram,'send',async (chat,text,options)=>{
    if (failed && chat==='201') return null;
    out.push({chat,text,options});
    return {ok:true};
  });
  const changes=[{label:'Адрес доставки',to:'Секрет',personal:true},
    {label:'Секрет · SKU',to:'Номер телефона'},{label:'Серии · Секрет',from:'ФИО'},
    {label:'Телефон получателя',to:'+79000000000',personal:true}];
  const edit=()=>record(db,order,null,{source:'onec',note:'Секрет',changes});
  const current=new Date('2026-12-24T18:00:00Z');
  const flush=()=>drain(db,current);
  const chats=()=>out.map(x=>x.chat).sort();
  const both=['201','202'];

  await t.test('Откат транзакции, технический повтор, первое событие менеджера не оповещают повторно',async()=>{
    await db.query('BEGIN');
    await edit();
    await db.query('ROLLBACK');
    await record(db,order,null,{source:'onec',note:'Заказ изменён в 1С'});
    await record(db,{id:order.id},admin.id,{status:'new',changes});
    await flush();
    assert.deepEqual(out,[]);
  });

  await t.test('Один заказ, два изменения в одной транзакции, два работника и строго два получателя',async()=>{
    await db.query('BEGIN');
    await edit();
    await record(db,order,null,{source:'onec',status:'shipped',changes:[{label:'Расходный ордер',to:'Секрет'}]});
    await db.query('COMMIT');
    // Второе соединение к той же временной БД.
    const {Client}=require('pg');
    const other=new Client({host:db.host,port:db.port,user:db.user,database:db.database,password:db.password});
    await other.connect();
    try { await Promise.all([flush(),drain(other,current)]); }
    finally { await other.end(); }
    assert.deepEqual(chats(),both);
    for (const m of out) {
      assert.match(m.text,/Изменён заказ № 1 · 1С № 00УТ-019777\n1С · 116,25 ₽/);
      assert.match(m.text,/Новый → Отгружен/);
      assert.match(m.text,/Адрес доставки · Товары или цены · Серии · Контакты/);
      assert.doesNotMatch(JSON.stringify(m),/Секрет|Номер телефона|ФИО|79000|SKU/);
      assert.equal(m.options.reply_markup.inline_keyboard[0][0].url,'https://shop.example/admin/desk/1');
    }
    out.length=0;
  });

  await t.test('Подтверждение правки сайта сохраняет роль автора, принятие данных из 1С сохраняет источник',async()=>{
    const manager=await one("SELECT id FROM users WHERE tg_chat_id=203");
    const confirmed='Изменения заказа подтверждены в 1С';
    for (const [actor,note,origin] of [[manager.id,confirmed,'Менеджер'],[admin.id,confirmed,'Администратор'],
      [manager.id,'Приняты данные из заказа 1С № 00УТ-019777','1С']]) {
      await record(db,order,actor,{source:'onec',note,changes});
      await flush();
      assert.deepEqual(chats(),both);
      for (const m of out) {
        assert.equal(m.text.split('\n')[1],origin+' · 116,25 ₽');
        assert.doesNotMatch(m.text,/Тест|Секрет|Номер телефона/);
      }
      out.length=0;
    }
  });

  await t.test('Сводка с 21:00 МСК один раз на пользователя независимо от расписания питомника',async()=>{
    await schedule(db,new Date(+current-1));
    await flush();
    assert.deepEqual(out,[]);
    await schedule(db,current);
    await flush();
    await schedule(db,current);
    await flush();
    assert.deepEqual(chats(),both);
    assert.ok(out.every(m=>m.text.startsWith('Заказы за 24.12.2026, 21:00 МСК')));
    assert.equal(out[0].options.reply_markup.inline_keyboard[0][0].url,'https://shop.example/admin/desk');
    out.length=0;
  });

  await t.test('Ошибка Telegram у одного адресата. Повтор не затрагивает успешные отправки',async()=>{
    await record(db,order,admin.id,{action:'request_cancel',note:'Секрет'});
    failed=true;
    assert.equal((await flush()).failed,1);
    failed=false;
    await flush();
    assert.deepEqual(chats(),['202']);
    await db.query("UPDATE tg_admin_orders SET due=now() WHERE due IS NOT NULL");
    await flush();
    assert.deepEqual(chats(),both);
    assert.ok(out.every(m=>m.text.includes('Запрос на отмену') && !m.text.includes('Секрет')));
    out.length=0;
  });

  await t.test('Проверка банка по старой версии не объявляет изменённый заказ оплаченным',async()=>{
    const {payment}=require('../src/adminOrderAlerts');
    await db.query(`UPDATE orders SET details=details||'{"payment":"online","method":"courier"}'::jsonb WHERE id=$1`,[order.id]);
    await db.query(`INSERT INTO order_payment_checks(order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
      VALUES ($1,$2,'test',0,11625,'paid')`,[order.id,require('node:crypto').randomUUID()]);
    await payment(db,order.id);
    await flush();
    assert.deepEqual(chats(),both);
    assert.ok(out.every(m=>m.text.endsWith('Оплачен')));
    out.length=0;
    await db.query('UPDATE orders SET edit_revision=1 WHERE id=$1',[order.id]);
    await payment(db,order.id);
    await flush();
    assert.deepEqual(chats(),both);
    assert.ok(out.every(m=>m.text.endsWith('Проверить оплату')));
    out.length=0;
  });

  await t.test('До отправки один админ отключил чат, второй потерял права. Новый админ не получает старые правки',async()=>{
    await edit();
    await db.query('UPDATE users SET tg_chat_id=NULL WHERE tg_chat_id=201');
    await db.query('UPDATE users SET is_admin=false WHERE tg_chat_id=202');
    await db.query('UPDATE users SET is_admin=true WHERE tg_chat_id=204');
    await db.query("UPDATE users SET tg_chat_id=201 WHERE referral_code='test204'");
    assert.equal((await flush()).skipped,2);
    assert.deepEqual(out,[]);
    await edit();
    await flush();
    assert.deepEqual(chats(),['201']);
  });

  await t.test('Запуск обрабатывает очередь и очищает старые задания без вывода идентификаторов чатов',async s=>{
    out.length=0;
    await db.query("UPDATE tg_admin_orders SET created=now()-interval '3 days'");
    await edit();
    const logs=[];
    s.mock.method(console,'log',(...args)=>logs.push(args.join(' ')));
    s.mock.method(telegram,'mskNow',()=>({hour:12}));
    s.mock.method(global,'setInterval',()=>({unref(){}}));
    await require('../src/adminOrderWorker').start(db);
    assert.ok(logs.some(m=>m.includes('"linked":1')));
    assert.doesNotMatch(logs.join(' '),/201|Секрет/);
    assert.deepEqual(chats(),['201']);
    assert.equal((await one('SELECT count(*)::int AS n FROM tg_admin_orders')).n,1);
  });
});
