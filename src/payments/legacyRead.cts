'use strict';
import type {IncomingMessage,ServerResponse} from 'node:http';
const {createHmac,timingSafeEqual,createHash}:typeof import('node:crypto')=require('node:crypto');
const {inspection,same,sameTerms,fingerprint}=require('../onec/exchange');
const {review,tracks,paymentReady}=require('../onec/orderShipment');
const {number}=require('../onec/simulator');
const {amount,publicLink}=require('./orderBill');
const {snapshot,ready,sameOrder,ledger,balance,received,usable,enabled}=require('./orderBalance');
type Row=Record<string,any>;
type Bank={registered:boolean;state:string;id:string;refunded?:number};
type Data={id:number;revision:number;digest:string;timestamp:number;state:string;bank:string;
 total:number;paid:number;due:number;closed:boolean;expires:number;url?:string};
type Entry={data:Data;raw:string;bank:Bank;job?:Row};
const keyFor=(o:Row)=>createHash('sha256').update(JSON.stringify([o.id,o.edit_revision,o.user_id,o.status,
 o.exchange,o.job,o.observed_version,o.payment_choice,o.pending_edit,o.cancel_request_id,o.onec_review,
 o.onec_auto,o.warehouse_status,fingerprint(o)])).digest('hex');
const ttl=330000;
const digest=(o:Row,l:Row)=>createHash('sha256').update(JSON.stringify([o.id,o.user_id,o.edit_revision,
 l.bank_id,l.bank_number,String(l.ut_ref).toLowerCase(),Number(l.amount_kopecks)])).digest('hex');

// Re-evaluate the document, invoice and shipment with read operations only.
// A successful read is a short-lived payment proof, never an exchange update.
async function inspectOrder(o:Row,io=inspection,stage: (name:string)=>void=()=>{}){
 const j=o.job;
 stage('binding');
 if(!tracks(o,j)||!['synced','error'].includes(o.exchange)||o.observed_version||o.onec_review||
    j.shipment?.paymentConflict||j.hash!==fingerprint(o))return;
 stage('lookup');
 const x=await io.lookup(number(o.id));
 if(!x)return;
 if(x.Статус==='Закрыт'){stage('closed');return}
 // Dispatch date and planning mode can change after checkout. Recheck
 // this snapshot again at confirmation. The address, delivery method,
 // warehouse, parties, amounts and every invoice line must still match.
 const doc={...j.doc,ДатаОтгрузки:x.ДатаОтгрузки,
   ВидПланированияДоставки:x.ВидПланированияДоставки};
 stage('terms');
 if(!sameTerms(x,doc)){
  const fields=['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Склад_Key','Соглашение_Key',
    'Организация_Key','Валюта_Key','СуммаДокумента','ТребуетсяДоставка','ТочкаДоставки_Key',
    'ЗонаДоставки_Key','АдресДоставки','СпособДоставки25','СпособУказанияДоставки','ВидПланированияДоставки'];
  const mismatch=fields.filter(k=>x[k]!==doc[k]);
  stage(mismatch.length?'terms-'+mismatch.join(','):'delivery-fields');
  return;
 }
 stage('lines');
 if(!same(x,doc))return;
 stage('review');
 const result=await review(o,j,x,io);
 stage(result.shipment.paymentConflict?'conflict':result.shipment.warning?'invoice-warning':
    !result.covered?'coverage':'invoice-binding');
 if(result.shipment.paymentConflict||!result.invoice||j.invoice?.ref!==result.invoice.ref)return;
 const next={...j,doc,version:x.DataVersion,remote:x.Статус,warehouse:result.warehouse,
  shipment:result.shipment,invoice:result.invoice};
 if(!paymentReady(o,next,result)){
  if(result.covered)stage('reservation');
  return;
 }
 next.shipment.paymentReady=true;
 return next;
}

function reader({db,env,readState,inspect=inspectOrder}:{
 db:unknown;env:NodeJS.ProcessEnv;readState:(l:Row)=>Promise<Bank>;
 inspect?:typeof inspectOrder}){
 const memory=new Map<number,Entry>(),inflight=new Map<number,Promise<Data|undefined>>();
 function project(o:Row|undefined){
  if(!o)return;
  const record=memory.get(o.id);
  const base={...o,bankOnly:true,exchange:'error',linkClosed:!!o.job?.closed||o.status==='delivered'};
  if(o.details?.payment!=='online'||!record||Date.now()-record.data.timestamp>ttl||record.raw!==keyFor(o))return base;
  return {...base,linkClosed:record.data.closed,bankReading:record.bank,
    exchange:record.job?'synced':'error',job:record.job||o.job};
 }
 async function load(id:number,observed?:Bank){
  const o=await snapshot(db,id);
  const rows=await ledger(db,id),l=rows.at(-1);
  if(!o||rows.length!==1||!l.managed||!l.bank_id||l.refused||l.failed_at||
     !l.public_code||l.page_ref!==l.ut_ref||o.payment_choice!=null||!sameOrder(o,l)||
     !['pending','paid','expired','partial','refunded','reversed','review'].includes(l.state)||
     Number(l.credit_kopecks)!==0||Number(l.amount_kopecks)!==amount(o))return;
  const b=observed||await readState(l);
  if(!b||b.id!==l.bank_id)return;
  if(!['pending','paid','expired','partial','refunded','reversed','review'].includes(b.state)||
     l.state!=='pending'&&l.state!==b.state&&!(l.state==='paid'&&['partial','refunded','reversed'].includes(b.state)))return;
  const total=amount(o),paid=received({...l,state:b.state,refunded_kopecks:b.refunded||0});
  if(!Number.isSafeInteger(total)||total<=0||!Number.isSafeInteger(paid)||paid<0||paid>total||
    b.state==='partial'&&(!paid||paid===total))return;
  const data:Data={id,revision:o.edit_revision,digest:digest(o,l),timestamp:Date.now(),bank:b.state,
   total,paid,due:total-paid,state:paid===total?'paid':paid?'partial':'unpaid',
   closed:!!o.job?.closed||o.job?.remote==='Закрыт'||o.status==='delivered',expires:+l.expires_at};
  const entry:Entry={data,raw:keyFor(o),bank:b};
  let phase='balance';
  if(!data.closed&&data.due>0&&
     b.registered&&b.state==='pending'&&l.state==='pending'&&!l.closed_at&&!l.invalidated_at&&l.expires_at>Date.now()&&
     (!l.by_number||o.details.sberNumberLink===true)&&enabled(env)){
   phase='document';
   const job=await inspect(o,undefined,name=>{phase=name;if(name==='closed')data.closed=true}).catch(()=>undefined);
   if(job&&!data.closed){
    const projected={...o,job,bankOnly:true,exchange:'synced'};
    phase='eligibility';
    if(ready(projected)&&usable(projected,l,balance(projected,rows),env)){
     entry.job=job;
     data.url=publicLink(env,l);
     phase='ready';
    }
   }
  }
  if(Date.now()-data.timestamp>60000)return;
  const current=await snapshot(db,id),links=await ledger(db,id),link=links.at(-1);
  if(!current||keyFor(current)!==entry.raw||links.length!==1||link.bank_id!==l.bank_id||
     link.code!==l.code||link.state!==l.state||!!link.invalidated_at!==!!l.invalidated_at||link.failed_at||link.refused||
     link.method_changed||link.form_url!==l.form_url||link.order_hash!==l.order_hash||
     link.public_code!==l.public_code||link.by_number!==l.by_number||
     digest(current,link)!==data.digest||+link.expires_at!==data.expires)return;
  memory.set(id,entry);
  console.log('Payment reconciliation '+JSON.stringify({id,state:data.state,bank:b.state,phase,closed:data.closed,enabled:enabled(env)}));
  return data;
 }
 async function check(id:number,force=false,observed?:Bank){
  const previous=memory.get(id);
  if(!force&&previous&&Date.now()-previous.data.timestamp<ttl)return previous.data;
  if(inflight.has(id))return inflight.get(id);
  memory.delete(id);
  const task=load(id,observed).catch((e:unknown)=>{
   const message=(e as Error)?.message||'';
   console.warn('Payment read deferred '+JSON.stringify({id,reason:/^HTTP[0-9]{3}$/.test(message)?message:'unverified'}));
   return undefined;
  }).finally(()=>inflight.delete(id));
  inflight.set(id,task);
  return task;
 }
 return {check,project};
}

// This endpoint is on the Railway private network only. Neither a public
// payment code nor a user session grants access. Never return a bank form.
function handle(req:IncomingMessage,res:ServerResponse,check:ReturnType<typeof reader>['check'],key?:string){
 const path=req.url||'';
 const m=/^\/internal\/settlement\/([1-9]\d{0,9})\/(read|check)\/(\d{13})$/.exec(path);
 const auth=req.headers.authorization||'';
 if(req.method!=='GET'||req.headers.host!=='web.railway.internal:8080'||req.headers['x-forwarded-for']||
    req.headers['x-forwarded-host']||req.headers['x-real-ip']||!m||!key||key.length<40||
    Math.abs(Date.now()-Number(m[3]))>30000||!/^Bearer [a-f0-9]{64}$/.test(auth)||
    !timingSafeEqual(Buffer.from(auth.slice(7)),Buffer.from(createHmac('sha256',key).update(path).digest('hex')))){
  res.writeHead(404);res.end();return;
 }
 void check(Number(m[1]),m[2]==='check').then(data=>{
  const body=JSON.stringify(data||null);
  res.writeHead(data?200:409,{'cache-control':'no-store','content-type':'application/json',
    'x-ll-proof':createHmac('sha256',key).update(path+'\n'+body).digest('hex')});
  res.end(body);
 }).catch(()=>{res.writeHead(503);res.end()});
}
module.exports={reader,handle,inspectOrder,digest};
