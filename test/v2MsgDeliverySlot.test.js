'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {advance}=require('../src/services/v2/sandbox');
const {moscowDay}=require('../src/delivery/runs');

test('MSG-04 AC-47-04 · другой получатель узнаёт об отмене времени при повторном выезде в тот же день',async t=>{
 const {m,a,b,db,one,create}=await fixture(t);
 const date=moscowDay(1);
 await a.visit(msg.path,{action:'sandbox'});
 const order=await create('delivery',{date,interval:'10:00–14:00',feeCents:0,payment:'qr_cash'});
 await one('DELETE FROM ut_state WHERE order_id=$1',order);
 await one('UPDATE ord_approval SET snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1',order);
 const step=async(action,rev)=>{
   await db.query('BEGIN');
   try{
     const result=await advance(db,order,action,rev);
     assert.equal(result.ok,true,result.issue);
     await msg.processQueue(db);
     await db.query('COMMIT');
   }catch(e){await db.query('ROLLBACK');throw e;}
 };
 await step('accept',1);
 await step('shipped',1);
 const path='/manager/v2-orders/'+order+'/ops';
 await m.visit(path,{action:'fail',fault:'company',location:'Склад',reason:'Срыв выезда',revision:1});
 await step('refresh',1);
 await m.visit(path,{action:'ride',revision:1,date,fee:'0',agreed:1,reason:'Повторный выезд в этот же день'});
 await step('accept',2);
 await step('refresh',2);
 const {rows}=await db.query(`SELECT recipient,body,channel,destination FROM msg_outbox WHERE order_id=$1
    AND kind='changed' AND status='sent' ORDER BY recipient`,[order]);
 assert.deepEqual(rows.map(x=>x.recipient),['buyer','other']);
 assert.equal(rows[1].channel,'sms');
 assert.equal(rows[1].destination,b.phone);
 for(const {body} of rows){
   assert.match(body,/время уточняется/i);
   assert.doesNotMatch(body,/10:00/);
 }
 assert.ok(rows[1].body.length<=70);
 assert.doesNotMatch(rows[1].body,/₽|оплат|https/);
 const {documents}=await one('SELECT documents FROM ut_sandbox WHERE order_id=$1',order);
 assert.equal(Object.hasOwn(documents[0],'interval'),false);
});
