'use strict';
const {html,rub}=require('../../html');
const ut=require('./ut');
const pay=require('./pay');
const orderPoints=require('./orderPoints');
const stamp=date=>new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
function stage(o,s,staff){
 if(o.status==='cancelled')return 'Заказ отменён';
 if(!s?.posted)return staff&&o.status==='confirmed'?'Ждём подтверждения 1С':'Заказ согласовывается';
 if(o.details.method==='delivery'&&s.shipped)return 'У курьера';
 if(o.details.method==='pickup'&&(s.ready||s.shipped))return 'Можно забирать';
 return s.covered?'Заказ на сборке':staff?'Ждем расходник':'Ждём часть товаров';
}
const labels={pending:'Ожидает оплаты',waiting:'Заказ согласовывается',paid:'Оплачено',expired:'Срок оплаты истёк'};
const money=cents=>rub(cents/100);
function amounts({paid,due}){
 return html`${paid>0&&html`<p>Зачтено · ${money(paid)}</p>`}
   <p>Осталось оплатить · ${money(due)}</p>`;
}
function offlinePayment(staff,settlement,excess,returned){
 if(!settlement)return '';
 const {state:s,proof}=settlement;
 if(excess)return html`<section class="panel ord-pay"><h2>Оплата</h2>
   <p>Оплачено · ${money(Number(s.paid))}</p>
   <p role="status">Переплата · ${money(excess)}. ${staff?'Согласуйте возврат с покупателем.':'Менеджер согласует с вами возврат.'}</p>
   ${returned>0&&html`<p>Возврат подтверждён · ${money(returned)}</p>`}</section>`;
 if(returned>0)return html`<section class="panel ord-pay"><h2>Оплата</h2>
   <p>Оплачено изначально · ${money(Number(s.paid))}</p>
   <p>Возврат подтверждён · ${money(returned)}</p>
   <p>${staff?'При выдаче деньги не получать.':'Повторно платить не нужно.'}</p></section>`;
 if(proof.reason)return html`<section class="panel ord-pay ord-alert"><h2>Оплата</h2>
   <p class="ord-pay-status">Уточняем оплату</p>
   <p>${staff?'До сверки оплаты деньги не принимать. Проверьте счёт и поступления перед выдачей.':
      'Не платите повторно. Менеджер проверит поступления.'}</p></section>`;
 return html`<section class="panel ord-pay"><h2>Оплата</h2>
   ${proof.due?amounts(proof):html`<p class="ord-pay-status">Оплачено · ${money(proof.paid)}</p>
     <p>${staff?'При выдаче деньги не получать.':'Повторно платить не нужно.'}</p>`}</section>`;
}
function payment(o,b,staff,accounted,invoiceCurrent){
 const cancelled=o.status==='cancelled';
 const partial=!b.returned&&b.paid>0&&b.due>0;
 const review=b.review||b.state==='review'||!cancelled&&partial&&!invoiceCurrent;
 const overpaid=!cancelled&&!review&&b.over>0;
 const received=cancelled&&b.paid>0;
 const returned=b.returned||0;
 if(cancelled&&!received&&!review)return '';
 if(review||received||overpaid){
   const title=review?'Уточняем оплату':overpaid?'Переплата · '+money(b.over):'Поступило · '+money(b.paid);
   return html`<section class="panel ord-pay ord-alert"><h2>Оплата</h2>
     <p class="ord-pay-status">${title}</p>
     ${overpaid&&html`<p>Поступило · ${money(b.paid)}</p>`}
     ${returned>0&&html`<p>Возврат подтверждён · ${money(returned)}</p>`}
     ${review?html`<p>${staff?'Сверьте операции с банком и 1С. Не запрашивайте повторную оплату.':
       'Проверяем результат платежа. Не платите повторно.'}</p>`:
       returned<b.paid&&html`<p>${staff?'Согласуйте с покупателем возврат '+(overpaid?'переплаты.':'денег за отменённый заказ.'):
         'Менеджер согласует с вами возврат '+(overpaid?'переплаты.':'денег за отменённый заказ.')} ${!staff&&'Не платите повторно.'}</p>`}
     ${!staff&&cancelled&&!o.hasContact&&html`<a href="/help">Связаться с менеджером</a>`}
   </section>`;
 }
 const paid=b.state==='paid'&&b.paid>0;
 const bank=staff&&paid&&(b.bankPaid||b.paid>accounted);
 const amount=partial?0:returned||b.paid;
 const status=returned?'Возврат подтверждён':labels[b.state];
 return html`<section class="panel ord-pay"><h2>Оплата</h2>
   <p class="ord-pay-status">${bank?'Сбер · ':''}${status}${amount>0&&' · '+money(amount)}</p>
   ${partial&&amounts(b)}
   ${bank&&b.paid>accounted&&html`<p>Ждём отражения в 1С</p>`}
   ${b.canPay&&html`<form action="/pay/confirm" method="post">
    <input type="hidden" name="number" value="${o.id}"><input type="hidden" name="ticket" value="${b.ticket}">
    <button class="btn">${b.paid?'Доплатить':'Оплатить'} ${money(b.due)}</button>
    <p>До ${stamp(b.expires)} МСК</p></form>`}
   ${b.renewable&&html`<form method="post" action="/p/${o.id}/extend"><button class="btn">Продлить оплату</button></form>`}
   ${!staff&&b.state==='expired'&&!b.renewable&&html`<p>Если деньги списаны, не платите повторно.</p>
     <a href="${o.hasContact?'#order-contact':'/help'}">Обсудить продление с менеджером</a>`}
   <a href="/p/${o.id}">Страница оплаты</a></section>`;
}
const difference=require('./orderDifference');
async function panels(db,req,o,{staff}){
 const s=await ut.state(db,o.id);
 const link=o.details.payment==='online'&&o.details.kind;
 const b=link?await pay.sync(db,o.id,{register:false}):null;
 const cancelled=o.status==='cancelled';
 const stale=link?b.sourceChanged:!cancelled&&s?.posted&&!s.issue&&s.last_snapshot&&s.revision===o.edit_revision&&
   !await ut.currentSnapshot(db,await ut.load(db,o.id),s);
 const current=!cancelled&&!stale&&s?.posted&&s.revision===o.edit_revision&&(!s.issue||s.issue==='settlement');
 const hold=!cancelled&&!s?.shipped&&await require('./pointHold').held(db,o.details);
 const label=hold?'Выдача приостановлена':stale?'Уточняем готовность':stage(o,current?s:null,staff);
 const changes=current&&ut.changes({},{initial:s.first_terms||s.first_snapshot,changes:[s.last_terms||s.last_snapshot]});
 const settle=current&&Number(s.paid)>=Math.round(o.total*100)&&!s.issue;
 // Share the same receipt verification with the collection instruction.
 // A partial payment cannot be displayed as the amount due at handover.
 const settlement=!link&&o.status==='confirmed'&&s&&(s.bill||s.issue==='settlement'||s.posted)
   ?{state:s,proof:await require('./opsPayment').evidence(db,o,s)}:null;
 const offlineExcess=!link&&settle&&Number(s.paid)-Math.round(o.total*100);
 const returned=settlement&&settle&&settlement.proof.reason?(await require('./ret').signal(db,o.id)).returned:0;
 const publicId=ut.accepted({},{site:o.id,number:s?.number,posted:s?.posted}).label;
 o.v2Label=staff&&s?.number?'Заказ № '+o.id+' · 1С № '+s.number:publicId;
 o.utNumber=staff&&s?.number;
 o.v2Stage=label;
 o.canRepeat=!staff&&settle&&s.shipped&&!!(await ut.one(db,
   'SELECT 1 FROM rep_lines WHERE order_id=$1 AND uid=$2 AND kind=$3 LIMIT 1',[o.id,o.user_id,o.details.kind]));
 const ops=cancelled&&staff?'':await require('./ops').panel(db,req,o,{staff,settlement});
 if(cancelled)o.v2Stage=label;
 return html`
  ${hold&&html`<p class="panel" role="alert">${staff?'Согласуйте новую дату с покупателем после открытия пункта.':'Пока не приезжайте в пункт выдачи. Менеджер согласует с вами новую дату.'}</p>`}
  ${!cancelled&&o.details.redeliveryCents!=null&&html`<p><b>Повторный выезд · ${money(o.details.redeliveryCents)}</b>
    ${b?.due>0&&!b.paid&&!b.review&&!b.returned&&html`<br>Осталось оплатить · ${money(b.due)}`}</p>`}
  ${!cancelled&&o.details.pickupTripCents!=null&&html`<p>Согласованная плата за выезд · <b>${money(o.details.pickupTripCents)}</b></p>`}
  ${b?payment(o,b,staff,Number(s?.paid||0),current&&!s.issue&&Number(s.bill_total)===b.total):offlinePayment(staff,settlement,offlineExcess,returned)}
  ${cancelled&&!staff&&await require('./pickupNotice').panel(db,o)}
  ${!cancelled&&await orderPoints(db,o,{staff,settledAndShipped:settle&&s.shipped})}
  ${current&&html`<section class="panel"><h2>Получение</h2>
    <ol><li>Заказ создан · ${stamp(o.created_at)}</li><li>Подтверждён · ${stamp(s.accepted_at)}</li>
       <li>${s.covered?'Состав собран':'Сборка'}</li>
       ${(s.shipped||s.ready&&o.details.method==='pickup')&&html`<li>${label}</li>`}</ol>
    ${difference.render(changes)}</section>`}
  ${staff&&s?.issue&&s.issue!=='mismatch'&&html`<p role="alert">Проверьте обмен · ${({
    terms:'Склад, сумма и услуга доставки',settlement:'Поступления по заказу',missing:'Документ не найден',
    unknown:'Подтверждение не получено',revision:'Изменилась версия заказа'
  })[s.issue]||'Требуется сверка с 1С'}</p>`}
  ${staff&&await require('./utHistory').panel(db,o.id,s?.issue)}
  ${staff&&['new','confirmed'].includes(o.status)&&o.details.kind==='breeder'&&html`<a href="/manager/v2-kits/${o.id}">Проверить наборы</a>`}
  ${o.hasContact&&b?.state==='expired'&&!b.renewable?html`<div id="order-contact">${ops}</div>`:ops}
  ${b?.canPay&&await require('./msg').panel(db,req,o,{staff})}
  ${!cancelled&&await require('./ret').panel(db,req,o,{staff})}`;
}
module.exports=panels;
