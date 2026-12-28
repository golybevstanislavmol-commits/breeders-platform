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
