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
 return s.covered?'Заказ на сборке':'Ждём часть товаров';
}
const labels={pending:'Ожидает оплаты',waiting:'Заказ согласовывается',paid:'Оплачено',expired:'Срок оплаты истёк'};
const money=cents=>rub(cents/100);
function payment(o,b,staff,accounted){
 const cancelled=o.status==='cancelled',review=b.review||b.state==='review';
 const overpaid=b.state==='overpaid';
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
 return html`<section class="panel ord-pay"><h2>Оплата</h2>
   <p class="ord-pay-status">${bank?'Сбер · ':''}${b.state==='refunded'?'Возврат подтверждён':labels[b.state]}${b.state==='refunded'?
     returned>0&&' · '+money(returned):b.paid>0&&' · '+money(b.paid)}</p>
   ${bank&&b.paid>accounted&&html`<p>Ждём отражения в 1С</p>`}
   ${b.canPay&&html`<form action="/pay/confirm" method="post">
    <input type="hidden" name="number" value="${o.id}"><input type="hidden" name="ticket" value="${b.ticket}">
    <button class="btn">${b.paid?'Доплатить':'Оплатить'} ${money(b.due)}</button>
    <p>До ${stamp(b.expires)} МСК</p></form>`}
   ${b.renewable&&html`<form method="post" action="/p/${o.id}/extend"><button class="btn">Продлить оплату</button></form>`}
   <a href="/p/${o.id}">Страница оплаты</a></section>`;
}
const difference=require('./orderDifference');
async function panels(db,req,o,{staff}){
 const s=await ut.state(db,o.id);
 const link=o.details.payment==='online'&&o.details.kind;
 const b=link?await pay.sync(db,o.id,{register:false}):null;
 const cancelled=o.status==='cancelled';
 const current=!cancelled&&s?.posted&&s.revision===o.edit_revision&&(!s.issue||s.issue==='settlement');
 const label=stage(o,current?s:null,staff);
 const changes=current&&ut.changes({},{initial:s.first_terms||s.first_snapshot,changes:[s.last_terms||s.last_snapshot]});
 const settle=current&&Number(s.paid)>=Math.round(o.total*100)&&!s.issue;
 const publicId=ut.accepted({},{site:o.id,number:s?.number,posted:s?.posted}).label;
 o.v2Label=staff&&s?.number?'Заказ № '+o.id+' · 1С № '+s.number:publicId;
 o.v2Stage=label;
 o.canRepeat=!staff&&settle&&s.shipped&&!!(await ut.one(db,
   'SELECT 1 FROM rep_lines WHERE order_id=$1 AND uid=$2 AND kind=$3 LIMIT 1',[o.id,o.user_id,o.details.kind]));
 const ops=cancelled&&staff?'':await require('./ops').panel(db,req,o,{staff});
 if(cancelled)o.v2Stage=label;
 return html`
  ${b&&payment(o,b,staff,Number(s?.paid||0))}
  ${cancelled&&!staff&&await require('./pickupNotice').panel(db,o)}
  ${!cancelled&&await orderPoints(db,o,{staff,settledAndShipped:settle&&s.shipped})}
  ${current&&html`<section class="panel"><h2>Получение</h2>
    <ol><li>Заказ создан · ${stamp(o.created_at)}</li><li>Подтверждён · ${stamp(s.accepted_at)}</li>
       <li>${s.covered?'Состав собран':'Сборка'}</li>
       ${(s.shipped||s.ready&&o.details.method==='pickup')&&html`<li>${label}</li>`}</ol>
    ${difference.render(changes)}</section>`}
  ${staff&&s?.issue&&html`<p role="alert">Проверьте обмен · ${s.issue==='terms'?'Склад, сумму и услугу доставки':s.issue}</p>`}
  ${staff&&o.status==='new'&&o.details.kind==='breeder'&&html`<a href="/manager/v2-kits/${o.id}">Проверить наборы</a>`}
  ${ops}
  ${b?.canPay&&await require('./msg').panel(db,req,o,{staff})}
  ${!cancelled&&await require('./ret').panel(db,req,o,{staff})}
  ${!link&&current&&html`<p>${settle?'Оплачено':o.details.paymentLabel} · ${rub(Number(s.paid)/100)}</p>`}`;
}
module.exports=panels;
