'use strict';

const {buyerOf,priorAddresses}=require('./v2Checkout');
const {normalize:phone}=require('./deskPhone');
const {forCheckout}=require('./catalog');
const {cover}=require('./catalogPhotos');
const {stores}=require('../src/cities');
const {zero}=require('../src/onec/identity');
const C=require('../src/catalog');
const {norm,parseQuery}=require('../src/search');
const {suggestions}=require('../src/services/productSearch');

const text=v=>typeof v==='string'?v.trim():'';
const key=v=>norm(v).trim().replace(/\s+/g,' ');
const orderNumber=v=>key(v).replace(/^(?:заказ\s*)?[№#]?\s*/,'');
const indexes=new WeakMap();

// Keep only a small directory for type-ahead, never the order bodies or any
// addresses. The store invalidates it on every change to a mirrored order.
function directory(store){
  const revision=store.orderRevision;
  const cached=indexes.get(store);
  if(cached&&cached.revision===revision)return cached;
  const customers=new Map(),orders=new Map();
  for(const row of store.currentOrders()){
    const buyer=buyerOf(row);
    if(!buyer)continue;
    const subject='u'+buyer.id;
    if(!customers.has(subject)){
      const {name,phone,city}=buyer;
      const card={subject,name,phone,city,hasAddresses:false,...(buyer.guest&&{guest:true})};
      customers.set(subject,{card,ids:[],search:key([name,city,row.related.buyer.kennel].join(' '))});
    }
    const entry=customers.get(subject);
    if(entry.card.phone!==buyer.phone)continue;
    entry.ids.push(row.id);
    if(!entry.card.hasAddresses&&priorAddresses(row,buyer).length)entry.card.hasAddresses=true;
    for(const number of [row.id,row.ut?.number,row.related?.ut?.number]){
      if(!number)continue;
      const k=orderNumber(number);
      if(!orders.has(k))orders.set(k,new Set());
      orders.get(k).add(subject);
    }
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
function resolveBuyer(store,subject,live,name){
  if(live)return live.resolveBuyer(subject,name);
  if(typeof subject!=='string'||!/^u[1-9]\d{0,9}$/.test(subject))return null;
  const entry=directory(store).customers.get(subject);
  if(!entry)return null;
  const row=store.get(entry.ids[0]),buyer=buyerOf(row);
  return buyer&&'u'+buyer.id===subject&&buyer.phone===entry.card.phone?{buyer,row}:null;
}
function client(store,subject,live){
  if(live)return live.client(subject);
  if(!resolveBuyer(store,subject))return null;
  return {...directory(store).customers.get(subject).card};
}
function clients(store,body={},live){
  const byPhone=Object.hasOwn(body,'phone');
  const q=text(byPhone?body.phone:body.q);
  if(!q||q.length>160||q.includes('\0'))return {items:[],conflict:false};
  const full=phone(q);
  if(byPhone&&!full)return {items:[],conflict:false};
  const {customers,orders}=directory(store);
  const number=orderNumber(q),match=orders.get(number);
  const forceOrder=/^(?:заказ\s*|№|#)/i.test(q);
  if(live){
    const ids=match&&(!full||forceOrder)?Array.from(match,s=>Number(s.slice(1))):[];
    return live.clients({q,number,ids,forceOrder,full:forceOrder?null:full});
  }
  let items=[];
  if(full&&!forceOrder){
    for(const {card} of customers.values())if(card.phone===full)items.push(card);
  }else if(match){
    items=Array.from(match,s=>customers.get(s)?.card).filter(Boolean);
  }else if(!forceOrder&&q.length>=2){
    const terms=key(q).split(' ');
    const digits=/^[+()\d\s.-]+$/.test(q)?q.replace(/\D/g,''):'';
    for(const {card,search} of customers.values()){
      if(digits?digits.length>=4&&card.phone.includes(digits):terms.every(w=>search.includes(w)))items.push(card);
    }
  }
  items.sort((a,b)=>a.name.localeCompare(b.name,'ru')||a.subject.localeCompare(b.subject));
  return {items:items.slice(0,20).map(c=>({...c})),conflict:!!full&&items.length>0};
}
function addresses(store,subject,live){
  if(live)return live.addresses(subject);
  const selected=resolveBuyer(store,subject);
  const items=[],seen=new Set();
  if(!selected)return {items};
  for(const id of directory(store).customers.get(subject).ids){
    const row=store.get(id),buyer=buyerOf(row);
    if(!buyer||buyer.id!==selected.buyer.id||buyer.phone!==selected.buyer.phone)continue;
    for(const address of priorAddresses(row,buyer)){
      const k=JSON.stringify([address.city,address.street,address.flat,address.entrance,address.floor].map(key));
      if(seen.has(k))continue;
      seen.add(k);
      items.push(address);
    }
  }
  return {items};
}

const catalogs=new WeakMap();
function catalog(snapshot){
  // The checkout allow-list is stricter than the preview. Revalidate even
  // for a cached snapshot, since a subsequent sync may have marked it stale.
  const allowed=forCheckout(snapshot);
  if(catalogs.has(snapshot))return catalogs.get(snapshot);
  const shown=new Map(snapshot.products.map(p=>[p.id,p]));
  const items=[],seen=new Set();
  for(const pack of allowed){
    const {id,sku,brand,name,cents}=pack;
    if(!Number.isSafeInteger(id)||id<1||seen.has(id)||!Number.isSafeInteger(cents)||cents<0)continue;
    // The same eligibility as deskData.validate and V2 ordManual: a verified
    // pack without a price can be quoted, but never a deleted archive row.
    if(pack.item===zero||pack.unit===zero||!Number.isSafeInteger(+pack.factor)||pack.factor<1||pack.factor>1000000)continue;
    if(cents>0&&!pack.active)continue;
    if(!cents&&(!text(sku)||[sku,name].some(v=>/архив|^\s*del[-\s]/i.test(v))))continue;
    const details=shown.get(id)||pack;
    const item={id,sku,brand,name,pack:pack.pack,barcode:details.barcode,
      price:cents/100,manualPrice:cents===0,sort:items.length,
      image:cover({image:details.cover,images:details.photos}),in_stock:details.in_stock};
    const features=Array.isArray(details.features)?details.features.filter(pair=>Array.isArray(pair)&&
      typeof pair[0]==='string'&&typeof pair[1]==='string'):[];
    item.facets=C.facetsOf({...item,pet:details.pet,category:details.category,features});
    seen.add(id);
    items.push(item);
  }
  catalogs.set(snapshot,items);
  return items;
}

// Only V1's pure in-memory parser, filters and suggestions are used here.
// Its PostgreSQL text index, synonym settings and search logging are off limits.
function search(all,q){
  if(!q)return {list:all};
  const exact=all.filter(p=>key(p.sku)===key(q)||key(p.barcode)===key(q));
  if(exact.length)return {list:exact};
  const parsed=parseQuery(q,all);
  const f=C.parseFilters({q:parsed.rest||(!Object.keys(parsed.filters).length?q:''),...parsed.filters});
  const found=C.filterProducts(all,f,{withFacets:false});
  const bounded=f.wmin||f.wmax||f.vml||f.pmin||f.pmax;
  const smart=!!(Object.keys(parsed.filters).length||parsed.rest!==key(q));
  if(found.list.length||bounded)return {...found,f,parsed,smart};
  const raw=C.parseFilters({q});
  return {...C.filterProducts(all,raw,{withFacets:false}),f:raw,parsed,smart:false};
}

function facetsOf(facets,f){
  return C.filterConfig().filter(group=>group.enabled).map(group=>{
    const {key,view,limit,hideEmpty}=group;
    const counts=facets[key],def=C.FILTERS[key];
    const keys=new Set([...counts.keys(),...f[key]]);
    const values=C.orderValues(key,keys,counts,group).map(value=>({
      value,label:def.name?.(value)||value,count:counts.get(value)||0
    }));
    return {key,label:def.label,view,limit,hideEmpty,values};
  });
}
function stockOf(stocks,id){
  const data=stocks?.get(id);
  if(!data)return null;
  const stock={};
  for(const name of stores){
    const n=data[name];
    if(Number.isSafeInteger(n)&&n>=0)stock[name]=n;
  }
  return stock;
}
function products(snapshot,query,stocks){
  const params=query instanceof URLSearchParams?query:new URLSearchParams(query);
  const fields=Object.fromEntries(params);
  for(const key of C.FILTER_KEYS)fields[key]=params.getAll(key);
  const f=C.parseFilters(fields);
  if(!Object.hasOwn(C.SORTS,f.sort))f.sort='popular';
  const withFacets=fields.facets==='1';
  if(fields.browse!=='1'&&f.q.length<2&&!withFacets)return {items:[],suggestions:[],total:0,next:null};
  const all=catalog(snapshot);
  const q=f.q;
  const shortcut=['brand','category','taste','age'].includes(fields.filter)&&text(fields.value).slice(0,250);
  const result=shortcut?C.filterProducts(all,C.parseFilters({[fields.filter]:shortcut}),{withFacets:false}):search(all,q);
  let list=result.list;
  if(fields.available){
    list=stores.includes(fields.available)?list.filter(p=>stockOf(stocks,p.id)?.[fields.available]>0):[];
  }
  if(f.sort==='relevance')f.rank=new Map(list.map((p,i)=>[p.id,list.length-i]));
  f.q='';
  const filtered=C.filterProducts(list,f,{withFacets});
  const total=filtered.list.length;
  if(withFacets)return {total,groups:facetsOf(filtered.facets,f),stops:C.weightStops(all)};
  const offset=/^\d{1,8}$/.test(fields.offset||'')?Number(fields.offset):0;
  const items=filtered.list.slice(offset,offset+25).map(({id,brand,name,sku,pack,image,price,manualPrice})=>({
    id,brand,name,sku,pack,image,price,...(manualPrice&&{manualPrice:true}),store_stock:stockOf(stocks,id)
  }));
  return {items,total,next:offset+items.length<total?offset+items.length:null,
    suggestions:offset||!result.parsed?[]:suggestions(all,q,result)};
}
async function productPage(snapshot,params,desk){
  const live=desk.availability?.(snapshot);
  const data=products(snapshot,params,live?.stocks||await desk.stocks(snapshot));
  if(!live||!data.items?.length)return data;
  for(const p of data.items)p.partial=true;
  const store=params.get('seriesStore');
  if(store){
    const preview=desk.preview?.(snapshot,data.items.map(p=>p.id),store,params.get('seriesDate')||'');
    if(preview)data.preview=preview;
  }
  return data;
}
module.exports={clients,client,addresses,resolveBuyer,products,productPage,catalog};
