'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const msg=require('../src/services/v2/msg');
const {event}=require('../src/services/v2/ut');
const path='/app/orders/notifications';

test('MSG-01 AC-47-01 AC-11-03 · отключение Telegram действует и для профиля со старой привязкой',async t=>{
 const {db,a,b,one,create}=await fixture(t);
 await one('UPDATE users SET tg_chat_id=44001 WHERE id=$1',a.id);
 const prior=()=>one('SELECT tg_chat_id::text AS value FROM users WHERE id=$1',a.id);
 const tg=async use=>msg.destinations(await msg.channels(db,a.id),use).telegram;
 const prefs=async()=>a.visit(path,{action:'preferences',telegram:1,repeat_tg:1,care_tg:1,marketing_tg:1,
   noticeVersion:(await a.visit(path)).match(/name="noticeVersion" value="([^"]+)"/)?.[1]||''});
 assert.equal(await tg('order'),'44001');
 await prefs();
 await msg.enqueue(db,{uid:a.id,channel:'telegram',destination:'44001',kind:'repeat',key:'prior',body:'Запас'});
 await a.visit(path,{action:'disconnectTg'});
 assert.equal((await prior()).value,'44001');
 assert.equal((await one("SELECT status FROM msg_outbox WHERE event_key='prior'")).status,'cancelled');
 const page=await a.visit(path);
 assert.ok(page.includes('Подключить тестовый Telegram')&&!page.includes('Telegram подключён'));
 await prefs();
 for(const use of ['order','repeat','care','marketing'])assert.equal(await tg(use),undefined);
 const order=await create('pickup',{payment:'qr_cash',desiredDate:null,recipientPhone:b.phone});
 await one('UPDATE ut_state SET ready=true WHERE order_id=$1',order);
 await event(db,order,'ready',1);
 await db.query('BEGIN');
 try{
   await msg.processQueue(db,{at:new Date(Date.now()+86400000)});
   await db.query('COMMIT');
 }catch(e){await db.query('ROLLBACK');throw e;}
 assert.ok((await one('SELECT task_id FROM ops_pickup WHERE order_id=$1',order)).task_id);
 const rows=await db.query('SELECT recipient,channel FROM msg_outbox WHERE order_id=$1',[order]);
 assert.deepEqual(rows.rows,[{recipient:'other',channel:'sms'}]);
 await a.visit(path,{action:'sandbox'});
 assert.equal(await tg('order'),'test-'+a.id);
 assert.equal((await prior()).value,'44001');
 assert.equal(await tg('repeat'),undefined);
});

test('MSG-01 · сотрудник может отключить прежний чат до подключения тестового',async t=>{
 const {db,m,one}=await fixture(t);
 const center=require('../src/services/v2/noticeCenter');
 await one('UPDATE users SET tg_chat_id=77122 WHERE id=$1',m.id);
 const tg=async()=>msg.destinations(await msg.channels(db,m.id),'task').telegram;
 assert.equal(await tg(),'77122');
 await center.change(db,m.id,'disconnectTg');
 assert.equal(await tg(),undefined);
 await center.connectTg(db,m.id);
 assert.equal(await tg(),'test-'+m.id);
});
