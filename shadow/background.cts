'use strict';
import type { Row, Store, Snapshot, HistoryService } from './serverTypes.cts';

// No live order writes, SMS, 1C or payment calls from preflight. The HTTP
// fixtures own their throwaway listener, sessions and in-memory cart store.
function acceptance({server,sync,history,desk,status,access,store}: { server: Row; sync: Row; history: HistoryService; desk: Row; status: () => Row; access: Row; store: Store }){
  let stopped=false,timer: NodeJS.Timeout | undefined,attempt=0,active: Row | undefined;
  const log=(topic: string,data: Row)=>console.log('V2 verification '+JSON.stringify({topic,...data}));
  async function run(){
    if(stopped)return;
    const state=status(),snapshot=sync.catalog();
    if(!snapshot?.readOnly||snapshot.stale||!state.readOnly||!state.matched||!history.current()||
        ['waiting','catalog','registers'].includes(desk.health()?.stage)){
      if(++attempt<60)timer=setTimeout(start,3000);
      else log('snapshot',{ok:false});
      return;
    }
    const scope={desk,status,catalog:()=>snapshot};
    const checks={
      quote:()=>server.preflight(snapshot),
      catalog:async()=>({...await require('./catalogCheck.cts').check(snapshot),
        xmlAt:snapshot.xmlAt,xmlSource:snapshot.xmlSource,priceTimestamp:!!snapshot.pricesAt}),
      manager:()=>require('./managerProbe.cts').check({...scope,access}),
      inventory:async()=>{
        // Exercise the same warehouse selector and quantity check as the
        // order form. A manually priced SKU need not have a selectable lot.
        const {warehouses,storesChecked,pickerChecked,samplePositive,sampleWithSeries,
          sampleLotChecked,lotChecked}=await require('./desk.cts').diagnostics(desk,snapshot);
        return {warehouses,storesChecked,pickerChecked,samplePositive,sampleWithSeries,
          sampleLotChecked,lotChecked};
      },
      assignments:()=>{
        const index=history.current()!,direct=index.direct;
        return {source:direct?.state,stage:direct?.stage,partial:direct?.partial,
          assigned:index.visible.filter((row: Row)=>row.manager?.trim()&&row.managerRef).length,
          waiting:index.visible.filter((row: Row)=>row.managerPending).length,
          cached:direct?.cached||0};
      },
      buyers:async()=>{
        const result=await require('./shopProbe.cts').check(scope);
        const {ok,failed,owner,breeder}=result;
        const checked=(view: Row)=>!!view?.mobile?.checkout&&!!view?.desktop?.checkout;
        return {ok,failed,owner:checked(owner),breeder:checked(breeder)};
      },
      accounts:async()=>{
        const result=await require('./roleChecks.cts').check({desk,store,snapshot,status:state,
          checkout:require('./v2Checkout.cts').checkout(),index:history.current()});
        const names=require('./roles.mts').names;
        const missing=names.filter((role: string)=>!result[role+'Account']);
        return {roles:names.length,accounts:names.length-missing.length,missing,
          login:result.roleLogin,acting:result.previewRoles,exit:result.previewExit};
      }
    };
    for(const [topic,check] of Object.entries(checks)){
      if(stopped)return;
      try{log(topic,await check())}catch{log(topic,{ok:false})}
      await new Promise(resolve=>setImmediate(resolve));
    }
  }
  function start(){active=run().catch(()=>log('snapshot',{ok:false}))}
  timer=setTimeout(start,3000);
  return ()=>{stopped=true;clearTimeout(timer);return active};
}

// The scheduler and all teardown handles are independent of request routing.
// All readers share the published catalog and inventory generations.
function start({env,server,history,desk,store,sync,sites,orders,snapshot,photos,status,access}: { env: NodeJS.ProcessEnv; server: Row; history: HistoryService; desk: Row; store: Store; sync: Row; sites: Row; orders: Row; snapshot: Snapshot; photos: Row; status: () => Row; access: Row }){
  const prepared=snapshot&&env.V2_ORDER_MODE==='prepared';
  const stop: (() => void)[]=[];
  if(prepared&&orders?.health){
    const {enabled,confirmed,consistent,orders:count,jobs,payments,documents}=orders.health();
    console.log('V2 verification '+JSON.stringify({topic:'ledger',enabled,confirmed,consistent,count,jobs,payments,documents}));
  }
  if(sites)sites.start().then(()=>console.log('Kennel sites: '+JSON.stringify(sites.health())))
    .catch(()=>console.warn('Kennel sites check failed'));
  stop.push(sync.start(),desk?.start(({stage,last,phase,requests,success,fresh,source,at,cacheError,coverage}: { stage: Row; last: Row; phase: Row; requests: Row; success: Row; fresh: Row; source: Row; at: Row; cacheError: Row; coverage: Row })=>{
    console.log('Inventory refresh '+JSON.stringify({stage,last,phase,requests,success,fresh,source,at,cacheError,
      products:coverage?.products,series:coverage?.series}));
    const {previous,current}=require('./onecRead.cts').metrics();
    console.log('V2 read counters '+JSON.stringify(previous||current));
  }),history?.start(),orders?.start());
  if(history&&orders?.watchPayments)stop.push(orders.watchPayments(history));
  if(history&&orders?.prepareBuyers)stop.push(orders.prepareBuyers(history,status));
  if(orders?.addressSync)stop.push(orders.addressSync.start());
  if(snapshot&&history&&store.withProfile&&env.SHADOW_MODE==='mirror'&&
     env.RAILWAY_SERVICE_NAME==='ll-shadow'&&env.RAILWAY_GIT_BRANCH==='integration/ll-v2')
    stop.push(require('./addressImport.mts').start(store,history,status,require('./kennelImport.mts').backfill));
  if(history&&snapshot)stop.push(require('./historyProbe.cts').onReady(history,status,
    prepared?server.checkChanges:null,prepared?{store,catalog:sync.catalog,cache:photos}:null));
  if(prepared&&server.preflight)stop.push(acceptance({server,sync,history,desk,status,access,store}));
  return ()=>Promise.allSettled(stop.reverse().filter(Boolean).map(fn=>fn()));
}
module.exports={start};
