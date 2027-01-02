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
    if(process.env.CARD_REVIEW==='fields')try{
      const reader:import('../source.cts').Module=createRequire(import.meta.url)('../source.cts');
      const {confirmedCapture,existingAttempt}=await import('../legacyBank.mts');
      await reader.readOnly(process.env.V2_COMPARE_URL!,process.env.V2_COMPARE_CA,async db=>{
        const rows=(await db.query<import('../legacyBank.mts').LegacyOrder&{total:number}>(`SELECT o.id,
          ((o.total-o.points_used+coalesce((o.details->>'delivery_price')::numeric,0))*100)::int AS total,
          jsonb_build_object('edit_revision',o.edit_revision,'details',o.details,'payment_choice',o.payment_choice) AS "order",
          jsonb_build_object('payment',to_jsonb(c),'ut',jsonb_build_object('ref',u.job->>'ref'),'page',to_jsonb(p),
            'ut_payment',to_jsonb(sp),'payments',(select jsonb_agg(to_jsonb(l)) from public.order_payment_links l where l.order_id=o.id)) as related
          FROM public.orders o JOIN public.ut_orders u ON o.id=u.order_id JOIN public.order_payment_checks c ON c.order_id=o.id
          LEFT JOIN public.ut_payment_snapshots sp ON sp.ref::text=lower(u.job->>'ref')
          LEFT JOIN public.order_payment_pages p ON p.order_id=o.id WHERE o.details->>'payment'='online'`)).rows;
        const example=rows.find(x=>x.id===113);
        console.log('Card settlement '+JSON.stringify({checked:rows.length,confirmed:rows.filter(x=>confirmedCapture(x,x.total)).length,
          found:!!example,payment:!!example&&!!existingAttempt(example,example.total),confirmed113:!!example&&confirmedCapture(example,example.total),
          flag:!!example?.related?.ut_payment?.reason}));
      });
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
