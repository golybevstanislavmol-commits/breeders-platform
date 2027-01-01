'use strict';
import type { Row, Store, Snapshot } from './serverTypes.cts';
import type { Manifest } from './v2Database.cts';
type Source=import('./source.cts').Module;
type ReaderSource=Pick<Source,'sourceId'|'scan'>&Partial<Pick<Source,'readCatalog'|'scanArchive'>>;
type Reader=ReturnType<import('./onec.cts').Module['createOnec']>;
type Audit={priorities:string[];integrations:unknown;research?:unknown;stamp?:string};
type Inspection=NonNullable<Awaited<ReturnType<Reader>>['diagnostic']>;

const {createHash}: typeof import('node:crypto')=require('node:crypto');

// Separate schedules, never more than one in-flight read per source.
// Only a completed site scan can introduce another 1C document reference.
function synchronizer(store: Store,env: NodeJS.ProcessEnv,{postgres=require('./source.cts'),onec=require('./onec.cts'),clock=Date.now,access,snapshot:imported,photos}: { postgres?: ReaderSource; onec?: import('./onec.cts').Module; clock?: () => number; access?: {available():Promise<boolean>}; snapshot?: Manifest; photos?: {warm(catalog:Snapshot):Promise<unknown>} }={}){
  const url=env.SHADOW_SOURCE_URL;
  const xml=env.SHADOW_MODE==='mirror'&&postgres.readCatalog?
    require('./catalogXml.cts').create({url:env.LL_CATALOG_XML_URL,clock,cache:imported&&store.profiles}):null;
  let lastAudit:Audit|null=null,archive:Row|null=null,archiveAt=0,catalog:Snapshot|null=null;
  const markStale=()=>{if(catalog)catalog={...catalog,stale:true}};
  const details=new Map<string,{revision:number;value:Inspection}>();
  let pending: Row[]=[],checks:(()=>Promise<unknown>)[]=[];
  const cache=new Map();
  const {prepare,run}=require('./replay/archiveReview.cts');
  function inspection(row: Row){
    const cached=details.get(row.id);
    return cached&&cached.revision===row.revision&&!row.failed&&!row.pending?cached.value:null;
  }
  // One priority read per conflicting order per process, in the normal GET
  // slot. Never bypass the pause or retry a failed read ahead of schedule.
  const reviewed=new Map<string,number>(),prioritized=new Set<string>();
  let priority:string[]=[];
  let source=url?'syncing':'waiting',reader:Reader|null|undefined,reading=false,checking=false;
  let pauseUntil=0,ut='waiting',confirmed=false,dbId:string|null|undefined,owner=false,matched=false;
  if(url){
    try{
      dbId=postgres.sourceId(url);
      // Local encrypted records are bound to their original dataset.
      // Only a completed copy of that exact dataset can reuse the binding.
      if(imported&&imported.destination!==dbId)throw Error('SOURCE_CHANGED');
      store.bind('source',imported?.origin||dbId);
    }catch{source='error';dbId=null}
  }
  if(env.SHADOW_ONEC_URL||env.SHADOW_ONEC_USER||env.SHADOW_ONEC_PASSWORD){
    try{
      const address=env.SHADOW_ONEC_URL;
      if(env.SHADOW_MODE==='training')throw Error('DEMO');
      reader=onec.createOnec({url:address,user:env.SHADOW_ONEC_USER,password:env.SHADOW_ONEC_PASSWORD});
      store.bind('onec',createHash('sha256').update(address!).digest('hex'));
      ut='syncing';
    }catch{reader=null;ut='error'}
  }
  function status(){
    const snapshot=store.status();
    return {...snapshot,training:env.SHADOW_MODE==='training',source,owner,matched,
      onec:reader&&snapshot.failed?'error':ut,readOnly:confirmed,
      ...(imported&&{independent:true,importedAt:imported.imported_at})};
  }
  async function site(){
    if(!dbId||reading)return;
    reading=true;
    try{
      // The feed never blocks a site scan or shares its database transaction.
      // A complete refresh is picked up by the next catalogue snapshot.
      xml?.refresh();
      store.clear();
      source='syncing';
      const audit: Row={};
      const report=await postgres.scan(url!,store.page,{ca:env.SHADOW_PG_CA,audit,independent:!!imported});
      if(report.source!==dbId)throw Error('SOURCE_CHANGED');
      store.publish(imported?{...report,source:imported.origin}:report,new Date(clock()).toISOString());
      matched=store.status().count===report.count;
      confirmed=true;source='ready';
      owner=access?await access.available().catch(()=>false):false;
      // Read the whole storefront, independently of which items have orders.
      // Publish in a single swap after the read-only transaction has ended.
      if(xml){
        try{
          const report=await postgres.readCatalog!(url!,{ca:env.SHADOW_PG_CA,search:true});
          const next:Snapshot=require('./catalog.cts').build(xml.enrich(report),dbId,clock());
          require('./catalogPreferences.cts').restore(next,store.profiles);
          catalog=next;
          if(photos)photos.warm(catalog).catch(()=>console.warn('Photo warmup skipped'));
        }catch{
          markStale();
          console.warn('Shadow catalog read did not complete');
        }
      }
      if(matched&&report.count&&audit.control){
        try{
          if(postgres.scanArchive&&(!archive||clock()-archiveAt>=(archive.failed?900000:21600000))){
            try{archive=await postgres.scanArchive(url!,{ca:env.SHADOW_PG_CA})}
            catch{archive={available:false,failed:true}}
            archiveAt=clock();
            pending=prepare(archive,reader);
          }
          audit.archive=archive?{...archive,at:new Date(archiveAt).toISOString()}:null;
          audit.inspection=inspection;
          const completed:Audit=await require('./replay/index.cts').audit(store,audit,store.status().syncedAt,reviewed);
          lastAudit=completed;
          checks=require('./replay/integrations.cts').schedule(completed.integrations,reader,cache,clock);
          priority=completed.priorities.filter((id: string)=>!prioritized.has(id));
        }catch{
          console.warn('Shadow CJM scan did not complete');
        }
      }
    }catch{
      markStale();
      source='error';confirmed=false;matched=false;owner=false;
      // Do not log connection strings, error objects or rows.
      console.warn('Shadow site read did not complete');
    }finally{reading=false;store.clear()}
  }
  async function document(){
    if(!reader||!confirmed||checking||clock()<pauseUntil)return;
    let job;
    if(priority.length&&prioritized.size<5){
      const id=priority.shift()!,row=store.get(id);
      prioritized.add(id);
      const ref=String(row?.related?.ut?.ref||'').toLowerCase();
      if(row?.ut&&!row.removed&&!row.failed&&!row.pending&&row.ut.ref===ref)
        job={id,ref,revision:row.revision};
    }
    if(!job&&checks.length){
      checking=true;
      try{await checks.shift()!()}
      catch(cause){const error=cause as Error & Row;if(error.message==='onec_pause')pauseUntil=clock()+900000}
      finally{checking=false}
      return;
    }
    if(!job&&pending.length){
      // At most one small archive batch per normal queue slot, never in
      // parallel with another 1C call. No retry ahead of the usual pause.
      const next=pending.shift();
      checking=true;
      try{await run(next,reader,clock)}
      catch(cause){const error=cause as Error & Row;if(error.message==='onec_pause')pauseUntil=clock()+900000}
      finally{checking=false}
      return;
    }
    job??=store.next(clock());
    if(!job){
      if(!store.status().linked)ut='waiting';
      else if(store.status().utAt)ut='ready';
      return;
    }
    checking=true;
    try{
      const {diagnostic,...result}=await reader(job.ref,{inspect:prioritized.has(job.id)});
      if(result.ref!==job.ref)throw Error('WRONG_DOCUMENT');
      store.reconcile(job,result,clock());ut='ready';
      if(prioritized.has(job.id)){
        const row=store.get(job.id);
        if(row&&!row.failed&&!row.pending&&row.ut?.ref===job.ref&&row.ut.version===result.version&&
           row.ut?.invoices?.length===result.invoices?.length&&(!diagnostic||
           JSON.stringify(row.ut.invoices)===JSON.stringify(result.invoices))){
          reviewed.set(job.id,row.revision);
          if(diagnostic)details.set(job.id,{revision:row.revision,value:diagnostic});
          else details.delete(job.id);
        }
      }
    }catch(cause){const error=cause as Error & Row;
      if(error.message==='onec_pause')pauseUntil=clock()+900000;
      store.reconcile(job,null,clock());ut='error';
      console.warn('Shadow document read did not complete');
    }finally{checking=false}
  }
  function start(){
    let stopped=false;
    const handles=new Set<NodeJS.Timeout>(),jobs=new Set<Promise<void>>();
    function loop(work:()=>Promise<void>,delay:number){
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
    return async()=>{stopped=true;for(const h of handles)clearTimeout(h);await Promise.all([...jobs,xml?.pending()])};
  }
  return {site,document,start,status,catalog:()=>catalog,audit:()=>lastAudit,inspection};
}
const api={synchronizer};
export type Module=typeof api;
module.exports=api;
