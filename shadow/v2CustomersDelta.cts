'use strict';
import type { Db } from './v2Types.cts';

const {projection,quote}:import('./v2Import.cts').Module=require('./v2Import.cts');
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {tables}:import('./v2Tables.cts').Module=require('./v2Tables.cts');
const {normalize}:typeof import('./phoneRules.mts')=require('./phoneRules.mts');
type Table='users'|'archive_contacts'|'archive_contact_addresses';
type Row=Record<string,string|number|boolean|null>;
type Stats={added:number;changed:number;local:number;fields:Record<string,number>;conflicts:number;reasons:Record<string,number>};
type Change={table:Table;before:Row|undefined;after:Row};
const stats=():Stats=>({added:0,changed:0,local:0,fields:{},conflicts:0,reasons:{}});
function conflict(s:Stats,reason:string){
  s.conflicts++;
  s.reasons[reason]=(s.reasons[reason]||0)+1;
}
function check(ok:unknown):asserts ok{if(!ok)throw Error('V2_CUSTOMERS_INVALID')}
const empty=(v:unknown)=>v==null||typeof v==='string'&&!v.trim();
const identity=(name:Table)=>name==='archive_contact_addresses'?'source_order_id':'id';
const changed=(a:Row,b:Row)=>Object.keys(a).filter(k=>a[k]!==b[k]);

// Use the original import projection only on V1. V2 can contain local changes
// and has ordinary indexes, so never assume that an id is unique there.
async function compare(src:Db,dst:Db,name:Table,s:Stats,mask=false){
  const spec=tables[name],key=identity(name);
  const left=await projection(src,name,spec,()=>{});
  const right=await projection(dst,name,spec,()=>{},false);
  check(left&&right&&left.defs.join()===right.defs.join());
  async function read(db:Db,sql:string){
    const result=new Map<number,Row>();
    const record=mask?`to_jsonb(r)||jsonb_build_object('password_hash',sha256(convert_to(password_hash,'UTF8')))`:'to_jsonb(r)';
    for(const {value} of (await db.query<{value:Row}>(`SELECT ${record} AS value FROM (${sql}) r`)).rows){
      const id=value[key];
      check(typeof id==='number'&&Number.isSafeInteger(id)&&id>0);
      if(result.has(id))conflict(s,'duplicate_key');
      result.set(id,value);
    }
    return result;
  }
  const incoming=await read(src,left.sql),current=await read(dst,right.sql);
  const changes:Change[]=[];
  for(const [id,after] of incoming){
    const before=current.get(id);
    if(!before)s.added++;
    else{
      const fields=changed(before,after);
      if(!fields.length)continue;
      s.changed++;
      for(const key of fields)s.fields[key]=(s.fields[key]||0)+1;
    }
    changes.push({table:name,before,after});
  }
  const local=[...current].filter(([id])=>!incoming.has(id)).map(([,row])=>row);
  s.local=local.length;
  return {incoming,current,changes,local};
}
type Compared=Awaited<ReturnType<typeof compare>>;
const canonical=(u:Row)=>normalize(u.phone);
const role=(u:Row)=>u.is_admin?'admin':['breeder','owner','lead_manager','manager'].includes(String(u.role))?String(u.role):'other';
function occupied(rows:Map<number,Row>,value:Row){
  const issues=new Set<string>();
  const phone=canonical(value);
  for(const r of rows.values()){
    if(r.id===value.id)continue;
    const suffix='.'+role(r)+(r.desk_guest?'.guest':'.account');
    if(phone&&canonical(r)===phone)issues.add('phone'+suffix);
    if(value.staff_login&&String(r.staff_login||'').toLowerCase()===String(value.staff_login).toLowerCase())
      issues.add('staff_login'+suffix);
    if(value.desk_contact_id&&r.desk_contact_id===value.desk_contact_id)issues.add('desk_contact_id'+suffix);
  }
  return [...issues];
}

// V2 reserves ids in the same number space as V1. Never merge by a name
// or a phone, nor let an imported password mask a V2 account or reset.
type Iam={retired:boolean;cases:boolean};
async function optionalTables(db:Db){
  const {rows:[mode]}=await db.query<Iam>(`SELECT to_regclass('public.iam_retired_phones') IS NOT NULL AS retired,
    to_regclass('public.iam_identity_cases') IS NOT NULL AS cases`);
  check(mode);
  return mode;
}
async function checkUser(dst:Db,u:Row,iam:Iam){
  const keys=['v2.client_accounts','v2.desk_clients','v2.client_credentials','v2.client_applications'];
  const queries=keys.flatMap((table,i)=>[
    `SELECT '${table}.id' AS reason FROM ${table} WHERE ${i<2?'id':'user_id'}=$1`,
    `SELECT '${table}.phone' AS reason FROM ${table} WHERE phone=$2`]);
  for(const table of ['v2.access_reviews','v2.staff_contact_numbers',...(iam.retired?['public.iam_retired_phones']:[])])
    queries.push(`SELECT '${table}.phone' FROM ${table} WHERE phone=$2`);
  queries.push("SELECT 'public.verified_phones.phone' FROM public.verified_phones WHERE uid<>$1 AND phone=$2");
  if(iam.cases)queries.push("SELECT 'public.iam_identity_cases.phone' FROM public.iam_identity_cases WHERE decision IS NULL AND (phone=$2 OR old_phone=$2)");
  const {rows}=await dst.query<{reason:string}>(queries.join(' UNION '),[u.id,canonical(u)]);
  return rows.map(row=>row.reason);
}
function mergeKennel(before:Row,after:Row,s:Stats){
  if(before.kennel===after.kennel)return;
  if(empty(after.kennel)||String(before.kennel).startsWith(after.kennel+'; '))after.kennel=before.kennel!;
  else if(!empty(before.kennel))conflict(s,'kennel');
}

async function checkAddresses(src:Db,dst:Db,rows:Compared,contacts:Compared,s:Stats){
  const selection=await projection(src,'archive_orders',tables.archive_orders,()=>{});
  check(selection);
  // Orders will be applied later in this same transaction. Validate both
  // retained and new addresses against the *incoming* order and its owner.
  const projected=new Map(rows.current);
  for(const {before,after} of rows.changes){
    if(before){
      if(before.contact_id!==after.contact_id)conflict(s,'contact_id');
      if(before.source_hash!==after.source_hash)conflict(s,'source_hash');
      for(const k of ['city','street','flat','entrance','floor']){
        if(after[k]===before[k])continue;
        if(empty(after[k]))after[k]=before[k]!;
        else if(!empty(before[k]))conflict(s,k);
      }
    }
    projected.set(Number(after.source_order_id),after);
  }
  const ids=[...projected.keys()];
  const sources=await src.query<{id:number;phone:string;hash:string;signature:string}>(`WITH selected AS MATERIALIZED (
    SELECT id,ref,phones,data FROM (${selection.sql}) o WHERE id=ANY($1::int[]) AND cardinality(phones)=1)
    SELECT id,phones[1] AS phone,
    encode(sha256(convert_to(jsonb_build_array(ref,phones,data)::text,'UTF8')),'hex') AS signature,
    md5(jsonb_build_array(data->>'address',data->>'note',data->>'delivery',data->>'extra')::text) AS hash
    FROM selected WHERE NOT (data ? 'redacted')`,[ids]);
  const orders=new Map(sources.rows.map(row=>[row.id,row]));
  const changedIds=new Set(rows.changes.map(c=>Number(c.after.source_order_id)));
  // Unchanged historical rows with an already stale fingerprint stay
  // untouched and hidden by clientAddresses. Never bless them with a new
  // fingerprint. No exception for a local, incoming or enriched address.
  const oldIds=ids.filter(id=>rows.incoming.has(id)&&!changedIds.has(id)&&projected.get(id)?.source_hash!==orders.get(id)?.hash);
  const old=await dst.query<{id:number;signature:string}>(`SELECT id,
    encode(sha256(convert_to(jsonb_build_array(ref,phones,data)::text,'UTF8')),'hex') AS signature
    FROM public.archive_orders WHERE id=ANY($1::int[])`,[oldIds]);
  const saved=new Map(old.rows.map(r=>[r.id,r.signature]));
  check(saved.size===old.rows.length);
  const seen=new Set<string>();
  for(const [id,a] of projected){
    const c=contacts.incoming.get(Number(a.contact_id)),o=orders.get(id);
    if(!c||!o||c.phone!==o.phone)conflict(s,'owner');
    else if(a.source_hash!==o.hash&&o.signature!==saved.get(id))conflict(s,'source_hash');
    const key=JSON.stringify([a.contact_id,a.city,a.street,a.flat]);
    if(seen.has(key))conflict(s,'duplicate_address');
    seen.add(key);
  }
}

async function plan(src:Db,dst:Db,mask:boolean){
  check(src!==dst);
  const {rows:[mode]}=await src.query(`SELECT current_setting('transaction_read_only') AS ro,
    current_setting('transaction_isolation') AS isolation`);
  check(mode?.ro==='on'&&mode.isolation==='repeatable read');
  const iam=await optionalTables(src),copied=await optionalTables(dst);
  check(iam.retired===copied.retired&&iam.cases===copied.cases);
  const users={...stats(),accounts:{} as Record<string,number>},archive_contacts=stats(),archive_contact_addresses=stats();
  const people=await compare(src,dst,'users',users,mask);
  const contacts=await compare(src,dst,'archive_contacts',archive_contacts);
  const book=await compare(src,dst,'archive_contact_addresses',archive_contact_addresses);
  for(const row of people.local)if(row.source!=='staff-v2')conflict(users,'missing_source');
  for(const {before,after} of people.changes){
    if(before){
      // Staff credentials, access epochs and privileges require explicit
      // reconciliation. Customer name, city and email are V1-owned fields.
      const personal=!after.is_admin&&!after.staff_login&&after.role==='breeder';
      if(!personal||changed(before,after).some(k=>!['name','city','kennel','email'].includes(k)))
        conflict(users,'identity');
      mergeKennel(before,after,users);
    }else{
      if(after.role!=='breeder'||after.is_admin||after.staff_login||!canonical(after))conflict(users,'role');
      const flags=[...occupied(people.current,after).map(x=>'dst.users.'+x),
        ...occupied(people.incoming,after).map(x=>'src.users.'+x),...await checkUser(dst,after,iam)];
      if(flags.length){
        conflict(users,'account');
        flags.push('new.'+role(after)+(after.desk_guest?'.guest':'.account'));
        for(const key of flags)users.accounts[key]=(users.accounts[key]||0)+1;
      }
      if(after.desk_contact_id&&contacts.incoming.get(Number(after.desk_contact_id))?.phone!==canonical(after))
        conflict(users,'contact_id');
    }
  }
  for(const _ of contacts.local)conflict(archive_contacts,'missing_source');
  for(const {before,after} of contacts.changes){
    if(before){
      if(before.phone!==after.phone)conflict(archive_contacts,'identity');
      mergeKennel(before,after,archive_contacts);
    }else if(occupied(contacts.current,after).length||occupied(contacts.incoming,after).length)conflict(archive_contacts,'duplicate_phone');
  }
  await checkAddresses(src,dst,book,contacts,archive_contact_addresses);
  const conflicts=users.conflicts+archive_contacts.conflicts+archive_contact_addresses.conflicts;
  return {report:{users,archive_contacts,archive_contact_addresses,conflicts},
    changes:[...contacts.changes,...people.changes,...book.changes].filter(c=>!c.before||changed(c.before,c.after).length)};
}
async function audit(src:Db,dst:Db){
  try{return (await plan(src,dst,true)).report}
  catch(error){
    // Do not pass PostgreSQL detail, parameters or query text to diagnostics.
    const code=error instanceof Error&&'code' in error?error.code:null;
    const safe=typeof code==='string'&&/^[0-9A-Z]{5}$/.test(code)?{code}:{};
    throw Object.assign(Error('V2_CUSTOMERS_INVALID'),safe);
  }
}

// Caller owns both transactions, checks the snapshot bindings, and stops
// application writes beforehand. Never commit or update a V1 connection.
async function apply(src:Db,dst:Db){
  await dst.query('SAVEPOINT customers_delta');
  try{
    await ledger.lock(dst);
    const state=await ledger.status(dst);
    check(!state.activated&&state.consistent&&!state.lastId);
    await dst.query('SELECT pg_advisory_xact_lock(915345, 2)');
    await dst.query('LOCK TABLE public.users,public.archive_contacts,public.archive_contact_addresses IN SHARE ROW EXCLUSIVE MODE');
    const unsafe=await dst.query(`SELECT FROM pg_catalog.pg_class c WHERE c.relnamespace='public'::regnamespace
      AND c.relname IN ('users','archive_contacts','archive_contact_addresses')
      AND (c.relkind<>'r' OR c.relhasrules OR c.relhastriggers OR c.relhassubclass)`);
    check(unsafe.rowCount===0);
    const {report,changes}=await plan(src,dst,false);
    if(report.conflicts)throw Error('V2_CUSTOMERS_CONFLICT');
    for(const {table,before,after} of changes){
      const path='public.'+table;
      const data=`jsonb_populate_record(NULL::${path},$1::jsonb)`;
      const names=Object.keys(after).map(quote).join(',');
      const result=await dst.query<{same:boolean}>(before?
        `UPDATE ${path} t SET (${names})=(SELECT ${names} FROM ${data})
          WHERE t.${identity(table)}=$3 AND to_jsonb(t)=$2::jsonb RETURNING to_jsonb(t)=$1::jsonb AS same`:
        `INSERT INTO ${path} AS t (${names}) SELECT ${names} FROM ${data} RETURNING to_jsonb(t)=$1::jsonb AS same`,
        before?[JSON.stringify(after),JSON.stringify(before),before[identity(table)]]:[JSON.stringify(after)]);
      check(result.rowCount===1&&result.rows[0]?.same);
    }
    await dst.query('RELEASE SAVEPOINT customers_delta');
    return report;
  }catch(e){
    await dst.query('ROLLBACK TO SAVEPOINT customers_delta');
    await dst.query('RELEASE SAVEPOINT customers_delta');
    throw Error(e instanceof Error&&e.message==='V2_CUSTOMERS_CONFLICT'?e.message:'V2_CUSTOMERS_INVALID');
  }
}
const api={audit,apply};
export type Module=typeof api;
module.exports=api;
