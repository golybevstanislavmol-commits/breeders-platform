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
      const hits=await reader.readOnly(process.env.V2_COMPARE_URL!,process.env.V2_COMPARE_CA,async db=>
        (await db.query(`WITH candidates AS (
          SELECT a.ref::text ref,a.num,a.total doc_amount,a.total=7052 exact,a.ordered::date=DATE '2026-12-28' dated,false site,
            false onsite, false bank FROM public.archive_orders a WHERE NOT a.data?'redacted'
          UNION ALL
          SELECT u.job->>'ref',u.job->>'number',o.total,o.total-o.points_used+coalesce((o.details->>'delivery_price')::numeric,0)=7052,
            o.created_at::date=DATE '2026-12-28',true,o.details->>'payment' in ('qr_cash','qr'),
            EXISTS(SELECT FROM public.order_payment_links l WHERE l.order_id=o.id)
            FROM public.orders o JOIN public.ut_orders u ON u.order_id=o.id)
        SELECT CASE WHEN a.num ~ '^(00)?УТ-[0-9]{2,10}$' THEN a.num END AS matched_no,
          regexp_replace(a.num,'^.*[^0-9]','') ~ '^0*19759$' same_number,
          doc_amount,sp.total,sp.paid as credited,sp.due,sp.checked_at,sp.closed,sp.due=705200 due_matches,exact,dated,site,onsite,bank, sp.ref IS NOT NULL AS recorded, sp.state='paid' AS paid, sp.due=0 AS no_due,
          sp.total=705200 AS matched_total, sp.paid=705200 AS matched_paid,sp.stale,sp.reason IS NOT NULL AS review,
          sp.checked_at::date>=DATE '2026-12-30' AS since_credit
          FROM candidates a LEFT JOIN public.ut_payment_snapshots sp ON sp.ref::text=lower(a.ref)
          WHERE (regexp_replace(a.num,'^.*[^0-9]','') ~ '^0*19759$')
          LIMIT 15`)).rows);
      const source1=await reader.readOnly(process.env.V1_COMPARE_URL!,process.env.V1_COMPARE_CA,async db=>
        (await db.query(`SELECT a.total AS old_total,sp.paid,sp.due,sp.total,sp.closed FROM public.archive_orders a
          LEFT JOIN public.ut_payment_snapshots sp ON sp.ref=a.ref
          WHERE NOT a.data?'redacted' AND regexp_replace(a.num,'^.*[^0-9]','') ~ '^0*19759$' LIMIT 3`)).rows);
      const cards=await reader.readOnly(process.env.V2_COMPARE_URL!,process.env.V2_COMPARE_CA,async db=>
        (await db.query(`SELECT o.id,o.status,o.warehouse_status, u.role,u.is_admin,u.home_closed_at is null as active,
          length(o.details#>>'{onecNotes,order}')>0 noted,length(o.details#>>'{onecNotes,delivery}')>0 instructions,
          o.created_by=o.onec_manager_id same_manager
          FROM public.orders o JOIN public.users u ON o.user_id=u.id WHERE o.id IN (119,113)`)).rows).catch(()=>[]);
      console.log("Card order reconciliation "+JSON.stringify({hits,source1,cards}));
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
