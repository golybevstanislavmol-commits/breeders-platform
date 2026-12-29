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
 if(o.status==='cancelled'&&action!=='refresh')return {ok:false,issue:'cancelled'};
 const allowed=await pay.allowed(db,'ut_dispatch');
 if(!allowed&&action!=='refresh')return {ok:false,issue:'disabled'};
 const simulation=o.details.feeCents?await configuration(db,id,revision):ut.simulation;
 if(action==='accept'){
   const r=await ut.processJob(db,id,simulation);
   if(!r.ok)return r;
 }else if(['ready','partial','shipped'].includes(action)){
   const guard=await ut.reconcile(db,id,simulation);
   if(!guard.ok)return action==='shipped'&&Object.hasOwn(o.details,'allowBeforePayment')?
     {ok:false,issue:'redelivery_review'}:guard;
   if(guard.current.shipped&&action!=='shipped'||guard.current.ready&&action==='partial')
     return {ok:false,issue:'warehouse_changed'};
   if(await require('./pointHold').held(db,o.details))return {ok:false,issue:'point_closed'};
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
 }else if(action==='settle'||action==='transfer'){
   if(action==='transfer'&&o.details.payment!=='qr_cash')return {ok:false,issue:'action'};
   const guard=await ut.reconcile(db,id,simulation);
   if(!guard.ok)return guard;
   const state=guard.current;
   if(!state||state.issue||state.revision!==revision||o.status!=='confirmed')return {ok:false,issue:'missing'};
   if(o.details.payment==='online'){
     const reflected=await require('./reflectPayment')(db,o,state);
     if(!reflected.ok)return reflected;
   }else{
     const result=await require('./utDemo').receipt(db,o,state,action==='transfer');
     if(!result.ok)return result;
   }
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
    LEFT JOIN ut_state u ON u.order_id=o.id LEFT JOIN ut_sandbox s ON s.order_id=o.id
    WHERE o.details->>'version'='2' AND (q.state IN ('queued','lookup') OR (q.state='accepted' AND o.status='confirmed'
      AND (s.payments_dirty OR u.issue IS NOT NULL OR NOT u.shipped OR u.paid<round(o.total*100) OR u.order_id IS NULL))
      OR EXISTS(SELECT FROM pay_attempts a WHERE a.order_id=o.id
        AND (a.status IN ('pending','review') OR a.until_at>now()-interval '7 days'))
      OR o.id IN (SELECT a.order_id FROM pay_sandbox b JOIN pay_attempts a ON a.id=b.attempt_id WHERE b.bank_dirty))
    ORDER BY q.checked_at NULLS FIRST,q.created_at
    LIMIT 60 FOR UPDATE OF o SKIP LOCKED`);
 for(const row of rows){
   await db.query('SAVEPOINT one_order');
   try{
     if(row.state==='lookup'||row.state==='queued'&&send||row.state==='accepted'){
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
   try{await inTx(db=>{
     const at=new Date();
     return require('./msg').processQueue(db,{at,send:require('./noticeDesk').simulate(db,at)});
   });}catch{console.warn('LL notification simulation failed');}
 },30000);
 interval.unref();
}
module.exports={advance,tick,start,deliverySetting,changeDelivery,configuration};
