'use strict';
const {zero}=require('../src/onec/identity');
const {forCheckout}=require('./catalog');
const {expiryDates}=require('../src/deskSeries');
const {moscowDay}=require('../src/delivery/runs');
const {checkLoss}=require('../src/catalogImportGuard');
const period=5*60*1000,maxAge=2*period;
const key=(item,variant,unit,factor)=>[item,variant||zero,unit,factor].join('/');
const identity=p=>key(p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units);

function refresher({read,registers,stores,clock=Date.now}){
  let published,job,timer,stopped=false,stage='waiting';
  const current=()=>published&&clock()-published.time<maxAge?published:null;
  async function refresh(){
    // PostgreSQL is closed before starting 1C reads. Only the final,
    // validated generation is visible to the web process.
    const time=clock();
    stage='catalog';
    const {products,known}=await read();
    if(!products.length||!stores.length)throw Error('empty');
    stage='registers';
    const balances=await registers.load(products,known);
    stage='verify';
    if(balances.size!==products.length||clock()-time>=maxAge)throw Error('incomplete');
    const keys=new Map(),stocks=new Map();
    const counts={products:0,unpriced:0,unpricedWithStock:0,positive:0,zero:0,unknown:0,
      identified:0,unpricedIdentified:0,series:0};
    const checked=new Set();
    for(const p of products){
      const row=balances.get(p.id);
      if(!row||row.size!==stores.length||keys.has(p.id))throw Error('missing');
      const stock={};
      keys.set(p.id,identity(p));
      for(const s of stores){
        const state=row.get(s);
        if(!state||state.stale)throw Error('incomplete');
        const n=state.store_stock?.[s];
        if(n==null){counts.unknown++;continue}
        if(!Number.isSafeInteger(n)||n<0)throw Error('quantity');
        stock[s]=n;
        if(n>0){counts.positive++;checked.add(s)}else counts.zero++;
        if(state.tracked&&state.lots?.length)counts.series++;
      }
      const identified=Object.keys(stock).length>0;
      stocks.set(p.id,identified?stock:null);
      counts.products++;
      if(identified)counts.identified++;
      if(p.unpriced){
        counts.unpriced++;
        if(identified)counts.unpricedIdentified++;
        if(Object.values(stock).some(n=>n>0))counts.unpricedWithStock++;
      }
    }
    if(!checked.size)throw Error('empty');
    if(published){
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
    published={time,at:new Date(time).toISOString(),keys,stocks,balances,counts};
    stage='ready';
  }
  function update(){
    if(!job)job=refresh().catch(()=>{stage+='-error'}).finally(()=>{job=null});
    return job;
  }
  function start(report){
    async function tick(){
      const started=clock();
      await update();
      if(report)report(health());
      if(!stopped)timer=setTimeout(tick,Math.max(10000,period-(clock()-started))).unref();
    }
    tick();
    return ()=>{stopped=true;clearTimeout(timer);return job};
  }
  function availability(snapshot){
    const active=current();
    if(!active||snapshot?.stale)return null;
    const {keys,stocks,at}=active;
    if(!snapshot)return {stocks,at};
    const matched=new Map(),packs=forCheckout(snapshot);
    for(const p of packs){
      if(keys.get(p.id)===key(p.item,p.variant,p.unit,p.factor))matched.set(p.id,stocks.get(p.id));
    }
    // Resolve only the packs of an open product. Keep the stock count and
    // the lots on the same generation, even during a background refresh.
    function dates(ids,store){
      const result=new Map();
      if(current()!==active||snapshot.stale||!stores.includes(store)||!ids?.length)return result;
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
    return {stocks:matched,at,expiryDates:dates};
  }
  function overlay(rows,store){
    const active=current();
    if(!active)return;
    for(const p of rows){
      if(active.keys.get(p.id)!==identity(p))continue;
      const state=active.balances.get(p.id)?.get(store);
      if(!state)continue;
      Object.assign(p,state,{stock_snapshot_at:active.at,stock:state.store_stock?.[store]??null,
        store_stock:active.stocks.get(p.id),explicit:true});
    }
  }
  const health=()=>({...registers.health(),stage,at:published?.at||null,fresh:!!current(),coverage:published?.counts});
  return {start,update,availability,overlay,health};
}
module.exports={refresher};
