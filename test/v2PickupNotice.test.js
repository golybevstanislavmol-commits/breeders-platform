'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');

test('MSG-02 AC-11-07 AC-47-04 · только покупатель отзывает ранее доставленное приглашение на самовывоз',async t=>{
 const {a,b,m,create,one,db}=await fixture(t);
 const path=id=>'/app/orders/'+id;
 const act=id=>path(id)+'/notify-stop';
 const fields={revision:1,action:'notifyStop'};
 const tick=async()=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db);await db.query('COMMIT');}
   catch(e){await db.query('ROLLBACK');throw e;}
 };
 const cancelled=async id=>{
   await one("UPDATE ord_approval a SET snapshot=jsonb_build_object('items',o.items,'total',o.total) FROM orders o WHERE o.id=a.order_id AND o.id=$1",id);
   await one("UPDATE orders SET status='cancelled' WHERE id=$1",id);
 };
 const pickup=async()=>{
   const id=await create('pickup');
   await one('UPDATE ut_state SET ready=true WHERE order_id=$1',id);
   await event(db,id,'ready',1);
   await tick();
   return id;
 };
 const id=await pickup();
 const messages=async()=> (await db.query("SELECT * FROM msg_outbox WHERE order_id=$1 AND recipient='other' ORDER BY id",[id])).rows;
 assert.equal((await messages())[0].status,'sent');
 await cancelled(id);
 await tick();
 assert.equal((await messages()).length,1);
 assert.match(await a.visit(path(id)),/Предупредить получателя/);
 await m.visit(act(id),fields,403);
 await b.visit(act(id),fields,403);
 await a.visit(act(id),{...fields,revision:2},409);
 await a.visit(act(id),fields);
 await a.visit(act(id),fields,409);
 await tick();
 await tick();
 const sent=await messages();
 assert.equal(sent.length,2);
 assert.equal(sent[1].destination,b.phone);
 assert.equal(sent[1].status,'sent');
 assert.equal(sent[1].kind,'withdraw_recipient');
 assert.match(sent[1].body,/Ехать не нужно/);
 assert.doesNotMatch(sent[1].body,/₽|оплат|Банка|https|балл|\+79/);
 assert.doesNotMatch(await a.visit(path(id)),/Предупредить получателя/);
 const active=await pickup();
 await a.visit(act(active),fields,409);
 const other=await create('pickup');
 await cancelled(other);
 await a.visit(act(other),fields,409);
 assert.doesNotMatch(await a.visit(path(other)),/Предупредить получателя/);
 const pending=await pickup();
 await cancelled(pending);
 const changed=await pickup();
 await a.visit(act(pending),fields);
 await one("UPDATE orders SET status='cancelled' WHERE id=$1",changed);
 await one("DELETE FROM verified_phones WHERE uid=$1",b.id);
 await tick();
 assert.equal((await one("SELECT status FROM msg_outbox WHERE order_id=$1 AND kind='withdraw_recipient'",pending)).status,'cancelled');
 await a.visit(act(changed),fields,409);
 assert.doesNotMatch(await a.visit(path(changed)),/Предупредить получателя/);
});
