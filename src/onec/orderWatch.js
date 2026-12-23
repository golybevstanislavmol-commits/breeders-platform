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
  const {rows:[o]}=await db.query(`SELECT id,status FROM orders WHERE id=$1 AND ${active} FOR UPDATE`,[id]);
  if(!o)return false;
  // Пока шёл GET, могла начаться правка или завершиться другая сверка.
  const changed=await db.query(`UPDATE ut_orders SET observed_version=$2
    WHERE order_id=$1 AND state=$3 AND job->>'action'=$4 AND job->>'ref'=$5 AND job->>'version'=$6
    AND observed_version IS NOT DISTINCT FROM $7`,
    [id,version,row.state,job.action,job.ref,job.version,row.observed_version]);
  if(!changed.rowCount)return false;
  await audit.record(db,o,null,{source:'onec',note:'Заказ изменён в 1С'});
  return true;
 });
}

// Даже после расхождения или отказа в правке до PATCH можно читать версии.
// Не берём попытки записи с неизвестным результатом. Очередь не перезапускаем.
async function watch(pool,inTx,query=read){
 const db=await pool.connect();
 let held=false,discard=false;
 try{
  held=(await db.query('SELECT pg_try_advisory_lock(810153,2) ok')).rows[0].ok;
  if(!held)return;
  const {rows}=await db.query(`SELECT order_id,state,observed_version,
   jsonb_build_object('action',job->>'action','ref',job->>'ref','version',job->>'version') AS job
   FROM ut_orders JOIN orders o ON o.id=order_id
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
    if(await observe(row,matches[0],inTx))stats.changes++;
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
