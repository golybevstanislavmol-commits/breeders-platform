'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');

test('MSG-02 AC-47-02 · задержка 1С и будущие напоминания не блокируют текущие уведомления',async t=>{
 const {db,one,create,a}=await fixture(t);
 await a.visit('/app/orders/notifications',{action:'sandbox'});
 const blocked=await create('delivery',{payment:'cash'}),ready=await create();
 await one('UPDATE ut_state SET posted=false WHERE order_id=$1',blocked);
 await one(`INSERT INTO v2_events(order_id,kind,event_key)
   SELECT $1,'accepted','waiting-'||n FROM generate_series(1,300) n`,blocked);
 await event(db,ready,'accepted','posted');
 await one(`INSERT INTO msg_outbox(order_id,user_id,channel,destination,body,event_key,kind,due_at)
  SELECT $1,$2,'telegram','test-'||$2::int,'Позже','later-'||n,'payment_reminder',now()+interval '1 day'
  FROM generate_series(1,300) n`,blocked,a.id);
 // Use the same millisecond precision as processQueue's clock. PostgreSQL
 // now() can be a fraction of a millisecond ahead of the next JS tick.
 const due=new Date();
 await msg.enqueue(db,{uid:a.id,order:ready,kind:'refund',key:'refund-now',channel:'telegram',at:due,
    destination:'test-'+a.id,body:'Оформлен возврат'});
 // A temporary bank outage deferred an envelope that is due now. The 300
 // future reminders must not take its slot after verification succeeds.
 await require('../src/services/v2/pay').sync(db,ready);
 const attempt=await one('SELECT id FROM pay_attempts WHERE order_id=$1',ready);
 await msg.enqueue(db,{uid:a.id,order:ready,kind:'payment_ready',key:ready+':payment_ready:'+attempt.id,at:due,
   channel:'telegram',destination:'test-'+a.id,body:'Заказ можно оплатить',
   attrs:{revision:1,attempt:attempt.id,deferredAt:new Date().toISOString()}});
 const tick=async()=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db);await db.query('COMMIT');}
   catch(error){await db.query('ROLLBACK');throw error;}
 };
 const sent=async (id,kind)=>(await one("SELECT count(*)::int AS n FROM msg_outbox WHERE order_id=$1 AND kind=$2 AND status='sent'",id,kind)).n;
 await tick();
 assert.equal(await sent(ready,'refund'),1);
 assert.equal(await sent(ready,'payment_ready'),1);
 await tick();
 assert.equal(await sent(ready,'accepted'),1);
 assert.equal(await sent(blocked,'accepted'),0);
 await one('UPDATE ut_state SET posted=true WHERE order_id=$1',blocked);
 await tick();
 await tick();
 assert.equal(await sent(blocked,'accepted'),1);
 assert.equal(await sent(ready,'accepted'),1);
});

test('MSG-05 AC-11-07 · временная ошибка сверки не гасит действующие напоминания и ожидающее письмо',async t=>{
 const {db,one,create,a}=await fixture(t);
 await a.visit('/app/orders/notifications',{action:'sandbox'});
 await one("UPDATE msg_contacts SET email='test@example.invalid',email_verified_at=now() WHERE user_id=$1",a.id);
 const pay=require('../src/services/v2/pay');
 const id=await create(),stopped=await create(),paid=await create(),start=new Date();
 for(const order of [id,stopped,paid]){
   await pay.sync(db,order,{at:start});
   await event(db,order,'accepted','first');
 }
 async function tick(offset,send){
   await db.query('BEGIN');
   try{await msg.processQueue(db,{at:new Date(+start+60000*offset),send});await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 }
 const count=async (order,kind,status)=>(await one('SELECT count(*)::int n FROM msg_outbox WHERE order_id=$1 AND kind=$2 AND status=$3',order,kind,status)).n;
 await tick(0,async r=>r.kind==='accepted'&&r.channel==='email'?'temporary':'sent');
 assert.equal(await count(id,'payment_reminder','queued'),4);
 await one("UPDATE ut_state SET issue='temporary' WHERE order_id=ANY($1::int[])",[id,stopped,paid]);
 await one("UPDATE orders SET status='cancelled' WHERE id=$1",stopped);
 await tick(5);
 assert.equal(await count(id,'accepted','sent'),1);
 assert.equal(await count(id,'payment_reminder','queued'),4);
 assert.equal(await count(id,'accepted','queued'),1);
 assert.equal(await count(stopped,'payment_reminder','queued'),0);
 await one("UPDATE pay_sandbox SET status='paid' WHERE attempt_id=(SELECT id FROM pay_attempts WHERE order_id=$1)",paid);
 await one("UPDATE ut_state SET issue=NULL WHERE order_id=ANY($1::int[])",[id,paid]);
 await tick(6);
 assert.equal(await count(id,'accepted','sent'),2);
 await tick(1440);
 await tick(1441);
 assert.equal(await count(id,'payment_reminder','sent'),2);
 assert.equal(await count(id,'payment_reminder','queued'),2);
 assert.equal(await count(paid,'payment_reminder','sent'),0);
 assert.equal(await count(paid,'payment_reminder','queued'),0);
 assert.equal(await count(stopped,'accepted','sent'),1);
});
