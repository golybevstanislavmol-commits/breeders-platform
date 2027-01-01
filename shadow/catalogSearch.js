'use strict';

const C=require('../src/catalog');
const {priceFor,state:priceState}=require('./catalogPrice.mts');
const S=require('../src/search');
const {cardsFor,suggestions}=require('../src/services/productSearch');
const {balanceFor}=require('./catalogView.mts');
const {stores}=require('../src/cities');
const {cover}=require('./catalogPhotos.mts');
const index=require('./catalogSearchIndex.mts');
const catalogFacets=require('./catalogFacets.mts');

const caches=new WeakMap();
const bounds=['wmin','wmax','vml','pmin','pmax'];
const keys=['brand','category','pet','age','taste'];
function filtersFor(value){
  if(typeof value==='string'){
    try{value=JSON.parse(value)}catch{value=[]}
  }
  const saved=[];
  for(const x of Array.isArray(value)?value:[]){
    if(!x||!C.FILTER_KEYS.includes(x.key))continue;
    const entry={key:x.key};
    for(const k of ['enabled','hideEmpty'])if(typeof x[k]==='boolean')entry[k]=x[k];
    if(['list','chips'].includes(x.view)||x.view==='slider'&&x.key==='pack')entry.view=x.view;
    if(Object.hasOwn(C.VALUE_ORDERS,x.order))entry.order=x.order;
    if(Number.isInteger(x.limit))entry.limit=Math.min(100,Math.max(0,x.limit));
    if(Array.isArray(x.manual))entry.manual=x.manual.slice(0,300).filter(v=>typeof v==='string');
    saved.push(entry);
  }
  return C.filterConfig(saved);
}

// Keep the raw vector, internal codes, sales quantities and settings out of
// the published product objects. The entire cache expires with its snapshot.
function prepare(snapshot,report={},manual=[]){
  const options=report.search||{};
  const rows=report.rows||snapshot.products;
  const docs=[...rows,...manual].map(p=>({...p,features:catalogFacets.publicFeatures(p)}));
  const cached={...index.create(docs,options),facets:catalogFacets.create(docs,rows.length,filtersFor(options.filters)),
    sold:options.sold||new Map(),scopes:new Map()};
  caches.set(snapshot,cached);
  // A failed refresh marks the previous snapshot stale using a shallow
  // copy. Reuse its layout in that read-only copy until the next refresh.
  caches.set(snapshot.products,cached);
  return cached;
}
const cache=snapshot=>caches.get(snapshot)||(snapshot.stale&&caches.get(snapshot.products))||prepare(snapshot);
// Share text indexes and admin filter settings but never a priced list.
function inherit(source,copy){
  caches.set(copy,{...cache(source),includeManual:copy.products.some(p=>p.manualPrice),scopes:new Map()});
}
const settings=snapshot=>cache(snapshot).facets.settings();
const configure=(snapshot,rows=[])=>cache(snapshot).facets.configure(rows);
const facetsOf=(snapshot,id)=>cache(snapshot).facets.standard.get(id);
const productNavigation=(snapshot,p)=>cache(snapshot).facets.productNavigation(p);
function parse(snapshot,params,fields,desk=false){
  const {facets,includeManual}=cache(snapshot);
  const f=facets.parse(params,C.parseFilters(fields),desk,includeManual);
  if(desk)f.filterDefs=facets.defs;
  return f;
}
function popularity(snapshot,id){
  return cache(snapshot).sold.get(id)||0;
}
function scope(snapshot,kind){
  const data=cache(snapshot),state=priceState(snapshot,kind);
  if(data.scopes.get(kind)?.state!==state){
    const priceOf=priceFor(kind,snapshot);
    const list=snapshot.products.map((p,sort)=>{
      const cents=priceOf(p),price=cents===null?null:cents/100;
      const row={...p,price,sort,variant_group:+p.variant_group>0?p.variant_group:null};
      row.facets=facetsOf(snapshot,p.id);
      Object.defineProperty(row,'sold',{value:popularity(snapshot,p.id)});
      return row;
    });
    data.scopes.set(kind,{state,list});
  }
  return data.scopes.get(kind).list;
}
function groups(snapshot,facets,f){
  const {visibleGroups,defs,xml}=cache(snapshot).facets;
  const present=[];
  let params=0;
  for(const group of visibleGroups(f)){
    const {key,view,limit,hideEmpty,highlight,kind,level}=group,counts=facets[key],def=defs[key];
    const selected=f[key]||[];
    const keys=new Set([...counts.keys(),...selected]);
    if(xml){
      for(const k of keys)if(!counts.get(k)&&!selected.includes(k))keys.delete(k);
      if(!keys.size&&!f.filterDefs)continue;
    }
    const values=C.orderValues(key,keys,counts,group,def).map(value=>({
      value,label:def.name?.(value)??value,count:counts.get(value)||0
    }));
    // The legacy order picker downloads one list of choices in full. Limit
    // unusually large fields there, never in the searchable storefront.
    if(xml&&f.filterDefs&&values.reduce((size,v)=>size+v.label.length,0)>65536){
      const retained=values.filter(v=>selected.includes(v.value));
      if(!retained.length)continue;
      values.splice(0,values.length,...retained);
    }
    const expanded=highlight||level!=null||params++<2;
    present.push({key,label:def.label,view,limit,hideEmpty,highlight,values,...(xml&&{kind,level,expanded})});
  }
  return present;
}
function detailKey(snapshot,label){
  return cache(snapshot).facets.labels.get(label)||catalogFacets.featureKey(label);
}
function detailFeatures(snapshot,p){
  return cache(snapshot).facets.details.get(p.id)||catalogFacets.publicFeatures(p);
}
function fieldsFor(query){
  const fields=Object.fromEntries(query);
  for(const key of C.FILTER_KEYS)fields[key]=query.getAll(key);
  if(fields.sort==='asc')fields.sort='cheap';
  if(fields.sort==='desc')fields.sort='expensive';
  if(!Object.hasOwn(C.SORTS,fields.sort))delete fields.sort;
  return fields;
}

// V1's interpretation and fallback rules with a local weighted search. A
// link containing qs already carries the parsed filters. Reinterpreting it
// would restore a filter that the visitor has explicitly removed.
function select(snapshot,all,f,{withFacets=false,grouped=false,subset=all}={}){
  const data=cache(snapshot);
  function run(request,parsed,smart=false,fix=false){
    if(grouped)request=data.facets.storefrontFilters(request,data.includeManual);
    const filterDefs=grouped?data.facets.searchDefs(request,data.includeManual):data.facets.defs;
    const rank=request.q&&data.rank(all,request.q);
    const applied={...request,...(rank&&{rank}),...(grouped||data.facets.xml?{filterDefs}:{})};
    const matched=C.filterProducts(subset,applied,{withFacets});
    if(grouped&&withFacets)data.facets.departmentOptions(subset,applied,matched.facets);
    return {...matched,parsed,smart,fix,
      f:smart?{...request,qs:f.qs||f.q,fix}:request};
  }
  if(f.qs||!f.q||data.exact(all,f.q))return run(f,null,!!f.qs,!!f.fix);
  const parsed=data.parse(f.q,all),pf=parsed.filters,q=S.norm(f.q);
  const changed=Object.keys(pf).length>0||parsed.rest!==q.replace(/\s+/g,' ');
  if(changed){
    const merged={...f,q:parsed.rest,sort:parsed.rest?'relevance':f.sort==='relevance'?'popular':f.sort};
    for(const key of keys)if(pf[key])merged[key]=[...new Set([...f[key],...pf[key]])];
    for(const k of bounds)if(pf[k]){
      // A phrase cannot loosen a narrower manually chosen range.
      merged[k]=f[k]&&k.endsWith('max')?Math.min(pf[k],f[k]):
        f[k]&&k.endsWith('min')?Math.max(pf[k],f[k]):pf[k];
    }
    const result=run(merged,parsed,true,parsed.notes.length>0);
    if(result.list.length||bounds.some(k=>pf[k]))return result;
  }
  const original=run(f,parsed);
  if(changed&&!original.list.length&&parsed.corrected&&parsed.corrected!==q){
    const result=run({...f,q:parsed.corrected},parsed,true,true);
    if(result.list.length)return result;
  }
  return original;
}

// Keep the shared search dictionary independent of each buyer's city. Only
// the list sent to the stock-first sorter gets the local availability flag.
function localized(all,stocks,warehouseId){
  if(warehouseId==null)return all;
  return all.map(p=>{
    const {state}=balanceFor(stocks,p,warehouseId);
    const in_stock=state==='unknown'?null:state==='yes';
    return in_stock===p.in_stock?p:Object.defineProperty({...p,in_stock},'sold',{value:p.sold});
  });
}
function available(p,stock,stocks,warehouseId){
  if(warehouseId!=null){
    if(!stock||stores.includes(stock))return true; // old links cannot override the city
    return stock===(p.in_stock==null?'unknown':p.in_stock?'yes':'no');
  }
  if(!stock||!stocks&&(stock==='unknown'||stores.includes(stock)))return true;
  const {state,counts}=balanceFor(stocks,p);
  const i=stores.indexOf(stock);
  return i<0?state===stock:counts?.[i]>0;
}
function search(snapshot,kind,query,stocks,warehouseId,{withFacets=true}={}){
  const params=query instanceof URLSearchParams?query:new URLSearchParams(query);
  const fields=fieldsFor(params),f=parse(snapshot,params,fields);
  const {xml}=cache(snapshot).facets;
  const {stock,photo,price}=xml?{}:fields;
  const all=scope(snapshot,kind==='owner'?'owner':'breeder');
  const rows=localized(all,stocks,warehouseId);
  const subset=stock||photo||price?rows.filter(p=>{
    if(!available(p,stock,stocks,warehouseId))return false;
    if(price==='yes'&&!p.price||price==='no'&&p.price)return false;
    if(photo==='yes'||photo==='no')return !!cover({image:p.cover,images:p.photos})===(photo==='yes');
    return true;
  }):rows;
  const result=select(snapshot,all,f,{subset,grouped:true,withFacets});
  // Unpriced packs cannot be the cheapest representative of a group.
  const sorted=result.f.sort==='cheap'?result.list.filter(p=>p.price!=null).concat(result.list.filter(p=>p.price==null)):result.list;
  // A direct SKU link still offers its sibling packs. After filtering,
  // every selectable pack must satisfy the same criteria as the card.
  const restricted=subset!==rows||bounds.some(k=>result.f[k])||
    Object.keys(cache(snapshot).facets.defs).some(k=>result.f[k]?.length);
  const list=cardsFor(sorted,restricted?sorted:rows);
  return {...result,xml,list,total:list.length,restricted,
    ...(withFacets&&{filters:cache(snapshot).facets.filters,stops:xml?[]:C.weightStops(all),
      groups:groups(snapshot,result.facets,result.f)})};
}
function suggest(snapshot,kind,input,stocks,warehouseId){
  const f=C.parseFilters({q:input});
  if(f.q.length<2)return {items:[],products:[],total:0};
  const all=scope(snapshot,kind==='owner'?'owner':'breeder');
  const rows=localized(all,stocks,warehouseId);
  const result=select(snapshot,all,f,{subset:rows});
  const list=cardsFor(result.list,rows);
  const items=suggestions(all,f.q,result).map(x=>x.type==='smart'?{...x,count:list.length}:x);
  // Do not hand metadata, feature text or a second role's price to the
  // suggestion renderer. It only needs the label, photo and package choices.
  const role=kind==='owner'?'owner':'breeder';
  const card=p=>({id:p.id,sku:p.sku,brand:p.brand,name:p.name,pack:p.pack,
    [role]:p.price==null?null:p[role],cover:cover({image:p.cover,images:p.photos})});
  const products=list.slice(0,6).map(p=>({...card(p),...(p.variants&&{variants:p.variants.map(card)})}));
  return {items,products,total:list.length};
}
module.exports={search,suggest,select,groups,fieldsFor,prepare,inherit,popularity,parse,productNavigation,
  settings,configure,facetsOf,detailFeatures,detailKey,featureKey:catalogFacets.featureKey};
