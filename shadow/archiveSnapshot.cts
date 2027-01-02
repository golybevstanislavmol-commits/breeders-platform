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
const api={stamp,save};
export type Module=typeof api;
module.exports=api;
