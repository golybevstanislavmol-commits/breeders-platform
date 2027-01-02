'use strict';
import type {Db} from './v2Types.cts';
import type {archiveFacts} from './archiveFacts.mts';

// Invalidate the projection if the source document, its text or its owner
// changes. Never use the current address book to fill another order.
const stamp=`encode(sha256(convert_to(jsonb_build_array(a.id,a.ref,a.num,a.ordered,a.total,a.phones,
  a.group_id,a.data->'service',a.data->'note',a.data->'address',a.data->'delivery',a.data->'extra')::text,'UTF8')),'hex')`;
type RecordRow=ReturnType<typeof archiveFacts>&{ref:string;signature:string;method:string;form:string;required:boolean|null;carrier:string;ship:string};
async function save(db:Db,rows:RecordRow[]){
  if(!rows.length)throw Error('missing');
  await db.query('BEGIN');
  try{
    await db.query("SET LOCAL lock_timeout='4s'");
    await db.query('SELECT pg_advisory_xact_lock(867021)');
    await db.query(`CREATE TABLE IF NOT EXISTS v2.archive_order_facts(
       ref uuid PRIMARY KEY, signature text NOT NULL,method text NOT NULL,form text NOT NULL,
       required boolean, carrier text NOT NULL, ship text NOT NULL,
       city text NOT NULL, street text NOT NULL, receive text, payment text, due date, shipped date,
       CHECK (receive IN ('courier','pickup')),CHECK (length(city)<=200 AND length(street)<=200)
     )`);
    const result=await db.query(`INSERT INTO v2.archive_order_facts
      (ref,signature,method,form,required,carrier,ship,city,street,receive,payment,due,shipped)
      SELECT f.ref,f.signature,f.method,f.form,f.required,f.carrier,f.ship,
        f.city,f.street,f.receive,f.payment,f.due,f.shipped
      FROM jsonb_populate_recordset(NULL::v2.archive_order_facts,$1::jsonb) f
      JOIN public.archive_orders a ON a.ref=f.ref AND f.signature=${stamp}
      WHERE NOT a.data ? 'redacted'
      ON CONFLICT(ref) DO UPDATE SET signature=excluded.signature,method=excluded.method,form=excluded.form,
        required=excluded.required,carrier=excluded.carrier,ship=excluded.ship,city=excluded.city,street=excluded.street,
        receive=excluded.receive,payment=excluded.payment,due=excluded.due,shipped=excluded.shipped`,
        [JSON.stringify(rows.map(({details,shipDate,...x})=>({...x,receive:details.method,payment:details.paymentLabel,
          due:details.date,shipped:shipDate})))]);
    if(result.rowCount!==rows.length)throw Error('incomplete');
    await db.query('COMMIT');
  }catch(e){
    await db.query('ROLLBACK').catch(()=>{});
    throw e;
  }
}
type Patch={ref:string;signature:string;city:string;street:string;receive:string|null;payment:string|null};
// A reviewed batch may only fill gaps. A single stale or ambiguous row
// invalidates the report, including any other fields on that row.
async function append(db:Db,rows:Patch[]){
  if(!rows.length)throw Error('missing');
  const {cleanArchiveText}:typeof import('./archiveFacts.mts')=require('./archiveFacts.mts');
  const input=rows.map(({ref,signature,city,street,receive,payment})=>{
    if(typeof ref!=='string'||typeof signature!=='string'||typeof city!=='string'||typeof street!=='string'||
      !!city!==!!street||cleanArchiveText(city)!==city||cleanArchiveText(street)!==street||
      (receive!==null&&receive!=='pickup'&&receive!=='courier')||
      (payment!==null&&(typeof payment!=='string'||!payment.trim()))||(!city&&!receive&&!payment))
      throw Error('invalid');
    return {ref,signature,city,street,receive,payment};
  });
  await db.query('BEGIN');
  try{
    await db.query("SET LOCAL lock_timeout='4s'");
    await db.query('SELECT pg_advisory_xact_lock(867021)');
    // The imported source has a non-unique index on ref. Hold it stable
    // through commit and reject even an identical second source row.
    await db.query('LOCK TABLE public.archive_orders IN SHARE MODE');
    const result=await db.query(`WITH proposed AS (
      SELECT p.*,count(*) OVER (PARTITION BY p.ref) AS matches
      FROM jsonb_to_recordset($1::jsonb) p(ref uuid,signature text,city text,street text,receive text,payment text)
      JOIN public.archive_orders src ON src.ref=p.ref
    )
    UPDATE v2.archive_order_facts f SET
      city=coalesce(nullif(p.city,''),f.city),street=coalesce(nullif(p.street,''),f.street),
      receive=coalesce(f.receive,p.receive),payment=coalesce(f.payment,p.payment)
    FROM proposed p JOIN public.archive_orders a ON a.ref=p.ref
    WHERE p.matches=1 AND f.ref=p.ref AND f.signature=p.signature AND p.signature=${stamp}
      AND NOT (a.data ? 'redacted')
      AND (p.payment IS NULL OR f.payment IS NULL)
      AND (p.receive IS NULL OR f.receive IS NULL)
      AND (p.receive IS DISTINCT FROM 'pickup' OR (f.city='' AND f.street='' AND p.city=''))
      AND (p.city='' OR (
        f.city='' AND f.street='' AND f.receive IS DISTINCT FROM 'pickup'
        AND f.method<>'Самовывоз' AND f.carrier<>'Самовывоз'
        AND cardinality(a.phones)=1 AND a.group_id IS NULL AND a.phones[1] ~ '^[+]7[0-9]{10}$'
        AND NOT coalesce((a.data->'service') ? a.phones[1],false)
      ))`,[JSON.stringify(input)]);
    if(result.rowCount!==input.length)throw Error('incomplete');
    const committed=await db.query('COMMIT');
    if(!('command' in committed)||committed.command!=='COMMIT')throw Error('incomplete');
    return result.rowCount;
  }catch(e){
    await db.query('ROLLBACK').catch(()=>{});
    throw e;
  }
}
const api={stamp,save,append};
export type Module=typeof api;
module.exports=api;
