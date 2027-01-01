'use strict';
const {compile}=require('./history');
const {readOnly}=require('./source');
const {readHistory,clientAdded,applicationApproved}=require('./historySource');
const refreshMs=300000;
function create(store,env,{clock=Date.now,read=work=>readOnly(env.SHADOW_SOURCE_URL,env.SHADOW_PG_CA,work),
    direct=require('./historyDirect').create(env,{clock,cache:store.summary?store.profiles:null}),load=readHistory}={}){
  let generation,revision,index,timer,pending,stopped=false,state='waiting';
  const reading=new Set();
  const fresh=()=>generation&&clock()-generation.at<3*refreshMs;
  function current(){
    if(!fresh())return null;
    if(!index||revision!==store.orderRevision){
      index=compile(generation,store);
      revision=store.orderRevision;
    }
    return index;
  }
  // A scan may already hold a pre-commit snapshot, including while loading
  // 1C. Replay only commits made during that scan, against its own guards.
  function committed(apply,row){
    const change=data=>apply(data,row);
    for(const changes of reading)changes.push(change);
    if(!generation)return false;
    const next={...generation,customers:generation.customers.slice(),
      owners:generation.owners&&new Map(generation.owners)};
    if(!change(next))return false;
    generation=next;
    index=null;
    return true;
  }
  async function refresh(){
    const changes=[];
    reading.add(changes);
    let stage='archive';
    try{
      const report=await load(read);
      stage='direct';
      const next=await direct.refresh(report);
      stage='index';
      for(const apply of changes)apply(next);
      next.at=clock();
      const published=compile(next,store);
      generation=next;
      revision=store.orderRevision;
      index=published;
      state='ready';
    }catch{state=stage}finally{reading.delete(changes)}
  }
  function start(){
    function run(){
      pending=refresh().finally(()=>{if(!stopped)timer=setTimeout(run,state==='ready'?refreshMs:60000)});
    }
    run();
    return ()=>{stopped=true;clearTimeout(timer);return pending};
  }
  return {start,current,refresh,state:()=>state,changed(){index=null},
    clientAdded:row=>committed(clientAdded,row),
    kennelsChanged:rows=>committed(require('./kennelImport.mts').applyKennels,rows),
    applicationApproved:row=>committed(applicationApproved,row),
    staffChanged:(row,subjects,to)=>committed(data=>{
      data.managers=data.managers.filter(m=>m.id!==row.id);
      if(row.active)data.managers.push({id:row.id,name:row.name,ref:row.ref,revision:row.revision});
      for(const subject of subjects)if(data.owners&&!data.stopped?.has(subject))
        data.owners.set(subject,{id:to,admin:false});
      return true;
    }),
    assignmentChanged:(subject,id)=>committed(data=>{
      if(!data.owners||data.stopped?.has(subject))return false;
      data.owners.set(subject,{id,admin:false});
      return true;
    }),
    probe:()=>fresh()?generation:null};
}
module.exports={create};
