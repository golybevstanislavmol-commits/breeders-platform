'use strict';
const {ref}=require('../src/onec/identity');
const {normalize}=require('./deskPhone');

// Build a per-viewer projection. Never append V2 records to the shared
// snapshot: that would make them visible to other staff and to shoppers.
function entry(index,r,summary){
  const d=r.details,user=index.cards.get(r.user_id);
  const linked=user&&user.phone&&user.phone===normalize(d.buyer_phone)&&
    (!user.role||user.role===r.kind)&&(!user.blocked||user.guest&&user.staffOnly);
  const buyer=linked?{id:user.id,phone:user.phone,name:user.name||d.buyerName,city:user.city,
    desk_guest:!!user.guest}:{unavailable:true};
  if(!linked){
    // A stale or stopped buyer is not recoverable via the recipient.
    for(const field of ['buyerName','buyer_phone','recipientPhone','recipientName','street','city'])delete d[field];
  }
  const items=r.lines.map(l=>({...l,sum:l.unit*l.qty}));
  const total=summary.total_cents,date=new Date(r.created_at).toISOString();
  const managerRef=ref(d.managerRef),document=ref(r.doc_ref);
  const order={id:r.id,user_id:r.user_id,created_at:date,status:r.status,items,details:d,
    address:[d.city,d.street].filter(Boolean).join(', '),total:total/100,
    onec_manager_id:d.onec_manager_id,onec_manager_ref:managerRef};
  const row={id:r.id,order,related:{buyer},ut:document?{ref:document,number:r.doc_number}:null};
  return {origin:'v2',ref:'v'+r.id,number:r.number,path:summary.path,row,
    uid:linked?user.id:null,date,total,items,lines:items,statusLabel:summary.label,
    manager:d.managerName||'',managerRef,exchangeState:r.exchange_state,
    exchangeReason:r.exchange_reason,paymentReason:r.payment_reason,
    sale:['confirmed','delivered','shipped'].includes(r.status)&&total>0&&r.fee_cents!=null};
}

function merge(index,rows,summary){
  if(!rows.length)return index;
  const additions=rows.map(r=>entry(index,r,summary(r)));
  const byDoc=new Map();
  for(const e of additions)if(e.row.ut)byDoc.set(e.row.ut.ref,e);
  // Only an exact GUID is unique across imports. A short document number,
  // day, amount or phone by itself must never collapse separate orders.
  let duplicates=index.duplicates;
  const visible=index.visible.filter(old=>{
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
  for(const e of additions){
    byId.set(e.ref,e);
    visible.push(e);
  }
  visible.sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)||b.ref.localeCompare(a.ref));
  for(const e of visible)if(e.uid){
    if(!byUser.has(e.uid))byUser.set(e.uid,[]);
    byUser.get(e.uid).push(e);
  }
  return {...index,visible,byId,duplicates,forUser:uid=>byUser.get(uid)||[]};
}
module.exports={merge};
