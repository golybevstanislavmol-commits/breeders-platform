'use strict';
import type {Db} from '../serverTypes.cts';
export type Scenarios = Partial<Record<'C03' | 'C08' | 'S10' | 'E11',Record<string,number>>>;

// These grouped facts never move phone numbers, identities, birth dates,
// order contents, gift SKUs or address strings outside the read-only transaction.
const names=['archive_groups','verified_phones','litters','user_addresses','product_offers'];
async function sample(db: Db,has: (table: string, fields: string)=>boolean){
 const facts: Scenarios={};
 const read=async (sql: string)=>(await db.query<Record<string,number>>(sql)).rows[0]!;
 if(has('verified_phones','uid main')&&has('archive_groups','reviewed_at roles')){
   facts.C03=await read(`SELECT count(*) FILTER (WHERE NOT main)::int AS extra,
      (SELECT count(*)::int FROM public.archive_groups
       WHERE reviewed_at IS NOT NULL AND EXISTS
        (SELECT FROM jsonb_each_text(CASE WHEN jsonb_typeof(roles)='object' THEN roles ELSE '{}'::jsonb END) WHERE value='additional')) AS reviewed
     FROM public.verified_phones`);
 }
 if(has('litters','order_id puppies')){
   facts.C08=await read(`SELECT count(*)::int AS requests,count(order_id)::int AS linked
     FROM public.litters`);
 }
 if(has('product_offers','rule enabled')){
   facts.S10=await read(`SELECT count(*)::int AS offers,count(*) FILTER (WHERE enabled)::int AS enabled,
     count(*) FILTER (WHERE rule->>'mode'='gift')::int AS gifts,
     count(*) FILTER (WHERE rule->>'mode' NOT IN ('pct','min','one','two','gift','fixed')
       OR rule->>'mode' IS NULL)::int AS unknown
     FROM public.product_offers`);
 }
 if(has('user_addresses','city street')){
   facts.E11=await read(`SELECT count(*)::int AS addresses,
     count(*) FILTER (WHERE btrim(city)<>'' AND btrim(street)<>'' AND street ~ '[0-9]')::int AS populated
     FROM public.user_addresses`);
 }
 return facts;
}
export type ScenarioReader = {sample: typeof sample; names: typeof names};
module.exports={names,sample};
