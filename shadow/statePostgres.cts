'use strict';
import type { DatabaseSync as LocalDb, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import type { Db } from './v2Types.cts';
import type { ClientConnection, Manifest } from './v2Database.cts';

type Spec=typeof layout[number];
type StateRow=Record<string,SQLOutputValue>;
type Review={roleKeys:number;customerKeys:number;roleSessions:number;customerSessions:number};
type Config={live?:boolean;file:string;secret:string;origin:string;destination:string};
type Watermark={migration:string;batch:number};
type Saved=Watermark&{binding:string;counts:Record<string,number>};
type Change={save:StateRow[];remove:SQLInputValue[][];count:number};
type Batch=Map<Spec,Change>;
type Open=(label:string,data:Uint8Array)=>{hash?:string;admin?:object;identity?:{id:string}};

// V2 is the sole durable store. Reuse the synchronous query/index code in
// store.cts as an in-process read model. Never open the old volume for writing.
// A dedicated PG session owns the projection for its entire lifetime.
const {DatabaseSync}: typeof import('node:sqlite')=require('node:sqlite');
const fs: typeof import('node:fs')=require('node:fs');
const {randomUUID}: typeof import('node:crypto')=require('node:crypto');
const {cipher,openStore}:import('./store.cts').Module=require('./store.cts');
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const target:import('./v2Database.cts').Module=require('./v2Database.cts');

const layout=([
  ['meta','state_meta','k text,v text',1],
  ['current','state_orders','id bigint,version integer,changed text,digest text,data bytea,gone integer,differs integer,linked integer,due bigint,failed integer,draft bytea?',1],
  ['versions','state_versions','id bigint,version integer,changed text,data bytea,gone integer,differs integer',2],
  ['desk_trials','state_trials','id text,created bigint,data bytea,rowid bigint',1],
  ['desk_changes','state_changes','id bigint,data bytea',1],
  ['shadow_profiles','state_profiles','name text,data bytea',1],
  ['shadow_sessions','state_sessions','id text,login text?,expires bigint,data bytea',1]
] as const).map(([name,table,config,n])=>{
  const cols=config.split(',').map((def: string)=>def.split(' ')[0]!);
  const keys=cols.slice(0,n);
  const schema=config.split(',').map((s: string)=>s.endsWith('?')?s.slice(0,-1):s+' NOT NULL').join(',');
  const fields=cols.join(','),pk=keys.join(',');
  const rest=cols.slice(n).map((k:string)=>k+'=excluded.'+k).join(',');
  return {name,table:'v2.'+table,schema,fields,cols,keys,pk,rest,
    big:new Set(config.split(',').filter((c: string)=>c.endsWith(' bigint')).map((c: string)=>c.split(' ')[0]!))};
});
function requireState(ok: unknown,reason='V2_STATE_MISMATCH'): asserts ok {if(!ok)throw Error(reason)}
function normalize(spec:Spec,row:StateRow){
  for(const k of spec.big){
    const value=Number(row[k]);
    requireState(Number.isSafeInteger(value));
    row[k]=value;
  }
  return row;
}
function validate(spec:Spec,row:StateRow,open:Open,review:Review){
  const {name}=spec;
  if(name==='meta')return;
  let label;
  if(name==='current'||name==='versions'){
    label='order/'+row.id+'/'+row.version;
    if(row.draft)open('draft/'+label,row.draft as Uint8Array);
  }else if(name==='shadow_profiles')label='shadow-profile/'+row.name;
  else if(name==='shadow_sessions')label='session/v1/'+row.id+'/'+row.expires;
  else label=(name==='desk_trials'?'desk-trial/':'desk-change/')+row.id;
  const data=open(label,row.data as Uint8Array);
  // Only aggregate counts of issued review logins and unexpired sessions.
  // Validity is independently rechecked on each login and subsequent request.
  if(name==='shadow_profiles'&&data?.hash){
    if(require('./roles.mts').loginName(row.name))review.roleKeys++;
    if(/^history\/access\/[1-9]\d*$/.test(row.name as string))review.customerKeys++;
  }
  if(name==='shadow_sessions'&&(row.expires as number)>Date.now()&&!data?.admin){
    if(row.login)review.roleSessions++;
    if(/^customer\.[1-9]\d*$/.test(data?.identity?.id??''))review.customerSessions++;
  }
}
function checkSource(local:LocalDb,hash: (key: string) => string,origin: string){
  const value=(k:string)=>local.prepare('SELECT v FROM meta WHERE k=?').get(k)?.v;
  requireState(value('check')===hash('ll-shadow/v1')&&value('source')===origin,'V2_STATE_SOURCE');
}
function same(spec:Spec,a:StateRow|undefined,b:StateRow){
  return !!a&&spec.cols.every((k:string)=>a[k] instanceof Uint8Array?
    b[k] instanceof Uint8Array&&Buffer.from(a[k]).equals(b[k]):a[k]===b[k]);
}
async function put(db:Db,spec:Spec,rows:StateRow[],update:boolean){
  if(!rows.length)return;
  const params: unknown[]=[];
  const values=rows.map(r=>'('+spec.cols.map((k:string)=>'$'+params.push(r[k])).join(',')+')');
  const result=await db.query('INSERT INTO '+spec.table+' ('+spec.fields+') VALUES '+values.join(',')+
    (update?' ON CONFLICT('+spec.pk+') DO UPDATE SET '+spec.rest:''),params);
  requireState(result.rowCount===rows.length);
}
async function seed(db:Db,legacy:LocalDb,spec:Spec){
  let batch=[],bytes=0;
  for(const r of legacy.prepare('SELECT '+spec.fields+' FROM '+spec.name).iterate()){
    batch.push(r);bytes+=(r.data as Uint8Array|undefined)?.length||0;
    if(batch.length===100||bytes>=2*1024*1024){
      await put(db,spec,batch,false);
      batch=[];bytes=0;
    }
  }
  await put(db,spec,batch,false);
}
// Read every stored byte back, including all historical revisions, session
// bindings, previous edits, drafts and tombstones. Keep peak memory bounded.
async function hydrate(db:Db,cache:LocalDb,legacy:LocalDb|undefined,spec:Spec,open:Open,review:Review){
  const {name,fields,cols,keys,table,pk}=spec;
  const compare=legacy?.prepare('SELECT '+fields+' FROM '+name+' WHERE '+keys.map((k:string)=>k+'=?').join(' AND '));
  const insert=cache.prepare('INSERT INTO '+name+' ('+fields+') VALUES ('+cols.map(()=>'?').join(',')+')');
  await db.query('DECLARE state_rows NO SCROLL CURSOR FOR SELECT '+fields+' FROM '+table+' ORDER BY '+pk);
  let count=0;
  while(true){
    const {rows}=await db.query<StateRow>('FETCH FORWARD 100 FROM state_rows');
    for(const raw of rows){
      const r=normalize(spec,raw);
      if(compare)requireState(same(spec,compare.get(...keys.map((k: string)=>r[k]!)),r));
      validate(spec,r,open,review);
      insert.run(...cols.map((k: string)=>r[k]!));
      count++;
    }
    if(rows.length<100)break;
  }
  await db.query('CLOSE state_rows');
  if(legacy)requireState(legacy.prepare('SELECT count(*) n FROM '+name).get()!.n===count);
  requireState(cache.prepare('SELECT count(*) n FROM '+name).get()!.n===count);
  return count;
}

// Run once under the sole projection writer lock, in the restore transaction.
// Move the original tables intact. Later reboots must keep all live sessions,
// price requests and changes, even when a maintenance release is redeployed.
async function archivePreview(db:Db,saved:Saved,secret:string){
  const {rows:[marker]}=await db.query("SELECT to_regclass('ll_prelaunch.state_trials') IS NOT NULL AS done");
  if(marker?.done)return;
  const state=await db.query("SELECT FROM v2.order_cutover WHERE singleton AND confirmed_at IS NULL FOR UPDATE");
  requireState(state.rowCount===1,'V2_STATE_ALREADY_LIVE');
  await db.query('CREATE SCHEMA ll_prelaunch');
  for(const spec of layout.filter(x=>['desk_trials','desk_changes','shadow_sessions'].includes(x.name))){
    await db.query('ALTER TABLE '+spec.table+' SET SCHEMA ll_prelaunch');
    const old=spec.table.replace('v2.','ll_prelaunch.');
    const {rows:[total]}=await db.query('SELECT count(*)::int AS n FROM '+old);
    requireState(total?.n===saved.counts[spec.name],'V2_STATE_INCOMPLETE');
    await db.query('CREATE TABLE '+spec.table+' (LIKE '+old+' INCLUDING ALL)');
    saved.counts[spec.name]=0;
  }
  const {open,seal}=cipher(secret),key='catalog/discounts/v1',label='shadow-profile/'+key;
  const {rows:[data]}=await db.query<{data:Buffer}>('SELECT data FROM v2.state_profiles WHERE name=$1 FOR UPDATE',[key]);
  if(data){
    type Offer={name:string;end:number;stoppedAt?:number|null;history?:unknown[]};
    const book=open<{revision:number;campaigns:Offer[]}>(label,data.data);
    const now=Date.now();
    let changed=false;
    for(const offer of book.campaigns){
      if(offer.stoppedAt!=null||offer.end<=now||!/^(пробная скидка|тестовая скидка)$/iu.test(offer.name.trim()))continue;
      offer.stoppedAt=now;
      offer.history=[{at:now,event:'Скидка остановлена',author:'ЛигаЛап',changes:['Завершение проверки перед запуском']},...offer.history||[]];
      changed=true;
    }
    if(changed){
      book.revision++;
      await db.query('CREATE TABLE ll_prelaunch.discounts AS SELECT * FROM v2.state_profiles WHERE name=$1',[key]);
      await db.query('UPDATE v2.state_profiles SET data=$1 WHERE name=$2',[seal(label,book),key]);
    }
  }
  const result=await db.query('UPDATE v2.state_manifest SET counts=$1,batch=batch+1,updated_at=now() WHERE singleton AND migration=$2 RETURNING batch',
    [saved.counts,saved.migration]);
  requireState(result.rows.length===1);
  saved.batch=Number(result.rows[0]!.batch);
}

async function bootstrap(db:Db,cache:LocalDb,{file,secret,origin,destination,live}:Config){
  const {hash,open}=cipher(secret);
  const stamp=hash(['state/v1',origin,destination]);
  const marker=file+'.pg-v1';
  const bound:Watermark|null=fs.existsSync(marker)?JSON.parse(fs.readFileSync(marker,'utf8')):null;
  let legacy:LocalDb|undefined;
  try{
    return await transaction(db,async()=>{
      await db.query(`CREATE TABLE IF NOT EXISTS v2.state_manifest(
        singleton boolean PRIMARY KEY CHECK(singleton), migration uuid NOT NULL, binding text NOT NULL,
        counts jsonb NOT NULL, imported_at timestamptz NOT NULL DEFAULT now(),
        batch bigint NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now())`);
      const {rows:[saved]}=await db.query<Saved>('SELECT migration,binding,batch,counts FROM v2.state_manifest WHERE singleton FOR UPDATE');
      const migration=saved?.migration||randomUUID();
      if(saved)requireState(saved.binding===stamp&&(bound?
        bound.migration===migration&&Number(saved.batch)>=bound.batch:Number(saved.batch)===0),'V2_STATE_BINDING');
      else{
        // Losing a DB or restoring a pre-migration backup must never replay
        // the retired copy over newly accepted data.
        requireState(bound===null&&fs.existsSync(file),'V2_STATE_MISSING');
        legacy=new DatabaseSync(file,{readOnly:true,enableDoubleQuotedStringLiterals:false});
        legacy.exec('PRAGMA trusted_schema=OFF; BEGIN');
        requireState(legacy.prepare('PRAGMA quick_check').get()!.quick_check==='ok','V2_STATE_INTEGRITY');
        checkSource(legacy,hash,origin);
      }
      if(live){
        requireState(saved,'V2_STATE_MISSING');
        await archivePreview(db,saved,secret);
      }
      const counts:Record<string,number>={},review={roleKeys:0,customerKeys:0,roleSessions:0,customerSessions:0};
      cache.exec('BEGIN; DELETE FROM meta');
      for(const spec of layout){
        if(legacy){
          await db.query('CREATE TABLE '+spec.table+' ('+spec.schema+',PRIMARY KEY('+spec.pk+'))');
          await seed(db,legacy,spec);
        }
        counts[spec.name]=await hydrate(db,cache,legacy,spec,open,review);
        if(saved)requireState(saved.counts[spec.name]===counts[spec.name],'V2_STATE_INCOMPLETE');
      }
      checkSource(cache,hash,origin);
      cache.exec('COMMIT');
      if(legacy)await db.query('INSERT INTO v2.state_manifest(singleton,migration,binding,counts) VALUES(true,$1,$2,$3)',
        [migration,stamp,counts]);
      return {summary:{phase:legacy?'imported':'restored',counts,batch:Number(saved?.batch||0),review},
        marker,migration,bound};
    });
  }finally{legacy?.close()}
}

// TEMP triggers participate in the same transactions as the read model, also
// catching profile cleanup on session deletion. Only committed keys are read.
function tracking(local:LocalDb){
  local.exec('CREATE TEMP TABLE dirty(t INTEGER, a, b)');
  const access=layout.map(({name,fields,keys},t)=>{
    for(const action of ['INSERT','UPDATE','DELETE']){
      const src=action==='DELETE'?'old':'new';
      local.exec('CREATE TEMP TRIGGER track_'+t+'_'+action+' AFTER '+action+' ON '+name+
        ' BEGIN INSERT INTO dirty VALUES('+t+','+src+'.'+keys[0]+','+(keys[1]?src+'.'+keys[1]:'null')+'); END');
    }
    return local.prepare('SELECT '+fields+' FROM '+name+' WHERE '+keys.map((k:string)=>k+'=?').join(' AND '));
  });
  const keys=local.prepare('SELECT DISTINCT t,a,b FROM dirty');
  const clear=local.prepare('DELETE FROM dirty');
  const dirty=local.prepare('SELECT 1 FROM dirty LIMIT 1');
  return {
    dirty:()=>!!dirty.get(),
    take(){
      const batch:Batch=new Map();
      for(const {t,a,b} of keys.all() as {t:number;a:SQLInputValue;b:SQLInputValue}[]){
        const spec=layout[t]!,ids=spec.keys.length===2?[a,b]:[a];
        const row=access[t]!.get(...ids);
        if(!batch.has(spec))batch.set(spec,{save:[],remove:[],
          count:local.prepare('SELECT count(*) n FROM '+spec.name).get()!.n as number});
        const changes=batch.get(spec)!;
        if(row)changes.save.push(row);
        else changes.remove.push(ids);
      }
      clear.run();
      return batch;
    }
  };
}
// A small watermark on the volume prevents accepting a stale PG restore
// silently. It contains no profile or order content. If interrupted between
// COMMIT and rename the database may be newer, never the reverse.
function mark(marker:string,migration:string,batch:number){
  const temp=marker+'.new';
  fs.writeFileSync(temp,JSON.stringify({migration,batch}),{mode:0o600,flush:true});
  fs.renameSync(temp,marker);
}
async function persist(db:Db,batch:Batch,migration:string){
  const counts:Record<string,number>={};
  for(const [spec,{save,remove,count}] of batch){
    counts[spec.name]=count;
    for(const ids of remove)await db.query('DELETE FROM '+spec.table+' WHERE '+
      spec.keys.map((k:string,i:number)=>k+'=$'+(i+1)).join(' AND '),ids);
    for(let i=0;i<save.length;i+=100)await put(db,spec,save.slice(i,i+100),true);
  }
  const result=await db.query('UPDATE v2.state_manifest SET counts=counts||$2::jsonb,batch=batch+1,updated_at=now() WHERE singleton AND migration=$1',[migration,counts]);
  requireState(result.rowCount===1);
}

async function attach(db:ClientConnection,{file,secret,origin,destination,live=false,onFatal}:Config&{onFatal?:()=>void}){
  let cache!:LocalDb,store:ReturnType<typeof openStore>|undefined,failed=false,closed=false,timer: NodeJS.Timeout | undefined;
  const fatal=()=>{
    if(failed||closed)return;
    failed=true;
    clearInterval(timer);
    onFatal?.();
  };
  db.on('error',fatal);
  db.on('end',fatal);
  try{
    const lock=await db.query<{ok:boolean}>('SELECT pg_try_advisory_lock(17492673,217) AS ok');
    requireState(lock.rows[0]!.ok,'V2_STATE_BUSY');
    store=openStore(':memory:',secret,{onProjection:database=>{cache=database}});
    const {summary,marker,migration,bound}=await bootstrap(db,cache,{file,secret,origin,destination,live});
    if(!bound||bound.batch!==summary.batch)mark(marker,migration,summary.batch);
    const queue=tracking(cache);
    let tail:Promise<void>|null=null,atomic:Promise<void>|null=null;
    function confirmed(batch:Batch){
      mark(marker,migration,++summary.batch);
      for(const [spec,change] of batch)summary.counts[spec.name]=change.count;
    }
    function drain():Promise<void|null>|null{
      if(failed||closed)throw Error('V2_STATE_OFFLINE');
      if(atomic)return atomic.then(drain);
      if(!queue.dirty())return tail;
      const batch=queue.take();
      const after=tail||Promise.resolve();
      const write=after.then(async()=>{
        await transaction(db,()=>persist(db,batch,migration));
        confirmed(batch);
      });
      tail=write;
      write.then(()=>{
        if(tail===write)tail=null;
      },fatal);
      return write;
    }
    // Serialize the staff audit and the encrypted settings change on the
    // owning connection. The synchronous projection changes only after all
    // authorization and revision checks. Other requests wait for COMMIT.
    function withProfile<T>(work:(db:Db)=>Promise<T>,apply:(result:T)=>void):Promise<T>{
      if(atomic)return atomic.then(()=>withProfile(work,apply));
      const prior=drain();
      let projected=false,batch:Batch;
      const run=Promise.resolve(prior).then(()=>transaction(db,async()=>{
        const result=await work(db);
        apply(result);
        projected=true;
        batch=queue.take();
        await persist(db,batch,migration);
        return result;
      })).then(result=>{confirmed(batch);return result});
      atomic=run.then(()=>{atomic=null},()=>{atomic=null;if(projected)fatal()});
      return run;
    }
    // Background scans do not have an HTTP response to wait on.
    timer=setInterval(()=>{if(!failed&&!closed&&!atomic)drain()},1000);
    timer.unref();
    const close=store.close;
    return Object.assign(store,{summary,drain,withProfile,available:()=>!failed&&!closed,
      async close(){
        clearInterval(timer);
        try{if(!failed)await drain()}
        finally{closed=true;close();await db.end().catch(()=>{})}
      }});
  }catch(e){
    closed=true;
    store?.close();
    await db.end().catch(()=>{});
    throw e;
  }
}
async function create(env: NodeJS.ProcessEnv,snapshot: Manifest,file: string,onFatal: () => void){
  requireState(target.mode(env)==='v2'&&snapshot?.destination===require('./source.cts').sourceId(env.SHADOW_LIVE_URL));
  return attach(await target.openClient(env),{file,secret:env.SHADOW_KEY!,origin:snapshot.origin,
    destination:snapshot.destination,onFatal,live:env.V2_ORDER_MODE==='live'&&require('./publicHost.mts').production(env)});
}
const api={create,attach};
export type Summary=Awaited<ReturnType<typeof bootstrap>>['summary'];
export type Module=typeof api;
module.exports=api;
