'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');

test('OPS-06 MSG-02 MSG-04 AC-52-01 AC-47-04 AC-11-07 · отзыв после повторной смены получателя',async t=>{
 const {b,m,create,db,one}=await fixture(t);
 const tick=async(options)=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db,options);await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const setup=async()=>{
   const id=await create('pickup',{payment:'qr_cash'});
   await one('UPDATE ut_state SET ready=true WHERE order_id=$1',id);
   await event(db,id,'ready',1);
   await tick();
   assert.equal((await one("SELECT destination FROM msg_outbox WHERE order_id=$1 AND kind='ready' AND status='sent'",id)).destination,b.phone);
   const change=async(revision,phone)=>{
     await m.visit('/manager/v2-orders/'+id+'/ops',{action:'receiver',agreed:1,revision,recipient:'other',
       name:'Друг',phone,reason:'Согласовано с покупателем'});
     await one('UPDATE ut_state SET revision=$2 WHERE order_id=$1',id,revision+1);
   };
   await change(1,'+79000066777');
   return {id,change};
 };
 const sent=async id=>(await db.query("SELECT destination FROM msg_outbox WHERE order_id=$1 AND kind='withdraw_recipient' AND status='sent'",[id])).rows.map(r=>r.destination);
 const actual=await setup();
 await actual.change(2,b.phone);
 await event(db,actual.id,'ready',3);
 await tick();await tick();
 assert.deepEqual(await sent(actual.id),[]);
 assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE order_id=$1 AND kind='ready' AND destination=$2 AND status='sent'",actual.id,b.phone)).n,2);
 const former=await setup();
 await former.change(2,'+79000066888');
 await tick();await tick();
 assert.deepEqual(await sent(former.id),[b.phone]);

 await t.test('AC-47-02 AC-52-01 · повтор отзыва после сбоя канала нужен только выбывшему получателю',async()=>{
   for(const phone of ['+79000066888',b.phone]){
     const {id,change}=await setup(),at=new Date();
     await tick({at,send:async r=>r.kind==='withdraw_recipient'?'temporary':'sent'});
     assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND kind='withdraw_recipient'",id)).status,'queued');
     await change(2,phone);
     await tick({at:new Date(+at+300000)});
     await tick({at:new Date(+at+600000)});
     assert.deepEqual(await sent(id),phone===b.phone?[]:[b.phone]);
   }
 });
});

test('MSG-02 MSG-04 AC-43-03 AC-47-04 · после спора по номеру получателя не раскрываем адрес выдачи по СМС',async t=>{
 const {a,b,create,db,one}=await fixture(t);
 await a.visit('/app/orders/notifications',{action:'sandbox'});
 const ready=async()=>{
   const id=await create('pickup',{payment:'qr_cash'});
   await one('UPDATE ut_state SET ready=true WHERE order_id=$1',id);
   await event(db,id,'ready',1);
   return id;
 };
 const tick=async(at,send)=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db,{at,send});await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const delayed=await ready(),at=new Date();
 await tick(at,async r=>r.channel==='sms'?'temporary':'sent');
 await one("INSERT INTO iam_identity_cases(reason,phone,user_id) VALUES('dispute',$1,$2)",b.phone,b.id);
 const fresh=await ready(),sent=[];
 await tick(new Date(+at+300000),async r=>{sent.push([r.order_id,r.channel]);return 'sent';});
 assert.deepEqual(sent,[[fresh,'telegram']]);
 for(const id of [delayed,fresh]){
   assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND channel='sms'",id)).status,'cancelled');
 }
 await one("UPDATE iam_identity_cases SET decision='retain' WHERE phone=$1 AND reason='dispute'",b.phone);
 const resumed=await ready();
 await tick(new Date(+at+600000));
 assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND channel='sms'",resumed)).status,'sent');
});
