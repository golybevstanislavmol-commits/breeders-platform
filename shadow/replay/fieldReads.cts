'use strict';
import type {Db} from '../serverTypes.cts';
import type {Catalog,Read,Schema,StoredNumber} from './types.cts';
import type {RawRow,Parts} from './ruleTypes.cts';
import type {Scenarios,ScenarioReader} from './scenarios.cts';

type Mini = {linked: boolean; eligible: boolean};
type Profiles = {directory: number; bindings: number; subscriptions: number | null; permitted: number};
type StockRow = {id: number; stock_snapshot_at: Date | null; store_stock: Record<string,number> | null; stock: number; in_stock: boolean};
export type Stamp = {valid: boolean; at: number | undefined; stores: Record<string,number> | null};
export type Inventory = {item: string; variant: string; warehouse: string; available: StoredNumber};
export type Delivery = {ref: string; id: string; version: string};
export type Fields = {mini: Map<string,Mini>; inventory: Inventory[]; products: Map<number,Stamp>; scenarios: Scenarios; profiles?: Profiles};

// The transport is the existing bounded GET reader. Only typed facts leave
// these functions, never recipient details, addresses, notes or banking keys.
const {instruction,skuStock}: import('./rules.cts').Rules=require('./rules.cts');
const zero='00000000-0000-0000-0000-000000000000';
const guid=(v: unknown)=>typeof v==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(v)&&v!==zero?v.toLowerCase():null;
const number=(v: unknown)=>(typeof v==='string'||typeof v==='number')&&/^[+-]?\d{1,12}(?:\.\d{1,6})?$/.test(String(v))?Number(v):NaN;
function check(v: unknown): asserts v {if(!v)throw Error('incomplete_evidence')}
const filter=(ids: string[],key='Ref_Key')=>{
 check(ids.length>0&&ids.length<=16&&ids.every(x=>guid(x)&&guid(x)===x)&&new Set(ids).size===ids.length);
 return ids.map(x=>key+" eq guid'"+x+"'").join(' or ');
};
function index(rows: RawRow[],ids: string[]){
 const byRef=new Map<string,RawRow>();
 for(const row of rows){
   const key=guid(row.Ref_Key);
   check(key&&ids.includes(key)&&!byRef.has(key));byRef.set(key,row);
 }
 return byRef;
}
const norm=(x: unknown)=>typeof x==='string'?x.toLowerCase().replace(/ё/g,'е').trim().replace(/\s+/g,' ').replace(/\s*,\s*/g,','):'';
async function delivery(get: Read,sample: Delivery[]){
 const ids=sample.map(x=>x.ref);
 const docs=index(await get('Document_ЗаказКлиента',
   'Ref_Key,DataVersion,Posted,DeletionMark,Партнер_Key,ТочкаДоставки_Key,ЗонаДоставки_Key,Склад_Key,АдресДоставки,ДополнительнаяИнформацияПоДоставке',
   filter(ids),ids.length),ids);
 const keys=[...new Set([...docs.values()].map(d=>guid(d.ТочкаДоставки_Key)).filter(x=>x!==null))];
 const data=keys.length?await get('Catalog_ТочкиДоставки',
  'Ref_Key,Owner,Owner_Type,НеИспользуется,DeletionMark,ЗонаДоставки_Key,Адрес',filter(keys),keys.length):[];
 const locations=index(data,keys);
 return sample.map(({ref,version,id})=>{
  const d=docs.get(ref);
  if(!d||!version||d.DataVersion!==version||d.Posted!==true||d.DeletionMark!==false)return {id,stale:true as const};
  const amount=instruction.collection(d.ДополнительнаяИнформацияПоДоставке);
  const point=guid(d.ТочкаДоставки_Key),location=point?locations.get(point):undefined;
  const partner=guid(d.Партнер_Key),zone=guid(d.ЗонаДоставки_Key);
  const value=location&&norm(location.Адрес);
  return {id,printed:amount.value===null?null:Math.round(amount.value*100),invalid:amount.invalid,
   point:!!point,available:!!location,route:!!zone&&!!guid(d.Склад_Key),
   bound:!!(location&&location.НеИспользуется===false&&location.DeletionMark===false&&
      partner&&guid(location.Owner)===partner&&location.Owner_Type==='StandardODATA.Catalog_Партнеры'&&
      zone&&guid(d.Склад_Key)&&(!guid(location.ЗонаДоставки_Key)?location.ЗонаДоставки_Key===zero:guid(location.ЗонаДоставки_Key)===zone)&&
      value&&norm(d.АдресДоставки)===value)};
 });
}
const sources: [string,string,...string[]][]=[
 ['ТоварыНаСкладах','Склад_Key','ВНаличииBalance','КОтгрузкеBalance'],
 ['ТоварыКОтгрузке','Склад_Key','КОтгрузкеBalance','ВРезервеBalance'],
 ['ЗапасыИПотребности','Склад','ВНаличииBalance','РезервироватьНаСкладеBalance','ЗаблокированоВНаличииBalance','ПоступитBalance']
];
async function stock(get: Read,inventory: Inventory[]){
 const item='Номенклатура_Key',ids=[...new Set(inventory.map(x=>x.item))];
 const parts: RawRow[][]=[];
 for(const [name,wh,...metrics] of sources){
   const rows=await get('AccumulationRegister_'+name+'/Balance',
      [item,wh,'Характеристика_Key','Назначение_Key',...metrics].join(','),filter(ids,item),2000);
   parts.push(rows.map(raw=>{
     const r={...raw};
     const typed=typeof r[wh]==='string'&&r[wh].match(/^(?:StandardODATA\.)?Catalog_Склады\(guid'([0-9a-f-]+)'\)$/iu);
     r.Склад_Key=guid(typed?typed[1]:r[wh]);r[item]=guid(r[item]);
     check(r.Склад_Key&&typeof r[item]==='string'&&ids.includes(r[item]));
     for(const field of ['Характеристика_Key','Назначение_Key']){
       if(r[field]!==zero){r[field]=guid(r[field]);check(r[field])}
     }
     for(const field of metrics){r[field]=number(r[field]);check(Number.isFinite(r[field]))}
     return r;
   }));
 }
 const facts={registers:parts.length,products:ids.length,pairs:0,matched:0,different:0,unknown:0};
 for(const x of inventory){
   const values=parts.map(rows=>rows.filter(r=>r[item]===x.item&&r.Характеристика_Key===x.variant&&r.Склад_Key===x.warehouse));
   const [r]=skuStock.group(...values as Parts);
   facts.pairs++;
   if(!r||r.mismatch||!Number.isFinite(r.values[3])||!Number.isFinite(number(x.available)))facts.unknown++;
   else if(Math.abs(r.values[3]!-number(x.available))>0.000001)facts.different++;
   else facts.matched++;
 }
 return facts;
}
// All these queries run inside the caller's verified REPEATABLE READ READ ONLY
// snapshot. Ignore optional legacy tables when this is a training database.
async function snapshot(db: Db,schema: Schema,catalog?: Catalog){
 const has=(table: string,keys: string)=>keys.split(' ').every(k=>schema.get(table)?.has(k));
 const {sample}: ScenarioReader=require('./scenarios.cts');
 const result: Fields={mini:new Map(),inventory:[],products:new Map(),scenarios:await sample(db,has)};
 if(has('users','id tg_user_id tg_auto tg_login_epoch access_epoch role is_admin desk_guest')&&has('orders','id user_id')){
   // Grouped counts also cover people who have never placed an order.
   const {rows:[profiles]}=await db.query<Profiles>(`SELECT count(*)::int AS directory,
      count(tg_user_id)::int AS bindings,
      ${has('users','tg_chat_id')?'count(tg_chat_id)::int':'NULL'} AS subscriptions,
      count(*) FILTER (WHERE tg_user_id IS NOT NULL AND tg_auto AND tg_login_epoch=access_epoch
        AND role='breeder' AND NOT is_admin AND NOT desk_guest)::int AS permitted
     FROM public.users`);
   result.profiles=profiles!;
   const {rows}=await db.query<Mini & {id:number}>(`SELECT o.id, u.tg_user_id IS NOT NULL AS linked,
     coalesce(u.tg_user_id IS NOT NULL AND u.tg_auto AND u.tg_login_epoch=u.access_epoch
       AND u.role='breeder' AND NOT u.is_admin AND NOT u.desk_guest,false) AS eligible
     FROM public.orders o JOIN public.users u ON u.id=o.user_id`);
   for(const {id,...v} of rows)result.mini.set(String(id),v);
 }
 if(!catalog?.size||!has('products','id stock_snapshot_at store_stock stock in_stock onec_ref onec_variant onec_units'))return result;
 const {rows}=await db.query<StockRow>(`SELECT id,stock_snapshot_at,store_stock,stock,in_stock FROM public.products WHERE id=ANY($1::int[])`,[[...catalog.keys()]]);
 for(const p of rows){
   const stores=p.store_stock&&typeof p.store_stock==='object'&&!Array.isArray(p.store_stock)&&Object.values(p.store_stock);
   const valid=!!(stores&&stores.every(n=>Number.isSafeInteger(n)&&n>=0)&&Number.isSafeInteger(p.stock)&&
    p.stock===stores.reduce((s,n)=>s+n,0)&&p.in_stock===(p.stock>0));
   result.products.set(p.id,{valid,at:p.stock_snapshot_at?.getTime(),stores:valid?p.store_stock:null});
 }
 if(has('onec_series_stock','item variant warehouse available checked_at')){
   const data=await db.query<Inventory>(`SELECT DISTINCT s.item,s.variant,s.warehouse,s.available,s.checked_at
    FROM public.onec_series_stock s JOIN public.products p ON s.item=p.onec_ref
    AND s.variant=coalesce(p.onec_variant,'00000000-0000-0000-0000-000000000000'::uuid)
    AND s.checked_at=p.stock_snapshot_at WHERE p.id=ANY($1::int[]) AND s.available IS NOT NULL
    ORDER BY s.checked_at DESC,s.available DESC,s.item,s.variant,s.warehouse LIMIT 120`,[[...catalog.keys()]]);
   const selected=[...new Set(data.rows.map(x=>x.item))].slice(0,8);
   result.inventory=data.rows.filter(x=>selected.includes(x.item));
 }
 return result;
}
export type FieldReads = {snapshot: typeof snapshot; delivery: typeof delivery; stock: typeof stock; guid: typeof guid};
module.exports={snapshot,delivery,stock,guid};
