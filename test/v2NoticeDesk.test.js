'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');
const path='/manager/v2-notifications';
const inbox='/app/orders/notifications';
test('MSG-02 AC-47-02 AC-11-07 · квитанция без повтора, симуляция только выбранного заказа',async t=>{
 const {a,m,n,l,db,one,create}=await fixture(t);
 await n.signInAsAdmin();
 await a.visit(inbox,{action:'sandbox'});
 await one(`UPDATE msg_contacts SET email='demo@example.invalid',email_verified_at=now() WHERE user_id=$1`,a.id);
 const order=await create(),other=await create();
 const scenario={action:'trial',order,channel:'email',result:'lost'};
 const page=path+'?order='+order;
 await a.visit(path,null,403);
 await m.visit(path,null,403);
 await m.visit(path,scenario,403);
 await l.visit(path,scenario,403);
 await n.visit(path,{...scenario,channel:'sms'},422);
 await n.visit(path,{...scenario,result:'sent'},422);
 await n.visit(path,scenario);
 await n.visit(path,scenario,409);
 await event(db,other,'accepted','first');
 await event(db,order,'accepted','first');
 const now=new Date();
 const tick=async at=>{
  await db.query('BEGIN');
  try{await msg.processQueue(db,{at,send:require('../src/services/v2/noticeDesk').simulate(db,at)});await db.query('COMMIT');}
  catch(e){await db.query('ROLLBACK');throw e;}
 };
 const out=(id,channel='email',kind='accepted')=>one(`SELECT * FROM msg_outbox WHERE order_id=$1 AND channel=$2 AND kind=$3`,id,channel,kind);
 await tick(now);
 const mail=await out(order);
 assert.equal(mail.status,'review');
 assert.equal((await out(order,'telegram')).status,'sent');
 assert.equal((await out(other)).status,'sent');
 const journal=await l.visit(page);
 assert.match(journal,/Проверить квитанцию/);
 assert.doesNotMatch(journal,/demo@example|Участник|Банка|79000066|token=|Внутреннее сообщение/);
 const check={action:'receipt',order,envelope:mail.id};
 await m.visit(path,check,403);
 await l.visit(path,{...check,order:other},409);
 await l.visit(path,check);
 await l.visit(path,check,409);
 await tick(now);
 assert.equal((await out(order)).status,'sent');
 assert.equal((await out(order)).attempts,1);
 await n.visit(path,{...scenario,result:'unknown'});
 await event(db,order,'changed','update');
 await tick(new Date());
 const uncertain=await out(order,'email','changed');
 assert.equal(uncertain.status,'review');
 await l.visit(path,{...check,envelope:uncertain.id},409);
 await tick(new Date(+now+3600000));
 assert.equal((await out(order,'email','changed')).attempts,1);
 assert.equal((await out(order,'email','changed')).status,'review');
});

test('MSG-02 AC-47-02 · временный сбой и отзыв проверки до отправки',async t=>{
 const {a,n,db,create,one}=await fixture(t);
 await n.signInAsAdmin();
 await a.visit(inbox,{action:'sandbox'});
 const order=await create();
 const trial={action:'trial',order,channel:'telegram',result:'temporary'};
 await n.visit(path,trial);
 const first=await one('SELECT id FROM msg_trials WHERE order_id=$1',order);
 await n.visit(path,{action:'removeTrial',order,trial:first.id});
 await n.visit(path,trial);
 await n.visit(path,{action:'removeTrial',order,trial:first.id},409);
 await event(db,order,'accepted','first');
 const at=new Date(),desk=require('../src/services/v2/noticeDesk');
 const tick=async at=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db,{at,send:desk.simulate(db,at)});await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const current=()=>one("SELECT * FROM msg_outbox WHERE order_id=$1 AND channel='telegram' AND kind='accepted'",order);
 await tick(at);
 assert.equal((await current()).status,'queued');
 await tick(new Date(+at+299999));
 assert.equal((await current()).attempts,1);
 await tick(new Date(+at+300000));
 assert.equal((await current()).status,'sent');
 assert.equal((await current()).attempts,2);
});
