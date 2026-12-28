'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');

test('OPS-06 MSG-02 MSG-04 AC-52-01 AC-47-04 AC-11-07 · отзыв после повторной смены получателя',async t=>{
 const {b,m,create,db,one}=await fixture(t);
 const tick=async()=>{
   await db.query('BEGIN');
   try{await msg.processQueue(db);await db.query('COMMIT');}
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
});
