import type {Bank} from './v2Bank.cts';
import type {BankObservation} from './paymentObservation.mts';

// Historic orders never create a new bank attempt. Only a single verified
// binding can be checked. No URL, phone, or form data comes from this record.
type Money=string|number|null|undefined;
type Link={
  order_id?:number;bank_number?:string;bank_id?:string;bank_state?:string;
  amount_kopecks?:Money;total_kopecks?:Money;credit_kopecks?:Money;refunded_kopecks?:Money;
  ut_ref?:string;edit_revision?:number;managed?:boolean;method_changed?:boolean;
  created_at?:string;expires_at?:string;closed_at?:string;paid_at?:string;invalidated_at?:string;failed_at?:string;refused?:boolean;
};
export type LegacyOrder={
  id?:number|string;removed?:boolean;training?:boolean;
  order?:{id?:number|string;status?:string;user_id?:number;edit_revision?:number;payment_choice?:unknown;details?:{payment?:string;payment_review?:boolean}|null};
  related?:{
    payment?:{order_id?:number|string;state?:string;edit_revision?:number|null;amount_kopecks?:Money;bank_id?:string;bank_number?:string};
    ut?:{ref?:string};page?:{order_id?:number|string;ut_ref?:string;ut_ambiguous?:boolean;settled_revision?:number};
    ut_payment?:{state?:string;ref?:string;total?:Money;due?:Money;paid?:Money;reason?:string};
    payments?:readonly Link[];
  };
};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export function existingAttempt(r:LegacyOrder,total:number|null|undefined){
  const o=r.order,{payment:c,page,ut,payments}=r.related||{};
  if(!o||r.removed||o.details?.payment!=='online'||o.details.payment_review||o.payment_choice||
    o.edit_revision==null||!total||!Number.isSafeInteger(total)||total<=0||
    !c||!page||page.ut_ambiguous!==false||!ut?.ref||!uuid.test(ut.ref)||!payments||payments.length!==1)return;
  const l=payments[0]!;
  if(!l.bank_id||!uuid.test(l.bank_id)||!l.bank_number||!l.managed||l.refused!==false||l.method_changed!==false||
    l.failed_at||l.invalidated_at||l.ut_ref!==ut.ref.toLowerCase()||page.ut_ref!==l.ut_ref||
    String(l.order_id)!==String(r.id)||l.edit_revision!==o.edit_revision||c.edit_revision!==o.edit_revision||
    c.bank_id!==l.bank_id||c.bank_number!==l.bank_number||Number(c.amount_kopecks)!==total||
    Number(l.total_kopecks)!==total||Number(l.amount_kopecks)!==total||
    String(l.credit_kopecks)!=='0'||String(l.refunded_kopecks)!=='0')return;
  const paid=l.bank_state==='paid'&&!!l.closed_at&&!!l.paid_at&&c.state==='paid'&&page.settled_revision===o.edit_revision;
  if(!paid&&!(l.bank_state==='pending'&&!l.closed_at&&!l.paid_at&&['pending','review'].includes(c.state||'')))return;
  return {orderNumber:l.bank_number,orderId:l.bank_id,amount:total,paid};
}

// A revoked link can only be inspected. Its historical summary may be stale,
// so bind directly to the single unique bank operation, never to the summary.
// This is deliberately separate from existingAttempt and the URL/SMS path.
export function closedAttempt(r:LegacyOrder,total:number|null|undefined){
  const o=r.order,{payment,page,ut,payments}=r.related||{};
  if(r.removed||r.training||!o||o.status==='cancelled'||o.details?.payment!=='online'||
    o.details.payment_review||o.payment_choice||!total||!Number.isSafeInteger(total)||total<=0||
    !/^[1-9]\d*$/.test(String(r.id))||String(o.id)!==String(r.id)||!Number.isSafeInteger(o.user_id)||
    !/^(0|[1-9]\d*)$/.test(String(o.edit_revision))||!ut?.ref||!uuid.test(ut.ref)||
    !page||page.order_id!=null&&String(page.order_id)!==String(r.id)||
    payment?.order_id!=null&&String(payment.order_id)!==String(r.id)||payments?.length!==1)return;
  const l=payments[0];
  if(!l?.closed_at||!l.invalidated_at||l.paid_at||l.failed_at||l.refused!==false||l.method_changed!==false||
    l.managed!==true||String(l.order_id)!==String(r.id)||String(l.edit_revision)!==String(o.edit_revision)||
    typeof l.bank_id!=='string'||!uuid.test(l.bank_id)||typeof l.bank_number!=='string'||!l.bank_number.trim()||/[\0\r\n]/.test(l.bank_number)||
    l.ut_ref!==ut.ref.toLowerCase()||l.ut_ref!==page.ut_ref||
    String(l.total_kopecks)!==String(total)||String(l.amount_kopecks)!==String(total)||
    String(l.credit_kopecks)!=='0'||String(l.refunded_kopecks)!=='0')return;
  return {orderId:l.bank_id,orderNumber:l.bank_number,amount:total};
}

function closedBinding(row:LegacyOrder,total:number|null|undefined){
  const expected=closedAttempt(row,total);
  if(!expected)return;
  const l=row.related!.payments![0]!;
  const key=JSON.stringify([String(row.id),row.order!.user_id,String(l.edit_revision),l.ut_ref,
    expected.orderId,expected.orderNumber,expected.amount,l.closed_at,l.invalidated_at,l.bank_state]);
  return {key,expected};
}

// A failed first lookup also counts as a visit. The next explicit status
// check may retry. Concurrent views and manual checks share a single request.
const observations=new Map<string,BankObservation|undefined>();
const inspecting=new Map<string,Promise<BankObservation|undefined>>();
export function readClosed(row:LegacyOrder,total:number|null|undefined){
  if(!observations.size)return;
  const binding=closedBinding(row,total);
  return binding&&observations.get(binding.key);
}
export async function inspectClosed(row:LegacyOrder,total:number|null|undefined,bank:Pick<Bank,'inspectImported'>,force=false){
  const binding=closedBinding(row,total);
  if(!binding)return;
  const {key,expected}=binding;
  const running=inspecting.get(key);
  if(running)return running;
  if(!force&&observations.has(key))return observations.get(key);
  const task=(async()=>{
    try{
      const result=await bank.inspectImported(expected);
      if(!result||closedBinding(row,total)?.key!==key)return;
      const {state,checkedAt,orderStatus,actionCode,refunded}=result;
      const facts:BankObservation=Object.freeze({state,checkedAt,orderStatus,refunded,
        ...(actionCode!=null&&{actionCode})});
      observations.set(key,facts);
      return facts;
    }catch{return}
  })();
  inspecting.set(key,task);
  try{return await task}
  finally{
    inspecting.delete(key);
    if(!observations.has(key))observations.set(key,undefined);
    if(observations.size>512)observations.delete(observations.keys().next().value!);
  }
}

// Only the capture on the linked bank attempt establishes payment.
export function confirmedCapture(row:LegacyOrder,total:number|null|undefined){
  return !!existingAttempt(row,total)?.paid;
}

// Display only. No link, ticket or contact is cached in the history service.
type Reading={total:number;paid:number;due:number;timestamp:number;state:string;bank:string;closed:boolean};
type Balance=Reading&{ref:string;verified:true;stale:false;checked_at:string};
const readings=new Map<string,Balance>();
function identity(r:LegacyOrder,total:number|null|undefined){
  const b=existingAttempt(r,total);
  if(b)return JSON.stringify([r.id,r.order?.user_id,r.order?.edit_revision,r.related?.ut?.ref,b.orderId,b.orderNumber,b.amount,b.paid]);
}
export function remember(r:LegacyOrder,d:Reading){
  const key=identity(r,d.total);
  if(!key)return;
  const {total,paid,due,timestamp,state,bank,closed}=d;
  if((readings.get(key)?.timestamp||0)>timestamp)return;
  for(const [id,item] of readings)if(item.timestamp<Date.now()-330000)readings.delete(id);
  readings.set(key,{total,paid,due,state,bank,closed,timestamp,verified:true,stale:false,
    checked_at:new Date(timestamp).toISOString(),ref:r.related!.ut!.ref!.toLowerCase()});
}
export function recent(r:LegacyOrder,total:number|null|undefined){
  if(!readings.size)return;
  const key=identity(r,total);
  const item=key&&readings.get(key);
  if(item&&item.timestamp>=Date.now()-330000)return item;
}
