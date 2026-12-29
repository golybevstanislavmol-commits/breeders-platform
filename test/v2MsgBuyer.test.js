'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const pay=require('../src/services/v2/pay');

test('MSG-01 MSG-02 MSG-05 AC-11-03 AC-47-02 AC-47-04 · платёжное СМС только на проверенный номер покупателя',async t=>{
 const {a,b,m,create,db,one}=await fixture(t);
 const setup=async()=>{
   const id=await create();
   await pay.sync(db,id);
   const page='/manager/v2-orders/'+id;
   return {id,page,request:status=>m.visit(page+'/sms',{recipient:'buyer',phone:b.phone},status)};
 };
 const tick=async(at,send)=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db,{at,send});await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const first=await setup(),later=await setup();
 await first.request();
 const at=new Date(Date.now()+1000),calls=[];
 const record=async r=>{
   if(r.kind==='manual')calls.push(r.destination);
   return r.kind==='manual'&&calls.length===1?'temporary':'sent';
 };
 await tick(at,record);
 assert.deepEqual(calls,[a.phone]);
 const current='+79000066111';
 await one('DELETE FROM verified_phones WHERE uid=$1',a.id);
 await one('UPDATE users SET phone=$1 WHERE id=$2',current,a.id);
 await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true),($3,$4,false)',a.id,current,b.id,a.phone);
 await t.test('AC-43-02 · номер перешёл другому, отложенная попытка отменена без переадресации',async()=>{
   await tick(new Date(+at+310000),record);
   assert.deepEqual(calls,[a.phone]);
   assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND kind='manual'",first.id)).status,'cancelled');
 });
 await t.test('AC-11-03 · явная новая отправка после смены номера и два клика дают одно СМС на заказ',async()=>{
   for(const action of [first,later]){
     await action.request();
     await action.request();
   }
   const seen=[];
   await tick(new Date(+at+360000),async r=>{if(r.kind==='manual')seen.push(r.destination);return 'sent';});
   await tick(new Date(+at+600000),async r=>{if(r.kind==='manual')seen.push(r.destination);return 'sent';});
   assert.deepEqual(seen,[current,current]);
   assert.equal((await one("SELECT count(*)::int AS n FROM msg_outbox WHERE kind='manual' AND status='sent'")).n,2);
 });
 await t.test('AC-47-02 · потеря подтверждения не разрешает повторить отправку даже вручную',async()=>{
   const unknown=await setup();
   await unknown.request();
   const attempts=[];
   const lose=async r=>{if(r.kind==='manual')attempts.push(r.id);return 'unknown';};
   await tick(new Date(+at+620000),lose);
   await unknown.request();
   await tick(new Date(+at+650000),lose);
   assert.equal(attempts.length,1);
   assert.equal((await one("SELECT status FROM msg_outbox WHERE id=$1",attempts[0])).status,'review');
   assert.doesNotMatch(await m.visit(unknown.page),/Отправить в имитатор СМС/);
 });
 await t.test('AC-43-03 · спор по номеру запрещает новую отправку и отменяет подготовленную',async()=>{
   const queued=await setup(),blocked=await setup();
   await queued.request();
   await one("INSERT INTO iam_identity_cases(reason,phone,user_id) VALUES('dispute',$1,$2)",current,a.id);
   const sent=[];
   await tick(new Date(+at+900000),async r=>{if(r.kind==='manual')sent.push(r.id);return 'sent';});
   assert.deepEqual(sent,[]);
   await blocked.request(409);
   assert.doesNotMatch(await m.visit(blocked.page),/Отправить в имитатор СМС/);
   await one("UPDATE iam_identity_cases SET decision='release' WHERE phone=$1 AND reason='dispute'",current);
   await one('DELETE FROM verified_phones WHERE uid=$1',a.id);
   await blocked.request(409);
 });
});

async function concurrentNotice({db,one},id,visit){
 // Reproduce the interleaving after the worker locks the order and before
 // it checks the buyer foreign key on the queued confirmation.
 await db.query('BEGIN');
 let request;
 try{
   await one('SELECT FROM orders WHERE id=$1 FOR UPDATE',id);
   request=visit().catch(e=>e);
   let waiting=false;
   for(let i=0;i<150&&!waiting;i++){
     waiting=!!await one(`SELECT FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()
       AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`);
     if(!waiting)await new Promise(resolve=>setTimeout(resolve,10));
   }
   assert.ok(waiting,'Запрос ожидает заказ');
   await db.query("SET LOCAL lock_timeout='500ms'");
   await msg.processQueue(db);
   await db.query('COMMIT');
 }catch(e){
   await db.query('ROLLBACK');
   await request;
   throw e;
 }
 const result=await request;
 if(result instanceof Error)throw result;
}

test('MSG-02 MSG-04 AC-11-03 AC-47-02 · очередь подтверждения и СМС сотрудника не блокируют друг друга',async t=>{
 const {a,m,create,db,one}=await fixture(t);
 await a.visit('/app/orders/notifications',{action:'sandbox'});
 const id=await create();
 await pay.sync(db,id);
 await require('../src/services/v2/ut').event(db,id,'accepted','test');
 await concurrentNotice({db,one},id,()=>m.visit('/manager/v2-orders/'+id+'/sms',{recipient:'buyer'}));
 const {rows}=await db.query(`SELECT kind,status FROM msg_outbox WHERE order_id=$1
   AND kind IN ('accepted','manual') ORDER BY kind`,[id]);
 assert.deepEqual(rows,[{kind:'accepted',status:'sent'},{kind:'manual',status:'queued'}]);
});

test('MSG-02 REP-03 AC-11-07 AC-07-36 · восстановление корзины во время отправки отмены',async t=>{
 const {a,create,db,one}=await fixture(t);
 await a.visit('/app/orders/notifications',{action:'sandbox'});
 const id=await create();
 const p=await one(`SELECT p.id,p.sku,p.pack FROM products p JOIN iam_owner_prices o ON o.product_id=p.id ORDER BY p.id LIMIT 1`);
 await one(`UPDATE orders SET status='cancelled',items=$2 WHERE id=$1`,id,JSON.stringify([{...p,qty:1}]));
 const path='/app/repeat?id='+id;
 const page=await a.visit(path);
 const fields=Object.fromEntries([...page.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(m=>[m[1],m[2]]));
 await concurrentNotice({db,one},id,()=>a.visit(path,{...fields,action:'merge'}));
 assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',a.id,p.id)).qty,1);
 assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND kind='cancelled'",id)).status,'sent');
});
