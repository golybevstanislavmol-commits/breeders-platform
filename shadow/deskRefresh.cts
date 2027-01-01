'use strict';
import type { Row, Snapshot } from './serverTypes.cts';
const {zero}=require('../src/onec/identity');
const {forCheckout}=require('./catalog.cts');
const {expiryDates}=require('../src/deskSeries');
const {moscowDay}=require('../src/delivery/runs');
const {checkLoss}=require('../src/catalogImportGuard');
const period=5*60*1000,maxAge=2*period;
const key=(item: unknown,variant: Row,unit: Row,factor: Row)=>[item,variant||zero,unit,factor].join('/');
const identity=(p: Row)=>key(p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units);

function refresher({read,registers,stores,clock=Date.now,cache,warehouseKeys=stores,fallback}: { read: (...args: unknown[]) => Row; registers: Row; stores: string[]; clock?: () => number; cache: Row; warehouseKeys?: string[]; fallback?: () => Promise<Row | null> }){
  let published: Row | undefined,job: Promise<unknown> | null | undefined,timer: NodeJS.Timeout | undefined,stopped=false,stage='waiting',restored=false,cacheError=false;
  const slot='inventory/last-complete-v1',scope=JSON.stringify(warehouseKeys);
  const zeroStock=Object.freeze(Object.fromEntries(stores.map((store: string)=>[store,0])));
  const empty={available:0,tracked:false,stale:false,lots:[],store_stock:zeroStock};
  // The stock, package identities and lots must always be replaced together.
  // Use the existing encrypted, atomically replaced Shadow storage.
  function persist({time,products,balances}: { time: number; products: Row[]; balances: Row }){
    if(!cache)return;
    try{
      const rows=products.map(({id,onec_ref,onec_variant,onec_pack,onec_units,unpriced}: Row)=>
        [{id,onec_ref,onec_variant,onec_pack,onec_units,unpriced},Array.from(balances.get(id))]);
      cache.set(slot,{scope,time,rows});
      cacheError=false;
    }catch{cacheError=true}
  }
  async function restore(){
    if(published||restored&&!fallback)return;
    restored=true;
    try{
      const saved=cache?.get(slot);
      if(saved?.scope===scope&&Number.isFinite(saved.time)&&saved.time<=clock()){
        const products=saved.rows.map(([p]: [Row, unknown])=>p);
        const balances=new Map(saved.rows.map(([p,values]: [Row, [string, Row][]])=>[p.id,new Map(values)]));
        published=build(saved.time,products,balances,'cache');
      }
    }catch{cacheError=true}
    if(published||!fallback)return;
    try{
      const saved=await fallback();
      if(saved&&Number.isFinite(saved.time)&&saved.time<=clock()&&saved.products.length){
        published=build(saved.time,saved.products,saved.balances,'database');
        if(saved.known instanceof Map)return {products:saved.products,known:saved.known};
      }
    }catch{stage='restore-error'}
  }
  async function refresh(initial: Row | null | undefined){
    // PostgreSQL is closed before starting 1C reads. Only the final,
    // validated generation is visible to the web process.
    const time=clock();
    stage='catalog';
    const {products,known}=initial||await read();
    if(!products.length||!stores.length)throw Error('empty');
    stage='registers';
    const balances=await registers.load(products,known);
    stage='verify';
    if(balances.size!==products.length||clock()-time>=maxAge)throw Error('incomplete');
    const next=build(time,products,balances,'registers');
    persist({time,products,balances});
    published=next;
    stage='ready';
  }
  function build(time: number,products: Row[],balances: Row,source: string){
    const partial=source==='database';
    const keys=new Map(),stocks=new Map();
    const counts={products:0,unpriced:0,unpricedWithStock:0,positive:0,zero:0,unknown:0,
      identified:0,unpricedIdentified:0,series:0};
    const checked=new Set();
    for(const p of products){
      const row=balances.get(p.id);
      if((!partial&&row?.size!==stores.length)||keys.has(p.id))throw Error('missing');
      const stock={...zeroStock};
      keys.set(p.id,identity(p));
      for(const s of stores){
        const state=row?.get(s);
        if((!state||state.stale)&&!partial)throw Error('incomplete');
        if(!state||state.stale){counts.unknown++;continue}
        const n=state.store_stock?.[s];
        if(n==null){counts.unknown++;continue}
        if(!Number.isSafeInteger(n)||n<0)throw Error('quantity');
        stock[s]=n;
        if(n>0){counts.positive++;checked.add(s)}else counts.zero++;
        if(state.tracked&&state.lots?.length)counts.series++;
      }
      const identified=stores.some((s: string)=>row?.get(s)?.store_stock?.[s]!=null);
      stocks.set(p.id,stock);
      counts.products++;
      if(identified)counts.identified++;
      if(p.unpriced){
        counts.unpriced++;
        if(identified)counts.unpricedIdentified++;
        if(Object.values(stock).some(n=>n>0))counts.unpricedWithStock++;
      }
    }
    if(!checked.size&&!partial)throw Error('empty');
    if(published&&published.source!=='database'){
      checkLoss('catalog',published.keys.size,keys.size,20);
      for(const store of stores){
        let before=0,after=0;
        for(const [id,value] of published.stocks)if(value?.[store]>0){
          before++;
          if(stocks.get(id)?.[store]>0)after++;
        }
        checkLoss(store,before,after,20);
      }
    }
    return {time,at:new Date(time).toISOString(),keys,stocks,balances,counts,source};
  }
  function update(){
    if(!job)job=restore().then(refresh).catch(()=>{stage+='-error'}).finally(()=>{job=null});
    return job;
  }
  function start(report?: (status: Row) => void){
    async function tick(){
      const started=clock();
      await update();
      if(report)report(health());
      if(!stopped)timer=setTimeout(tick,Math.max(10000,period-(clock()-started))).unref();
    }
    tick();
    return ()=>{stopped=true;clearTimeout(timer);return job};
  }
  function availability(snapshot: Snapshot){
    const active=published;
    if(snapshot?.stale||!active&&(!snapshot||!restored))return null;
    const {keys,stocks,at=null}=active||{};
    if(!snapshot)return {stocks,at};
    const matched=new Map(),packs=forCheckout(snapshot);
    for(const p of packs){
      const same=keys?.get(p.id)===key(p.item,p.variant,p.unit,p.factor);
      matched.set(p.id,same?stocks.get(p.id):zeroStock);
    }
    // A visible product may not yet have a confirmed package identity.
    for(const p of snapshot.products)if(!matched.has(p.id))matched.set(p.id,zeroStock);
    function hasStock(id: string,store: string){
      if(matched.get(id)===zeroStock)return false;
      const state=active?.balances.get(id)?.get(store);
      return !!state&&!state.stale&&state.store_stock?.[store]!=null;
    }
    // Resolve only the packs of an open product. Keep the stock count and
    // the lots on the same generation, even during a background refresh.
    function dates(ids: number[],store: string){
      const result=new Map();
      if(!active||published!==active||snapshot.stale||!stores.includes(store)||!ids?.length)return result;
      const wanted=new Set(ids),day=moscowDay();
      for(const p of packs){
        if(!wanted.has(p.id)||!(matched.get(p.id)?.[store]>0))continue;
        const row=active.balances.get(p.id)?.get(store);
        if(!row||!Number.isSafeInteger(row.available))continue;
        const dates=expiryDates({...row,onec_ref:p.item,onec_variant:p.variant,onec_units:p.factor},store,day);
        if(dates.length)result.set(p.id,dates);
      }
      return result;
    }
    return {stocks:matched,at,expiryDates:dates,hasStock};
  }
  function overlay(rows: Row[],store: string){
    const active=published;
    if(!restored||!stores.includes(store))return;
    for(const p of rows){
      const same=active?.keys.get(p.id)===identity(p);
      const row=same&&active.balances.get(p.id)?.get(store);
      const stocks=same?active.stocks.get(p.id):zeroStock;
      const state=row&&!row.stale&&row.available!=null&&row.store_stock?.[store]!=null?row:empty;
      Object.assign(p,state,{stock_snapshot_at:state===empty?null:active!.at,stock:stocks[store],
        store_stock:stocks,explicit:true});
    }
  }
  const health=()=>({...registers.health(),stage,at:published?.at||null,fresh:!!published&&clock()-published.time<maxAge,source:published?.source,cacheError,coverage:published?.counts});
  return {start,update,availability,overlay,health};
}
module.exports={refresher};
