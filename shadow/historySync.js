'use strict';
const {compile}=require('./history');
const {readOnly}=require('./source');
const {readHistory}=require('./historySource');
const refreshMs=300000;
function create(store,env,{clock=Date.now,read=work=>readOnly(env.SHADOW_SOURCE_URL,env.SHADOW_PG_CA,work),
    direct=require('./historyDirect').create(env),load=readHistory}={}){
  let generation,revision,index,timer,pending,stopped=false,state='waiting';
  const fresh=()=>generation&&clock()-generation.at<3*refreshMs;
  function current(){
    if(!fresh())return null;
    if(!index||revision!==store.orderRevision){
      index=compile(generation,store);
      revision=store.orderRevision;
    }
    return index;
  }
  async function refresh(){
    let stage='archive';
    try{
      const report=await load(read);
      stage='direct';
      const next=await direct.refresh(report);
      stage='index';
      next.at=clock();
      const published=compile(next,store);
      generation=next;
      revision=store.orderRevision;
      index=published;
      state='ready';
    }catch{state=stage}
  }
  function start(){
    function run(){
      pending=refresh().finally(()=>{if(!stopped)timer=setTimeout(run,state==='ready'?refreshMs:60000)});
    }
    run();
    return ()=>{stopped=true;clearTimeout(timer);return pending};
  }
  return {start,current,refresh,state:()=>state,changed(){index=null},
    probe:()=>fresh()?generation:null};
}
module.exports={create};
