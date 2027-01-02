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

// Only reconciliation exceptions. No free text, personal information, payment codes or links.
const exceptions=`WITH site AS (${site}) SELECT s.id AS shop,
 (substring(u.job->>'number' FROM '[0-9]{1,7}$')) AS doc,
 s.status,s.exchange,p.state AS ledger,p.total,p.paid,p.due,p.checked_at,
 s.amount AS billed,p.ref IS NULL AS missing, p.total<>s.amount AS differs,
 s.method='online' AS online,l.bank_state AS pending,l.amount_kopecks AS requested,
 l.expires_at,l.bank_checked_at,pg.ut_paid AS page_paid,pg.ut_total AS page_total,
 p.stale OR now()>p.next_check+interval '15 minutes' AS overdue
 FROM site s LEFT JOIN public.ut_orders u ON u.order_id=s.id
 LEFT JOIN public.ut_payment_snapshots p ON p.ref::text=s.ref
 LEFT JOIN public.order_payment_pages pg ON pg.order_id=s.id
 LEFT JOIN public.order_payment_links l ON l.order_id=s.id AND l.bank_state='pending' AND l.closed_at IS NULL
 WHERE p.ref IS NULL OR p.total<>s.amount OR p.state IN ('review','partial','extra') OR l.order_id IS NOT NULL
 ORDER BY s.id LIMIT 45`;
const queries:Record<string,string>={
  exceptions,
  summary:`SELECT COALESCE(p.state,'missing') AS ledger,count(*) AS n,
    count(*) FILTER(WHERE a.posted) AS posted,count(*) FILTER(WHERE p.closed) AS closed,
    count(*) FILTER(WHERE round(a.total*100)<>p.total) AS mismatch,
    count(*) FILTER(WHERE p.stale OR now()>p.next_check+interval '15 minutes' OR
     (p.next_check='infinity' AND now()>greatest(p.checked_at,(SELECT last_scan FROM public.ut_payment_sync WHERE singleton))+interval '36 hours')) AS stale,
    sum(p.total) AS total,sum(p.paid) AS paid,sum(p.due) AS due
   FROM public.archive_orders a LEFT JOIN public.ut_payment_snapshots p ON a.ref=p.ref
   WHERE NOT(a.data ? 'redacted') GROUP BY 1`,
  cases:`SELECT substring(a.num FROM '[0-9]{1,7}$') AS doc, a.ordered::date AS day,a.posted,
     p.closed,p.state,p.total,p.paid,p.due,round(a.total*100) AS billed,
     p.checked_at::date AS checked, CASE WHEN a.currency ~* '^(руб(ль|ли)?[.]?|RUB|643|российский рубль|₽)$' THEN true ELSE false END AS rub
    FROM public.archive_orders a JOIN public.ut_payment_snapshots p ON a.ref=p.ref
    WHERE NOT(a.data ? 'redacted') AND p.state IN ('extra','partial') ORDER BY a.ordered LIMIT 60`,
  optional:`SELECT to_regclass('public.pay_attempts') IS NOT NULL AS present`
};
const original:Record<string,string>={
  source_exceptions:exceptions,
  reasons:`SELECT u.order_id AS shop, u.updated_at, u.state,
   (u.job->'shipment'->>'paymentReady')='true' AS ready, o.onec_review IS NOT NULL AS flagged,
   CASE WHEN u.error IS NULL THEN 'none'
   WHEN u.error ~* '(timeout|время ожидания|времени ожидания|превышено время)' THEN 'timeout'
   WHEN u.error ~* '(соединен|недоступ|подключ|соединён|сети|network|econn|gateway|отвечает)' THEN 'connection'
   WHEN u.error ~* '(доступ|авторизац|прав[ао]|401|403)' THEN 'permissions'
   WHEN u.error ~* '(сч[её]т|инвойс)' THEN 'invoice'
   WHEN u.error ~* '(остат[ко]|обеспеч|наличи)' THEN 'stock'
   WHEN u.error ~* '(измени|верси|расхож)' THEN 'changed'
   WHEN u.error ~* '(оплат|сумм)' THEN 'payment'
   ELSE 'other' END AS reason_class
   FROM public.ut_orders u JOIN public.orders o ON o.id=u.order_id
   JOIN public.order_payment_links l ON u.order_id=l.order_id
   WHERE l.bank_state='pending' AND l.closed_at IS NULL LIMIT 5`,
  optional_source:queries.optional!
};
export async function run(db:Db,set:Record<string,string>,test=false){
  for(const [tag,query] of Object.entries(set)){
    await db.query('SAVEPOINT payment_check');
    try{
      const data=await db.query(query);
      if(!test)for(const row of data.rows)console.log('Balance exceptions '+JSON.stringify({tag,...row}));
      if(!data.rows.length&&!test)console.log('Balance exceptions '+JSON.stringify({tag,empty:true}));
    }catch(err){
      await db.query('ROLLBACK TO SAVEPOINT payment_check');
      if(test)throw err;
      console.log('Balance exceptions '+JSON.stringify({tag,error:'unavailable'}));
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
    console.log('Balance exceptions completed');
  }catch{console.log('Balance exceptions incomplete')}
  await wait(240000);
}
