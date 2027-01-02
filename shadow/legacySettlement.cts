'use strict';
import type {Row,HistoryService} from './serverTypes.cts';
import type {Db,Env,Scope,Connect} from './v2Types.cts';
const {createHash,createHmac,timingSafeEqual}:typeof import('node:crypto')=require('node:crypto');
const {existingAttempt,remember,recent}:typeof import('./legacyBank.mts')=require('./legacyBank.mts');
const {production,productionHost}:typeof import('./publicHost.mts')=require('./publicHost.mts');
const {normalize}:typeof import('./phoneRules.mts')=require('./phoneRules.mts');
const sms:import('./staffPaymentSms.cts').Module=require('./staffPaymentSms.cts');
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {validSettlement}=require('../src/onec/paymentRead');
type Data={id:number;revision:number;digest:string;timestamp:number;bank:string;total:number;paid:number;due:number;
 state:string;closed:boolean;expires:number;url?:string};
type Context={data:Data;details:Row;canSend:boolean;actor:number;smsStatus?:string};
function validUrl(value:unknown,id:string){
 const prefix='https://'+productionHost;
 return typeof value==='string'&&/^[1-9]\d{0,9}$/.test(id)&&(value===prefix+'/p/'+id||
   value.startsWith(prefix+'/pay#')&&/^[a-zA-Z0-9_-]{22}$/.test(value.slice(prefix.length+5)));
}
function digest(row:Row){
 const l=row.related.payments[0];
 return createHash('sha256').update(JSON.stringify([Number(row.id),row.order.user_id,row.order.edit_revision,
  l.bank_id,l.bank_number,String(l.ut_ref).toLowerCase(),Number(l.amount_kopecks)])).digest('hex');
}
function verify(row:Row,total:number,d:Data):Data|undefined{
 const bound=existingAttempt(row,total);
 if(!bound||!d||d.digest!==digest(row)||d.id!==Number(row.id)||d.revision!==row.order.edit_revision||
    !Number.isSafeInteger(d.timestamp)||d.timestamp>Date.now()+5000||d.timestamp<Date.now()-335000||
    !validSettlement(d)||d.total!==total||!['paid','pending','review','expired','partial','refunded','reversed'].includes(d.bank))return;
 if(d.url&&(!validUrl(d.url,String(row.id))||d.state!=='unpaid'||d.bank!=='pending'||bound.paid||
    d.closed||d.due!==bound.amount||d.paid!==0||!Number.isSafeInteger(d.expires)||
    d.expires<=Date.now()+60000||+new Date(row.related.payments[0].expires_at)!==d.expires)){
   const {url,...safe}=d;
   return safe;
 }
 return d;
}
// No browser or order field can choose the host, path, response or destination.
async function read(row:Row,total:number,env:Env,force=false,request:typeof fetch=fetch):Promise<Data|undefined>{
 const secret=env.LL_PAYMENT_BRIDGE,id=String(row.id);
 if(!production(env)||!secret||secret.length<40||!existingAttempt(row,total)||!/^[1-9]\d{0,9}$/.test(id))return;
 const path='/internal/settlement/'+id+'/'+(force?'check':'read')+'/'+Date.now();
 const sign=(payload:string)=>createHmac('sha256',secret).update(payload).digest('hex');
 try{
  const res=await request('http://web.railway.internal:8080'+path,{method:'GET',redirect:'error',
   headers:{Authorization:'Bearer '+sign(path)},signal:AbortSignal.timeout(force?30000:6000)});
  if(!res.ok){await res.body?.cancel();return}
  const proof=res.headers.get('x-ll-proof'),body=await res.text();
  if(!proof||!/^[0-9a-f]{64}$/.test(proof)||body.length>2048||
     !timingSafeEqual(Buffer.from(proof),Buffer.from(sign(path+'\n'+body))))return;
  const result=verify(row,total,JSON.parse(body));
  if(!result||force&&result.timestamp<Date.now()-60000)return;
  remember(row,result);
  return result;
 }catch{return}
}
function buyer(row:Row){
 const d=row.order.details,phone=normalize(d.for_other?d.buyer?.phone:d.phone);
 return {buyer_phone:phone&&phone===normalize(row.related?.buyer?.phone)?phone:null,kind:d.kind};
}
async function recipient(db:Db,row:Row,env:Env,data:Data){
 const details=buyer(row);
 if(!data.url||!sms.enabled(env))return {details,smsStatus:'off'};
 // Early orders did not record the purchasing role. Use the active
 // approved account and revalidate that same role again at send time.
 if(!details.kind&&details.buyer_phone){
  const record=await require('./liveAccess.cts').lookup(db,{id:row.order.user_id},{lock:true});
  details.kind=record?.identity?.role;
 }
 return {details,smsStatus:await sms.buyerCheck(db,row.order.user_id,details)};
}
async function context(db:Db,env:Env,scope:Scope,row:Row,entry:Row,force=false):Promise<Context|undefined>{
 if(!existingAttempt(row,entry.total)||!production(env)||scope.admin||scope.customer)return;
 const permitted=()=>transaction(db,async()=>{
  if(!await require('./legacyInstructions.cts').canAct(db,scope,row,env,entry,true))return;
  const who=await require('./v2Receipts.cts').viewer(db,scope,env);
  return who?.staff?who.id:undefined;
 });
 const actor=await permitted();
 if(!actor)return;
 const data=await read(row,entry.total,env,force);
 if(!data||actor!==await permitted())return;
 const {details,smsStatus}=await transaction(db,()=>recipient(db,row,env,data));
 return {data,details,canSend:smsStatus==='ok',smsStatus,actor};
}
function project(row:Row,d:Data){
 const p={ref:row.related.ut.ref.toLowerCase(),state:d.state,total:d.total,paid:d.paid,due:d.due,
  closed:d.closed,stale:false,verified:true,bank:d.bank,checked_at:new Date(d.timestamp).toISOString()};
 return {...row,related:{...row.related,ut_payment:p}};
}
// Refresh only open imported links. The gateway coalesces reads with its
// existing worker. No history request, user or tab starts a second poller.
function watch(history:HistoryService,env:Env,connect:Connect){
 let stopped=false,task:Promise<void>|undefined,timer:NodeJS.Timeout;
 let diagnostics=Number(env.LL_VERIFY_UNTIL)>Date.now();
 async function tick(){
  const index=history.current();
  if(!index)return;
  for(const entry of index.visible){
   if(stopped)return;
   if(entry.origin!=='site'||!entry.row||entry.row.order?.details?.payment!=='online')continue;
   const {row,total}=entry,binding=existingAttempt(row,total);
   const audit=diagnostics&&Date.now()<Number(env.LL_VERIFY_UNTIL)&&
     env.LL_VERIFY_ORDERS?.split(',').slice(0,10).includes(String(row.id));
   const last=recent(row,total);
   if(!audit&&(!binding||binding.paid||last&&Date.now()-last.timestamp<295000||
      +new Date(row.related.payments[0].expires_at)<Date.now()-86400000))continue;
   const data=binding?await read(row,total,env):undefined;
   if(audit){
    const status=data?.url&&await connect(db=>transaction(db,async()=>
      (await recipient(db,row,env,data)).smsStatus)).catch(()=>'check_error');
    const summary=require('./staffOrder.mts').project(entry);
    console.log('Payment status '+JSON.stringify({order:Number(row.id),bound:!!binding,
      displayed:summary.pay,consistent:summary.paymentSummary?.paid===data?.paid&&!!data,
      linkCount:row.related?.payments?.length,ambiguous:row.related?.page?.ut_ambiguous,
      archive:row.related?.payment?.state,match:!!data&&data.total===total,
      state:data?.state,bank:data?.bank,verified:!!data,link:!!data?.url,sms:status==='ok',smsStatus:status,
      guest:!!row.related?.buyer?.desk_guest,kindSaved:!!row.order.details.kind,
      contact:!!buyer(row).buyer_phone,configured:sms.enabled(env)}));
   }
  }
  diagnostics=false;
 }
 function run(){
  task=tick().catch(()=>console.warn('Legacy settlement check deferred')).finally(()=>{
    if(!stopped)timer=setTimeout(run,history.current()?20000:4000);
  });
 }
 run();
 return ()=>{stopped=true;clearTimeout(timer);return task};
}
const api={read,context,project,verify,digest,validUrl,buyer,watch};
export type Module=typeof api;
export type {Context};
module.exports=api;
