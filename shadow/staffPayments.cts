'use strict';
import type {Db, Env, Order, Scope} from './v2Types.cts';
import type {Row} from './serverTypes.cts';
import type {Bank, Offer} from './v2Bank.cts';

const sms: import('./staffPaymentSms.cts').Module=require('./staffPaymentSms.cts');
const {existingAttempt,confirmedCapture,reflected}:typeof import('./legacyBank.mts')=require('./legacyBank.mts');
const {transaction}:import('./v2Ledger.cts').Module=require('./v2Ledger.cts');
const {paymentLink,production}:typeof import('./publicHost.mts')=require('./publicHost.mts');
const {createHmac}:typeof import('node:crypto')=require('node:crypto');
const {guid}=require('../src/onec/identity');
const {reactScreen,time}=require('./view.cts').helpers;
type Binding={key:string;url:string;amount:number;expiresAt:number;details:Row};
const legacyRead:import('./legacySettlement.cts').Module=require('./legacySettlement.cts');
type Input={index:import('./addressImport.mts').Index;scope:Scope;body:Record<string,string>;key:string;valid:()=>boolean;legacy?:{
  row:Row;entry:Row;total:number
}};
type Status=Awaited<ReturnType<Bank['staffState']>>;
const waiting='Банк подтвердил, ждём отражения в 1С';
const failed='Не удалось подтвердить статус. Не запрашивайте оплату повторно.';
const stale='Данные изменились. Обновите карточку заказа.';
const description={
  paid:'Банк подтвердил оплату.',pending:'Банк пока не подтвердил оплату.',checking:failed,
  expired:'Срок оплаты истёк.',review:'Нужна сверка. Не запрашивайте оплату повторно.',
  refunded:'Банк сообщил о возврате. Нужна сверка.',partial:'Банк сообщил о частичном возврате. Нужна сверка.',
  reversed:'Банк сообщил об отмене платежа. Нужна сверка.'
};
function proof(env:Env,o:Binding){
  return createHmac('sha256',env.SHADOW_KEY!).update(JSON.stringify(['staff-sms',o.key,o.url,o.amount,
    o.expiresAt,sms.contacts(o.details).map(c=>[c.key,c.phone])])).digest('hex');
}
function controls(env:Env,key:string,token:string,details:Order['details'],offer:Offer|false|null,
    status:Status,message?:string,canSend=false){
  const sync=!!status&&(status.state==='paid'?!status.reflected:['pending','checking'].includes(status.state));
  const contact=canSend&&offer&&offer.expiresAt>Date.now()+60000&&sms.enabled(env)&&production(env)&&
    paymentLink(offer.url,env)?{
      proof:proof(env,{key,details,...offer}),
      buyer:sms.contacts(details)[0]?.label
    }:{};
  if(!sync&&!message&&!offer)return;
  return {action:'/v2/orders/'+key+'/payment',token,sync,...contact,message,
    checked:status?.checked&&'Статус банка на '+time(status.checked)};
}
function imported(row:Row,total:number,token:string,enabled:boolean,message?:string,
   context?:import('./legacySettlement.cts').Context,nonce?:string,env:Env=process.env){
  if(row.order?.details?.payment!=='online')return;
  const binding=existingAttempt(row,total);
  const data=context&&legacyRead.verify(row,total,context.data);
  const url=enabled&&data?.url||undefined;
  const contact=url&&context?.canSend&&data&&env.SHADOW_KEY?{
    proof:proof(env,{key:String(row.id),details:context.details,url,amount:data.due,expiresAt:data.expires}),
    buyer:sms.contacts(context.details)[0]?.label
  }:{};
  const note=data&&['reversed','refunded','partial','review'].includes(data.bank)?description.review:
    data?.bank==='paid'&&data.state==='unpaid'?waiting:
    data&&(data.state==='paid'||data.state==='extra')?'Повторная оплата не требуется.':
    data?.bank==='paid'&&data.state==='partial'?description.review:
    url?(context?.canSend?'':context?.smsStatus==='unverified'?
      'Для отправки СМС нужно подтвердить основной номер покупателя. Ссылку можно скопировать.':
      context?.smsStatus==='off'?'Отправка СМС недоступна. Ссылку можно скопировать.':
      'Не удалось подтвердить получателя СМС. Проверьте основной номер в карточке клиента.'):
    binding?.paid&&!confirmedCapture(row,total)?description.review:
    binding?.paid&&!reflected(row,total)?waiting:
    binding&&!binding.paid?'Ссылка недоступна до сверки. Не запрашивайте оплату повторно.':'';
  const sync=!!binding&&enabled;
  if(!sync&&!message&&!note)return;
  return reactScreen('paymentPanel',{staff:true,url,expiresAt:data?.expires,nonce,
    controls:{action:'/orders/'+row.id+'/payment',token,...contact,
    checked:data?'Сверка банка и 1С на '+time(data.timestamp):undefined,
    sync,message:[...new Set([note,message].filter(Boolean))].join(' ')}});
}
function allowed(body:Input['body']){
  const send=body.action==='sms';
  if(!send&&body.action!=='sync'||send&&(body.recipient!=='buyer'||
    !/^[a-f0-9]{64}$/.test(body.proof||'')))return false;
  return Object.keys(body).every(k=>['token','action','proof'].includes(k)||send&&k==='recipient');
}
// The public payment page and the staff SMS action both re-check the bank,
// order, invoice and amount before returning an active payment reference.
async function act(db:Db,env:Env,bank:Bank,input:Input,request?:typeof fetch){
  const {scope,key,body,valid,legacy}=input;
  if(scope.admin||scope.customer||!valid()||!allowed(body)||!bank.ready)return;
  if(legacy){
    const {row,entry,total}=legacy;
    const matching=existingAttempt(row,total);
    if(!matching||String(row.id)!==key||!await transaction(db,()=>require('./legacyInstructions.cts').canAct(db,scope,row,env,entry,true))||!valid())return;
    if(!matching.paid&&env.LL_PAYMENT_BRIDGE&&production(env)){
      const result=await legacyRead.context(db,env,scope,row,entry,true);
      if(!valid()||!result)return failed;
      const {actor,details,data,canSend}=result;
      if(data.due<=0)return data.due<0?'В 1С зафиксирована переплата. Оплата недоступна.':'В 1С подтверждена полная оплата.';
      if(!data.url)return data.bank==='paid'&&data.paid===0?waiting:description.review;
      if(body.action==='sync')return 'Сумма подтверждена. Ссылка доступна.';
      if(!canSend||!valid()||body.proof!==proof(env,{key,details,url:data.url,amount:data.due,expiresAt:data.expires}))return stale;
      return sms.send(db,env,{actor,uid:row.order.user_id,order:'import:'+key,number:key,recipient:'buyer',
        details,url:data.url,expiresAt:data.expires,valid},request);
    }
    if(body.action!=='sync')return;
    const state=await bank.checkImported(matching);
    if(!state||matching.paid&&state!=='paid')return failed;
    return description[state];
  }
  if(!guid(key))return;
  const receipts:import('./v2Receipts.cts').Module=require('./v2Receipts.cts');
  const read=()=>transaction(db,async()=>{
    const who=await receipts.viewer(db,scope,env);
    if(!who?.staff)return;
    const {rows:[order]}=await db.query<Order>(`SELECT o.*
      FROM v2.orders o WHERE o.checkout_key=$2 AND o.details->>'payment'='online' AND ${receipts.ownerSQL(who)}`,[who.id,key]);
    if(!order||!valid())return;
    const visible=require('./staffHistory.cts').entry(input.index,{...order,lines:[]},order);
    if(!visible.uid&&!visible.contact)return;
    return {actor:who.id,order};
  });
  const start=await read();
  if(!start)return;
  if(body.action==='sync'){
    const state=await bank.staffCheck(db,start.order.id);
    return state?description[state]:failed;
  }
  if(!sms.enabled(env)||!production(env))return 'Отправка СМС недоступна.';
  if(!await sms.eligibleBuyer(db,start.order.user_id,start.order.details))return stale;
  const offer=await bank.offer(db,start.order.id);
  if(!offer||!paymentLink(offer.url,env)||Number(start.order.total_cents)!==offer.total||
      body.proof!==proof(env,{key,details:start.order.details,...offer})||!valid())return stale;
  const checked=await bank.open(db,offer.url.split('/').at(-1)!);
  if(checked?.state!=='pending'||!checked.ticket)return checked?description[checked.state]:failed;
  const latest=await read();
  if(!latest||start.actor!==latest.actor||start.order.id!==latest.order.id)return;
  const current=await bank.offer(db,latest.order.id);
  if(!current||checked.number!==latest.order.number||checked.total!==current.total||
      checked.amount!==current.amount||checked.expiresAt!==current.expiresAt||
      body.proof!==proof(env,{key,details:latest.order.details,...current}))return stale;
  return sms.send(db,env,{actor:latest.actor,uid:latest.order.user_id,order:'ledger:'+key,number:String(latest.order.id),recipient:body.recipient!,
    details:latest.order.details,url:current.url,expiresAt:current.expiresAt,valid},request);
}
const api={act,controls,imported,waiting};
export type Module=typeof api;
module.exports=api;
