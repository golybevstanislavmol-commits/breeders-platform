'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {randomUUID}=require('node:crypto');
const difference=require('./orderDifference');
const {html}=require('../../html');
const stamp=d=>d.toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
const amount=x=>Number.isSafeInteger(x)&&x>=0;
// Expose only a projection of an identified document pair. Never log a
// foreign order, free-form notes or unverified contact details.
function details(doc,remote,prior){
 const [r]=remote.documents,[b]=remote.bills;
 if(!doc.send||remote.documents.length!==1||remote.bills.length!==1||!prior?.posted||
    !r?.ref||r.ref!==prior.ref||r.number!==prior.number||r.posted!==true||
    !b?.ref||b.ref!==prior.bill||b.orderRef!==prior.ref||b.posted!==true||
    r.company!==doc.company||b.company!==doc.company||r.key!==doc.key||
    r.revision!==doc.revision||b.revision!==doc.revision||!amount(b.total))return {};
 const before=projection(doc),after=projection(r);
 if(!before||!after)return {};
 return {changes:difference.compare(before,after),invoice:b.total!==doc.total};
}
function projection(x){
 if(!amount(x.total)||!Array.isArray(x.items)||x.items.some(i=>!i||!amount(i.qty)||!amount(i.cash)||
    !i.service&&typeof i.sku!=='string')||x.date!=null&&!/^\d{4}-\d{2}-\d{2}$/.test(x.date))return null;
 return {total:x.total,date:x.date,method:x.method,interval:null,items:x.items.map(i=>i.service?
  {service:true,cash:i.cash}:{lineId:i.lineId,sku:i.sku,qty:i.qty,cash:i.cash})};
}
async function record(db,id,scenario){
 const {event,one}=require('./ut');
 const latest=await one(db,`SELECT kind,info FROM v2_events
   WHERE order_id=$1 AND kind IN ('ut_conflict','ut_resolved') ORDER BY id DESC LIMIT 1`,[id]);
 if(!scenario){
   if(latest?.kind==='ut_conflict')await event(db,id,'ut_resolved',randomUUID());
 }else if(latest?.kind!=='ut_conflict'||!same(latest.info,scenario)){
   await event(db,id,'ut_conflict',randomUUID(),scenario);
 }
}
async function panel(db,id,issue){
 const {rows}=await db.query(`SELECT e.kind,e.info,e.created_at,u.name FROM v2_events e
   LEFT JOIN users u ON u.id::text=e.info->>'actor'
   WHERE e.order_id=$1 AND e.kind IN ('ut_conflict','ut_resolved','changed')
   ORDER BY e.id DESC LIMIT 25`,[id]);
 if(!rows.length)return '';
 return html`<section class="panel ut-history"><h2>История сверки</h2>
   ${rows.map(({kind,info,created_at,name},i)=>{
    const conflict=kind==='ut_conflict',active=i===0&&conflict&&issue==='mismatch';
    const title=conflict?'Расхождение с 1С':kind==='changed'?'Заказ изменён на сайте':'Сверка завершена';
    const changes=conflict?info.changes:kind==='changed'&&difference.compare(info.before,info.after);
    return html`<article class="${active?'ut-warn':'ut-entry'}">
      <strong>${title}</strong><p>${stamp(created_at)} МСК${kind==='changed'&&name&&' · '+name}</p>
      ${active&&html`<p role="alert">Проверьте заказ и счёт. До сверки оплата и отгрузка остановлены.</p>`}
      ${conflict&&!changes?.showDiff&&html`<p>${info.invoice?'Сумма счёта отличается от заказа.':'Проверьте связь, проведение и версию документов.'}</p>`}
      ${difference.render(changes,conflict?['На сайте','В 1С']:['Было','Стало'],active)}
      ${kind==='changed'&&html`<p>Подтверждено в 1С</p>`}
    </article>`;
   })}
 </section>`;
}
// Listing orders must not affect bank attempts or trigger registration.
async function badges(db,orders){
 const ids=orders.filter(o=>o.details.payment==='online'&&o.status==='confirmed').map(o=>o.id);
 if(!ids.length)return;
 const {rows}=await db.query(`SELECT a.order_id,a.amount,a.status,s.status AS fact,s.bank_id,
   s.amount=a.amount AND s.merchant_number=a.merchant_number AS consistent
   FROM pay_attempts a LEFT JOIN pay_sandbox s ON s.attempt_id=a.id WHERE a.order_id=ANY($1::int[])`,[ids]);
 const {combine}=require('./pay');
 for(const o of orders){
   const attempts=rows.filter(r=>r.order_id===o.id);
   if(!attempts.length||o.ut_issue||o.returning_goods||attempts.some(r=>!r.consistent||r.fact==='unknown'||
      r.status==='review'||(r.status==='paid')!==(r.fact==='paid')))continue;
   const confirmed=attempts.filter(r=>r.status==='paid').map(r=>({bankId:r.bank_id,amount:Number(r.amount)}));
   const {manual,paid}=combine(o.ut_movements||[],confirmed);
   if(confirmed.length&&!manual&&paid===Math.round(o.total*100)){
     o.bankPaid=true;
     o.awaitingUt=paid>Number(o.ut_paid||0);
   }
 }
}
module.exports={record,details,panel,badges};
