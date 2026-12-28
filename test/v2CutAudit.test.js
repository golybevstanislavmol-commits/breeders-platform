'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const path='/admin/cut';
test('CUT-02 · равные итоги не скрывают замену ключа, двойную запись и исправление суммы',async()=>{
  const {migrate}=require('../src/services/v2/cut');
  const loaded=[['a','500'],['b','100'],['c','100']];
  const diff=await migrate({}, {loaded,replayed:[['c','120'],['d','500'],['b','100']]});
  assert.deepEqual(diff,{matches:false,missing:1,extra:1,changed:1,duplicates:0});
  assert.equal((await migrate({},{loaded,replayed:[...loaded].reverse()})).matches,true);
  assert.equal((await migrate({},{loaded,replayed:[...loaded,loaded[0]]})).duplicates,1);
  assert.equal((await migrate({},{loaded:3,replayed:3})).matches,false);
});
test('CUT-02 CRM-03 · до назначения руководителем старый заказ не закрепляется по кнопке или через новый заказ',async t=>{
  const {db,one,browser,manager,lead}=await purchase(t);
  const buyer=await browser('breeder');
  const prior=await browser('breeder');
  await one("INSERT INTO orders(user_id,items,address,total,status) VALUES($1,'[]','Тест',10,'delivered')",prior.uid);
  assert.equal((await one('SELECT archive FROM crm_clients WHERE uid=$1',prior.uid)).archive,true);
  const {id}=await one(`INSERT INTO orders(user_id,items,address,total) VALUES($1,'[]','Тест',10) RETURNING id`,buyer.uid);
  await db.query(require('node:fs').readFileSync(require.resolve('../src/db/v2-crm.sql'),'utf8'));
  const url='/manager/crm/orders/'+id;
  await manager.visit(url,{action:'claim'},403);
  await one(`INSERT INTO orders(user_id,items,address,total,details,created_by)
    VALUES($1,'[]','Тест',10,'{"version":2}',$2)`,buyer.uid,manager.uid);
  assert.equal((await one('SELECT manager FROM crm_clients WHERE uid=$1',buyer.uid)).manager,null);
  await lead.visit(url,{action:'claim',target:manager.uid},302);
  assert.equal((await one('SELECT manager FROM crm_clients WHERE uid=$1',buyer.uid)).manager,manager.uid);
  assert.doesNotMatch((await manager.visit(url)).html,/К согласованию заказа/);
  assert.equal(await one('SELECT FROM ut_queue'),undefined);
});
test('CUT-02 CUT-04 · снимок на паузе, повтор, сверка изменений без данных покупателя',async t=>{
  const {db,one,admin,manager,lead,browser,base}=await purchase(t);
  const buyer=await browser('owner');
  const {id}=await one(`INSERT INTO orders(user_id,items,address,total,points_used,status)
    VALUES($1,'[]','Секретный адрес',10.15,0,'new') RETURNING id`,buyer.uid);
  await one(`INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,created_at,expires_at,actor)
    VALUES('secret_payment_code',$1,'private_bank',0,1015,now(),now()+interval '1 day',$2)`,id,manager.uid);
  await one(`INSERT INTO points(user_id,amount,reason,ref_type,ref_id) VALUES($1,-50,'redeem','order',$2)`,buyer.uid,id);
  await one(`INSERT INTO msg_outbox(order_id,channel,kind,event_key,body) VALUES($1,'email','test','sample','Секрет письма')`,id);
  const get=()=>admin.visit(path);
  const post=(hidden,status)=>admin.visit(path,{...hidden,action:'capture'},status);
  assert.equal((await fetch(base+path,{redirect:'manual'})).status,403);
  for(const actor of [buyer,manager,lead]){
    await actor.visit(path,null,403);
    await actor.visit(path,{action:'capture'},403);
  }
  const first=await get();
  assert.match(first.html,/Приостановите/);
  assert.doesNotMatch(first.html,/Секрет|secret_payment_code|private_bank/);
  await post(first.hidden,409);
  await db.query('UPDATE v2_controls SET enabled=false,revision=revision+1');
  const open=await get();
  assert.match(open.html,/Зафиксировать/);
  assert.match(open.html,/Без ответственного[^<]*<[^>]*>1</);
  assert.match(open.html,/Отрицательный баланс[^<]*<[^>]*>1</);
  await db.query("UPDATE v2_controls SET revision=revision+2 WHERE name='notifications'");
  await post(open.hidden,409);
  const current=await get();
  const results=await Promise.all([post(current.hidden,[303,409]),post(current.hidden,[303,409])]);
  assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
  assert.equal((await one('SELECT count(*)::int n FROM cut_checkpoints')).n,1);
  const stored=await one('SELECT * FROM cut_checkpoints');
  assert.doesNotMatch(JSON.stringify(stored),/Секрет|secret_payment_code|private_bank|7900003070/);
  const check=async n=>admin.visit(path,{action:'compare',checkpoint:String(n)},200);
  assert.match((await check(stored.id)).html,/Расхождений нет/);
  await db.query(`UPDATE orders SET total=10.16;
    UPDATE order_payment_links SET bank_number='private_bank2';
    DELETE FROM msg_outbox;
    INSERT INTO points(user_id,amount,reason,ref_type,ref_id)
      SELECT user_id,-1,'correction','order',id FROM orders`);
  const diff=await check(stored.id);
  assert.match(diff.html,/Найдены расхождения/);
  assert.match(diff.html,/Изменено · 2/);
  assert.match(diff.html,/Отсутствует · 1/);
  assert.match(diff.html,/Добавлено · 1/);
  assert.doesNotMatch(diff.html,/Секрет|secret_payment_code|private_bank/);
  assert.equal((await one('SELECT bool_or(enabled) active FROM v2_controls')).active,false);
  await post((await get()).hidden,409);
  await db.query('UPDATE v2_controls SET enabled=true,revision=revision+1');
  await admin.visit(path,{action:'compare',checkpoint:'1'},409);
  await db.query('UPDATE v2_controls SET enabled=false,revision=revision+1');
  await post((await get()).hidden,303);
  assert.match((await check((await one('SELECT max(id) id FROM cut_checkpoints')).id)).html,/Расхождений нет/);
  assert.match((await check(stored.id)).html,/Найдены расхождения/);
  await admin.visit(path,{action:'compare',checkpoint:'9999'},404);
  await one('UPDATE verified_phones SET main=false WHERE uid=$1',buyer.uid);
  await one("UPDATE users SET role='lead_manager' WHERE id=$1",manager.uid);
  await one('UPDATE iam_active SET epoch=epoch+1 WHERE user_id=$1',buyer.uid);
  const access=await check((await one('SELECT max(id) id FROM cut_checkpoints')).id);
  assert.match(access.html,/Изменено · 3/);
  assert.doesNotMatch(access.html,/7900003070/);
});
