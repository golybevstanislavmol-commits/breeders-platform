'use strict';
import type { Row, Db, Connect, Snapshot } from './serverTypes.cts';
// The public schema on V2 is the immutable snapshot. The editor and all
// public pages use ll_sites, never a pool or a table from the old web app.
const fs: typeof import('node:fs')=require('node:fs');
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const source=require('./source.cts');
const database=require('./v2Database.cts');
const schemas=['kennels','offspring-and-calendar','multiple-kennels'];
const ddl=schemas.map(n=>fs.readFileSync(__dirname+'/../src/db/'+n+'.sql','utf8')).join('\n');
const search='SET search_path=ll_sites,pg_catalog';
const tables=['kennel_sites','animals','site_litters','offspring','photos'];

async function transfer(src: Db,dst: Row,table: string){
  // Copy precisely the fields declared in the clean destination schema.
  // A private buyer inquiry and internal notes are not part of a site.
  const {rows:fields}=await dst.query(`SELECT attname AS k FROM pg_attribute WHERE attrelid=$1::regclass
    AND attnum>0 AND NOT attisdropped ORDER BY attnum`,['ll_sites.'+table]);
  const names=fields.map((f: Row)=>f.k).filter((k: string)=>k!=='inquiry_id'&&k!=='note');
  if(!tables.includes(table)||!names.includes('id')||names.some((k: string)=>!/^[a-z][a-z_]*$/.test(k)))throw Error('columns');
  const keys=names.map((k: string)=>'"'+k+'"').join(',');
  const row=names.map((k: string)=>'t."'+k+'"').join(',');
  const join=table==='kennel_sites'?'':' JOIN public.kennel_sites k ON k.id=t.kennel_id AND k.user_id=t.user_id';
  const photos=table==='photos';
  const signature=photos?'id,encode(sha256(data),\'hex\') AS full_hash,encode(sha256(thumb),\'hex\') AS thumb_hash':'id';
  await src.query(`DECLARE ll_copy NO SCROLL CURSOR FOR SELECT row_to_json(r)::text AS payload,
      ${signature} FROM (SELECT ${row} FROM public.${table} t${join} ORDER BY t.id) r`);
  let n=0;
  for(;;){
    const {rows}=await src.query('FETCH FORWARD '+(photos?4:100)+' FROM ll_copy');
    if(!rows.length)break;
    const copied=await dst.query(`INSERT INTO ll_sites.${table} (${keys}) SELECT ${keys} FROM
      json_populate_recordset(NULL::ll_sites.${table},$1::json) RETURNING ${signature}`,
      ['['+rows.map((r: Row)=>r.payload).join(',')+']']);
    const byId=new Map<number, Row>(copied.rows.map((r: Row)=>[r.id,r]));
    if(byId.size!==rows.length||rows.some((r: Row)=>!byId.has(r.id)||photos&&
      (r.full_hash!==byId.get(r.id)!.full_hash||r.thumb_hash!==byId.get(r.id)!.thumb_hash)))throw Error('mismatch');
    n+=rows.length;
  }
  await src.query('CLOSE ll_copy');
  const {rows:[origin]}=await src.query(`SELECT count(*)::int AS n FROM public.${table}`);
  if(!origin||origin.n!==n)throw Error('sites_incomplete');
  const {rows:[check]}=await dst.query(`SELECT count(*)::int AS n FROM ll_sites.${table}`);
  if(check.n!==n)throw Error('count');
  await dst.query(`SELECT setval(pg_get_serial_sequence('ll_sites.${table}','id'),
    greatest(coalesce(max(id),0)+1,1),false) FROM ll_sites.${table}`);
  return n;
}
// The original snapshot did not record which consent a visitor accepted.
// Only new submissions carry evidence. Never infer consent for older rows.
async function consentColumns(dst: Row){
  await dst.query(`ALTER TABLE ll_sites.inquiries
    ADD COLUMN IF NOT EXISTS consent_version text,
    ADD COLUMN IF NOT EXISTS consent_at timestamptz,
    ADD COLUMN IF NOT EXISTS consent_kennel_title text,
    ADD COLUMN IF NOT EXISTS consent_owner_id integer`);
}
async function install(dst: Db,read: Connect | null){
  await dst.query('BEGIN');
  try{
    await dst.query('SELECT pg_advisory_xact_lock(867029)');
    const prior=await dst.query("SELECT to_regclass('ll_sites.import_state') AS present");
    if(prior.rows[0]!.present){
      const {rows:[record]}=await dst.query('SELECT counts FROM ll_sites.import_state WHERE singleton AND version=1');
      if(!record)throw Error('sites_manifest');
      await consentColumns(dst);
      await dst.query('COMMIT');
      return record.counts;
    }
    if(!read)throw Error('sites_source_required');
    await dst.query('CREATE SCHEMA ll_sites');
    await dst.query('SET LOCAL search_path=ll_sites,pg_catalog');
    await dst.query(`CREATE TABLE users(id integer PRIMARY KEY, name text, kennel text, city text, breeds text,
      trial text UNIQUE, CHECK ((id<0)=(trial IS NOT NULL)));
      CREATE SEQUENCE trial_ids AS integer INCREMENT BY -1 START -1 MAXVALUE -1;
      INSERT INTO users(id,name,kennel,city) SELECT id,name,kennel,city FROM public.users u
      WHERE id>0 AND to_jsonb(u)->>'home_closed_at' IS NULL AND NOT desk_guest;
      ${ddl}`);
    await consentColumns(dst);
    const counts: Row={};
    await read(async (src: Db)=>{
      const {rows:[mode]}=await src.query("SELECT current_setting('transaction_read_only') AS ro, current_setting('transaction_isolation') AS iso");
      if(src===dst||!mode||mode.ro!=='on'||mode.iso!=='repeatable read')throw Error('source_mode');
      // An ID must still belong to the same verified account on both sides.
      const owners=await src.query(`SELECT DISTINCT u.id,u.phone FROM public.users u JOIN public.kennel_sites s ON u.id=s.user_id`);
      const accounts=await dst.query('SELECT u.id,u.phone FROM public.users u JOIN ll_sites.users s ON s.id=u.id WHERE u.id=ANY($1::int[])',[owners.rows.map((r: Row)=>r.id)]);
      const verified=new Map(accounts.rows.map((r: Row)=>[r.id,r.phone]));
      if(owners.rows.some((r: Row)=>!r.phone||verified.get(r.id)!==r.phone))throw Error('sites_owner_changed');
      for(const name of tables)counts[name]=await transfer(src,dst,name);
      const {rows:[facts]}=await src.query('SELECT count(*) FILTER (WHERE published)::int AS published FROM public.kennel_sites');
      const {rows:[state]}=await dst.query(`SELECT count(*) FILTER (WHERE published)::int AS published,
        count(*) FILTER (WHERE cover_key IS NOT NULL AND cover_key<>'' AND NOT EXISTS
          (SELECT FROM photos p WHERE p.key=k.cover_key AND p.kennel_id=k.id))::int AS missing FROM kennel_sites k`);
      if(!state||!facts||state.published!==facts.published||state.missing)throw Error('sites_cover');
      counts.published=state.published;
    });
    await dst.query(`CREATE TABLE import_state(singleton boolean PRIMARY KEY CHECK(singleton),version integer NOT NULL,
      counts jsonb NOT NULL,imported_at timestamptz NOT NULL DEFAULT now())`);
    await dst.query('INSERT INTO import_state(singleton,version,counts) VALUES(true,1,$1)',[counts]);
    await dst.query('COMMIT');
    return counts;
  }catch(error){await dst.query('ROLLBACK');throw error}
}

function create(env: NodeJS.ProcessEnv,snapshot: Snapshot){
  if(database.mode(env)!=='v2'||!snapshot||snapshot.destination!==source.sourceId(env.SHADOW_LIVE_URL))throw Error('sites_destination');
  let state: {ready:boolean;reason?:string}={ready:false};
  const run=(fn: Row)=>database.connect(env,fn);
  async function start(){
    const url=env.LL_SITE_IMPORT_URL;
    let detail;
    const read: Connect | null=url&&url!=='off'?async (fn: (db: Db) => Promise<unknown>)=>{
      if(source.sourceId(url)!==snapshot.origin||source.connection(url).host!=='postgres.railway.internal')throw Error('sites_source');
      return source.readOnly(url,undefined,async (src: Db)=>{
        try{return await fn(src)}catch(cause){const e=cause as Error & Row;detail=e.message;throw e}
      });
    }:null;
    try{state={ready:true,...await run((db: Db)=>install(db,read))}}
    catch(cause){const e=cause as Error & Row;
      const code=detail||e.message;
      const reason=['sites_source_required','sites_owner_changed','sites_cover','sites_source','sites_manifest','sites_incomplete'].includes(code)?code:'sites_copy';
      state={ready:false,reason};
      console.error('Kennel site setup: '+reason);
    }
  }
  const connect=(fn: (db: Db) => Promise<unknown>)=>run(async (db: Db)=>{
    if(!state.ready)throw Error('sites_unavailable');
    await db.query(search);
    return fn(db);
  });
  async function trial(key: string){
    // Test accounts are isolated from existing sites and later credentials.
    const value=createHash('sha256').update(key).digest('hex');
    return connect(async (db: Db)=>{
      const found=await db.query('SELECT id FROM users WHERE trial=$1',[value]);
      if(found.rows.length)return found.rows[0]!.id;
      const saved=await db.query(`INSERT INTO users(id,trial,name) VALUES(nextval('trial_ids'),$1,'Заводчик')
        ON CONFLICT(trial) DO UPDATE SET trial=excluded.trial RETURNING id`,[value]);
      return saved.rows[0]!.id;
    });
  }
  return {connect,trial,start,health:()=>state};
}
module.exports={install,create};
