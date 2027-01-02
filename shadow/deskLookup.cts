'use strict';
import type { Row, Store, Snapshot } from './serverTypes.cts';

const {buyerOf,priorAddresses}=require('./v2Checkout.cts');
const {normalize:phone,phoneSearch}=require('./phoneRules.mts');
const {selectable}=require('./catalog.cts');
const {cover}=require('./catalogPhotos.mts');
const {stores}=require('../src/cities');
const C=require('../src/catalog');
const {norm}=require('../src/search');
const search=require('./catalogSearch.cts');
const {suggestions}=require('../src/services/productSearch');
const {ADDR_FIELDS}=require('../src/checkoutFields');
const {visible}=require('./roles.mts');

const text=(v: string)=>typeof v==='string'?v.trim():'';
const key=(v: unknown)=>norm(v).trim().replace(/\s+/g,' ');
const {numberQuery,byNumber}=require('./staffOrder.mts');
const indexes=new WeakMap();

// Keep only a small directory for type-ahead, never the order bodies or any
// addresses. The store invalidates it on every change to a mirrored order.
function directory(store: Store){
  const revision=store.orderRevision;
  const cached=indexes.get(store);
  if(cached&&cached.revision===revision)return cached;
  const customers=new Map(),orders=[];
  for(const row of store.currentOrders()){
    const buyer=buyerOf(row);
    if(!buyer)continue;
    const subject='u'+buyer.id;
    if(!customers.has(subject)){
      const {name,phone,city,kind}=buyer;
      const card={subject,name,phone,city,kind,hasAddresses:false,...(buyer.guest&&{guest:true})};
      customers.set(subject,{card,ids:[],search:key([name,city,row.related.buyer.kennel].join(' '))});
    }
    const entry=customers.get(subject);
    if(entry.card.phone!==buyer.phone)continue;
    entry.ids.push(row.id);
    if(!entry.card.hasAddresses&&priorAddresses(row,buyer).length)entry.card.hasAddresses=true;
    orders.push({subject,number:row.id,row:{ut:{number:row.ut?.number||row.related?.ut?.number}}});
  }
  // Without the live CRM, never select a second guest owner on the
  // strength of a duplicate phone. Keep ID lookups separate on the live path.
  const claimed=new Set([...customers.values()].filter(x=>!x.card.guest).map(x=>x.card.phone));
  for(const [subject,entry] of customers){
    if(entry.card.guest&&claimed.has(entry.card.phone))customers.delete(subject);
  }
  const index={customers,orders,revision};
  indexes.set(store,index);
  return index;
}

// Only a verified current order can bind a posted subject to a user. In
// particular, never trust a name, phone, user_id or archive key from the form.
function resolveBuyer(store: Store,subject: string,live?: Row,name?: string){
  if(live)return live.resolveBuyer(subject,name);
  if(typeof subject!=='string'||!/^u[1-9]\d{0,9}$/.test(subject))return null;
  const entry=directory(store).customers.get(subject);
  if(!entry)return null;
  const row=store.get(entry.ids[0]),buyer=buyerOf(row);
  return buyer&&'u'+buyer.id===subject&&buyer.phone===entry.card.phone?{buyer,row}:null;
}
function client(store: Store,subject: string,live: Row){
  if(live)return live.client(subject);
  if(!resolveBuyer(store,subject))return null;
  return {...directory(store).customers.get(subject).card};
}
function clients(store: Store,body: Row={},live: Row,ctx: Row){
  const byPhone=Object.hasOwn(body,'phone');
  const q=text(byPhone?body.phone:body.q);
  if(!q||q.length>160||q.includes('\0'))return {items:[],conflict:false};
  const full=phone(q);
  if(byPhone&&!full)return {items:[],conflict:false};
  const {customers,orders}=directory(store);
  const forceOrder=/^(?:заказ\s*|№|#|(?:00)?ут-|км-|km-)/i.test(q);
  const query=(!full||forceOrder)&&/\d|[a-f]{8}/i.test(q)&&!/[+()]/.test(q)?numberQuery(q):null;
  const match=new Set<string>(query?orders.filter((e: Row)=>byNumber(e,query)).map((e: Row)=>e.subject):[]);
  if(live){
    const ids=Array.from(match,s=>Number(s.slice(1)));
    return live.clients({q,query,ids,forceOrder,full:forceOrder?null:full,ctx});
  }
  let items=[];
  if(full&&!forceOrder){
    for(const {card} of customers.values())if(card.phone===full)items.push(card);
  }else if(match.size){
    items=Array.from(match,s=>customers.get(s)?.card).filter(Boolean);
  }else if(!forceOrder&&q.length>=2){
    const terms=key(q).split(' ');
    const partial=phoneSearch(q);
    for(const {card,search} of customers.values()){
      if(partial.fragment?partial.matches(card.phone):terms.every((w: Row)=>search.includes(w)))items.push(card);
    }
  }
  items.sort((a,b)=>a.name.localeCompare(b.name,'ru')||a.subject.localeCompare(b.subject));
  return {items:items.slice(0,20).map(c=>({...c})),conflict:!!full&&items.length>0};
}
// A source caption or a private V1 book label is never a staff-entered title.
function editorAddress(row: Row){
  const address=Object.fromEntries(ADDR_FIELDS.map(([k]: [string, ...unknown[]])=>[k,row[k]||'']));
  if(row.addr_label)address.addr_label=row.addr_label;
  return address;
}
function addresses(store: Store,subject: string,live: Row,trialRole: Row){
  // Trial addresses stay in the trial workspace, with exactly the same
  // role visibility as the receipt. Never lift the public 15-row cutoff
  // by returning whole orders or address data in the search results.
  function local(card: Row){
    if(!trialRole||!store.customerTrials||!card?.phone||card.pending||card.stopped)return [];
    const rows=[];
    for(const order of store.customerTrials(card.subject)){
      const d=order.details;
      if(!visible(order,trialRole)||order.draft||order.status==='cancelled'||order.buyerSubject!==card.subject||
        d?.method!=='delivery'||d.recipientOther||d.for_other||phone(d.buyer_phone)!==card.phone||
        phone(d.recipientPhone)!==card.phone||!d.city||!d.street)continue;
      rows.push({label:'Из черновика заказа',...editorAddress(d)});
    }
    return rows;
  }
  if(live)return live.addresses(subject,local);
  const selected=resolveBuyer(store,subject);
  if(!selected)return {items:[]};
  const items=local(directory(store).customers.get(subject).card);
  for(const id of directory(store).customers.get(subject).ids){
    const row=store.get(id),buyer=buyerOf(row);
    if(!buyer||buyer.id!==selected.buyer.id||buyer.phone!==selected.buyer.phone)continue;
    items.push(...priorAddresses(row,buyer,true));
  }
  return {items:require('./deskBuyers.cts').deskAddresses(items)};
}

const catalogs=new WeakMap();
function catalog(snapshot: Snapshot){
  // The checkout allow-list is stricter than the preview. Revalidate even
  // for a cached snapshot, since a subsequent sync may have marked it stale.
  const allowed=selectable(snapshot);
  if(catalogs.has(snapshot))return catalogs.get(snapshot);
  const shown=new Map(snapshot.products.map((p: Row)=>[p.id,p]));
  const items=[];
  for(const pack of allowed){
    const {id,sku,brand,name,cents}=pack;
    const details=shown.get(id)||pack;
    const item: Row={id,sku,brand,name,pack:pack.pack,barcode:details.barcode,
      price:cents/100,manualPrice:cents===0,sort:items.length,
      image:cover({image:details.cover,images:details.photos}),in_stock:details.in_stock};
    Object.defineProperty(item,'sold',{value:search.popularity(snapshot,id)});
    item.facets=search.facetsOf(snapshot,item.id);
    items.push(item);
  }
  catalogs.set(snapshot,items);
  return items;
}

function stockOf(stocks: Row,id: string){
  const data=stocks?.get(id);
  if(!data)return null;
  const stock: Row={};
  for(const name of stores){
    const n=data[name];
    if(Number.isSafeInteger(n)&&n>=0)stock[name]=n;
  }
  return stock;
}
function products(snapshot: Snapshot,query: Row,stocks: Row,{allow,allMatches=false,discounts}: { allow?: boolean; allMatches?: boolean; discounts?: Row }={}){
  const params=query instanceof URLSearchParams?query:new URLSearchParams(query);
  const fields=search.fieldsFor(params);
  const f=search.parse(snapshot,params,fields,true);
  if(!Object.hasOwn(C.SORTS,f.sort))f.sort='popular';
  const withFacets=fields.facets==='1';
  if(fields.browse!=='1'&&f.q.length<2&&!withFacets)return {items:[],suggestions:[],total:0,next:null};
  const rows=catalog(snapshot),all=allow?rows.filter(allow):rows;
  const q=f.q;
  const shortcut=['brand','category','taste','age'].includes(fields.filter)&&text(fields.value).slice(0,250);
  // The picker intentionally keeps packages separate. Apply its own manual
  // filters to the matching rows so they can only narrow a parsed request.
  const result=shortcut?C.filterProducts(all,C.parseFilters({[fields.filter]:shortcut}),{withFacets:false}):
    q?search.select(snapshot,all,C.parseFilters({q,qs:f.qs})): {list:all};
  let list=result.list;
  if(fields.available){
    list=stores.includes(fields.available)?list.filter((p: Row)=>stockOf(stocks,p.id)?.[fields.available]>0):[];
  }
  // The preview role controls ordering and range counts only. Checkout
  // always resolves the selected buyer again before applying a discount.
  const kind=params.get('priceKind');
  if(discounts?.length&&['owner','breeder','common'].includes(kind||'')&&(f.pmin||f.pmax||['cheap','expensive'].includes(f.sort))){
    list=list.map((p: Row)=>{
      const rate=priceFor(p,discounts,kind==='common'?'breeder':kind);
      if(kind==='common'&&rate.percent&&rate.cents!==priceFor(p,discounts,'owner').cents)return p;
      return rate.percent?{...p,sold:p.sold,price:rate.cents/100,basePrice:p.price}:p;
    });
  }
  if(f.sort==='relevance')f.rank=new Map(list.map((p: Row,i: number)=>[p.id,list.length-i]));
  f.q='';
  const filtered=C.filterProducts(list,f,{withFacets});
  const total=filtered.list.length;
  if(withFacets)return {total,groups:search.groups(snapshot,filtered.facets,f),stops:C.weightStops(all)};
  const offset=/^\d{1,8}$/.test(fields.offset||'')?Number(fields.offset):0;
  const items=filtered.list.slice(offset,allMatches?undefined:offset+25).map(({id,brand,name,sku,pack,image,price,basePrice,manualPrice}: { id: string; brand: string; name: string; sku: string; pack: Row; image: Row; price: Row; basePrice: Row; manualPrice: Row })=>({
    id,brand,name,sku,pack,image,price:basePrice??price,...(manualPrice&&{manualPrice:true}),store_stock:stockOf(stocks,id)
  }));
  return {items,total,next:offset+items.length<total?offset+items.length:null,
    suggestions:offset||!result.parsed?[]:suggestions(all,q,result)};
}
function priceFor(product: Row,discounts: Row,kind: string | null){
  const {id,sku,pack}=product,cents=Math.round(product.price*100);
  return discounts?.length&&cents>0&&kind?
    require('./discountPrice.mts').quote(discounts,{id,sku,pack,cents},kind,'desk',true):{cents,percent:0};
}
// A picker page may be prefetched before a buyer is chosen. Send only its
// two applicable rates and never attach them to the shared catalog snapshot.
function withDiscounts(product: Row,discounts: Row){
  if(!discounts?.length||!product||product.manualPrice)return product;
  const breeder=priceFor(product,discounts,'breeder').percent;
  const owner=priceFor(product,discounts,'owner').percent;
  return breeder||owner?{...product,discountRates:{breeder,owner}}:product;
}
async function productPage(snapshot: Snapshot,params: Row,desk: Row,discounts: Row){
  const live=desk.availability?.(snapshot);
  const data: Row=products(snapshot,params,live?.stocks||await desk.stocks(snapshot),{discounts});
  if(discounts?.length&&data.items)data.items=data.items.map((p: Row)=>withDiscounts(p,discounts));
  if(!live||!data.items?.length)return data;
  for(const p of data.items)p.partial=true;
  const store=params.get('seriesStore');
  if(store){
    const preview=desk.preview?.(snapshot,data.items.map((p: Row)=>p.id),store,params.get('seriesDate')||'');
    if(preview)data.preview=preview;
  }
  return data;
}
module.exports={clients,client,addresses,editorAddress,resolveBuyer,products,productPage,catalog,priceFor,withDiscounts};
