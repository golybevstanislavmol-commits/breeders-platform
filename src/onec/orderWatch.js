const {ref}=require('./identity');
const {read,condition}=require('./audit');
const audit=require('../orderAudit');

const active="status IN ('new','confirmed','shipped')";
const batchSize=20;
const validVersion=value=>typeof value==='string' && value.trim().length>0;

// Версия для истории не заменяет проверенную job.version для записи. Оба
// опроса могут увидеть одно изменение. Событие и его отметку сохраняем вместе.
async function observe(row,x,inTx){
 const {job,order_id:id}=row;
 const version=x?.DataVersion;
 if(!ref(job.ref)||ref(x?.Ref_Key)!==ref(job.ref)||!validVersion(job.version)||
    !validVersion(version)||version===job.version||version===row.observed_version)return false;
 return inTx(async db=>{
  const {rows:[o]}=await db.query(`SELECT id,status,warehouse_status FROM orders WHERE id=$1 AND ${active} FOR UPDATE`,[id]);
  if(!o)return false;
  // Пока шёл GET, могла начаться правка или завершиться другая сверка.
  const changed=await db.query(`UPDATE ut_orders SET observed_version=$2,
    job=CASE WHEN state='synced' AND job->'shipment'->>'paymentReady'='true'
      THEN jsonb_set(job,'{shipment,paymentReady}','false') ELSE job END
    WHERE order_id=$1 AND state=$3 AND job->>'action'=$4 AND job->>'ref'=$5 AND job->>'version'=$6
    AND observed_version IS NOT DISTINCT FROM $7`,
    [id,version,row.state,job.action,job.ref,job.version,row.observed_version]);
  if(!changed.rowCount)return false;
  await audit.record(db,o,null,{source:'onec',note:'Заказ изменён в 1С'});
  return true;
 });
}

// Работу с документом выполняет обычный исполнитель очереди. Даже после
// отказа до PATCH можно поставить только чтение, никогда прежнюю запись.
async function schedule(row,x,fresh,inTx){
 const changed=x.DataVersion!==row.job.version;
 if(!changed&&!row.refresh)return false;
 const {eligible}=require('./incoming');
 return inTx(async db=>{
  const {rows:[o]}=await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[row.order_id]);
  if(!o)return false;
  const {rows:[u]}=await db.query(`SELECT job,state,error,updated_at<now()-interval '5 minutes' AS retry
   FROM ut_orders WHERE order_id=$1 AND state=$2 AND NOT EXISTS
    (SELECT FROM order_edit_locks WHERE order_id=$1 AND expires_at>now()) FOR UPDATE`,[o.id,row.state]);
  const j=u?.job;
  if(!j||(!eligible(o,j)&&!require('./orderShipment').tracks(o,j))||j.ref!==row.job.ref||j.version!==row.job.version||
   j.action!==row.job.action||o.cancel_request_id)return false;
  if(j.action!=='poll'&&(!require('../paymentMethods').onReceipt(o.details?.payment)||
   o.details.payment_review||o.points_used||o.details.delivery_price!==0))return false;
  if(u.state==='synced'){
   if(j.action!=='poll')return false;
   const scheduled=await db.query("UPDATE ut_orders SET due=now() WHERE order_id=$1 AND due>now()",[o.id]);
   return !!scheduled.rowCount;
  }else{
   if(u.state!=='error'||(!fresh&&!u.retry))return false;
   const next={...j,action:'poll',doc:j.prior||j.doc,names:j.priorNames||j.names,prior:null,priorNames:null,
    editActor:null,revision:null,seriesChoices:null,forceRead:j.action==='poll'?(j.forceRead||'refresh'):'conflict'};
   await db.query("UPDATE ut_orders SET job=$2,state='queued',due=now(),updated_at=now() WHERE order_id=$1",[o.id,next]);
  }
  return true;
 });
}

async function watch(pool,inTx,query=read){
 const db=await pool.connect();
 let held=false,discard=false;
 try{
  held=(await db.query('SELECT pg_try_advisory_lock(810153,2) ok')).rows[0].ok;
  if(!held)return;
  const {rows}=await db.query(`SELECT order_id,state,observed_version,
   o.onec_auto AND job->>'dispatch'='true' AND job->'map'->>'retail'='true' AS automatic,
   (job->>'seriesStatus'='14' OR job->>'dispatch'='true' AND job->>'action'='poll') AND
    ((state='error' AND u.updated_at<now()-interval '5 minutes' AND (job->>'action'='poll' OR error ILIKE '%счёт%')) OR
     (state='synced' AND job->>'action'='poll' AND job->'shipment'->'stage' IS NULL AND due>now())) AS refresh,
   jsonb_build_object('action',job->>'action','ref',job->>'ref','version',job->>'version') AS job
   FROM ut_orders u JOIN orders o ON o.id=order_id
   WHERE ${active} AND state IN ('synced','error') AND job->>'ref' IS NOT NULL AND job->>'version' IS NOT NULL
   AND (job->>'action'='poll' OR
     (state='error' AND job->'map'->>'retail'='true' AND job->>'action' IN ('prepareEdit','edit')
      AND job->>'editAttempted'='false' AND job->>'orderCheckpoint' IS NULL AND job->>'invoiceStep' IS NULL))
   ORDER BY order_id`);
  const orders=rows.filter(row=>ref(row.job.ref)&&validVersion(row.job.version));
  const stats={orders:orders.length,received:0,changes:0};
  for(let n=0;n<orders.length;n+=batchSize){
   const batch=orders.slice(n,n+batchSize);
   const ids=batch.map(r=>ref(r.job.ref));
   const docs=await query('Document_ЗаказКлиента',['Ref_Key','DataVersion'],condition(ids,'Ref_Key'),ids.length+1,'',0,true);
   for(const row of batch){
    const matches=docs.filter(x=>ref(x?.Ref_Key)===ref(row.job.ref));
    if(matches.length!==1||!validVersion(matches[0].DataVersion))continue;
    stats.received++;
    const fresh=await observe(row,matches[0],inTx);
    if(fresh)stats.changes++;
    if(row.automatic&&await schedule(row,matches[0],fresh,inTx))stats.scheduled=(stats.scheduled||0)+1;
   }
  }
  return stats;
 }finally{
  if(held)await db.query('SELECT pg_advisory_unlock(810153,2)').catch(()=>{discard=true});
  db.release(discard);
 }
}

function start(pool,inTx){
 let busy=false;
 const run=async()=>{
  if(busy)return;
  busy=true;
  try{
   const stats=await watch(pool,inTx);
   if(stats)console.log('ut-order versions',JSON.stringify(stats));
  }catch{console.error('ut-order versions unavailable')}
  finally{busy=false}
 };
 setTimeout(()=>{
  run();
  setInterval(run,60000).unref();
 },15000).unref();
}

module.exports={observe,watch,start};
