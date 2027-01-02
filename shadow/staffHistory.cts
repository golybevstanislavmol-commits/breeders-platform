'use strict';
import type { Row, HistoryIndex, HistoryEntry } from './serverTypes.cts';
const {ref}=require('../src/onec/identity');
const {normalize}=require('./phoneRules.mts');
const {amounts}=require('./amount.mts');
const roles=require('./roles.mts');
const priceOrders=require('./priceOrders.cts');

// A priced draft has no issued order number. Its place in the queue must
// not create a sale, change customer ownership or expose it to a shopper.
function draftEntry(index: HistoryIndex,record: Row){
  if(!record||record.draft)return null;
  const {id,created,buyerSubject,items=[]}=record,d=record.details||{};
  const phone=normalize(d.buyer_phone||record.phone);
  const subject=typeof buyerSubject==='string'?buyerSubject:'';
  let u;
  if(phone&&/^u[1-9]\d{0,9}$/.test(subject))u=index?.cards?.get(Number(subject.slice(1)));
  if(phone&&/^c[1-9]\d{0,9}$/.test(subject)&&index?.contacts?.size)
    u=require('./clients.cts').directory(index).find((c: Row)=>c.subject===subject||c.contactId&&'c'+c.contactId===subject);
  const linked=u&&u.phone===phone&&(!u.role||!d.kind||u.role===d.kind);
  const buyer=u&&!linked?{unavailable:true}:{name:record.buyer,phone,kennel:d.kennel||record.kennel};
  // The checkout worker always returns the final amount including delivery.
  const details={...d,version:2,date:d.deskDate||d.date,buyerName:record.buyer};
  const order={created_at:created,items,details,total:record.total,onec_manager_id:d.onec_manager_id};
  return {origin:'draft',ref:'d-'+id,number:record.shopPricing?priceOrders.number(record):'',path:'/manager/v2-orders/'+id,statusLabel:record.shopPricing?priceOrders.status(record):'Черновик',
    pricing:!!record.shopPricing,pendingPrice:priceOrders.pending(record),
    row:{order,related:{buyer}},uid:linked?u.id:null,contact:linked&&!u.id?u:null,
    date:created,lines:items,total:record.shopPricing?Math.round(record.total*100):amounts(order)?.total??null,manager:d.managerName||'',
    managerRef:ref(d.managerRef),sale:false};
}

// Build a per-viewer projection. Never append V2 records to the shared
// snapshot: that would make them visible to other staff and to shoppers.
function entry(index: HistoryIndex,r: Row,summary: Row){
  const d={...r.details};
  const phone=normalize(d.buyer_phone),deskContact=r.user_id===null&&r.channel==='desk';
  const account=deskContact&&index.contactAccount?.(phone);
  const contact=deskContact&&!account&&require('./clients.cts').contact(index,d.buyerSubject,phone);
  const user=account?account.matchedContact===d.buyerSubject&&account:contact||index.cards.get(r.user_id);
  const linked=user&&user.phone&&user.phone===phone&&(!d.kind||d.kind===r.kind)&&
    (!user.role||user.role===r.kind)&&(!user.blocked||user.guest&&user.staffOnly);
  const buyer=linked?{id:user.id,phone:user.phone,name:user.name||d.buyerName,city:user.city,
    desk_guest:!!user.guest}:{unavailable:true};
  if(!linked){
    // A stale or stopped buyer is not recoverable via the recipient.
    for(const field of ['buyerName','buyer_phone','recipientPhone','recipientName','street','city','kennel'])delete d[field];
  }
  const items=r.lines.map((l: Row)=>({...l,sum:l.unit*l.qty}));
  const total=summary.total_cents,date=new Date(r.created_at).toISOString();
  const managerRef=ref(d.managerRef),document=ref(r.doc_ref);
  const order={id:r.id,user_id:r.user_id,created_at:date,status:r.status,items,details:d,
    address:[d.city,d.street].filter(Boolean).join(', '),total:total/100,
    onec_manager_id:d.onec_manager_id,onec_manager_ref:managerRef};
  const row={id:r.id,order,related:{buyer},ut:document?{ref:document,number:r.doc_number}:null};
  return {origin:'v2',channel:r.channel,ref:'v'+r.id,number:r.number,path:summary.path,row,
    uid:linked?user.id??null:null,contact:linked&&contact||null,date,total,items,lines:items,statusLabel:summary.label,
    manager:d.managerName||'',managerRef,exchangeState:r.exchange_state,awaitingConfirmation:summary.awaitingConfirmation,
    exchangeReason:r.exchange_reason,paymentReason:r.payment_reason,paymentSnapshot:r.payment_snapshot,bankObservation:r.bank_observation,
    sale:['confirmed','warehouse','to_ship','prepared','shipped','delivered'].includes(r.status)&&total>0&&r.fee_cents!=null};
}

function merge(index: HistoryIndex,rows: Row[],summary: (order: Row) => Row){
  if(!rows.length)return index;
  const additions=new Map(),byDoc=new Map();
  for(const row of rows){
    const e=entry(index,row,summary(row));
    // Multiple rows from a join still represent a single order.
    if(additions.has(e.ref))continue;
    additions.set(e.ref,e);
    if(e.row.ut)byDoc.set(e.row.ut.ref,e);
  }
  return merged(index,additions,byDoc);
}

// Only the staff view includes these customer orders. A single entry feeds
// search, the customer timeline and the team totals, never sales or 1C reports.
function withPricing(index: HistoryIndex,records: Row[],role: string){
  if(!index||!records?.length||!roles.staff(role))return index;
  const additions=new Map();
  for(const r of records){
    if(!r.shopPricing||r.draft||!r.id||!roles.visible(r,role)||index.byId?.has('d-'+r.id))continue;
    const e=draftEntry(index,r)!;
    additions.set(e.ref,e);
  }
  return additions.size?merged(index,additions,new Map()):index;
}

function merged(index: HistoryIndex,additions: Map<string, HistoryEntry>,byDoc: Map<string, Row>){
  // Only an exact GUID is unique across imports. A short document number,
  // day, amount or phone by itself must never collapse separate orders.
  let duplicates=index.duplicates;
  const visible=index.visible.filter((old: Row)=>{
    if(additions.has(old.ref))return false;
    if(!byDoc.size)return true;
    const doc=ref(old.order?.ref)||ref(old.row?.ut?.ref)||ref(old.row?.related?.ut?.ref);
    const current=doc&&byDoc.get(doc);
    if(!current)return true;
    duplicates++;
    if(!current.manager&&(!current.managerRef||current.managerRef===old.managerRef)){
      current.manager=old.manager;
      current.managerRef||=old.managerRef;
    }
    return false;
  });
  const byId=new Map(index.byId),byUser=new Map();
  for(const e of additions.values()){
    byId.set(e.ref,e);
    visible.push(e);
  }
  visible.sort((a: Row,b: Row)=>Date.parse(b.date)-Date.parse(a.date)||b.ref.localeCompare(a.ref));
  for(const e of visible)if(e.uid){
    if(!byUser.has(e.uid))byUser.set(e.uid,[]);
    byUser.get(e.uid).push(e);
  }
  return {...index,visible,byId,duplicates,forUser:(uid: number)=>byUser.get(uid)||[]};
}
module.exports={merge,entry,draftEntry,withPricing};
