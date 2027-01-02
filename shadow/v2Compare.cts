'use strict';
import type { Db, Env } from './v2Types.cts';
import type { Table } from './v2Tables.cts';

const source:import('./source.cts').Module=require('./source.cts');
const target:import('./v2Database.cts').Module=require('./v2Database.cts');
const ledger:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {projection}:import('./v2Import.cts').Module=require('./v2Import.cts');
const {tables}:import('./v2Tables.cts').Module=require('./v2Tables.cts');
type Selection=Awaited<ReturnType<typeof projection>>;
type Digest={k:Buffer;h:Buffer};
type Difference={method:'key'|'multiset'|'absent';schemaChanged:boolean;
  sourceOnly:number;targetOnly:number;changed:number;equal:number};

// V2 imports no PK constraints. A source index or an arbitrary first column
// is not evidence of identity. Fall back to counting copies of each whole row
// when the original primary key is not available in the projection.
async function primaryKey(src:Db,selection:Selection,spec:Table){
  if(!selection)return [];
  const {rows}=await src.query<{name:string}>(`SELECT a.attname AS name
    FROM pg_constraint c CROSS JOIN LATERAL unnest(c.conkey) WITH ORDINALITY k(attnum,pos)
    JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.attnum
    WHERE c.conrelid=$1::regclass AND c.contype='p' ORDER BY k.pos`,[selection.path]);
  const keys=rows.map(r=>r.name);
  return keys.every(key=>selection.names.includes(key)&&!spec.select?.[key])?keys:[];
}

// Hash inside PostgreSQL. Keep the database representation of numeric, bigint,
// JSON and datetimes. No names, contacts, hashes of passwords or raw keys leave
// the database. Bytea has the same byte ordering in both databases and Node.
async function* records(db:Db,selection:Selection,keys:string[]){
  if(!selection)return;
  const hash=(expr:string)=>`sha256(convert_to((${expr})::text,'UTF8'))`;
  const key=keys.length?hash('jsonb_build_array('+keys.map(k=>'p."'+k+'"').join(',')+')'):'NULL::bytea';
  await db.query(`DECLARE v2_compare NO SCROLL CURSOR FOR
    SELECT ${key} AS k,${hash('to_jsonb(p)')} AS h FROM (${selection.sql}) p ORDER BY k,h`);
  for(;;){
    const {rows}=await db.query<Digest>('FETCH FORWARD 512 FROM v2_compare');
    if(!rows.length)break;
    for(const row of rows)yield {k:row.k??row.h,h:row.h};
  }
  await db.query('CLOSE v2_compare');
}

async function compareTable(src:Db,dst:Db,name:string,spec:Table){
  const left=await projection(src,name,spec,()=>{});
  const right=await projection(dst,name,spec,()=>{},false);
  const keys=await primaryKey(src,left,spec);
  const diff:Difference={
    method:!left&&!right?'absent':keys.length?'key':'multiset',
    schemaChanged:left?.defs.join()!==right?.defs.join(),
    sourceOnly:0,targetOnly:0,changed:0,equal:0
  };
  if(right&&keys.some(k=>!right.names.includes(k)))throw Error('fields');
  const a=records(src,left,keys),b=records(dst,right,keys);
  let x=(await a.next()).value,y=(await b.next()).value;
  // Match equal copies first, even for duplicate keys on the projection side.
  // A changed row is counted once regardless of how often it was edited.
  while(x||y){
    const k=x&&(!y||x.k.compare(y.k)<=0)?x.k:y!.k;
    let add=0,remove=0;
    while(x?.k.equals(k)||y?.k.equals(k)){
      const order=!x?.k.equals(k)?1:!y?.k.equals(k)?-1:x.h.compare(y.h);
      if(order===0)diff.equal++;
      else if(order<0)add++;
      else remove++;
      if(order<=0)x=(await a.next()).value;
      if(order>=0)y=(await b.next()).value;
    }
    const changed=Math.min(add,remove);
    diff.changed+=changed;
    diff.sourceOnly+=add-changed;
    diff.targetOnly+=remove-changed;
  }
  return diff;
}

async function orders(db:Db){
  const {rows}=await db.query<{state:string;count:number;highest:number}>(`
    SELECT CASE WHEN status IN ('new','confirmed','shipped','delivered','cancelled')
      THEN status ELSE 'other' END AS state,count(*)::integer AS count,max(id)::integer AS highest
    FROM public.orders GROUP BY 1 ORDER BY 1`);
  const max=Math.max(0,...rows.map(r=>r.highest));
  const {rows:[link]}=await db.query<{highest:number}>(`SELECT coalesce(max(order_id),0)::integer AS highest FROM public.ut_orders`);
  return {statuses:Object.fromEntries(rows.map(r=>[r.state,r.count])),
    lastKM:max>0?ledger.number(max):null,linksInRange:link!.highest<=max};
}

// A difference identifies current state, not its author. Both V1 and V2 can
// have legitimate edits since the snapshot. This is never a merge instruction.
async function compare(env:Env){
  const from=env.V1_COMPARE_URL,to=env.V2_COMPARE_URL;
  if(!from||!to)throw Error('configuration');
  const local=env.NODE_ENV==='test'&&[from,to].every(url=>source.connection(url).host==='127.0.0.1');
  if(!local&&target.mode({SHADOW_MODE:'mirror',SHADOW_IMPORT:'once',SHADOW_SOURCE_URL:from,
    SHADOW_LIVE_URL:to})!=='copy')throw Error('configuration');
  const origin=source.sourceId(from),destination=source.sourceId(to);
  if(origin===destination)throw Error('binding');
  return source.readOnly(to,env.V2_COMPARE_CA,async dst=>{
    const snapshot=await target.manifest(dst);
    if(snapshot.origin!==origin||snapshot.destination!==destination)throw Error('binding');
    return source.readOnly(from,env.V1_COMPARE_CA,async src=>{
      const v1=await orders(src),v2=await orders(dst),state=await ledger.status(dst);
      const details:Record<string,Difference>={};
      let same=true;
      for(const [name,spec] of Object.entries(tables)){
        const d=await compareTable(src,dst,name,spec);
        details[name]=d;
        if(d.schemaChanged||d.sourceOnly||d.targetOnly||d.changed)same=false;
      }
      const numberMatches=!!v1.lastKM&&v1.lastKM===state.importedNumber&&
        v1.linksInRange&&v2.linksInRange&&state.consistent;
      return {readOnly:true,importedAt:snapshot.imported_at,checkedAt:new Date(),
        same,numberMatches,activated:state.activated,lastIssued:state.lastNumber,v1,v2,tables:details};
    });
  });
}
const api={compare,compareTable};
export type Module=typeof api;
module.exports=api;
