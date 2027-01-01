'use strict';
import type { Db, Env } from './v2Types.cts';
export type ClientConnection=Db&{on(event:'error'|'end',listener:()=>void):void;connect():Promise<void>;end():Promise<void>};
export type Manifest={
  origin:string;destination:string;counts:Record<string,number>;imported_at:Date;skipped?:boolean;
};

const {Client}:{Client:new(settings:object)=>ClientConnection}=require('pg');
const source=require('./source.cts');
const HOST='postgres-gegq.railway.internal', DATABASE='ligalap_v2';
const original='postgres.railway.internal';

function mode(env:Env){
  const {SHADOW_SOURCE_URL:input,SHADOW_LIVE_URL:output,SHADOW_IMPORT:task}=env;
  const first=source.connection(input);
  if(!output&&!task&&first.host===original)return 'mirror';
  if(!output||env.SHADOW_MODE!=='mirror')throw Error('V2_CONFIG');
  const to=source.connection(output);
  if(to.host!==HOST||to.database!==DATABASE||to.port!==5432)throw Error('V2_TARGET');
  if(task==='once'&&first.host===original&&first.port===5432)return 'copy';
  if((!task||task==='off')&&input===output)return 'v2';
  throw Error('V2_CONFIG');
}
async function openClient(env:Env){
  if(!['copy','v2'].includes(mode(env)))throw Error('V2_TARGET');
  const db=new Client({...source.connection(env.SHADOW_LIVE_URL,env.SHADOW_LIVE_PG_CA),
    options:'-c search_path=pg_catalog -c timezone=UTC', application_name:'ligalap_v2',
    idle_in_transaction_session_timeout:120000,statement_timeout:60000,query_timeout:65000});
  db.on('error',()=>{});
  try{
    await db.connect();
    const {rows:[row]}=await db.query<{name:string}>('SELECT current_database() AS name');
    if(row!.name!==DATABASE)throw Error('V2_TARGET');
    return db;
  }catch(error){
    await db.end().catch(()=>{});
    throw error;
  }
}
async function connect<T>(env:Env,work:(db:Db)=>Promise<T>){
  const db=await openClient(env);
  try{return await work(db)}finally{await db.end().catch(()=>{})}
}
async function manifest(db:Db){
  const {rows:[row]}=await db.query<Manifest>(`SELECT origin,destination,counts,imported_at FROM v2.snapshot WHERE singleton AND version=1`);
  if(!row||!row.counts?.users||!row.counts.products||!row.counts.orders||!/^[0-9a-f]{64}$/.test(row.origin))
    throw Error('V2_INCOMPLETE');
  return row;
}
async function prepare(env:Env){
  if(mode(env)!=='v2')throw Error('V2_CONFIG');
  return connect(env,async db=>{
    const row=await manifest(db);
    if(row.destination!==source.sourceId(env.SHADOW_SOURCE_URL)||row.origin===row.destination)
      throw Error('V2_BINDING');
    return row;
  });
}
const api={mode,openClient,connect,manifest,prepare};
export type Module=typeof api;
module.exports=api;
