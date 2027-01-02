// Temporary private job after cutover. The V1 worker verifies the bank.
// This job copies only its terminal facts for links still open in the import.
import {createRequire} from 'node:module';
import {setTimeout as wait} from 'node:timers/promises';
import type {Db} from '../v2Types.cts';
const require=createRequire(import.meta.url);
const source:import('../source.cts').Module=require('../source.cts');
const target:import('../v2Database.cts').Module=require('../v2Database.cts');
const ledger:import('../v2Ledger.cts').Module=require('../v2Ledger.cts');
type Attempt={
  order_id:number;bank_id:string;bank_number:string;binding:string;valid:boolean;
  bank_state:string;checked:string|null;paid:string|null;closed:string|null;refunded:string;
  summary:string;settled:number|null;edit_revision:number;
};

// Same projection on both databases. Keep PostgreSQL microseconds intact.
// No payment URLs, codes, callbacks, recipient details or event payloads.
const facts=`SELECT l.order_id,l.bank_id,l.bank_number,l.edit_revision,l.bank_state,
  l.bank_checked_at::text AS checked,l.paid_at::text AS paid,l.closed_at::text AS closed,
  l.refunded_kopecks::text AS refunded,c.state AS summary,p.settled_revision AS settled,
  jsonb_build_array(l.order_id,l.bank_id,l.bank_number,l.edit_revision,l.created_at,l.expires_at,
    l.amount_kopecks,l.total_kopecks,l.credit_kopecks,l.ut_ref,o.total,o.points_used,
    o.details->>'delivery_price',o.status)::text AS binding,
  (l.managed AND NOT l.refused AND NOT l.method_changed AND l.failed_at IS NULL
    AND l.invalidated_at IS NULL AND l.amount_kopecks>0 AND l.credit_kopecks>=0
    AND l.amount_kopecks+l.credit_kopecks=l.total_kopecks
    AND l.refunded_kopecks BETWEEN 0 AND l.amount_kopecks
    AND o.edit_revision=l.edit_revision AND o.details->>'payment'='online'
    AND lower(u.job->>'ref')=l.ut_ref::text AND p.ut_ref=l.ut_ref
    AND c.bank_id=l.bank_id AND c.bank_number=l.bank_number
    AND c.edit_revision=l.edit_revision AND c.amount_kopecks=l.total_kopecks) AS valid
  FROM public.order_payment_links l
  LEFT JOIN public.orders o ON o.id=l.order_id
  LEFT JOIN public.ut_orders u ON u.order_id=l.order_id
  LEFT JOIN public.order_payment_checks c ON c.order_id=l.order_id
  LEFT JOIN public.order_payment_pages p ON p.order_id=l.order_id`;
function check(ok:unknown,stage='conflict'):asserts ok{
  if(!ok)throw Error(stage);
}
function unique(rows:Attempt[]){
  for(const key of ['order_id','bank_id','bank_number'] as const)
    check(new Set(rows.map(r=>r[key])).size===rows.length);
  for(const row of rows)check(row.valid);
}

async function openLinks(db:Db){
  const {rows}=await db.query<Attempt>(facts+` WHERE l.managed AND NOT l.refused
    AND l.bank_id IS NOT NULL AND l.closed_at IS NULL AND l.bank_state='pending'`);
  unique(rows);
  return rows;
}

export async function inspectOpen(db:Db){
  return (await openLinks(db)).length;
}

// Read and validate the entire batch before applying any bank results.
async function plan(dst:Db,from:string,ca?:string){
  const open=await openLinks(dst);
  const report={pending:open.length,closed:0,paid:0,review:0};
  const updates:{row:Attempt;settle:boolean}[]=[];
  if(!open.length)return {report,updates};
  const rows=await source.readOnly(from,ca,async src=>
    (await src.query<Attempt>(facts+' WHERE l.bank_id=ANY($1::uuid[])',[open.map(l=>l.bank_id)])).rows);
  check(rows.length===open.length);
  unique(rows);
  const previous=new Map(open.map(row=>[row.bank_id,row]));
  for(const row of rows){
    const old=previous.get(row.bank_id);
    check(old&&old.binding===row.binding&&old.paid===null&&old.refunded==='0'&&
      (old.summary==='pending'||old.summary==='review'));
    // V1 could mark the current order revision settled from its accounting
    // balance while this bank attempt was still open. Never import that
    // marker without a capture. A rollback or a different revision conflicts.
    const settlementChanged=row.settled!==old.settled;
    if(settlementChanged)check(row.settled===row.edit_revision&&(old.settled===null||row.bank_state==='paid'));
    if(row.bank_state==='pending'){
      check(!row.closed&&!row.paid&&row.refunded==='0'&&
        (row.summary==='pending'||row.summary==='review'));
      continue;
    }
    check(row.closed&&row.checked&&['paid','expired','reversed','partial','refunded'].includes(row.bank_state));
    check(row.summary===row.bank_state||row.summary==='review');
    if(row.bank_state==='paid')check(row.paid&&row.refunded==='0'&&
      (row.summary!=='paid'||row.settled===row.edit_revision));
    else if(row.bank_state==='expired')check(!row.paid&&row.refunded==='0');
    updates.push({row,settle:settlementChanged&&row.bank_state==='paid'});
    report.pending--;
    report.closed++;
    if(row.bank_state==='paid')report.paid++;
    if(row.summary==='review')report.review++;
  }
  return {report,updates};
}

export async function reconcile(dst:Db,from:string,to:string,ca?:string){
  await dst.query('BEGIN ISOLATION LEVEL READ COMMITTED');
  try{
    await dst.query("SET LOCAL TIME ZONE 'UTC'");
    await dst.query("SET LOCAL lock_timeout='5s'");
    await dst.query('LOCK TABLE v2.snapshot IN SHARE MODE');
    const snapshot=await target.manifest(dst);
    check(snapshot.origin===source.sourceId(from)&&snapshot.destination===source.sourceId(to)&&
      snapshot.origin!==snapshot.destination,'binding');
    const state=await ledger.status(dst);
    check(state.activated&&state.consistent,'activation');
    // Serialize replicas on the imported projections only. Ordinary reads,
    // V2 orders, the number ledger and the online payment queue stay free.
    await dst.query(`LOCK TABLE public.order_payment_links,public.order_payment_checks,
      public.order_payment_pages IN SHARE ROW EXCLUSIVE MODE`);
    const {report,updates}=await plan(dst,from,ca);
    for(const {row,settle} of updates){
      const key=[row.order_id,row.bank_id,row.bank_number];
      check((await dst.query(`UPDATE public.order_payment_links SET bank_state=$4,bank_checked_at=$5,
          paid_at=$6,closed_at=$7,refunded_kopecks=$8
        WHERE order_id=$1 AND bank_id=$2 AND bank_number=$3 AND bank_state='pending'
          AND closed_at IS NULL AND (bank_checked_at IS NULL OR bank_checked_at<$5)`,
        [...key,row.bank_state,row.checked,row.paid,row.closed,row.refunded])).rowCount===1);
      check((await dst.query(`UPDATE public.order_payment_checks SET state=$4
        WHERE order_id=$1 AND bank_id=$2 AND bank_number=$3`,[...key,row.summary])).rowCount===1);
      if(settle)
        check((await dst.query('UPDATE public.order_payment_pages SET settled_revision=$2 WHERE order_id=$1',
          [row.order_id,row.settled])).rowCount===1);
    }
    const result=await dst.query('COMMIT');
    check('command' in result&&result.command==='COMMIT','commit');
    return report;
  }catch(error){
    await dst.query('ROLLBACK').catch(()=>{});
    throw error;
  }
}

async function run(){
  const {V1_COMPARE_URL:from,V2_COMPARE_URL:to,V1_COMPARE_CA,V2_COMPARE_CA}=process.env;
  check(process.argv.length===2&&from&&to,'configuration');
  const config={SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,
    SHADOW_LIVE_URL:to,SHADOW_LIVE_PG_CA:V2_COMPARE_CA};
  check(target.mode(config)==='copy','configuration');
  for(;;){
    const result=await target.connect(config,db=>reconcile(db,from,to,V1_COMPARE_CA));
    console.log('Cutover links '+JSON.stringify({ok:true,...result}));
    if(!result.pending)return;
    await wait(300000);
  }
}
if(process.env.RAILWAY_SERVICE_NAME==='ll-cutover-check'&&process.env.CUTOVER_RUN==='links'){
  try{await run()}catch(error){
    const key=error instanceof Error?error.message:'';
    const stage=['configuration','binding','activation','conflict','commit','source_read'].includes(key)?key:'database';
    console.log('Cutover links '+JSON.stringify({ok:false,stage}));
    process.exitCode=1;
  }
}
