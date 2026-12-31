'use strict';

const {createHash}=require('node:crypto');
const {amounts}=require('./amount');
const {currentBalance,invoiceReason}=require('./replay/evidence');
const {validSettlement}=require('../src/onec/paymentRead');
const {ref}=require('../src/onec/identity');
const {orderStatus}=require('../src/orderStatus');
const {lineCents}=require('../src/money');
const {onReceipt}=require('../src/paymentMethods');

const verify='Проверьте заказ, счёт и остаток к оплате в 1С.';
const warehouse='Заказ передан на склад или в доставку. Изменения недоступны.';
const protectedItems='В заказе есть скидки, подарки или списанные баллы. Состав и цены закреплены.';
const active=status=>status==='new'||status==='confirmed';

// Only version the original imported order and its evidence. A saved local
// experiment, view or a poll timestamp does not change that baseline.
function version(row){
  const {id,revision,order,related,ut,removed,pending,different,failed}=row;
  const facts=JSON.stringify({id,revision,order,related,ut,removed,pending,different,failed},
    (_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
      ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
  return createHash('sha256').update(facts).digest('hex');
}

function matchingDocuments(row,total){
  const doc=row.ut,link=row.related.ut;
  if(!ref(link.ref)||ref(doc?.ref)!==ref(link.ref)||!link.version||doc.version!==link.version||
    link.observed_version||doc.posted!==true||doc.deleted!==false||doc.totalCents!==total||
    doc.status!=='КОбеспечению'||link.remote!==doc.status||link.posted!==true||link.closed||
    link.state!=='synced'||!Array.isArray(doc.invoices)||!ref(link.invoice_ref)||
    link.invoice_posted!==true||link.invoice_annulled||invoiceReason(row))return false;
  const bills=doc.invoices.filter(b=>!b.annulled&&!b.deleted);
  return bills.length===1&&ref(bills[0].ref)===ref(link.invoice_ref)&&
    !!link.invoice_version&&bills[0].version===link.invoice_version;
}

// This gate is for a private local revision of a V1 import. It never grants
// permission to dispatch an order, issue a link or alter a source document.
function eligibility(row){
  row??={};
  const o=row.order,r=row.related||{},d=o?.details||{},link=r.ut,p=r.ut_payment;
  const result={canEdit:false,canPay:false,paid:null,due:null,reason:'',
    linked:!!(link||row.ut||p),version:version(row)};
  const deny=(reason,block='check')=>({...result,reason,block});
  if(!o||row.removed||String(o.id)!==String(row.id)||!o.user_id||!r.buyer||
      String(r.buyer.id)!==String(o.user_id)||r.buyer.stopped||r.buyer.unavailable||
      Number(d.version)===2)return deny('Заказ недоступен для изменения.','profile');
  if(o.status==='cancelled'||o.cancel_request_id)return deny('Заказ отменён или ожидает решения об отмене.','cancelled');
  if(o.status==='delivered')return deny('Заказ выполнен. Товары можно заказать повторно.','delivered');
  if(!active(o.status)||!active(orderStatus(o))||o.delivery_status)return deny(warehouse,'warehouse');
  if(r.payment||r.page||r.payments?.length||o.payment_choice)
    return deny('Банковская операция уже запускалась. Сначала сверьте оплату с банком.','bank');
  if(row.pending||row.failed||row.different)return deny(verify,row.pending?'pending':row.failed?'failed':'different');
  if(d.payment_review||!d.payment||!['courier','pickup'].includes(d.method))
    return deny(verify);
  const money=amounts(o);
  if(!money?.total||!Array.isArray(o.items)||!o.items.length||
     !o.items.every(l=>l&&Number.isSafeInteger(l.qty)&&l.qty>0&&l.price!=null&&Number(l.price)>=0)||
     o.items.reduce((sum,l)=>sum+lineCents(l),0)!==money.base)return deny('Сверьте состав и сумму заказа.','lines');
  const protectedOrder=!!(Number(o.points_used)||d.offer||d.discount||d.applied?.length||
    o.items.some(l=>l.offerTotal!=null||l.offerGiftQty||l.gift||l.autoGift||l.redeemed||l.discount));
  const editReason=protectedOrder?protectedItems:
    !onReceipt(d.payment)&&d.payment!=='online'?'Для изменения состава нужна сверка предоплаты.':'';
  if(!result.linked){
    if(money.provisional)return {...result,canEdit:!editReason,reason:editReason||'Сначала уточните стоимость доставки.'};
    return {...result,canEdit:!editReason,canPay:true,paid:0,due:money.total,reason:editReason};
  }
  const shipment=link?.shipment;
  if(!link||!p||money.provisional||shipment?.warning||shipment?.uncertain||shipment?.paymentConflict)
    return deny(verify,!link||!p?'missing':money.provisional?'delivery':'shipment');
  if(link.warehouse!=='clear'||shipment?.stage||shipment?.orders?.length)
    return deny(link.warehouse==='locked'||shipment?.stage||shipment?.orders?.length?warehouse:'Состояние склада не подтверждено.',link.warehouse==='clear'||link.warehouse==='locked'?'warehouse':'unknownWarehouse');
  if(!matchingDocuments(row,money.total))return deny(verify,
    link.version!==row.ut?.version||link.observed_version?'documentChanged':
    link.state!=='synced'||link.remote!=='КОбеспечению'?'documentStatus':'invoice');

  // The imported snapshot can outlive its poll window. A verified unpaid
  // snapshot then supports local composition only. Never advertise a live
  // balance or allow a payment change on a stale snapshot.
  const historical=p.stale===true&&p.unpaid_at_import===true&&p.state==='unpaid'&&Number(p.paid)===0;
  const evidence=historical?{...row,related:{...r,ut_payment:{...p,stale:false}}}:row;
  const total=Number(p.total),paid=Number(p.paid),due=Number(p.due);
  if(!p.source_version||!currentBalance(evidence)||p.closed!==false||total!==money.total||
     !validSettlement({...p,total,paid,due}))return deny(verify,p.stale?'staleBalance':'unknownBalance');
  if(historical)return {...result,canEdit:!editReason,
    reason:editReason||'Состав можно изменить в копии заказа. Для смены оплаты нужна свежая сверка.'};
  if(due<=0)return deny(due<0?'Заказ оплачен с переплатой. Сверьте расчёты.':'Заказ полностью оплачен.','paid');
  return {...result,canPay:true,canEdit:!paid&&!editReason,paid,due,
    reason:paid?'Часть суммы уже внесена. Изменить можно только способ оплаты остатка.':editReason};
}
module.exports={eligibility};
