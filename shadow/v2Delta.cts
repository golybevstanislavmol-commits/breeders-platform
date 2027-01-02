'use strict';
import type { Db } from './v2Types.cts';

const {projection,copyRows,quote}:import('./v2Import.cts').Module=require('./v2Import.cts');
const {tables}:import('./v2Tables.cts').Module=require('./v2Tables.cts');
const {manifest}:import('./v2Database.cts').Module=require('./v2Database.cts');
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');

// The V1 payment link's private PK (code) never leaves V1. bank_number is
// UNIQUE NOT NULL there. Its association with the order must also be stable.
const keys={
  orders:['id'],order_events:['id'],ut_orders:['order_id'],ut_payment_snapshots:['ref'],
  ut_payment_sync:['singleton'],order_payment_checks:['order_id'],order_payment_links:['bank_number'],
  order_payment_pages:['order_id'],archive_orders:['id'],products:['id'],onec_series:['id'],
  onec_series_stock:['item','variant','warehouse']
} satisfies Partial<Record<keyof typeof tables,string[]>>;
type Name=keyof typeof keys;
type Binding={origin:string;destination:string;guestIds?:ReadonlyMap<number,number>};
type Plan={name:Name;selection:NonNullable<Awaited<ReturnType<typeof projection>>>;temp:string;count:number};
type Counts={count:number;inserted:number;updated:number;addedColumns:string[]};
const names=Object.keys(keys) as Name[];
const noop=()=>{};
const check=(ok:unknown,code:string)=>{if(!ok)throw new Error(code)};

async function guard(src:Db,dst:Db,{origin,destination}:Binding){
  check(src!==dst&&origin!==destination&&[origin,destination].every(x=>/^[0-9a-f]{64}$/.test(x)),'binding');
  const {rows:[mode]}=await src.query(`SELECT current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS iso`);
  check(mode?.ro==='on'&&mode.iso==='repeatable read','source_mode');
  const {rows:[isolation]}=await dst.query('SHOW transaction_isolation');
  check(isolation?.transaction_isolation==='read committed','destination_mode');
  await dst.query('SELECT pg_advisory_xact_lock(867021)');
  await dst.query('LOCK TABLE v2.snapshot IN SHARE MODE');
  const snapshot=await manifest(dst);
  check(snapshot.origin===origin&&snapshot.destination===destination,'binding');
  await ledger.lock(dst);
  await dst.query('LOCK TABLE v2.orders IN SHARE ROW EXCLUSIVE MODE');
  const state=await ledger.status(dst);
  check(!state.activated&&!state.lastId&&state.consistent,'activated');
}

async function stage(src:Db,dst:Db,name:Name):Promise<Plan>{
  const selection=await projection(src,name,tables[name],noop);
  if(!selection||!keys[name].every(k=>selection.names.includes(k)))throw Error('schema');
  const temp='pg_temp.'+quote('ll_delta_'+name);
  const archive=name==='archive_orders'?', UNIQUE ("ref"), CHECK ("ref" IS NOT NULL)':'';
  await dst.query(`CREATE TEMP TABLE ${temp} (${selection.defs.join(',')},
    PRIMARY KEY (${keys[name].map(quote).join(',')})${archive}) ON COMMIT DROP`);
  const count=await copyRows(src,dst,selection.sql,temp,name,noop);
  const {rows:[total]}=await src.query('SELECT count(*)::int AS n FROM '+selection.path);
  check(count===total?.n,'source_count');
  await dst.query('ANALYZE '+temp);
  return {name,selection,temp,count};
}

// Re-key only the incoming orders of verified, login-less guests. The map
// is supplied by customers.guestIds under the same transaction's locks.
// Match every order to an exact id and phone, not just a set of buyers.
async function buyers(src:Db,dst:Db,orders:Plan,guestIds:ReadonlyMap<number,number>=new Map()){
  if(guestIds.size){
    const from=[...guestIds.keys()],to=[...guestIds.values()];
    check(new Set(to).size===from.length&&from.every((id,i)=>Number.isInteger(id)&&id>0&&
      Number.isInteger(to[i])&&to[i]!>id&&!guestIds.has(to[i]!)),'guest_map');
    const already=await src.query('SELECT FROM public.users WHERE id=ANY($1::int[]) LIMIT 1',[to]);
    check(already.rowCount===0,'guest_overlap');
    await dst.query(`UPDATE ${orders.temp} o SET user_id=m.new_id
      FROM unnest($1::int[],$2::int[]) m(old_id,new_id) WHERE o.user_id=m.old_id`,[from,to]);
  }
  const sql=(path:string)=>`SELECT o.id,o.user_id AS uid,
      sha256(convert_to(nullif(u.phone,''),'UTF8')) AS phone,
      (u.desk_guest AND u.role='breeder' AND NOT u.is_admin AND u.staff_login IS NULL
        AND u.source='manager' AND u.password_hash='!' AND u.phone ~ '^7[0-9]{10}$') AS guest
    FROM ${path} o LEFT JOIN public.users u ON u.id=o.user_id
    WHERE o.user_id IS NOT NULL ORDER BY o.id`;
  type Customer={id:number;uid:number;phone:Buffer|null;guest:boolean};
  const left=await src.query<Customer>(sql('public.orders'));
  const right=await dst.query<Customer>(sql(orders.temp));
  check(left.rows.length===right.rows.length&&left.rows.every(({id,uid,phone,guest},i)=>{
    const row=right.rows[i],mapped=guestIds.get(uid);
    return row&&id===row.id&&(mapped??uid)===row.uid&&(mapped==null||guest&&row.guest)&&
      phone&&row.phone&&phone.equals(row.phone);
  }),'buyer');
}

async function merge(dst:Db,{name,selection,temp,count}:Plan):Promise<Counts>{
  const {names:cols,defs,path}=selection;
  const existing=await projection(dst,name,tables[name],noop,false);
  if(!existing)throw Error('schema');
  for(const [i,k] of existing.names.entries()){
    check(existing.defs[i]===defs[cols.indexOf(k)],'schema');
  }
  const addedColumns=cols.filter(k=>!existing.names.includes(k));
  if(addedColumns.length){
    check(name==='orders','schema');
    await dst.query(`ALTER TABLE ${path} ${addedColumns.map(k=>'ADD COLUMN '+defs[cols.indexOf(k)]).join(',')}`);
  }
  const key=keys[name],match=key.map(k=>'t.'+quote(k)+'=p.'+quote(k)).join(' AND ');
  const absent='p.'+quote(key[0]!)+' IS NULL';
  // No DELETE, orphaning, key reassignment or implicit recreation of orders.
  const linked=name==='orders'?'user_id':name==='archive_orders'?'ref':
    name==='order_payment_links'||name==='order_events'?'order_id':null;
  const conflict=linked?' OR t.'+quote(linked)+' IS DISTINCT FROM p.'+quote(linked):'';
  const {rows:[before]}=await dst.query(`SELECT count(*)::int AS n,
    count(*) FILTER (WHERE ${absent}${conflict})::int AS conflicts
    FROM ${path} t LEFT JOIN ${temp} p ON ${match}`);
  check(before?.conflicts===0,'missing_or_reassigned');
  if(cols.includes('order_id')){
    const {rowCount}=await dst.query(`SELECT 1 FROM ${temp} p
      WHERE NOT EXISTS(SELECT FROM public.orders o WHERE o.id=p.order_id) LIMIT 1`);
    check(rowCount===0,'orphan');
  }
  const fields=(alias:string)=>cols.map(k=>alias+'.'+quote(k)).join(',');
  const changed=`to_jsonb(ROW(${fields('t')}))::text IS DISTINCT FROM to_jsonb(ROW(${fields('p')}))::text`;
  const update=cols.filter(k=>!key.includes(k)).map(k=>quote(k)+'=p.'+quote(k)).join(',');
  const updated=await dst.query(`UPDATE ${path} t SET ${update} FROM ${temp} p WHERE ${match} AND ${changed}`);
  const added=await dst.query(`INSERT INTO ${path} (${cols.map(quote).join(',')})
    SELECT ${fields('p')} FROM ${temp} p WHERE NOT EXISTS(SELECT FROM ${path} t WHERE ${match})`);
  // A target can lack PK constraints. A full outer join checks multiplicity,
  // including a duplicate in V2 offset by a missing key, as well as contents.
  const {rows:[after]}=await dst.query(`SELECT count(*)::int AS n,
    count(*) FILTER (WHERE ${absent} OR t.${quote(key[0]!)} IS NULL OR ${changed})::int AS conflicts
    FROM ${path} t FULL JOIN ${temp} p ON ${match}`);
  const inserted=added.rowCount;
  if(inserted==null||updated.rowCount==null||after?.n!==count||after.conflicts!==0||
    Number(before?.n)+inserted!==count)throw Error('verification');
  await dst.query('DROP TABLE '+temp);
  return {count,inserted,updated:updated.rowCount,addedColumns};
}

// Caller owns both transactions and passes sourceId() for the actual two
// endpoints. In particular only the caller may commit, after its other checks.
async function apply(src:Db,dst:Db,binding:Binding){
  let step='guard';
  try{
    // SAVEPOINT also prevents accidental use on an autocommit client.
    await dst.query('SAVEPOINT ll_projection_delta');
    await guard(src,dst,binding);
    const plans:Plan[]=[];
    for(const name of names){
      step='stage.'+name;
      plans.push(await stage(src,dst,name));
    }
    step='lock';
    await dst.query('LOCK TABLE public.users IN SHARE MODE');
    await dst.query('LOCK TABLE '+plans.map(p=>p.selection.path).join(',')+' IN SHARE ROW EXCLUSIVE MODE');
    // The projection made by copyOnce is inert. Never run a new trigger,
    // rewrite rule or inherited write on a table of unverified provenance.
    const {rowCount}=await dst.query(`SELECT FROM pg_class c WHERE c.relnamespace='public'::regnamespace
      AND c.relname=ANY($1::text[]) AND (c.relkind<>'r' OR c.relhasrules OR c.relhastriggers OR c.relhassubclass)`,[names]);
    check(rowCount===0,'unsafe_schema');
    step='buyers';
    await buyers(src,dst,plans[0]!,binding.guestIds);
    const report={} as Record<Name,Counts>;
    for(const plan of plans){
      step='merge.'+plan.name;
      report[plan.name]=await merge(dst,plan);
    }
    step='ledger';
    const state=await ledger.status(dst);
    check(!state.activated&&state.consistent&&state.importedNumber,'ledger');
    await dst.query('RELEASE SAVEPOINT ll_projection_delta');
    return {lastKM:state.importedNumber,tables:report};
  }catch{
    await dst.query('ROLLBACK TO SAVEPOINT ll_projection_delta').catch(()=>{});
    throw Error('V2_DELTA_'+step);
  }
}
const api={apply};
export type Module=typeof api;
module.exports=api;
