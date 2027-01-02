'use strict';
import type { Db, Env } from './v2Types.cts';
import type { Table } from './v2Tables.cts';
type Field={name:string;ns:string;typname:string};
type Step=(value:string)=>void;
type Read=(work:(source:Db)=>Promise<void>)=>Promise<void>;
type Copy={
  origin:string;destination:string;read:Read;tables:Record<string,Table>;
  step?:Step;install:(db:Db)=>Promise<void>;
};
type Transfer={
  counts?:{skipped:boolean;at:Date;users:number|undefined;products:number|undefined;orders:number|undefined;
    archive_orders:number|undefined;order_events:number|undefined};
  verified?:{admin:boolean;orders:number;archive:number;storefront:number;photos:number;
    warehouses:number;managers:number;items:number};
  reason?:string;
};


// Run once on the private network. The source has an enforced read-only
// connection, even before BEGIN. Import data, never sequences, DDL, grants,
// triggers or background workers from the old database.
const source=require('./source.cts');
const target:import('./v2Database.cts').Module=require('./v2Database.cts');
const types=new Set(('bool int2 int4 int8 float4 float8 numeric varchar text bpchar json jsonb date time timetz timestamp timestamptz uuid bytea inet interval tsvector').split(' '));
function quote(name:string){
  if(!/^[a-z][a-z0-9_]{0,62}$/.test(name))throw Error('identifier');
  return '"'+name+'"';
}
function dataType({typname,ns}:Field){
  const array=typname.startsWith('_');
  const base=array?typname.slice(1):typname;
  if(ns!=='pg_catalog'||!types.has(base))throw Error('type');
  return 'pg_catalog.'+quote(base)+(array?'[]':'');
}
// Shared by the initial copy and the read-only cutover comparison. The V2
// side already contains the projected values, so do not redact or filter twice.
async function projection(src:Db,name:string,spec:Table,step:Step,project=true){
  const path='public.'+quote(name);
  step(name+'.fields');
  const meta=await src.query<Field>(`SELECT a.attname AS name, t.typname, n.nspname AS ns
    FROM pg_catalog.pg_attribute a
    JOIN pg_catalog.pg_class c ON c.oid=a.attrelid
    JOIN pg_catalog.pg_type t ON t.oid=a.atttypid
    JOIN pg_catalog.pg_namespace n ON n.oid=t.typnamespace
    WHERE c.relnamespace='public'::regnamespace AND c.relname=$1
      AND c.relkind IN ('r','p') AND a.attnum>0 AND NOT a.attisdropped`,[name]);
  if(!meta.rows.length&&spec.optional)return null;
  const fields=new Map(meta.rows.map(row=>[row.name,row]));
  const names=spec.columns.filter(k=>fields.has(k));
  if(!names.length||spec.required?.some(k=>!names.includes(k)))throw Error('fields');
  const defs=names.map(k=>quote(k)+' '+dataType(fields.get(k)!));
  const pick=names.map(k=>project&&spec.select?.[k]?`(${spec.select[k]}) AS ${quote(k)}`:quote(k));
  const sql=`SELECT ${pick.join(',')} FROM ${path}${project&&spec.where?' WHERE '+spec.where:''}`;
  return {path,names,defs,sql};
}
async function table(src:Db,dst:Db,name:string,spec:Table,step:Step){
  const selected=await projection(src,name,spec,step);
  if(!selected)return null;
  const {path,names,defs,sql}=selected;
  step(name+'.create');
  await dst.query(`CREATE TABLE ${path} (${defs.join(',')})`);
  const count=await copyRows(src,dst,sql,path,name,step);
  step(name+'.index');
  for(const index of spec.indexes||[]){
    if(index.every(k=>names.includes(k)))await dst.query(`CREATE INDEX ON ${path} (${index.map(quote).join(',')})`);
  }
  await dst.query('ANALYZE '+path);
  if(String(count)!==(await dst.query('SELECT count(*)::text AS n FROM '+path)).rows[0]!.n)throw Error('count');
  return count;
}
// Also used to stage a validated delta inside a destination transaction.
async function copyRows(src:Db,dst:Db,sql:string,path:string,name:string,step:Step){
  step(name+'.select');
  await src.query(`DECLARE v2_batch NO SCROLL CURSOR FOR SELECT to_jsonb(chosen)::text AS row FROM (${sql}) chosen`);
  let count=0;
  for(;;){
    step(name+'.fetch');
    const {rows}=await src.query<{row:string}>('FETCH FORWARD 192 FROM v2_batch');
    if(!rows.length)break;
    step(name+'.insert');
    // Preserve decimals and int8 values as PostgreSQL JSON text all the way.
    // Compare every projected row including nested JSON before committing.
    const copy=await dst.query<{row:string}>(`INSERT INTO ${path} AS dest SELECT * FROM
      json_populate_recordset(NULL::${path},$1::json) RETURNING to_jsonb(dest)::text AS row`,
      ['['+rows.map(x=>x.row).join(',')+']']);
    if(rows.length!==copy.rows.length||rows.some((x,i)=>x.row!==copy.rows[i]!.row))throw Error('mismatch');
    count+=rows.length;
  }
  await src.query('CLOSE v2_batch');
  return count;
}
async function copyOnce(dst:Db,{origin,destination,read,tables,step=()=>{},install}:Copy){
  if(!origin||!destination||origin===destination)throw Error('binding');
  await dst.query('BEGIN');
  try{
    await dst.query("SET LOCAL TIME ZONE 'UTC'");
    await dst.query('SELECT pg_advisory_xact_lock(867021)');
    const exists=(await dst.query("SELECT to_regclass('v2.snapshot') AS present")).rows[0]!.present;
    if(exists){
      const prior=await target.manifest(dst);
      if(prior.origin!==origin||prior.destination!==destination)throw Error('binding');
      await dst.query('COMMIT');
      return {...prior,skipped:true};
    }
    await dst.query('CREATE SCHEMA v2');
    await dst.query(`CREATE TABLE v2.snapshot(singleton boolean PRIMARY KEY CHECK(singleton),
      version integer NOT NULL,origin text NOT NULL,destination text NOT NULL,counts jsonb NOT NULL,
      imported_at timestamptz NOT NULL DEFAULT transaction_timestamp())`);
    const counts:Record<string,number>={};
    await read(async src=>{
      if(src===dst)throw Error('binding');
      const {rows:[s]}=await src.query(`SELECT current_setting('transaction_read_only') AS ro,
        current_setting('transaction_isolation') AS iso`);
      if(s!.ro!=='on'||s!.iso!=='repeatable read')throw Error('source_mode');
      for(const [name,spec] of Object.entries(tables)){
        const n=await table(src,dst,name,spec,step);
        if(n!==null)counts[name]=n;
      }
    });
    step('manifest');
    await dst.query('INSERT INTO v2.snapshot(singleton,version,origin,destination,counts) VALUES(true,1,$1,$2,$3)',
      [origin,destination,counts]);
    const saved=await target.manifest(dst);
    step('ledger');
    await install(dst);
    step('commit');
    await dst.query('COMMIT');
    return saved;
  }catch(error){
    await dst.query('ROLLBACK').catch(()=>{});
    throw error;
  }
}
function reason(cause:unknown):string{
  const error=cause as {code?:string;message?:string}|null;
  return /^[0-9A-Z]{5}$/.test(error?.code!)?error!.code!:
    /^(fields|type|mismatch|count|binding|source_mode|source_read|V2_INCOMPLETE)$/.test(error?.message!)?error!.message!:'failed';
}
async function run(env:Env,transfer:Transfer={}){
  if(target.mode(env)!=='copy')throw Error('V2_CONFIG');
  let stage='connect',failure:string|undefined;
  try{
    const report=await target.connect(env,dst=>copyOnce(dst,{
      origin:source.sourceId(env.SHADOW_SOURCE_URL),destination:source.sourceId(env.SHADOW_LIVE_URL),
      read:work=>source.readOnly(env.SHADOW_SOURCE_URL,env.SHADOW_PG_CA,async (src:Db)=>{
        try{return await work(src)}catch(e){failure=reason(e);throw e}
      }),
      tables:require('./v2Tables.cts').tables,install:require('./v2Ledger.cts').install,step:value=>{stage=value}
    }));
    const {users,products,orders,archive_orders,order_events}=report.counts;
    transfer.counts={skipped:!!report.skipped,at:report.imported_at,users,products,orders,archive_orders,order_events};
    stage='admin';
    const next={...env,SHADOW_IMPORT:'off',SHADOW_SOURCE_URL:env.SHADOW_LIVE_URL,SHADOW_PG_CA:env.SHADOW_LIVE_PG_CA};
    if(!await require('./access.mts').ownerAccess(next).available())throw Error();
    const url=next.SHADOW_SOURCE_URL,ca=next.SHADOW_PG_CA;
    stage='orders';
    const check=await source.scan(url,()=>{},{ca,audit:{}});
    if(check.count!==orders)throw Error('count');
    stage='catalog';
    const catalog=await source.readCatalog(url,{ca,search:true});
    if(!catalog.expected||catalog.expected!==catalog.rows.length)throw Error('count');
    stage='history';
    const archive=await require('./historySource.cts').readHistory((work:Parameters<Read>[0])=>source.readOnly(url,ca,work));
    stage='desk';
    const desk=require('./deskData.cts').createDesk(next);
    const opts=await desk.options(),diag=await desk.diagnostics();
    if(!opts.managers.length||!diag.products)throw Error('count');
    stage='access';
    require('./liveAccess.cts').create(next);
    transfer.verified={admin:true,orders:check.count,archive:archive.orders.length,
      storefront:catalog.expected,photos:catalog.illustrated,warehouses:diag.warehouses,managers:diag.managers,items:diag.products};
    return true;
  }catch(e){
    transfer.reason=stage+' '+(failure||reason(e));
    return false;
  }
}
const api={run,copyOnce,projection,copyRows,quote};
export type Module=typeof api;
module.exports=api;
