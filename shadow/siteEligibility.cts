'use strict';
import type { Row } from './serverTypes.cts';

const {createHash}: typeof import('node:crypto')=require('node:crypto');
const {amounts}=require('./amount.mts');
const {currentBalance,invoiceReason}=require('./replay/evidence.cts');
const {validSettlement}=require('../src/onec/paymentRead');
const {ref}=require('../src/onec/identity');
const {decide}=require('./orderActions.mts');
const {lineCents}=require('../src/money');
const {onReceipt}=require('../src/paymentMethods');

const protectedItems='В заказе есть скидки, подарки или списанные баллы. Состав и цены закреплены.';
const prepaid=(key: string)=>!onReceipt(key)&&key!=='online';

// Only version the original imported order and its evidence. A saved local
// experiment, view or a poll timestamp does not change that baseline.
function version(row: Row){
  const {id,revision,order,related,ut,removed,pending,different,failed}=row;
  const facts=JSON.stringify({id,revision,order,related,ut,removed,pending,different,failed},
    (_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
      ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  return createHash('sha256').update(facts).digest('hex');
}

function matchingDocuments(row: Row,total: number){
  const doc=row.ut,link=row.related.ut;
  if(!ref(link.ref)||ref(doc?.ref)!==ref(link.ref)||!link.version||doc.version!==link.version||
    link.observed_version||doc.posted!==true||doc.deleted!==false||doc.totalCents!==total||
    doc.status!=='КОбеспечению'||link.remote!==doc.status||link.posted!==true||link.closed||
    link.state!=='synced'||!Array.isArray(doc.invoices)||!ref(link.invoice_ref)||
    link.invoice_posted!==true||link.invoice_annulled||invoiceReason(row))return false;
  const bills=doc.invoices.filter((b: Row)=>!b.annulled&&!b.deleted);
  return bills.length===1&&ref(bills[0].ref)===ref(link.invoice_ref)&&
    !!link.invoice_version&&bills[0].version===link.invoice_version;
}

// This gate is for a private local revision of a V1 import. It never grants
// permission to dispatch an order, issue a link or alter a source document.
function eligibility(row: Row,local: Row){
  row??={};
  const o=row.order,r=row.related||{},d=o?.details||{},link=r.ut,p=r.ut_payment;
  const linked=!!(link||row.ut||p),origin=version(row);
  // A local edit cannot clear a lock or replace the original evidence.
  const changed=local?.origin===origin&&local.record;
  const facts={status:o?.cancel_request_id?'cancelled':o?.status,lines:changed?.items||o?.items,
    warehouse:o?.warehouse_status||o?.delivery_status?'locked':linked?link?.warehouse:'clear',
    bank:!!(r.payment||r.page||r.payments?.length||o?.payment_choice)};
  const result=(extra: Row)=>({...decide({...facts,...extra}),linked,version:origin});
  const deny=(block: string)=>result({block});
  if(!o||row.removed||String(o.id)!==String(row.id)||!o.user_id||!r.buyer||
      String(r.buyer.id)!==String(o.user_id)||r.buyer.stopped||r.buyer.unavailable)
    return result({block:'profile',lines:[]});
  // This legacy writer cannot revise a checkout already priced in kopecks.
  // The same authenticated buyer can still place a new order from its lines.
  if(Number(d.version)===2)return deny('check');
  if(row.pending||row.failed||row.different)return deny(row.pending?'pending':row.failed?'failed':'different');
  if(d.payment_review||!d.payment||!['courier','pickup'].includes(d.method))return deny('check');
  const money=amounts(o);
  if(!money?.total||!Array.isArray(o.items)||!o.items.length||
     !o.items.every((l: Row)=>l&&Number.isSafeInteger(l.qty)&&l.qty>0&&l.price!=null&&Number(l.price)>=0)||
     o.items.reduce((sum: number,l: Row)=>sum+lineCents(l),0)!==money.base)return deny('lines');
  const protectedOrder=!!(Number(o.points_used)||d.offer||d.discount||d.applied?.length||
    o.items.some((l: Row)=>l.offerTotal!=null||l.offerGiftQty||l.gift||l.autoGift||l.redeemed||l.discount));
  const editReason=protectedOrder?protectedItems:
    prepaid(d.payment)||changed&&prepaid(changed.details.payment)?'Для изменения состава нужна сверка предоплаты.':'';
  const total=changed?Math.round(changed.total*100):money.total;
  const provisional=changed&&local.modifiedContent?changed.details.feeCents==null:money.provisional;
  if(!linked)return result({total,paid:0,due:total,provisional,editReason});
  const shipment=link?.shipment;
  if(!link||!p||money.provisional||shipment?.warning||shipment?.uncertain||shipment?.paymentConflict)
    return deny(!link||!p?'missing':money.provisional?'delivery':'shipment');
  if(shipment?.stage||shipment?.orders?.length)return deny('warehouse');
  if(link.warehouse!=='clear')return deny('unknownWarehouse');
  if(!matchingDocuments(row,money.total))return deny(
    link.version!==row.ut?.version||link.observed_version?'documentChanged':
    link.state!=='synced'||link.remote!=='КОбеспечению'?'documentStatus':'invoice');

  // A verified unpaid snapshot outliving its poll window supports local
  // composition only. Never advertise a live balance on a stale snapshot.
  const historical=p.stale===true&&p.unpaid_at_import===true&&p.state==='unpaid'&&Number(p.paid)===0;
  const evidence=historical?{...row,related:{...r,ut_payment:{...p,stale:false}}}:row;
  const paid=Number(p.paid),due=Number(p.due);
  if(!p.source_version||!currentBalance(evidence)||p.closed!==false||Number(p.total)!==money.total||
     !validSettlement({...p,total:money.total,paid,due}))return deny(p.stale?'staleBalance':'unknownBalance');
  if(paid&&total!==money.total)return deny('check');
  return result({total,paid,due:total-paid,provisional,historical,editReason});
}
module.exports={eligibility};
