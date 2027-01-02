// Historic orders never create a new bank attempt. Only a single verified
// binding can be checked. No URL, phone, or form data comes from this record.
type Money=string|number|null|undefined;
type Link={
  order_id?:number;bank_number?:string;bank_id?:string;bank_state?:string;
  amount_kopecks?:Money;total_kopecks?:Money;credit_kopecks?:Money;refunded_kopecks?:Money;
  ut_ref?:string;edit_revision?:number;managed?:boolean;method_changed?:boolean;
  closed_at?:string;paid_at?:string;invalidated_at?:string;failed_at?:string;refused?:boolean;
};
export type LegacyOrder={
  id?:number|string;removed?:boolean;
  order?:{user_id?:number;edit_revision?:number;payment_choice?:unknown;details?:{payment?:string;payment_review?:boolean}|null};
  related?:{
    payment?:{state?:string;edit_revision?:number|null;amount_kopecks?:Money;bank_id?:string;bank_number?:string};
    ut?:{ref?:string};page?:{ut_ref?:string;ut_ambiguous?:boolean;settled_revision?:number};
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

// Only matching amounts for the same linked document count as reflection.
export function reflected(row:LegacyOrder,total:number|null|undefined){
  const p=row.related?.ut_payment;
  return !!(p&&p.state==='paid'&&!p.reason&&p.ref&&p.ref===row.related?.ut?.ref?.toLowerCase()&&
    Number(p.total)===total&&Number(p.paid)===total&&String(p.due)==='0');
}
// A bank capture on the current revision can precede the first 1C posting.
// Partial, conflicting, or ambiguous postings still require reconciliation.
export function confirmedCapture(row:LegacyOrder,total:number|null|undefined){
  if(!existingAttempt(row,total)?.paid)return false;
  const p=row.related?.ut_payment;
  return !p||reflected(row,total)||!!(p.state==='unpaid'&&!p.reason&&p.ref&&
    p.ref===row.related?.ut?.ref?.toLowerCase()&&Number(p.total)===total&&
    String(p.paid)==='0'&&Number(p.due)===total);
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
