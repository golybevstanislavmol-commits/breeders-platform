'use strict';
const {publicHost}:typeof import('./publicHost.mts')=require('./publicHost.mts');
import type { DeliveryAddress } from './addressRules.mts';
type Zones=Awaited<ReturnType<typeof import('./deskTerms.mts').read>>['zones'];
type Address=Pick<DeliveryAddress,'city'|'street'>;
type Location=Address&{source:string;exact:boolean;lon:number|null;lat:number|null};
type Point={label:string;source:string;lat:number;lon:number;exact:boolean};
type Quote={price:number|null;dates:string[];matched:boolean;warehouse?:string;route?:string;belowMinimum?:boolean;zoneId?:string};
type Cached={pending:Promise<Location>;until:number;complete?:boolean};
export type Providers={yandex:boolean;dadata:boolean;suggestYandex:boolean};
export type Service=ReturnType<typeof create>;
const {createHash}: typeof import('node:crypto')=require('node:crypto');
const geo:{
  status(config:object):Providers;
  resolve(input:Partial<Address>,options:{env:object;request?:typeof fetch;needFias?:boolean}):Promise<Location>;
}=require('../src/delivery/geo');
const {compare}=require('../src/delivery/compare');
const {quote,needsFias}=require('../src/delivery/engine');
const {address}:typeof import('./addressHints.mts')=require('./addressHints.mts');

const providers=new WeakMap<NodeJS.ProcessEnv,Service>();
function assess(zones:Zones,a:Address|Point,goods:number):Quote{
  const q=quote(zones,a,goods);
  return q.matched?q:{...q,price:null};
}
function service(env: NodeJS.ProcessEnv){
  if(!providers.has(env))providers.set(env,create(env));
  return providers.get(env)!;
}

// Reuse the house-only projection used by the address suggestions. An
// unrecognised free-form address can still match local routing rules.
function house(input:Partial<Address>){
  const safe=address({city:input.city||'',street:input.street||''});
  if(!safe?.hasHouse)return null;
  if(safe.localOnly&&!/^(?:ул(?:ица)?|проспект|пр-кт|переулок|пер|пр-д|проезд|шоссе|площадь|бульвар)[. ]/iu.test(safe.street))return null;
  return {city:safe.city,street:safe.street};
}
function create(env: NodeJS.ProcessEnv,{request=fetch,clock=Date.now}: { request?: typeof fetch; clock?: () => number }={}){
  const enabled=env.SHADOW_MODE==='mirror'&&env.V2_SETTINGS==='local';
  const config=enabled?{
    YANDEX_GEOCODER_KEY:env.V2_YANDEX_GEOCODER_KEY,
    YANDEX_GEOCODER_ENABLED:env.V2_YANDEX_GEOCODER_ENABLED,
    YANDEX_SUGGEST_KEY:env.SHADOW_YANDEX_SUGGEST_KEY,
    DADATA_TOKEN:env.V2_DADATA_TOKEN,
    PUBLIC_URL:'https://'+publicHost(env)
  }:{};
  const status=geo.status(config);
  const cache=new Map<string,Cached>();
  let recent:number[]=[],active=0;
  // Never retain full input, a customer identity or apartment details in
  // the short-lived cache. Resolving the same house during submit joins the
  // same lookup, but pricing always uses current rules and the current cart.
  async function locate(input:Partial<Address>,zones:Zones,{cachedOnly=false}: { cachedOnly?: boolean }={}){
    const safe=house(input);
    if(!safe||!status.yandex&&!status.dadata)return geo.resolve(input,{env:{}});
    const needFias=needsFias(zones);
    const key=createHash('sha256').update(JSON.stringify([safe,needFias])).digest('hex');
    const now=clock(),found=cache.get(key);
    if(found&&found.until>now&&(!cachedOnly||found.complete))return found.pending;
    // A final order write runs under transaction locks. It may reuse a
    // completed server-side lookup, but must never wait for an external API.
    if(cachedOnly)return geo.resolve(safe,{env:{}});
    recent=recent.filter(t=>t>now-60000);
    if(active>=10||recent.length>=300)return geo.resolve(safe,{env:{}});
    recent.push(now);
    active++;
    const pending=geo.resolve(safe,{env:config,request,needFias});
    if(cache.size>=500)cache.delete(cache.keys().next().value!);
    const row:Cached={pending,until:now+120000};
    cache.set(key,row);
    try{
      const hit=await pending;
      row.complete=true;
      if(!hit.exact)row.until=now+5000;
      return hit;
    }finally{active--}
  }
  async function estimate(zones:Zones,input:Partial<Address>,goods:number,options?:{cachedOnly?:boolean}){
    const a=await locate(input,zones,options);
    return {address:a,quote:assess(zones,a,goods)};
  }
  async function check(query:string,zones:Zones,goods:number,compareServices=false){
    const coords=/^(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(query);
    if(coords){
      const lat=Number(coords[1]),lon=Number(coords[2]);
      if(Math.abs(lat)>90||Math.abs(lon)>180)return {error:'Проверьте широту и долготу.'};
      const a={label:query,source:'manual',lat,lon,exact:true};
      return {address:a,quote:assess(zones,a,goods)};
    }
    if(compareServices){
      const safe=house({street:query});
      if(!safe)return {error:'Для сравнения укажите город, улицу и номер дома.'};
      if(!status.dadata||!status.yandex&&!status.suggestYandex)return {error:'Сравнение сервисов сейчас недоступно.'};
      return {comparison:await compare(safe.city+', '+safe.street,zones,goods,{env:config,request})};
    }
    return estimate(zones,{street:query},goods);
  }
  return {status,locate,estimate,check};
}
const api={service,create,house,assess};
export type Module = typeof api;
module.exports = api;
