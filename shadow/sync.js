'use strict';

const {createHash}=require('node:crypto');

// Separate schedules, never more than one in-flight read per source.
// Only a completed site scan can introduce another 1C document reference.
function synchronizer(store,env,{postgres=require('./source'),onec=require('./onec'),clock=Date.now,access}={}){
  const url=env.SHADOW_SOURCE_URL;
  let lastAudit=null;
  let source=url?'syncing':'waiting',reader,reading=false,checking=false;
  let pauseUntil=0,ut='waiting',confirmed=false,dbId,owner=false,matched=false;
  if(url){
    try{
      dbId=postgres.sourceId(url);
      store.bind('source',dbId);
    }catch{source='error';dbId=null}
  }
  if(env.SHADOW_ONEC_URL||env.SHADOW_ONEC_USER||env.SHADOW_ONEC_PASSWORD){
    try{
      const address=env.SHADOW_ONEC_URL;
      if(env.SHADOW_MODE==='training')throw Error('DEMO');
      reader=onec.createOnec({url:address,user:env.SHADOW_ONEC_USER,password:env.SHADOW_ONEC_PASSWORD});
      store.bind('onec',createHash('sha256').update(address).digest('hex'));
      ut='syncing';
    }catch{reader=null;ut='error'}
  }
  function status(){
    const snapshot=store.status();
    return {...snapshot,training:env.SHADOW_MODE==='training',source,owner,matched,
      onec:reader&&snapshot.failed?'error':ut,readOnly:confirmed};
  }
  async function site(){
    if(!dbId||reading)return;
    reading=true;
    try{
      store.clear();
      source='syncing';
      const audit={};
      const report=await postgres.scan(url,store.page,{ca:env.SHADOW_PG_CA,audit});
      if(report.source!==dbId)throw Error('SOURCE_CHANGED');
      store.publish(report,new Date(clock()).toISOString());
      matched=store.status().count===report.count;
      confirmed=true;source='ready';
      owner=access?await access.available().catch(()=>false):false;
      if(matched&&report.count&&audit.control){
        try{
          lastAudit=await require('./replay').audit(store,audit,store.status().syncedAt);
        }catch{
          console.warn('Shadow CJM scan did not complete');
        }
      }
    }catch{
      source='error';confirmed=false;matched=false;owner=false;
      // Do not log connection strings, error objects or rows.
      console.warn('Shadow site read did not complete');
    }finally{reading=false;store.clear()}
  }
  async function document(){
    if(!reader||!confirmed||checking||clock()<pauseUntil)return;
    const job=store.next(clock());
    if(!job){
      if(!store.status().linked)ut='waiting';
      else if(store.status().utAt)ut='ready';
      return;
    }
    checking=true;
    try{
      const result=await reader(job.ref);
      if(result.ref!==job.ref)throw Error('WRONG_DOCUMENT');
      store.reconcile(job,result,clock());ut='ready';
    }catch(error){
      if(error.message==='onec_pause')pauseUntil=clock()+900000;
      store.reconcile(job,null,clock());ut='error';
      console.warn('Shadow document read did not complete');
    }finally{checking=false}
  }
  function start(){
    let stopped=false;
    const handles=new Set(),jobs=new Set();
    function loop(work,delay){
      if(stopped)return;
      const p=work().catch(()=>console.warn('Shadow poll stopped early'));
      jobs.add(p);
      p.then(()=>{
        jobs.delete(p);
        if(!stopped){
          const h=setTimeout(()=>{handles.delete(h);loop(work,delay)},delay);
          handles.add(h);
        }
      });
    }
    loop(site,env.SHADOW_MODE==='training'?60000:180000);
    if(reader)loop(document,10000);
    return async()=>{stopped=true;for(const h of handles)clearTimeout(h);await Promise.all(jobs)};
  }
  return {site,document,start,status,audit:()=>lastAudit};
}
module.exports={synchronizer};
