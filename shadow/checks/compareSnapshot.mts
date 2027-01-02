// Temporary private diagnostic, run only on the comparison service. Isolated from all consumers.
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import type {Db} from '../v2Types.cts';
const reader:import('../source.cts').Module=createRequire(import.meta.url)('../source.cts');
const env=process.env;
const site=`SELECT o.id,o.status,o.edit_revision,o.details->>'payment' AS method,
  round(o.total::numeric*100)-coalesce(o.points_used,0)*100+
   CASE WHEN coalesce(o.details->>'delivery_price','0') ~ '^[0-9]+([.][0-9]{1,2})?$'
     THEN round(coalesce(o.details->>'delivery_price','0')::numeric*100) END AS amount,
  o.payment_choice IS NOT NULL AS choosing,o.details->>'payment_review'='true' AS on_hold,
  lower(u.job->>'ref') AS ref,coalesce(u.job->>'number','') LIKE '%19810' AS match_no,
  u.job->>'posted'='true' AS posted,u.job->>'closed'='true' AS closed,u.state AS exchange
  FROM public.orders o LEFT JOIN public.ut_orders u ON u.order_id=o.id`;
const cases=`WITH site AS (${site}) SELECT s.id=112 AS expected_id,s.match_no,s.status,s.method,s.amount,s.choosing,
  s.on_hold,s.posted,s.closed,s.exchange,s.ref IS NOT NULL AS linked,p.state AS ledger,p.total,p.paid,p.due,
  p.reason IS NOT NULL AS conflict,p.stale,p.checked_at,c.state AS summary,
  pg.order_id IS NOT NULL AS has_page,pg.ut_ambiguous,pg.ut_total,pg.ut_paid,
  pg.settled_revision=s.edit_revision AS settled,l.managed,l.edit_revision=s.edit_revision AS current_revision,
  l.bank_state,l.bank_checked_at,l.paid_at IS NOT NULL AS captured,l.closed_at IS NOT NULL AS ended,
  l.amount_kopecks,l.credit_kopecks,l.total_kopecks,l.refunded_kopecks,l.expires_at,l.expires_at>now() AS unexpired,
  l.failed_at IS NOT NULL AS failed,l.invalidated_at IS NOT NULL AS invalidated,l.refused,l.method_changed,
  l.bank_id IS NOT NULL AS registered,l.bank_id=c.bank_id AND l.bank_number=c.bank_number AS same_payment,
  l.ut_ref::text=s.ref AND l.ut_ref=pg.ut_ref AS same_doc
  FROM site s LEFT JOIN public.ut_payment_snapshots p ON p.ref::text=s.ref
  LEFT JOIN public.order_payment_checks c ON c.order_id=s.id
  LEFT JOIN public.order_payment_pages pg ON pg.order_id=s.id
  LEFT JOIN public.order_payment_links l ON l.order_id=s.id
  WHERE s.id=112 OR s.match_no ORDER BY l.created_at LIMIT 10`;
const ledger=`WITH site AS (${site}),settlement AS (
 SELECT CASE WHEN s.id IS NULL THEN 'archive_or_other' WHEN s.method='online' THEN 'legacy_link' ELSE 'legacy_other' END AS origin,
 p.state,p.total,p.paid,p.due,p.checked_at,p.reason IS NOT NULL OR p.paid<0 OR p.total<>p.paid+p.due AS conflict,
 s.amount IS NOT NULL AND p.total<>s.amount AS different,
 (p.stale OR now()>p.next_check+interval '15 minutes' OR
 (p.next_check='infinity' AND now()>greatest(p.checked_at,(SELECT last_scan FROM public.ut_payment_sync WHERE singleton))+interval '36 hours')) AS stale
 FROM public.ut_payment_snapshots p LEFT JOIN site s ON p.ref::text=s.ref)
 SELECT origin,state,count(*) AS n,count(*) FILTER (WHERE stale) AS stale,
 count(*) FILTER (WHERE conflict OR different) AS conflicts,
 sum(total) AS total,sum(paid) AS paid,sum(due) AS due,
 min(checked_at)::date AS oldest,max(checked_at)::date AS newest
 FROM settlement GROUP BY 1,2 ORDER BY 1,2`;
const links=`WITH site AS (${site}), l AS (
 SELECT order_id,count(*) AS attempts,count(*) FILTER(WHERE bank_state='paid') AS captured,
 count(*) FILTER(WHERE bank_state='pending' AND closed_at IS NULL) AS pending,
 count(*) FILTER(WHERE bank_state='pending' AND closed_at IS NULL AND expires_at>now()) AS live,
 bool_or(credit_kopecks>0) AS topup,bool_or(refunded_kopecks>0) AS refunded,
 sum(CASE WHEN bank_state IN ('paid','partial') THEN amount_kopecks-refunded_kopecks ELSE 0 END) AS received
 FROM public.order_payment_links GROUP BY 1)
 SELECT coalesce(c.state,'none') AS bank,coalesce(p.state,'missing') AS ledger,count(*) AS n,
 count(*) FILTER(WHERE l.order_id IS NULL) AS no_attempt,count(*) FILTER(WHERE l.attempts>1) AS repeated,
 count(*) FILTER(WHERE l.pending>0) AS pending,count(*) FILTER(WHERE l.live>0) AS unexpired,
 count(*) FILTER(WHERE l.pending>1) AS parallel,count(*) FILTER(WHERE l.topup) AS topups,
 count(*) FILTER(WHERE l.refunded) AS refunds,count(*) FILTER(WHERE l.captured>1) AS multiple_captures,
 count(*) FILTER(WHERE l.received>s.amount) AS bank_extra,
 count(*) FILTER(WHERE l.received>0 AND l.received<s.amount) AS bank_short,
 count(*) FILTER(WHERE s.amount<>p.total) AS mismatch,
 count(*) FILTER(WHERE s.status IN ('cancelled','canceled')) AS cancelled
 FROM site s LEFT JOIN l ON l.order_id=s.id LEFT JOIN public.order_payment_checks c ON c.order_id=s.id
 LEFT JOIN public.ut_payment_snapshots p ON p.ref::text=s.ref
 WHERE s.method='online' GROUP BY 1,2 ORDER BY 1,2`;
const queries:Record<string,string>={
  focus:cases,ledger,links,
  totals:`WITH site AS (${site}) SELECT count(*) AS orders,count(*) FILTER(WHERE method='online') AS online,
   count(*) FILTER(WHERE p.ref IS NULL) AS missing,
   count(*) FILTER(WHERE p.total<>s.amount) AS mismatches,
   count(*) FILTER(WHERE s.ref IS NULL) AS no_doc,
   count(DISTINCT s.ref) AS distinct_docs,
   (SELECT count(*) FROM public.ut_payment_snapshots) AS snapshots FROM site s LEFT JOIN public.ut_payment_snapshots p ON p.ref::text=s.ref`,
  archive:`SELECT count(*) AS n,count(*) FILTER(WHERE p.ref IS NULL) AS missing,
    count(*) FILTER(WHERE p.state='extra') AS extra,count(*) FILTER(WHERE p.state='partial') AS partial,
    count(*) FILTER(WHERE EXISTS(SELECT 1 FROM public.ut_orders u WHERE lower(u.job->>'ref')=a.ref::text)) AS overlaps
    FROM public.archive_orders a LEFT JOIN public.ut_payment_snapshots p ON p.ref=a.ref WHERE NOT(a.data ? 'redacted')`,
  check_totals:`SELECT state,count(*) AS n,sum(amount_kopecks) AS amount FROM public.order_payment_checks GROUP BY 1`,
  online_case:`WITH site AS (${site}) SELECT coalesce(p.state,'none') AS ledger,count(*) AS n,
    count(*) FILTER (WHERE s.status IN ('new','confirmed','shipped')) AS open_orders,
    count(*) FILTER (WHERE matched.order_id IS NOT NULL) AS with_attempt,
    count(*) FILTER (WHERE pg.order_id IS NOT NULL) AS with_page,
    count(*) FILTER (WHERE s.choosing OR s.on_hold) AS hold,
    count(*) FILTER (WHERE p.stale) AS marked_stale,
    sum(p.paid) AS paid,sum(p.due) AS due
    FROM site s LEFT JOIN public.ut_payment_snapshots p ON p.ref::text=s.ref
    LEFT JOIN (SELECT DISTINCT order_id FROM public.order_payment_links) matched ON matched.order_id=s.id
    LEFT JOIN public.order_payment_pages pg ON pg.order_id=s.id WHERE s.method='online' GROUP BY 1`,
  attempts:`SELECT bank_state,count(*) AS n,count(DISTINCT order_id) AS orders,
    sum(amount_kopecks) AS amount,sum(refunded_kopecks) AS refunded,count(*) FILTER(WHERE credit_kopecks>0) AS topups,
    count(*) FILTER(WHERE method_changed OR invalidated_at IS NOT NULL) AS invalidated,
    count(*) FILTER(WHERE expires_at<=now() AND closed_at IS NULL) AS past_due, max(bank_checked_at) AS last_seen
    FROM public.order_payment_links GROUP BY 1`,
  v2:`SELECT (o.details->>'payment'='online') AS online,u.state AS exchange,q.state AS queue,
    CASE WHEN q.reason~'^[a-z_]{1,55}$' THEN q.reason END AS reason,b.state AS bank,count(*) AS n,
    count(*) FILTER(WHERE b.credit_cents>0) AS topups,count(*) FILTER(WHERE b.reflected_at IS NOT NULL) AS reflected,
    count(*) FILTER(WHERE b.expires_at<=now()) AS expired,count(*) FILTER(WHERE b.amount_cents+b.credit_cents<>o.total_cents) AS mismatch,
    count(*) FILTER(WHERE b.state='pending' AND b.form_url IS NOT NULL AND b.expires_at>now()) AS pending_url
    FROM v2.orders o LEFT JOIN v2.queue u ON u.order_id=o.id AND u.target='onec'
    LEFT JOIN v2.queue q ON q.order_id=o.id AND q.target='bank' LEFT JOIN v2.bank_payments b ON b.order_id=o.id GROUP BY 1,2,3,4,5`,
  sms:`SELECT outcome,count(*) AS n FROM v2.staff_payment_sms GROUP BY 1`,
  special:`SELECT status,count(*) AS n FROM public.pay_attempts GROUP BY 1`,
  active:`SELECT (l.order_id=112) AS focus,l.bank_state,l.expires_at>now() AS valid_time,
   p.state AS ledger,count(*) AS n,count(*) FILTER(WHERE p.due<=0) AS no_due,
   count(*) FILTER(WHERE p.due<>l.amount_kopecks) AS amount_diff,
   count(*) FILTER(WHERE l.invalidated_at IS NOT NULL OR l.method_changed OR l.failed_at IS NOT NULL OR l.refused) AS blocked
   FROM public.order_payment_links l LEFT JOIN public.ut_payment_snapshots p ON p.ref=l.ut_ref
   WHERE l.bank_state='pending' AND l.closed_at IS NULL GROUP BY 1,2,3,4`
};
const original:Record<string,string>={
  original:cases,
  pages:`SELECT p.by_number,p.code IS NOT NULL AS has_code,l.bank_state,
    bool_or(l.form_url IS NOT NULL) AS stored_form,bool_or(o.details->>'sberLink'='true') AS enabled,
    bool_or(o.cancel_request_id IS NOT NULL) AS cancelling,
    bool_or(u.job->'shipment'->>'paymentReady'='true') AS ready,
    bool_or(u.job->'shipment'->>'paymentConflict'='true') AS conflict,
    bool_or(u.job->'shipment'->>'uncertain'='true') AS uncertain,
    bool_or(u.job->>'action'='poll') AS polling,bool_or(u.observed_version IS NOT NULL) AS changed,
    bool_or(o.details->>'method'='courier' AND o.details->>'delivery_price' IS NULL) AS no_fee,
    count(s.id) AS requests,count(*) FILTER(WHERE s.accepted IS TRUE) AS accepted,max(s.requested_at) AS last_request
    FROM public.order_payment_pages p LEFT JOIN public.order_payment_links l ON l.order_id=p.order_id
    LEFT JOIN public.orders o ON o.id=p.order_id LEFT JOIN public.ut_orders u ON u.order_id=p.order_id
    LEFT JOIN public.order_payment_sms s ON s.code=l.code
    WHERE p.order_id=112 GROUP BY 1,2,3`,
  old_sms:`SELECT accepted,count(*) AS n,count(DISTINCT l.order_id) AS orders FROM public.order_payment_sms s
    JOIN public.order_payment_links l ON l.code=s.code GROUP BY 1`,old_active:queries.active!
};
export async function run(db:Db,set:Record<string,string>,test=false){
  for(const [tag,query] of Object.entries(set)){
    await db.query('SAVEPOINT payment_check');
    try{
      const data=await db.query(query);
      if(!test)for(const row of data.rows)console.log('Balance audit '+JSON.stringify({tag,...row}));
      if(!data.rows.length&&!test)console.log('Balance audit '+JSON.stringify({tag,empty:true}));
    }catch(err){
      await db.query('ROLLBACK TO SAVEPOINT payment_check');
      if(test)throw err;
      console.log('Balance audit '+JSON.stringify({tag,error:'unavailable'}));
    }
    await db.query('RELEASE SAVEPOINT payment_check');
  }
}
export {queries,original};
if(env.RAILWAY_SERVICE_NAME==='ll-cutover-check'&&env.CUTOVER_RUN==='links'&&env.RAILWAY_PROJECT_NAME==='breeders-platform'&&env.RAILWAY_ENVIRONMENT_NAME==='production'){
  try{
    const src=env.V1_COMPARE_URL,dst=env.V2_COMPARE_URL;
    if(!src||!dst||reader.sourceId(src)===reader.sourceId(dst))throw Error();
    await reader.readOnly(dst,env.V2_COMPARE_CA,db=>run(db,queries));
    await reader.readOnly(src,env.V1_COMPARE_CA,db=>run(db,original));
    console.log('Balance audit completed');
  }catch{console.log('Balance audit incomplete')}
  await wait(240000);
}
