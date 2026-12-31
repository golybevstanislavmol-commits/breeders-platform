'use strict';

const media=require('./catalogPhotos');
const {stores}=require('../src/cities');
const clean=s=>String(s??'').trim();
const name=p=>clean(p.name).split(/\s+(?:·|—|–|\|)\s+/).filter(part=>!trade.test(part)).join(' · ')||'Без названия';
const gallery=p=>media.photos({image:p.cover,images:p.photos});
const cover=p=>media.cover({image:p.cover,images:p.photos});
function balanceFor(stocks,p,warehouseId){
  const balance=stocks?.get?.(p.id);
  function read(store){
    const n=balance&&Object.hasOwn(balance,store)?balance[store]:null;
    return Number.isSafeInteger(n)&&n>=0?n:null;
  }
  // The catalogue flag is global and cannot confirm availability in a city.
  if(warehouseId!=null){
    const count=stores.includes(warehouseId)?read(warehouseId):null;
    return {state:count==null?'unknown':count>0?'yes':'no',count};
  }
  if(!stocks)return {state:p.in_stock===true?'yes':p.in_stock===false?'no':'unknown'};
  const counts=stores.map(read);
  // Missing data at one warehouse cannot prove a complete stockout.
  const state=counts.some(n=>n>0)?'yes':counts.every(n=>n===0)?'no':'unknown';
  return {state,counts};
}
// Feed fields are text only. Trade notes are never a second source of prices.
const trade=/₽|(?:^|[^\p{L}])(?:цен[аыуе]?|стоимость|прайс|руб(?:\.|лей|ля)?|rub|price|скидк[аи]|остат(?:ок|ки|ков)|склад)(?!\p{L})/iu;
const features=p=>Array.isArray(p.features)?p.features.filter(pair=>
  Array.isArray(pair)&&clean(pair[0])&&clean(pair[1])&&!trade.test(pair[0]+' '+pair[1])):[];
const description=p=>clean(p.description).split(/\r?\n/).filter(line=>!trade.test(line)).join('\n').trim();

// POST/redirect/GET keeps the active search and page after a quantity change.
// Only reconstruct a local catalogue path. Never redirect to a submitted URL.
const resultKeys=new Set(['kind','q','qs','fix','wmin','wmax','vml','pmin','pmax','stock','price','photo','sort','page','view']);
const multiKeys=new Set(require('../src/catalog').FILTER_KEYS);
function catalogReturn(search,kind){
  if(typeof search!=='string'||search.length>3450)return null;
  const params=new URLSearchParams(search);
  if(params.get('kind')!==kind)return null;
  for(const [k,v] of params){
    const custom=/^fx_[a-f0-9]{16}$/.test(k);
    if(custom&&!/^[a-f0-9]{16}$/.test(v))return null;
    const multi=custom||multiKeys.has(k);
    if(!multi&&!resultKeys.has(k)||v.length>120||params.getAll(k).length>(multi?30:1))return null;
  }
  const path='/catalog?'+params.toString();
  return path.length<=3500?path:null;
}
// Use only the current storefront ID. A staff-only pack has no public page.
function productUrl(kind,id){
  if(!Number.isSafeInteger(id)||id<1)return null;
  return '/catalog?kind='+(kind==='owner'?'owner':'breeder')+'&id='+id;
}
function thumb(html,p,originalOnly=false){
  const original=cover(p);
  const src=originalOnly?original:media.variant(original)?.thumb||original;
  return html`<span class="shop-thumb">${src?html`<img src="${src}" loading="lazy" referrerpolicy="no-referrer" alt="">`:
    html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
      <path d="M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5"/></svg>`}</span>`;
}
const units=new Intl.NumberFormat('ru-RU');
const plural=new Intl.PluralRules('ru');
const quantity=(n,one,few,many)=>units.format(n)+' '+({one,few}[plural.select(n)]||many);
const productCount=n=>quantity(n,'товар','товара','товаров');
const countText=n=>quantity(n,'упаковка','упаковки','упаковок');

module.exports={balanceFor,productUrl,thumb,countText,quantity,productCount,catalogReturn,gallery,cover,productName:name,features,description};
