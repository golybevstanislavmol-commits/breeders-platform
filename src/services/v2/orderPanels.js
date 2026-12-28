'use strict';
const {html,rub}=require('../../html');
const ut=require('./ut');
const pay=require('./pay');
const stamp=date=>new Date(date).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
function stage(o,s,staff){
 if(o.status==='cancelled')return 'Заказ отменён';
 if(!s?.posted)return staff&&o.status==='confirmed'?'Ждём подтверждения 1С':'Заказ согласовывается';
 if(o.details.method==='delivery'&&s.shipped)return 'У курьера';
 if(o.details.method==='pickup'&&(s.ready||s.shipped))return 'Можно забирать';
 return s.covered?'Заказ на сборке':'Ждём часть товаров';
}
const labels={refunded:'Возврат подтверждён',pending:'Ожидает оплаты',review:'Уточняем оплату',waiting:'Заказ согласовывается',paid:'Оплачено',
 overpaid:'Переплата',expired:'Срок оплаты истёк',cancelled:'Заказ отменён'};
const diff=doc=>html`<ul>${doc.items.map(x=>html`<li>${x.sku||'Доставка'} · ${x.qty} шт. · ${rub(x.cash/100)}</li>`)}</ul>
 <p>Итого ${rub(doc.total/100)}${doc.date&&' · '+doc.date}</p>`;
async function panels(db,req,o,{staff}){
 const s=await ut.state(db,o.id);
 const link=o.details.payment==='online'&&o.details.kind;
 const b=link?await require('../../db/transaction').inTx(c=>pay.sync(c,o.id,{register:false})):null;
 const label=stage(o,s,staff);
 const different=s?.posted&&ut.changes({},{initial:s.first_snapshot,changes:[s.last_snapshot]}).showDiff;
 const settle=s&&Number(s.paid)>=Math.round(o.total*100)&&!s.issue;
 const publicId=ut.accepted({},{site:o.id,number:s?.number,posted:s?.posted}).label;
 o.v2Label=staff&&s?.number?'Заказ № '+o.id+' · 1С № '+s.number:publicId;
 o.v2Stage=label;
 o.canRepeat=!staff&&settle&&s.shipped&&!!(await ut.one(db,
   'SELECT 1 FROM rep_lines WHERE order_id=$1 AND uid=$2 AND kind=$3 LIMIT 1',[o.id,o.user_id,o.details.kind]));
 return html`
  ${s?.posted&&html`<section class="panel"><h2>Получение</h2>
    <ol><li>Заказ создан · ${stamp(o.created_at)}</li><li>Подтверждён · ${stamp(s.accepted_at)}</li>
       <li>${s.covered?'Состав собран':'Сборка'}</li>
       ${(s.shipped||s.ready&&o.details.method==='pickup')&&html`<li>${label}</li>`}</ol>
    ${different&&html`<details><summary>Что изменилось</summary><h3>При подтверждении</h3>${diff(s.first_snapshot)}
       <h3>Сейчас</h3>${diff(s.last_snapshot)}</details>`}</section>`}
  ${staff&&s?.issue&&html`<p role="alert">Проверьте обмен · ${s.issue==='terms'?'Склад, сумму и услугу доставки':s.issue}</p>`}
  ${b&&html`<section class="panel"><h2>Оплата</h2>
     <p>${staff&&b.paid?'Сбер · ':''}${labels[b.state]}${b.paid>0&&' · '+rub(b.paid/100)}</p>
     ${staff&&b.paid>=b.total&&b.paid>0&&!settle&&html`<p>Ждём отражения в 1С</p>`}
     ${b.over>0&&html`<p>Сверх суммы заказа · ${rub(b.over/100)}. Свяжитесь с менеджером.</p>`}
     ${b.canPay&&html`<form action="/pay/confirm" method="post">
      <input type="hidden" name="number" value="${o.id}"><input type="hidden" name="ticket" value="${b.ticket}">
      <button class="btn">${b.paid?'Доплатить':'Оплатить'} ${rub(b.due/100)}</button>
      <p>До ${stamp(b.expires)} МСК</p></form>`}
     ${b.renewable&&html`<form method="post" action="/p/${o.id}/extend"><button class="btn">Продлить оплату</button></form>`}
     <a href="/p/${o.id}">Страница оплаты</a></section>`}
  ${staff&&o.status==='new'&&o.details.kind==='breeder'&&html`<a href="/manager/v2-kits/${o.id}">Проверить наборы</a>`}
  ${await require('./ops').panel(db,req,o,{staff})}
  ${await require('./msg').panel(db,req,o,{staff})}
  ${await require('./ret').panel(db,req,o,{staff})}
  ${!link&&s?.posted&&html`<p>${settle?'Оплачено':o.details.paymentLabel} · ${rub(Number(s.paid)/100)}</p>`}`;
}
module.exports=panels;
