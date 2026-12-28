'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Client}=require('pg');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const pay=require('../src/services/v2/pay');

test('PAY-06 · сверка и задачи по поступлениям в CRM',async t=>{
 const {db,base,close,password}=await startLocal({iam:true,onBlocked(){assert.fail('Внешняя сеть');}});
 t.after(close);
 const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 const hash=await bcrypt.hash(password,4);
 async function account(n,role){
   const phone='+7900111345'+n;
   const {id}=await one(`INSERT INTO users(name,phone,password_hash,referral_code,role)
     VALUES('Тест',$1,$2,$3,$4) RETURNING id`,phone,hash,'pay-case-'+n,role);
   await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',id,phone);
   let cookie='';
   async function visit(path,body){
     const r=await fetch(base+path,{headers:{origin:base,cookie},redirect:'manual',
       ...(body&&{method:'POST',body:new URLSearchParams(body)})});
     if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
     return {status:r.status,html:await r.text()};
   }
   if(role==='manager')assert.equal((await visit('/login',{phone,password})).status,302);
   return {id,visit};
 }
 const buyer=await account(1,'breeder'),owner=await account(2,'manager'),other=await account(3,'manager');
 async function order(){
   return (await one(`INSERT INTO orders(user_id,created_by,status,items,address,total,edit_revision,details)
     VALUES($1,$2,'confirmed','[]','Тестовая улица',4550,1,$3) RETURNING id`,buyer.id,owner.id,
       {version:2,payment:'online',kind:'breeder',buyer_phone:'+79001113451'})).id;
 }
 async function deposit(id,n,amount=455000){
   return one(`WITH attempt AS (
     INSERT INTO pay_attempts(order_id,revision,merchant_number,status,amount,created_at,until_at)
       VALUES($1,1,$2,'closed',$3,now()-interval '8 days',now()-interval '1 day') RETURNING *)
     INSERT INTO pay_sandbox(attempt_id,merchant_number,amount,status)
       SELECT id,merchant_number,amount,'paid' FROM attempt RETURNING attempt_id,bank_id`,id,id+'/'+n,amount);
 }
 async function check(id){
   const client=new Client(db.connectionParameters);
   await client.connect();
   try{
     await client.query('BEGIN');
     const state=await pay.sync(client,id);
     await client.query('COMMIT');
     return state;
   }finally{await client.end();}
 }
 const tasks=async id=>(await db.query('SELECT * FROM crm_tasks WHERE order_id=$1 ORDER BY id',[id])).rows;
 const cancel=id=>one("UPDATE orders SET status='cancelled' WHERE id=$1",id);
 const crm='/manager/crm';
 const version=page=>page.html.match(/name="version" value="([^"]+)"/)?.[1];

 await t.test('AC-51-04 · две оплаты по 4 550 ₽, одна из них в УТ. Повтор после закрытия',async()=>{
   const id=await order();
   const first=await deposit(id,1);
   await one('INSERT INTO ut_state(order_id,revision,posted,movements) VALUES($1,1,true,$2)',id,
     JSON.stringify([{bankId:first.bank_id.toUpperCase(),paid:455000,method:'card',ref:'M1'}]));
   assert.equal((await check(id)).paid,455000);
   assert.equal((await tasks(id)).length,0);
   await deposit(id,2);
   const pair=await Promise.all([check(id),check(id)]);
   for(const r of pair)assert.deepEqual([r.state,r.paid,r.over,r.canPay],['overpaid',910000,455000,false]);
   const rows=await tasks(id);
   assert.equal(rows.length,1);
   const path=crm+'/tasks/'+rows[0].id;
   const today=(await owner.visit(crm)).html;
   assert.ok(today.includes(path));
   assert.doesNotMatch(today,/79001113451|Тестовая улица/);
   assert.match(rows[0].title,/переплат/i);
   assert.match(rows[0].title,/4\s?550 ₽/);
   assert.match(rows[0].title,/возврат/i);
   assert.ok(rows[0].title.includes('№ '+id));
   assert.equal((await other.visit(path)).status,403);
   const card=await owner.visit(path);
   assert.equal(card.status,200);
   assert.ok(card.html.includes('/manager/v2-orders/'+id+'"'));
   assert.equal((await owner.visit(path,{action:'done',result:'Взяли на сверку',version:version(card)})).status,302);
   const after=await check(id);
   assert.deepEqual([after.bankPaid,after.review,after.returned,after.state],[true,false,0,'overpaid']);
   const [done,...extra]=await tasks(id);
   assert.ok(done.done_at);
   assert.equal(done.done_by,owner.id);
   assert.equal(extra.length,0);
   await deposit(id,3,100);
   await check(id);
   const next=await tasks(id);
   assert.equal(next.length,2);
   assert.equal(next[1].done_at,null);
   assert.match(next[1].title,/4\s?551 ₽/);
 });

 await t.test('AC-51-05 · только новые подтверждения после отмены, одна задача с общей суммой',async()=>{
   const id=await order();
   await deposit(id,1);
   await check(id);
   await cancel(id);
   await check(id);
   assert.equal((await tasks(id)).length,0);
   const late=await deposit(id,2,15325);
   await one('UPDATE pay_sandbox SET amount=100 WHERE attempt_id=$1',late.attempt_id);
   const disputed=await check(id);
   assert.equal(disputed.paid,455000);
   assert.equal((await tasks(id)).length,0);
   await one('UPDATE pay_sandbox SET amount=15325 WHERE attempt_id=$1',late.attempt_id);
   for(const r of await Promise.all([check(id),check(id)]))
     assert.deepEqual([r.state,r.canPay,r.paid],['cancelled',false,470325]);
   const rows=await tasks(id);
   assert.equal(rows.length,1);
   assert.match(rows[0].title,/отмен/i);
   assert.match(rows[0].title,/153,25 ₽/);
   assert.match(rows[0].title,/возврат/i);
   const path=crm+'/tasks/'+rows[0].id;
   const card=await owner.visit(path);
   assert.equal(card.status,200);
   assert.ok(card.html.includes('/manager/v2-orders/'+id+'"'));
   await deposit(id,3,100);
   await check(id);
   await check(id);
   const updated=await tasks(id);
   assert.equal(updated.length,1);
   assert.equal(updated[0].id,rows[0].id);
   assert.match(updated[0].title,/154,25 ₽/);
   assert.equal((await owner.visit(path,{action:'done',result:'Проверено',version:version(card)})).status,409);
   assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE order_id=$1 AND kind='late_payment'",id)).n,2);
   assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,'cancelled');
   assert.equal((await db.query("SELECT FROM v2_events WHERE order_id=$1 AND kind IN ('refund','payment_ready','shipped')",[id])).rowCount,0);
   assert.equal((await db.query('SELECT FROM crm_open_orders WHERE order_id=$1',[id])).rowCount,0);
   assert.equal(disputed.review,true);
 });

 await t.test('AC-51-05 · неизвестный ответ и первая поздняя оплата, повтор после закрытия',async()=>{
   const id=await order();
   await cancel(id);
   const {attempt_id}=await deposit(id,1);
   await one("UPDATE pay_sandbox SET status='unknown' WHERE attempt_id=$1",attempt_id);
   assert.equal((await check(id)).paid,0);
   assert.equal((await tasks(id)).length,0);
   await one("UPDATE pay_sandbox SET status='paid' WHERE attempt_id=$1",attempt_id);
   await check(id);
   const rows=await tasks(id);
   assert.equal(rows.length,1);
   const path=crm+'/tasks/'+rows[0].id;
   const card=await owner.visit(path);
   assert.equal((await owner.visit(path,{action:'done',result:'Передано в банк',version:version(card)})).status,302);
   const r=await check(id);
   assert.deepEqual([r.paid,r.returned,r.canPay,r.state],[455000,0,false,'cancelled']);
   assert.equal((await tasks(id)).length,1);
   assert.equal((await owner.visit(path)).status,404);
 });

 await t.test('AC-51-05 · после обновления проверяем время первого подтверждения по каждому платежу',async()=>{
   const id=await order();
   const first=await deposit(id,1);
   await check(id);
   await cancel(id);
   // Previous builds wrote late_payment on every cancelled order, even for an earlier bank_paid.
   await one(`INSERT INTO v2_events(order_id,kind,event_key,info)
     VALUES($1,'late_payment',$2,$3)`,id,id+':late_payment:'+first.bank_id,{paid:455000});
   await check(id);
   assert.equal((await tasks(id)).length,0);
   const late=await deposit(id,2,2300);
   await one("UPDATE pay_attempts SET status='paid' WHERE id=$1",late.attempt_id);
   for(const kind of ['bank_paid','late_payment'])
     await one('INSERT INTO v2_events(order_id,kind,event_key,info) VALUES($1,$2,$3,$4)',
       id,kind,[id,kind,late.bank_id].join(':'),{paid:2300});
   await Promise.all([check(id),check(id)]);
   const rows=await tasks(id);
   assert.equal(rows.length,1);
   assert.match(rows[0].title,/\b23 ₽/);
   assert.doesNotMatch(rows[0].title,/550 ₽/);
 });

 await t.test('AC-51-04 AC-51-05 · в открытой задаче сохраняются переплата и отдельная сумма после отмены',async()=>{
   const id=await order();
   await deposit(id,1);
   await deposit(id,2,2200);
   await check(id);
   await deposit(id,3,3300);
   await check(id);
   const [overpaid]=await tasks(id);
   await cancel(id);
   await deposit(id,4,1700);
   await check(id);
   await check(id);
   const rows=await tasks(id);
   assert.equal(rows.length,1);
   assert.equal(rows[0].id,overpaid.id);
   assert.match(rows[0].title,/переплат[^.]*55 ₽/i);
   assert.match(rows[0].title,/отмен[^.]*17 ₽/i);
 });

 await t.test('AC-51-04 · текущая переплата меняется, исчезает или требует сверки. Старая сумма вернулась',async()=>{
   const id=await order();
   await deposit(id,1);
   await deposit(id,2,21000);
   const current=async()=>{
     await check(id);
     const rows=await tasks(id);
     assert.equal(rows.length,1);
     assert.equal(rows[0].done_at,null);
     return rows[0];
   };
   const original=await current();
   const total=amount=>one('UPDATE orders SET total=$2 WHERE id=$1',id,amount);
   await total(4650);
   const reduced=await current();
   assert.match(reduced.title,/110 ₽/);
   await total(4550);
   const restored=await current();
   assert.equal(restored.title,original.title);
   assert.ok(restored.revision>reduced.revision);
   assert.equal((await current()).revision,restored.revision);
   await total(4760);
   const resolved=await current();
   assert.doesNotMatch(resolved.title,/возврат|210 ₽/i);
   assert.match(resolved.title,/свер|провер/i);
   assert.ok(resolved.revision>restored.revision);
   assert.equal((await current()).revision,resolved.revision);
   await total(4550);
   assert.equal((await current()).title,original.title);
   await one("UPDATE pay_sandbox SET status='unknown' WHERE merchant_number=$1",id+'/2');
   const disputed=await current();
   assert.doesNotMatch(disputed.title,/возврат|210 ₽/i);
   assert.equal((await current()).revision,disputed.revision);
   await one("UPDATE pay_sandbox SET status='paid' WHERE merchant_number=$1",id+'/2');
   assert.equal((await current()).title,original.title);
   const path=crm+'/tasks/'+original.id;
   const card=await owner.visit(path);
   assert.equal((await owner.visit(path,{action:'done',result:'Проверено',version:version(card)})).status,302);
   await total(4760);
   await check(id);
   await total(4550);
   await check(id);
   const [done,...extra]=await tasks(id);
   assert.ok(done.done_at);
   assert.equal(extra.length,0);
 });

 await t.test('AC-51-04 · поступление в УТ снято с проведения, прежнее поручение на возврат устарело',async()=>{
   const id=await order();
   await deposit(id,1);
   await one('INSERT INTO ut_state(order_id,revision,posted,movements) VALUES($1,1,true,$2)',id,
     JSON.stringify([{paid:36000,method:'cash',ref:'M2'}]));
   await check(id);
   const [before]=await tasks(id);
   assert.match(before.title,/360 ₽/);
   await one("UPDATE ut_state SET movements='[]' WHERE order_id=$1",id);
   await check(id);
   const [after,...extra]=await tasks(id);
   assert.equal(extra.length,0);
   assert.equal(after.id,before.id);
   assert.equal(after.done_at,null);
   assert.doesNotMatch(after.title,/возврат|360 ₽/i);
   assert.ok(after.revision>before.revision);
 });
});
