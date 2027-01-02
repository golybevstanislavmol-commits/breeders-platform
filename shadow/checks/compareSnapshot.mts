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
      for(const tag of ['V1','V2']){
        const rows=await reader.readOnly(process.env[tag+'_COMPARE_URL']!,process.env[tag+'_COMPARE_CA'],async db=>
          (await db.query(`select o.id=113 example, o.total in (7042,6247.5) expected_total, o.created_by is not null staffed,
            c.state='paid' summary_paid, c.state='review' summary_review, c.amount_kopecks=l.total_kopecks check_total,
            c.bank_id=l.bank_id and c.bank_number=l.bank_number same_attempt, l.edit_revision=c.edit_revision same_revision,
            p.settled_revision=o.edit_revision settled,p.ut_ref=l.ut_ref and p.ut_ref::text=lower(u.job->>'ref') bound,
            not (l.invalidated_at is not null or l.refused or l.failed_at is not null or l.method_changed) valid,
            l.refunded_kopecks=0 no_return, l.paid_at is not null paid_at, l.credit_kopecks=0 uncredited,
            o.details->>'payment_review'='true' review, u.state='error' exchange_error, u.state='pending' exchange_pending,
            l.total_kopecks=(o.total-o.points_used+coalesce((o.details->>'delivery_price')::numeric,0))*100 same_total,
            sp.state='paid' ut_paid,sp.due=0 ut_no_due, sp.due>0 ut_due,sp.total=l.total_kopecks ut_total,
            o.onec_manager_ref is not null assigned, o.onec_manager_id is not null local_owner,
            coalesce(trim(o.comment),'')<>'' customer_comment,coalesce(trim(o.manager_note),'')<>'' staff_note,
            coalesce(trim(o.details->>'orderNote'),'')<>'' customer_note,coalesce(trim(o.details->>'addr_note'),'')<>'' addr_note,
            coalesce(trim(o.details#>>'{onecNotes,order}'),'')<>'' order_note,
            coalesce(trim(o.details#>>'{onecNotes,delivery}'),'')<>'' courier_note,
            coalesce(trim(o.details->>'comment'),'')<>'' other_note,
            o.details->>'payment'='online' online, o.payment_choice is not null changing,
            o.status in ('confirmed','new','shipped') open_status, u.state='synced' synced,
            o.cancel_request_id is not null cancelling, p.order_id is not null as has_page,
            p.ut_ambiguous, l.managed, l.bank_id is not null registered, l.expires_at>now()+interval '1 minute' remaining,
            l.closed_at is null unsettled, l.bank_state='pending' pending, l.bank_state='paid' paid, l.bank_state='expired' expired,
            l.bank_checked_at>now()-interval '10 minutes' recent,l.edit_revision=o.edit_revision unchanged,c.state='pending' waiting,
            l.amount_kopecks=704200 exact
            ${tag==='V1'?`, p.by_number, o.details->>'sberNumberLink'='true' by_num, o.details->>'sberLink'='true' sber,
                l.form_url is not null has_form, coalesce(nullif(u.job->'prior','null'::jsonb),u.job->'doc')->>'Комментарий' is not null remote_note,
                (coalesce(nullif(u.job->'prior','null'::jsonb),u.job->'doc')->>'Комментарий') is distinct from (o.details#>>'{onecNotes,order}') differing,
                (select count(*) from public.order_payment_sms sms where sms.code=l.code and accepted) sent`:''}
          from public.orders o left join public.ut_orders u on u.order_id=o.id left join public.order_payment_pages p on p.order_id=o.id
          left join public.order_payment_links l on l.order_id=o.id left join public.order_payment_checks c on c.order_id=o.id
          left join public.ut_payment_snapshots sp on sp.ref=l.ut_ref
          where o.id=113 or (l.bank_state='pending' and l.closed_at is null and l.managed) order by o.id`)).rows);
        console.log('Card fields '+tag+' '+JSON.stringify(rows));
      }
    }catch(e){console.log('Card review incomplete '+String((e as {code?:unknown}).code??'error').slice(0,6))}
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
