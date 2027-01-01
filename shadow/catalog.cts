'use strict';
import type { Row, Product, Snapshot } from './serverTypes.cts';
const {photos,cover}=require('./catalogPhotos.mts');
const {zero}=require('../src/onec/identity');
// Private data for the isolated V2 database. Never serialize 1C identities
// into a storefront, readiness response or any browser payload.
export type CheckoutPack = import('./discountRules.mts').Pack & {
  name: string; cents: number; item: string; unit: string;
  variant?: string | null; factor: number; active: boolean;
} & Row;
type FeedRow = Row & { id: number; sku: string; name: string; linked: boolean };
type Feed = { source: string; readOnly: boolean; rows: FeedRow[]; excluded?: FeedRow[]; expected: number } & Row;
const packages=new WeakMap<object, CheckoutPack[]>();
const boxes=require('./catalogBoxes.mts');
const ready=(snapshot: Row)=>!!snapshot?.readOnly&&!snapshot.stale&&packages.has(snapshot);
function forCheckout(snapshot: object){
  if(!ready(snapshot))throw Error('catalog_unavailable');
  return packages.get(snapshot)!;
}

// The picker, storefront and XML filters share exactly the same manual packs.
// Keep the raw package projection for inventory and the final order checks.
const allowed=new WeakMap<CheckoutPack[], CheckoutPack[]>();
function selectable(snapshot: object){
  const packs=forCheckout(snapshot);
  if(!allowed.has(packs)){
    const seen=new Set<number>();
    allowed.set(packs,packs.filter(({id,cents,item,unit,factor,active,sku,name})=>{
      if(!Number.isSafeInteger(id)||id<1||seen.has(id)||!Number.isSafeInteger(cents)||cents<0)return false;
      if(item===zero||unit===zero||!Number.isSafeInteger(+factor)||factor<1||factor>1000000)return false;
      if(cents>0&&!active)return false;
      if(!cents&&(typeof sku!=='string'||!sku.trim()||[sku,name].some(v=>/архив|^\s*del[-\s]/i.test(v))))return false;
      seen.add(id);
      return true;
    }));
  }
  return allowed.get(packs)!;
}

// Both previews deliberately use the wholesale amount on the V1 package.
// These are administrator views. They do not grant customer access to orders
// or alter the separate price types used by the standalone V2 checkout.
const priceList='Оптовый прайс';
function build(report: Feed,source: string,now: number){
  if(!source||report.source!==source||report.readOnly!==true||report.rows.length!==report.expected)
    throw Error('catalog_source');
  const seen=new Set<number>();
  const products=report.rows.map(row=>{
    const {id,brand,name,pack,sku,barcode,category,pet,description,variant_group,in_stock}=row;
    const cents=Number(row.cents);
    if(!Number.isSafeInteger(id)||id<=0||seen.has(id)||!Number.isSafeInteger(cents)||cents<=0)
      throw Error('catalog_package');
    seen.add(id);
    const features=Array.isArray(row.features)?row.features.filter(pair=>Array.isArray(pair)&&
      typeof pair[0]==='string'&&typeof pair[1]==='string').map(pair=>pair.slice(0,2)):[];
    const boxSize=boxes.size(row);
    return {id,brand,name,pack,sku,barcode,category,pet,description,variant_group,in_stock,features,...(boxSize&&{boxSize}),
      cover:cover(row),photos:photos(row),breeder:cents,owner:cents,linked:row.linked===true};
  });
  const at=new Date(now).toISOString();
  const excluded=(report.excluded||[]).map(({sku,brand,name,pack,active,priced,linked,illustrated})=>
    ({sku,brand,name,pack,active,priced,linked,illustrated}));
  // Reading the local database does not establish when 1C changed the price.
  const snapshot={at,stale:false,products,excluded,ownerLabel:priceList,breederLabel:priceList,priceState:'ready',
    pricesAt:report.pricesAt??null,xmlAt:report.xmlAt??null,xmlSource:report.xmlSource,
    expected:report.expected,illustrated:report.illustrated,readOnly:true};
  const linked=(r: Row)=>r.linked&&r.onec_ref&&r.onec_pack&&r.onec_units>0;
  const unpriced=(report.excluded||[]).filter(p=>p.unpriced&&linked(p));
  packages.set(snapshot,[...report.rows.filter(linked),...unpriced].map(p=>({
    id:p.id,sku:p.sku,brand:p.brand,name:p.name,pack:p.pack,cents:Number(p.cents||0),
    barcode:p.barcode,category:p.category,pet:p.pet,features:p.features,cover:cover(p),
    variant_group:p.variant_group,in_stock:p.in_stock,
    ...(!p.cents&&{photos:photos(p),boxSize:boxes.size(p)}),
    active:p.active??true,item:p.onec_ref,variant:p.onec_variant,unit:p.onec_pack,factor:p.onec_units
  })));
  const manual=new Set(selectable(snapshot).filter(p=>!p.cents).map(p=>p.id));
  // The raw feed report still counts unpriced offers as excluded. Once
  // admitted to the order form they must not also look discontinued.
  if(manual.size)excluded.forEach((p: Row,i: number)=>{
    if(manual.has(report.excluded![i]!.id))p.manualPrice=true;
  });
  require('./catalogSearch.cts').prepare(snapshot,report,unpriced.filter((p: Row)=>manual.has(p.id)));
  return snapshot;
}

// No rows, URLs, amounts, references, credentials, order data or user details
// cross the private status boundary.
function summary(s: Snapshot){
  const groups=new Map<number,number>(),list=s.products;
  for(const p of list)if(p.variant_group!=null&&p.variant_group>0)groups.set(p.variant_group,(groups.get(p.variant_group)||0)+1);
  const multi=[...groups.values()].filter(n=>n>1);
  const count=(predicate: (product: Product) => boolean)=>list.filter(predicate).length;
  return {
    readOnly:s.readOnly===true, syncedAt:s.at, stale:s.stale, expected:s.expected,
    products:list.length, illustrated:s.illustrated, covers:count((p: Product)=>!!p.cover),
    galleryImages:list.reduce((n: number,p: Row)=>n+p.photos.length,0),galleries:count((p: Row)=>p.photos.length>1),
    groups:multi.length, showboxProducts:count((p: Product)=>!!p.boxSize),grouped:multi.reduce((a,b)=>a+b,0),packLabels:count((p: Row)=>!!p.pack),
    breeder:count((p: Product)=>(p.breeder??0)>0),owner:count((p: Product)=>(p.owner??0)>0), equal:count((p: Product)=>p.owner===p.breeder&&(p.owner??0)>0)
  };
}
function mediaSample(s: Snapshot){
  const images=new Set<string>();
  for(const index of [0,Math.floor(s.products.length/2),s.products.length-1]){
    const p=s.products[index];
    if(p?.cover){
      const row={image:p.cover,images:p.photos};
      const src=cover(row);
      if(src)images.add(src);
      for(const url of photos(row).slice(0,2))images.add(url);
    }
  }
  return [...images];
}
// Private checks are limited to exact SKU matches in the same cached
// snapshot as the administrator sees. Never pass request data to Postgres.
function skuCounts(s: Row,query: string){
  if(!/^[a-zA-Z0-9_.-]{1,48}(?:,[a-zA-Z0-9_.-]{1,48}){0,9}$/.test(query))return null;
  return query.toUpperCase().split(',').map((sku: string)=>{
    const matches=(p: Product)=>String(p.sku||'').trim().toUpperCase()===sku;
    const shown=s.products.filter(matches),hidden=s.excluded.filter(matches);
    const n=shown.length;
    return {visible:n,hidden:hidden.length,active:n+hidden.filter((p: Row)=>p.active).length,
      priced:n+hidden.filter((p: Row)=>p.priced).length,linked:[...shown,...hidden].filter(p=>p.linked).length,
      illustrated:shown.filter((p: Product)=>p.cover).length+hidden.filter((p: Row)=>p.illustrated).length};
  });
}
function withPrices(source: Snapshot,products: Product[]){
  const copy: Snapshot={...source,products};
  packages.set(copy,forCheckout(source));
  require('./catalogSearch.cts').inherit(source,copy);
  return copy;
}
// Same pack allow-list as the manager editor. Keep feed coverage and
// discount eligibility based on priced products only.
const expanded=new WeakMap();
function orderable(source: Snapshot){
  if(!ready(source))return source;
  if(expanded.has(source))return expanded.get(source);
  if(source.products.some((p: Row)=>p.manualPrice))return source;
  const manual=selectable(source).filter(p=>!p.cents);
  if(!manual.length){expanded.set(source,source);return source}
  const products=source.products.slice();
  for(const p of manual){
    const {id,sku,brand,name,pack,barcode,category,pet,features,cover,variant_group,in_stock,boxSize}=p;
    products.push({id,sku,brand,name,...(pack!==undefined&&{pack}),barcode,category,pet,features,cover,variant_group,in_stock,
      photos:p.photos||[],boxSize,linked:true,manualPrice:true,owner:null,breeder:null});
  }
  const copy=withPrices(source,products);
  copy.excluded=source.excluded.filter((p: Row)=>!p.manualPrice);
  expanded.set(source,copy);
  return copy;
}
const api={orderable,build,summary,mediaSample,skuCounts,forCheckout,selectable,ready,withPrices};
export type Module = typeof api;
module.exports = api;
