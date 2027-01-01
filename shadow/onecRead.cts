'use strict';
type Outcome='ok'|'denied'|'throttled'|'http'|'timeout'|'network'|'invalid';
type Stats=Record<Outcome|'requests'|'repeated'|'untracked'|'bytes'|'durationMs'|'maxMs',number>;
type Period={start:number;counts:Record<string,Stats>};
type Active=Period&{key:Buffer;seen:Set<string>};
type Source='inventory'|'history'|'documents';
export type Credentials={url?:string|undefined;user?:string|undefined;password?:string|undefined};
type Options={source:Source;check:(ok:unknown,reason?:string)=>void;maxBytes:number;maxSearch?:number};
type Request={
  entity:string;fields:string;filter:string;top:number;limit?:number;order?:string;skip?:number;
  signal:AbortSignal;onStatus(status:number):void;account?(bytes:number):void;
};
export type ODataRow=Record<string,unknown>;
export type Get=(entity:string,fields:string,filter:string,limit:number)=>Promise<ODataRow[]>;

const https: typeof import('node:https')=require('node:https');
const {randomBytes,createHmac}: typeof import('node:crypto')=require('node:crypto');

// Five-minute process counters. Do not retain URL strings, credentials,
// payloads, identifiers or exception text. Never cache or coalesce a read.
const interval=300000,capacity=1024;
const sources=['inventory','history','documents'];
let current:Active|undefined,previous:Period|null|undefined;
function period(){
  const start=Math.floor(Date.now()/interval)*interval;
  if(current?.start!==start){
    previous=current?.start===start-interval?{start:current.start,counts:current.counts}:null;
    current={start,key:randomBytes(32),seen:new Set(),counts:{}};
  }
  return current;
}
function metrics(){
  const {start,counts}=period();
  return structuredClone({intervalMs:interval,previous,current:{start,counts}});
}
function begin(source:Source,target: URL,authorization: string){
  const {counts,key,seen}=period();
  const stats=counts[source]??={requests:0,repeated:0,untracked:0,ok:0,denied:0,throttled:0,
    http:0,timeout:0,network:0,invalid:0,bytes:0,durationMs:0,maxMs:0};
  stats.requests++;
  const fingerprint=createHmac('sha256',key).update(authorization).update('\0').update(target.href).digest('base64');
  if(seen.has(fingerprint))stats.repeated++;
  else if(seen.size<capacity)seen.add(fingerprint);
  else stats.untracked++;
  return stats;
}

// Each caller owns its permitted entities, field lists, budgets, deadlines
// and cooldown policy. This transport cannot follow redirects or issue writes.
function reader({url,user,password}:Credentials,{source,check,maxBytes,maxSearch=Infinity}:Options){
  check(sources.includes(source)&&[url,user,password].every(v=>typeof v==='string'&&v.trim()&&!/[\x00-\x1f]/.test(v)));
  check(!user!.includes(':')&&!/[?#\\]/.test(url!)&&URL.canParse(url!));
  const root=new URL(url!);
  check(root.protocol==='https:'&&root.hostname&&!root.username&&!root.password);
  root.pathname=root.pathname.replace(/\/+$/,'').replace(/\/\$metadata$/i,'')+'/';
  const Authorization='Basic '+Buffer.from(user+':'+password,'utf8').toString('base64');
  return async({entity,fields,filter,top,limit=top,order,skip,signal,onStatus,account}:Request):Promise<ODataRow[]>=>{
    check(/^[\p{L}\d_]+(?:\/Balance)?$/u.test(entity));
    const target=new URL(entity,root);
    target.search='?$format=json&$top='+top+'&$select='+fields+'&$filter='+encodeURIComponent(filter)+
      (order?'&$orderby='+encodeURIComponent(order):'')+(skip?'&$skip='+skip:'');
    check(target.search.length<=maxSearch&&target.origin===root.origin&&target.pathname.startsWith(root.pathname));
    const stats=begin(source,target,Authorization),started=performance.now();
    let res,bytes=0,outcome:Outcome='network';
    try{
      res=await new Promise<import("node:http").IncomingMessage>((resolve,reject)=>https.get(target,{
        method:'GET',signal,rejectUnauthorized:true,
        headers:{Authorization,Accept:'application/json','Accept-Encoding':'identity'}
      },resolve).once('error',reject));
      const status=res.statusCode??0;
      if(status!==200){
        outcome=[401,403].includes(status)?'denied':status===429?'throttled':'http';
        onStatus(status);
        check(false);
      }
      outcome='invalid';
      check(/^application\/json(?:\s*;|$)/i.test(res.headers['content-type']||''));
      check(!res.headers['content-length']||Number(res.headers['content-length'])<=maxBytes,'size');
      const chunks=[];
      for await(const chunk of res){
        bytes+=chunk.length;
        account?.(chunk.length);
        check(bytes<=maxBytes,'size');
        chunks.push(chunk);
      }
      const data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
      const rows=data.value??data.d?.results,count=data['odata.count']??data['@odata.count']??data.d?.__count;
      // A partial register triggers the inventory reader's existing batch fallback.
      check(Array.isArray(rows)&&rows.length<=limit&&!data['odata.nextLink']&&!data['@odata.nextLink']&&!data.d?.__next&&
        (count==null||String(count)===String(rows.length)),'format');
      outcome='ok';
      return rows;
    }catch(error){
      if(signal.aborted||(error as NodeJS.ErrnoException)?.code==='ETIMEDOUT')outcome='timeout';
      throw error;
    }finally{
      const elapsed=Math.round(performance.now()-started);
      stats[outcome]++;
      stats.bytes+=bytes;
      stats.durationMs+=elapsed;
      stats.maxMs=Math.max(stats.maxMs,elapsed);
      res?.destroy();
    }
  };
}
export type Reader = ReturnType<typeof reader>;
const api={reader,metrics};
export type Module=typeof api;
module.exports=api;
