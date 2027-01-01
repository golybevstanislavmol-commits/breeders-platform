'use strict';
import type {IncomingMessage,Server} from 'node:http';
const http: typeof import('node:http')=require('node:http');
const {once}: typeof import('node:events')=require('node:events');
const {randomBytes}: typeof import('node:crypto')=require('node:crypto');


// Only for the one-time credential page returned by a local test fixture.
// Attribute order and capitalization differ between HTML renderers.
function issuedPassword(page: string){
  return page.match(/<label>Пароль<input\b(?=[^>]*\breadonly\b)(?=[^>]*\bautocomplete="off")(?=[^>]*\bspellcheck="false")[^>]*\bvalue="([\w-]{43})"/i)?.[1];
}

export type Form = Record<string,string | number | null | undefined>;

// A private fixture can route successive requests to different workers. Bind
// only to loopback, with a fresh per-listener guard. Never follow redirects.
async function loopback(current: ()=>Server, timeout: number){
  const key=randomBytes(32).toString('base64url');
  const listener=http.createServer((req,res)=>{
    if(req.headers['x-probe']!==key){res.writeHead(403);res.end();return}
    current().emit('request',req,res);
  });
  function close(){
    listener.close();
    listener.closeAllConnections();
  }
  try{
    listener.listen(0,'127.0.0.1');
    await once(listener,'listening');
    const address=listener.address();
    if(!address||typeof address==='string')throw Error('probe_address');
    const {port}=address,origin='http://127.0.0.1:'+port,signal=AbortSignal.timeout(timeout);
    async function request(path: string,cookie: string,body?: Form | null,extra?: Record<string,string>){
      const headers: Record<string,string>={...extra,origin,cookie,'x-probe':key};
      if(body)headers['content-type']='application/x-www-form-urlencoded';
      const req=http.request({hostname:'127.0.0.1',port,agent:false,path,method:body?'POST':'GET',headers,signal});
      const response=once(req,'response');
      req.end(body?new URLSearchParams(Object.entries(body).map(([k,v]): [string,string]=>[k,String(v)])).toString():undefined);
      const [res]=await response as [IncomingMessage];
      const chunks: Buffer[]=[];
      for await(const chunk of res)chunks.push(chunk);
      return {res,text:Buffer.concat(chunks).toString()};
    }
    return {request,close};
  }catch(error){close();throw error}
}
export type Probe = {issuedPassword: typeof issuedPassword; loopback: typeof loopback};
module.exports={issuedPassword,loopback};
