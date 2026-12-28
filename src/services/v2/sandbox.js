'use strict';
const ut=require('./ut'),pay=require('./pay');
const {one}=ut;
const demoService='00000000-0000-4000-a000-000000000888';
async function deliverySetting(db){
 return await one(db,'SELECT revision,enabled FROM ut_demo_delivery ORDER BY revision DESC LIMIT 1')
   ||{revision:0,enabled:false};
}
async function changeDelivery(db,actor,{configRev,enable}){
 if(typeof configRev!=='string'||!/^(0|[1-9]\d{0,9})$/.test(configRev)||+configRev>=2147483647||
    !['0','1'].includes(enable))return {status:422};
 const current=await deliverySetting(db);
 if(String(current.revision)!==configRev||current.enabled===(enable==='1'))return {status:409};
 const {rowCount}=await db.query(`INSERT INTO ut_demo_delivery(revision,enabled,actor)
   VALUES($1,$2,$3) ON CONFLICT(revision) DO NOTHING`,[current.revision+1,!current.enabled,actor]);
 return {ok:rowCount===1,status:rowCount?303:409};
}
// Only the local simulator can use this fixed service. Turning it off stops
// new writes, including new revisions, but never strands an existing invoice.
async function configuration(db,id,revision){
 // Dispatch and the switch are serialized at the journal insert. Concurrent
 // dispatches can share this lock until their documents have committed.
 await db.query('LOCK TABLE ut_demo_delivery IN SHARE MODE');
 const active=(await deliverySetting(db)).enabled;
 const existing=!active&&await one(db,`SELECT 1 FROM ut_sandbox
    WHERE order_id=$1 AND revision=$2 AND documents->0->'items' @> $3::jsonb`,
    [id,revision,JSON.stringify([{service:demoService}])]);
 return active||existing?{...ut.simulation,verified:true,service:demoService}:ut.simulation;
}
async function advance(db,id,action='accept',revision){
 const o=await ut.load(db,id);
 if(!o||!o.details.kind||revision!==o.edit_revision)return {ok:false,issue:'stale'};
 const allowed=await pay.allowed(db,'ut_dispatch');
 if(!allowed&&['accept','ready','partial','shipped'].includes(action))return {ok:false,issue:'disabled'};
 const simulation=o.details.feeCents?await configuration(db,id,revision):ut.simulation;
 if(action==='accept'){
   const r=await ut.processJob(db,id,simulation);
   if(!r.ok)return r;
 }else if(['ready','partial','shipped'].includes(action)){
   const packages=o.items.map((x,i)=>({id:x.id,qty:x.qty-(action==='partial'&&i===0?1:0),
    posted:true,series:'TEST-'+i,stage:action==='shipped'?'shipped':'ready',warehouse:o.details.warehouse,revision}));
   if(action==='shipped'){
     const permit=await require('./ops').redeliveryGate(db,o,simulation);
     if(!permit.ok)return permit;
     const doc=await ut.state(db,id);
     for(const x of doc?.last_snapshot?.items||[])if(x.kitId)packages.push({...x,posted:true,stage:'shipped',revision,warehouse:o.details.warehouse});
   }
   const result=await db.query('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1 AND revision=$3',
     [id,JSON.stringify(packages.filter(x=>x.qty>0)),revision]);
   if(!result.rowCount)return {ok:false,issue:'revision'};
   const r=await ut.reconcile(db,id,simulation);
   if(!r.ok)return r;
 }else if(action==='bank'){
   const {rowCount}=await db.query(`UPDATE pay_sandbox s SET status='paid' FROM pay_attempts a
     WHERE a.order_id=$1 AND a.id=s.attempt_id AND a.revision=$2 AND a.status='pending'
     AND a.until_at>now() AND s.status='pending' AND a.amount=s.amount`,[id,revision]);
   if(!rowCount)return {ok:false,issue:'no_attempt'};
 }else if(action==='settle'){
   const {rows}=await db.query(`SELECT s.bank_id,a.amount FROM pay_attempts a JOIN pay_sandbox s ON a.id=s.attempt_id
    WHERE a.order_id=$1 AND s.status='paid' AND s.amount=a.amount`,[id]);
   const state=await ut.state(db,id);
   if(!state||state.issue||state.revision!==revision||o.status!=='confirmed')return {ok:false,issue:'missing'};
   const payments=o.details.payment==='online'?rows.map(r=>({ref:'B-'+r.bank_id,posted:true,method:'card',paid:+r.amount,
      orderRef:state.ref,bankId:r.bank_id})):[{ref:'C-'+id,posted:true,method:'cash',paid:Math.round(o.total*100),orderRef:state.ref}];
   if(!payments.length)return {ok:false,issue:'no_payment'};
   await db.query('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',[id,JSON.stringify(payments)]);
   const r=await ut.reconcile(db,id,simulation);
   if(!r.ok)return r;
 }else if(action!=='refresh')return {ok:false,issue:'action'};
 await pay.sync(db,id);
 return {ok:true};
}
// Only the private PostgreSQL simulator is ever called from this scheduler.
async function tick(db){
 const ok=await one(db,'SELECT pg_try_advisory_xact_lock(5178612) ok');
 if(!ok.ok)return;
 const send=await pay.allowed(db,'ut_dispatch');
 const {rows}=await db.query(`SELECT o.id,q.state,o.edit_revision,o.details->>'feeCents' AS fee FROM ut_queue q JOIN orders o ON o.id=q.order_id
    LEFT JOIN ut_state u ON u.order_id=o.id
    WHERE q.state IN ('queued','lookup') OR (q.state='accepted' AND u.covered AND o.status='confirmed'
      AND o.details->>'payment'='online' AND u.paid<round(o.total*100) AND u.issue IS NULL)
      OR EXISTS(SELECT FROM pay_attempts a WHERE a.order_id=o.id
      AND (a.status IN ('pending','review') OR a.until_at>now()-interval '7 days') )
    ORDER BY q.checked_at NULLS FIRST,q.created_at
    LIMIT 60 FOR UPDATE OF o SKIP LOCKED`);
 for(const row of rows){
   await db.query('SAVEPOINT one_order');
   try{
     if(row.state==='lookup'||row.state==='queued'&&send){
       const cfg=Number(row.fee)>0?await configuration(db,row.id,row.edit_revision):ut.simulation;
       await ut.processJob(db,row.id,cfg);
     }
     await pay.sync(db,row.id);
   }catch{
     await db.query('ROLLBACK TO SAVEPOINT one_order');
     await ut.event(db,row.id,'sandbox_error',row.edit_revision);
   }
   await db.query('RELEASE SAVEPOINT one_order');
   await db.query('UPDATE ut_queue SET checked_at=now() WHERE order_id=$1',[row.id]);
 }
}
function start(){
 const {isPreview,iamEnabled}=require('../../config');
 if(!isPreview(process.env)||!iamEnabled())return;
 const {inTx}=require('../../db/transaction');
 const interval=setInterval(async()=>{
   try{await inTx(tick);}catch{console.warn('LL sandbox cycle failed');}
   try{await inTx(db=>require('./msg').processQueue(db));}catch{console.warn('LL notification simulation failed');}
 },30000);
 interval.unref();
}
module.exports={advance,tick,start,deliverySetting,changeDelivery};
