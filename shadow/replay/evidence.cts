'use strict';
import type {Row, Settlement} from './types.cts';

// Same composite revision as src/onec/paymentSchedule.js (concat_ws skips NULLs).
function currentBalance(row: Row): row is Row & {related: {ut_payment: Settlement}}{
  const link=row.related?.ut,p=row.related?.ut_payment;
  if(!p?.ref||row.failed||p.stale!==false||p.reason||
      String(p.ref).toLowerCase()!==String(link?.ref).toLowerCase())return false;
  const version=['s',row.id,row.order.status,row.order.edit_revision,link!.version,link!.observed_version]
    .filter(v=>v!=null).join(':');
  return (!p.source_version||p.source_version===version)&&
    [p.paid,p.total,p.due].every(n=>n!=null&&n!==''&&Number.isSafeInteger(Number(n)));
}
// Keep conflicting invoices visible but do not let the replay select one by
// amount or create another link. Only a closed list of labels can leave here.
const reasons={
  multiple:'Несколько действующих счетов на один заказ',
  missing:'Привязанный счёт отсутствует или аннулирован',
  unposted:'Счёт не проведён',
  amount:'Сумма счёта отличается от суммы заказа 1С',
  reference:'Ссылка на счёт отличается от привязки на сайте',
  attempt:'Сумма активной попытки отличается от суммы счёта'
};
function invoiceReason(row: Row): keyof typeof reasons | null{
  const doc=row.ut,link=row.related?.ut;
  if(row.failed||!doc?.posted||doc.deleted||!link?.ref||String(doc.ref).toLowerCase()!==String(link.ref).toLowerCase())return null;
  const bills=doc.invoices?.filter(b=>!b.deleted&&!b.annulled);
  if(!bills)return null;
  const expected=link.invoice_posted&&!link.invoice_annulled&&link.invoice_ref;
  if(!bills.length)return expected?'missing':null;
  if(bills.length!==1)return 'multiple';
  const b=bills[0]!;
  if(!b.posted)return 'unposted';
  if(b.totalCents!==doc.totalCents)return 'amount';
  if(expected&&String(expected).toLowerCase()!==String(b.ref).toLowerCase())return 'reference';
  if(doc.version&&link.version===doc.version&&!link.observed_version&&row.related.payments?.some(p=>
    p.managed&&!p.invalidated_at&&!p.closed_at&&(p.bank_state||p.state)==='pending'&&p.ut_ref===doc.ref&&
    p.edit_revision!=null&&p.edit_revision===row.order.edit_revision&&p.total_kopecks!=null&&
    Number.isSafeInteger(Number(p.total_kopecks))&&Number(p.total_kopecks)!==b.totalCents))return 'attempt';
  return null;
}
export type Evidence = {currentBalance: typeof currentBalance; invoiceReason: typeof invoiceReason; reasons: typeof reasons};
module.exports={currentBalance,invoiceReason,reasons};
