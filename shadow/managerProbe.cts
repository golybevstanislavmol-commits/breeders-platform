'use strict';
type Item = {id:number; sku:string; store_stock?:Record<string,number>; series?: unknown[]};
type Stock = {items: Item[]; store: string; stale?: boolean};
type Page = {items: Item[]; total:number; preview?:Stock; groups:{key:string; label:string; values:unknown[]}[]};

import type { Row, Snapshot, Profiles, Fields } from './serverTypes.cts';
import type {Probe,Form} from './probeFields.cts';
import type {Server} from 'node:http';
const {issuedPassword,loopback}: Probe=require('./probeFields.cts');
// One authenticated HTTP walkthrough in the running mirror. Only the role
// record, password and session are disposable. Never touch the live profiles.
const {randomBytes}: typeof import('node:crypto')=require('node:crypto');
const {performance}: typeof import('node:perf_hooks')=require('node:perf_hooks');
const {loginName}: typeof import('./roles.mts')=require('./roles.mts');
const {base}: import('./v2Checkout.cts').Module=require('./v2Checkout.cts');
const {stores}: {stores:string[]}=require('../src/cities');
const secret=()=>randomBytes(32).toString('base64url');
function ensure(ok: unknown): asserts ok {if(!ok)throw Error('probe')}

function issue(profiles: Profiles,owner: Row,access: Row){
  const session={role:'admin',identity:{role:'admin',id:owner.id,epoch:owner.epoch},token:secret()};
  const api=require('./accounts.mts').create({profiles,access,expire(){}});
  const b={token:session.token,role:'manager',action:'issue',version:'none'};
  const html=api.manage({session,b,post:true,send:(code: number,body: string)=>code===200?body:''});
  const password=issuedPassword(html);
  ensure(password);
  return password;
}

async function check({desk,status,catalog,access}: { desk: Row; status: () => Row; catalog: () => Snapshot | null; access: Row }){
  let step='ready',listener: Awaited<ReturnType<typeof loopback>> | undefined,app: Server | undefined;
  const profiles=new Map<string,Row>(),timings: Record<string,number>={};
  try{
    const state=status(),snapshot=catalog();
    ensure(!state.training&&state.owner&&state.matched&&state.readOnly&&snapshot?.readOnly&&!snapshot.stale);
    step='owner';
    const owner=await access.owner();
    ensure(owner?.id&&owner.epoch!=null);
    // No admin sign-in, saved orders, application data, or production
    // credentials in the temporary server. Access revocation still applies.
    const auth={login:async()=>null,current:(identity: Row)=>access.current(identity)};
    const password=issue(profiles,owner,auth);
    app=require('./http.cts').web({store:{profiles},desk,status,catalog,access:auth});
    listener=await loopback(()=>app!,20000);
    const {request}=listener;
    let cookie='';
    // Direct loopback HTTP only. No redirects, DNS lookups or outbound proxy.
    async function visit<T=string>(name: string,path: string,body?: Form | null,mode?: string): Promise<T>{
      step=name;
      const start=performance.now();
      const {res,text}=await request(path,cookie,body,mode?{'x-ll-catalog':mode}:undefined);
      const data=res.headers['content-type']?.startsWith('application/json')?JSON.parse(text):text;
      timings[name]=Math.round(performance.now()-start);
      ensure(res.statusCode===(body?303:200));
      if(name==='login'){
        cookie=res.headers['set-cookie']?.[0]?.split(';')[0]??'';
        ensure(cookie&&res.headers.location===base);
      }
      return data;
    }
    await visit('login','/login',{phone:loginName('manager'),role:'manager',password,catalog:'manager'});
    const html=await visit('form',base);
    const token=html.match(/name="token" value="([\w-]{43})"/)?.[1];
    const selector=html.match(/<select name="orderWarehouse"[^>]*>([\s\S]*?)<\/select>/)?.[1];
    const [first,second]=stores.filter((id: string)=>selector?.includes('value="'+id+'"'));
    ensure(token&&first&&second&&html.includes('id="df-picker-open"')&&html.includes('id="df-product"')&&
      html.includes('id="df-filters"')&&html.includes('data-section="account"')&&!html.includes('class="ll-who"')&&!html.includes('action="/logout"'));

    const products=(name: string,params: Fields)=>visit<Page>(name,base+'/products?'+new URLSearchParams({
      browse:'1',sort:'popular',q:'',...params
    }));
    const page=await products('firstPage',{seriesStore:first,seriesDate:''});
    const rows=page.items.length,previews=page.preview?.items;
    ensure(rows>0&&rows===Math.min(page.total,25)&&page.preview?.store===first&&previews?.length===rows&&
      page.items.every((p: Row)=>previews.some((i: Row)=>i.id===p.id&&i.sku===p.sku&&Array.isArray(i.series))));
    const changed=await visit<Stock>('switchStore',base+'/product-series?'+new URLSearchParams({
      ids:page.items.map((p: Row)=>p.id).join(','),store:second,date:''
    }));
    ensure(!changed.stale&&changed.items.length===rows&&page.items.some((p: Row)=>p.store_stock?.[second]!=null)&&
      page.items.every((p: Row)=>changed.items.some((i: Row)=>i.id===p.id&&i.sku===p.sku&&
        i.store_stock?.[second]===p.store_stock?.[second]&&Array.isArray(i.series))));
    const found=await products('sku',{q:'34100028',sort:'relevance',seriesStore:second,seriesDate:''});
    ensure(found.items.length===1&&found.items[0]?.sku==='34100028'&&found.preview?.store===second&&
      found.preview.items[0]?.id===found.items[0].id);
    const groups=await products('filters',{facets:'1',available:second});
    ensure(groups.total>0&&groups.total<=page.total&&groups.groups.some((g: Row)=>(g.key==='brand'||g.label==='Бренд')&&g.values.length));
    // The initial response and partial updates share a single server view.
    const initial=await visit('catalog','/catalog');
    ensure(initial.includes('/catalogClient.js')&&initial.includes('class="dc-grid"')&&
      initial.split('class="dc-search"').length===2&&!initial.includes('catalog-grid'));
    const fragment=await visit('catalogList','/catalog',null,'list');
    ensure(fragment.includes('class="dc-grid"')&&initial.includes(fragment.slice(fragment.indexOf('>')+1,-6)));
    const hints=await visit('catalogHints','/catalog?q='+encodeURIComponent(String(snapshot.products[0]!.sku)),null,'suggest');
    ensure(hints.includes('data-dc-fragment="suggest"')&&!hints.includes('class="dc-grid"'));
    await visit('logout','/logout',{token});
    return {ok:true,authenticated:true,form:true,firstPage:true,switchStore:true,sku:true,filters:true,
      adaptiveCatalog:true,total:page.total,rows,previews:previews.length,timings};
  }catch{
    // Never return response bodies or exceptions from the source or browser.
    return {ok:false,failed:step};
  }finally{
    profiles.clear();
    listener?.close();
    app?.close();
  }
}
module.exports={check};
