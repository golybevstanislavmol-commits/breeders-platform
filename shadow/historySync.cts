'use strict';
import type { Row, Db, Connect, Store } from './serverTypes.cts';
import type { Compile, Generation } from './history.cts';
import type { HistorySource, Manager, SourceReport } from './historySource.cts';
import type { Change } from './kennelImport.mts';

type ChangeSet = Array<(data: Generation) => boolean>;
type Settings = {
  clock?: () => number;
  read?: Connect;
  direct?: {refresh(report: SourceReport): Promise<Generation>};
  load?: HistorySource['readHistory'];
};
const {compile}: {compile: Compile}=require('./history.cts');
const {readOnly}=require('./source.cts');
const {readHistory,clientAdded,applicationApproved}: HistorySource=require('./historySource.cts');
const refreshMs=300000;
function create(store: Store,env: NodeJS.ProcessEnv,{clock=Date.now,read=(work: (db: Db) => Promise<unknown>)=>readOnly(env.SHADOW_SOURCE_URL,env.SHADOW_PG_CA,work),
    direct=require('./historyDirect.cts').create(env,{clock,cache:store.summary?store.profiles:null}),load=readHistory}: Settings={}){
  let generation: Generation | undefined,revision: number | undefined,index: ReturnType<Compile> | null | undefined;
  let timer: NodeJS.Timeout | undefined,pending: Promise<void> | undefined,stopped=false,state='waiting';
  const reading=new Set<ChangeSet>();
  const fresh=()=>generation&&clock()-generation.at!<3*refreshMs;
  function current(){
    if(!fresh())return null;
    if(!index||revision!==store.orderRevision){
      index=compile(generation!,store);
      revision=store.orderRevision;
    }
    return index;
  }
  // A scan may already hold a pre-commit snapshot, including while loading
  // 1C. Replay only commits made during that scan, against its own guards.
  function committed<T>(apply: (data: Generation, row: T) => boolean,row?: T){
    const change=(data: Generation)=>apply(data,row!);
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
    const changes: ChangeSet=[];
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
    clientAdded:(row: Row)=>committed(clientAdded,row),
    kennelsChanged:(rows: Change[])=>committed(require('./kennelImport.mts').applyKennels,rows),
    applicationApproved:(row: Row)=>committed(applicationApproved,row),
    staffChanged:(row: Manager & {active:boolean},subjects: string[],to: number)=>committed(data=>{
      data.managers=data.managers.filter(m=>m.id!==row.id);
      if(row.active)data.managers.push({id:row.id,name:row.name,ref:row.ref,revision:row.revision});
      for(const subject of subjects)if(data.owners&&!data.stopped?.has(subject))
        data.owners.set(subject,{id:to,admin:false});
      return true;
    }),
    assignmentChanged:(subject: string,id: number)=>committed(data=>{
      if(!data.owners||data.stopped?.has(subject))return false;
      data.owners.set(subject,{id,admin:false});
      return true;
    }),
    probe:()=>fresh()?generation:null};
}
module.exports={create};
