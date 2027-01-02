// Run once on the private network with V1_COMPARE_URL and V2_COMPARE_URL.
// Optional TLS roots: V1_COMPARE_CA and V2_COMPARE_CA. No implicit fallbacks
// to the running service's credentials. A match does not authorize cutover.
import {createRequire} from 'node:module';
const {compare}:import('../v2Compare.cts').Module=createRequire(import.meta.url)('../v2Compare.cts');

try{
  if(process.argv.length!==2)throw Error('arguments');
  const privateJob=process.env.RAILWAY_SERVICE_NAME==='ll-cutover-check';
  const mode=privateJob&&process.env.CUTOVER_RUN;
  if(mode==='links'){
    try{
      const reader:import('../source.cts').Module=createRequire(import.meta.url)('../source.cts');
      const {existingAttempt,confirmedCapture}=await import('../legacyBank.mts');
      await reader.scan(process.env.V2_COMPARE_URL!,rows=>{
        for(const item of rows){
          const {id,order:o,related:r}=item;
          if(!['113','119'].includes(id)&&r.ut?.number!=='00УТ-019759')continue;
          const d=o.details as {onecNotes?:{order?:string;delivery?:string};payment?:string};
          const notes=d?.onecNotes;
          console.log('Card read '+JSON.stringify({id,status:o.status,stage:o.warehouse_status,active:!r.buyer?.stopped&&!r.buyer?.unavailable,
            paid:id==='113'&&confirmedCapture(item,704200),bound:id==='113'&&!!existingAttempt(item,704200),closed:r.ut?.closed,
            noted:!!notes?.order,instructions:!!notes?.delivery,linked:o.created_by===o.onec_manager_id,
            buyer:r.buyer?.id===o.user_id,attempts:r.payments?.length,mode:d.payment,settled:r.ut_payment?.state,
            stale:r.ut_payment?.stale,verified:!!r.ut?.ref}));
        }
      },{ca:process.env.V2_COMPARE_CA,independent:true});
    }catch{console.log('Card check incomplete')}
    if(process.env.ARCHIVE_JOB)await import('./archiveStudy.mts');
    await import("./releaseReady.mts").catch(()=>console.log("Cutover incomplete readiness"));
    await import("./releaseSites.mts").then(m=>m.checkSites()).catch(()=>console.log("Cutover incomplete sites"));
    await import('./legacyPayments.mts');
  }else if(mode==='ready'){
    await import('./releaseReady.mts');
  }else{
    const result=await compare(process.env);
    if (process.env.RAILWAY_SERVICE_NAME !== 'll-cutover-check') {
      console.log(JSON.stringify(result));
    } else {
      const {tables,...summary}=result;
      console.log('Cutover comparison '+JSON.stringify({...summary,tableCount:Object.keys(tables).length}));
      for(const [name,diff] of Object.entries(tables)){
        if(diff.changed||diff.sourceOnly||diff.targetOnly||diff.schemaChanged)
          console.log('Cutover difference '+JSON.stringify({name,...diff}));
      }
    }
    if(process.env.RAILWAY_SERVICE_NAME==='ll-cutover-check'&&process.env.CHECK_READINESS==='1'){
      // Report-only mode also checks the legacy queue, 1C assignments and KM.
      const {confirmedKM}=await import('./releaseStatus.mts');
      if(mode==='rehearse'||mode==='commit'){
        if(process.exitCode||!confirmedKM||result.activated||confirmedKM!==result.v1.lastKM)throw Error('preflight');
        if(mode==='commit'){
          if(process.env.CUTOVER_LAST_KM!==confirmedKM||!(await import('./releaseReady.mts')).offline)throw Error('offline');
          const stopped=await fetch('https://www.ligalap.ru/',{redirect:'error',signal:AbortSignal.timeout(10000)});
          if(stopped.status!==503||stopped.headers.get('retry-after')!=='120'||
            !(await stopped.text()).includes('Приём заказов временно приостановлен.'))throw Error('gateway');
        }
        await import('./mergeSnapshot.mts');
      }
    }else if(!result.same||!result.numberMatches||result.activated)process.exitCode=2;
  }
}catch{
  console.error('Сверка не завершена. Проверьте подключения V1 и V2, привязку снимка и структуру таблиц.');
  process.exitCode=1;
}
