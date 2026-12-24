const {read}=require('./audit');
const {readPayments}=require('./paymentRead');
const {candidates,timing,scanDue,changedPayments}=require('./paymentSchedule');

// Очередь расчётов использует свой снимок. Ни статус заказа, ни банковскую
// сверку, ни операции с баллами эта задача не меняет.
async function save(db,rows,results,now){
 if(results.size!==rows.length)throw Error('format');
 const data=rows.map(row=>{
  const p=results.get(row.ref);
  if(!p||!p.state||typeof p.closed!=='boolean')throw Error('format');
  return {...p,...timing(row,p,now),ref:row.ref,source_version:row.revision};
 });
 await db.query(`INSERT INTO ut_payment_snapshots
    (ref,object,state,total,paid,due,reason,closed,closed_since,checked_at,next_check,source_version,analytics)
    SELECT ref,object,state,total,paid,due,reason,closed,closed_since,$2,next_check,source_version,coalesce(analytics,'{}')
    FROM jsonb_to_recordset($1) x(ref uuid,object uuid,state text,total bigint,paid bigint,due bigint,
      reason text,closed boolean,closed_since timestamptz,next_check timestamptz,source_version text,analytics uuid[])
    ON CONFLICT(ref) DO UPDATE SET object=excluded.object,state=excluded.state,total=excluded.total,
      paid=excluded.paid,due=excluded.due,reason=excluded.reason,closed=excluded.closed,
      closed_since=excluded.closed_since,checked_at=excluded.checked_at,next_check=excluded.next_check,
      stale=false,source_version=excluded.source_version,analytics=excluded.analytics`,
   [JSON.stringify(data),now]);
}

async function cooldown(db,at,seconds,size){
 await db.query(`UPDATE ut_payment_sync SET not_before=$1::timestamptz+$2::int*interval '1 second',
   delay_seconds=$2,batch_size=$3 WHERE singleton`,[at,seconds,size]);
}

async function sync(pool,{now=new Date(),fetchBatch=readPayments,query=read,clock=Date.now}={}){
 const db=await pool.connect();
 const held=[];
 let discard=false,requests=0,rows=[],control,scan=false,stage='lock';
 const start=clock();
 let maxRequestMs=0;
 const fetchRows=async(...args)=>{
  const sent=clock();
  requests++;
  try{return await query(...args)}
  finally{maxRequestMs=Math.max(maxRequestMs,clock()-sent)}
 };
 const elapsed=()=>clock()-start;
 try{
  // Импорт каталога и остатки, затем ночной архив. Держим блокировки
  // только на одну порцию, без открытой транзакции во время запросов в УТ.
  for(const key of [7340001,915340]){
   if(!(await db.query('SELECT pg_try_advisory_lock($1) ok',[key])).rows[0].ok)return {ok:false,busy:true};
   held.push(key);
  }
  stage='plan';
  control=(await db.query('SELECT * FROM ut_payment_sync WHERE singleton')).rows[0];
  if(control.not_before>now)return {ok:true,count:0,wait:control.not_before-now};
  rows=await candidates(db,now,control.batch_size);
  let result;
  if(rows.length){
   stage='read';
   const batch=await fetchBatch(rows.map(r=>r.ref),fetchRows);
   stage='save';
   await save(db,rows,batch,now);
   const states={},reasons={};
   for(const p of batch.values()){
    states[p.state]=(states[p.state]||0)+1;
    if(p.reason)reasons[p.reason]=(reasons[p.reason]||0)+1;
   }
   const missingAnalytics=[...batch.values()].filter(p=>p.state==='paid'&&!p.analytics?.length).length;
   result={count:rows.length,site:rows.filter(r=>r.site).length,states,reasons,missingAnalytics};
  }else if(scanDue(now,control.last_scan)&&!(control.scan_retry>now)){
   scan=true;
   stage='changes';
   const {changed,cursor}=await changedPayments(db,now,control.last_scan,fetchRows,control.scan_cursor);
   await db.query(`UPDATE ut_payment_sync SET scan_cursor=$2,scan_retry=NULL,
      last_scan=CASE WHEN $2::uuid IS NULL THEN $1 ELSE last_scan END WHERE singleton`,[now,cursor]);
   result={count:0,changed,more:!!cursor};
  }else return {ok:true,count:0};
  const ms=elapsed();
  // Даём приоритет другим обменам и не пытаемся нагнать очередь при замедлении УТ.
  const slow=ms>=5000;
  const seconds=slow?Math.min(30,Math.max(10,control.delay_seconds*2)):3;
  const size=slow?Math.min(control.batch_size,Math.max(10,Math.floor(control.batch_size/2))):Math.min(40,control.batch_size+1);
  await cooldown(db,new Date(+now+ms),seconds,size);
  return {...result,ok:true,requests,ms,maxRequestMs,wait:seconds*1000};
 }catch(e){
  const error=/^(HTTP\d{3}|format|short|size|unexpected|duplicate)$/.test(e.message)?e.message:'failed';
  if(control){
   const split=stage==='read'&&['short','size','format','HTTP414'].includes(error);
   const seconds=split&&rows.length>1?5:Math.min(900,Math.max(60,control.delay_seconds*2));
   const size=split?Math.max(1,Math.floor(rows.length/2)):control.batch_size;
   if(split&&rows.length===1){
    // Один слишком большой документ не блокирует все следующие. Сохраняем
    // последний успешный результат, помечаем его устаревшим и отложим повтор.
    await db.query(`INSERT INTO ut_payment_snapshots(ref,state,reason,checked_at,stale,next_check,source_version)
       VALUES ($1,'review','incomplete',$2,true,$2::timestamptz+interval '1 hour',$3)
       ON CONFLICT(ref) DO UPDATE SET stale=true,next_check=excluded.next_check,source_version=excluded.source_version`,
       [rows[0].ref,now,rows[0].revision]);
   }else if(rows.length)await db.query('UPDATE ut_payment_snapshots SET stale=true WHERE ref=ANY($1::uuid[])',
    [rows.map(r=>r.ref)]);
   // Сбой ночного поиска не должен остановить дневное обновление заказов.
   if(scan)await db.query("UPDATE ut_payment_sync SET scan_retry=$1::timestamptz+interval '1 hour' WHERE singleton",[now]);
   await cooldown(db,new Date(+now+elapsed()),scan?30:seconds,size);
  }
  return {ok:false,error,stage,requests,ms:elapsed(),maxRequestMs};
 }finally{
  for(const key of held.reverse()){
   await db.query('SELECT pg_advisory_unlock($1)',[key]).catch(()=>{discard=true});
  }
  db.release(discard);
 }
}

function start(pool,env=process.env){
 if(env.NODE_ENV==='test'||env.ONEC_PAYMENT_SYNC==='0'||env.ONEC_ORDER_EXCHANGE!=='1'||
    !env.ONEC_ODATA_URL||!env.ONEC_USER||!env.ONEC_PASSWORD)return;
 const schedule=delay=>setTimeout(run,delay).unref();
 async function run(){
  let wait=15000;
  try{
   const r=await sync(pool);
   if(r.wait)wait=Math.max(3000,r.wait);
   if(r.count||r.changed!=null||r.error)console.log('ut-payment sync',JSON.stringify(r));
  }catch{console.error('ut-payment sync unavailable');wait=60000}
  schedule(wait);
 }
 schedule(24000);
}

module.exports={sync,start};
