'use strict';
const {html,rub}=require('./html');
const bank=require('./services/v2/bankScenario');

const states={queued:'В очереди',lookup:'Проверяем запись',accepted:'Принят в 1С',isolated:'Отправка остановлена'};
const facts={pending:'Ожидает оплаты',paid:'Оплачено',expired:'Срок истёк',closed:'Закрыт',unknown:'Проверяем оплату'};
const issues={
 delivery_point:'Нужен выбор точки доставки в карточке заказа.',
 terms:'Проверьте склад, итог заказа и привязку услуги доставки.',
 settlement:'Проверьте поступления в 1С. Есть расхождение по оплате.',
 unknown:'Ответ 1С не получен. Сначала проверьте, создан ли документ.',
 mismatch:'Данные заказа или счёта расходятся с 1С.',
 missing:'Документ в 1С не найден. Повторная отправка остановлена.',
 revision:'Версия заказа изменилась. Сверьте данные с 1С.'
};
const money=n=>rub(Number(n)/100);
const stamp=d=>d.toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'});
const identity=r=>html`<input type="hidden" name="id" value="${r.id}">
  <input type="hidden" name="revision" value="${r.edit_revision}">`;
function bankHistory(r,rows){
 if(!rows.length)return '';
 const confirmed=rows.filter(a=>a.consistent&&a.fact==='paid')
   .map(a=>({bankId:a.bank_id,paid:Number(a.amount)}));
 const {combine}=require('./services/v2/pay');
 const {paid}=combine([],confirmed);
 const balance=combine(r.movements||[],confirmed);
 const total=Math.round(Number(r.total)*100),over=balance.paid-total;
 // A confirmed second bank charge is independent of merchandise returns.
 const excess=over>0&&(!r.returns||paid>total);
 const disputed=balance.manual||r.issue==='settlement'||rows.some(a=>!a.consistent||a.fact==='unknown'||a.status==='review'||a.status==='paid'&&a.fact!=='paid');
 return html`<section class="ex-bank" aria-label="Оплата заказа № ${r.id}">
   <div class="ex-line"><h3>Тестовый банк</h3><strong>${money(paid)}</strong></div>
   ${disputed&&html`<p class="ex-alert">Проверяем оплату. Не предлагайте повторный платёж.</p>`}
   ${!r.returns&&!disputed&&r.status==='cancelled'&&paid>0?html`<p class="ex-alert">Заказ отменён. Согласуйте возврат ${money(paid)}.</p>`:
     !disputed&&excess&&html`<p class="ex-alert">Переплата · ${money(over)}</p>`}
   ${rows.map(a=>{
     const options=bank.choices(r,a);
     return html`<div class="ex-attempt">
       <div class="ex-line"><b>${a.merchant_number}</b><span>${money(a.amount)}</span></div>
       <p>${a.consistent?facts[a.fact]:'Нужна сверка'}${a.fact==='pending'&&a.consistent&&' · до '+stamp(a.until_at)+' МСК'}</p>
       ${options.length>0&&html`<form class="iam-actions" method="post" action="/admin/exchange#order-${r.id}">
         ${identity(r)}<input type="hidden" name="attempt" value="${a.id}">
         <input type="hidden" name="scenarioRev" value="${a.scenario_revision}">
         ${options.map((k,i)=>html`<button class="${!i&&k==='bank'?'btn small':'ex-option'}" name="action" value="${k}">${bank.actions[k].label}</button>`)}
       </form>`}
     </div>`;
   })}
 </section>`;
}
function order(r,rows,labels){
 const cancelled=r.status==='cancelled';
 const stage=cancelled?'Заказ отменён':states[r.state]||'Ждём согласования';
 const warehouse=r.shipped?'Отгружен':r.ready?'Готов к выдаче':r.covered||r.assembly_started?'Сборка':'Ожидает сборки';
 return html`<section class="panel ex-order" id="order-${r.id}">
   <div class="ex-line"><h2><a href="/manager/v2-orders/${r.id}">Заказ № ${r.id}</a></h2><b>${rub(r.total)}</b></div>
   <p>${stage}${r.number&&' · '+r.number}${!cancelled&&r.number&&' · '+warehouse}</p>
   <p>Оплачено в 1С · <b>${money(r.paid)}</b></p>
   ${r.shipment_warning&&html`<p role="alert" class="ex-alert">Не удалось подтвердить отгрузку 3 раза подряд. Проверьте расходные ордера в 1С.</p>`}
   ${r.issue&&!cancelled&&html`<p role="alert" class="ex-alert">${issues[r.issue]||'Требуется сверка с 1С.'}</p>`}
   ${r.can_demo_payment&&html`<details><summary>Частичная оплата по счёту</summary>
     <p>Имитатор запишет один тестовый перевод до начала сборки и оплаты в банке. Затем исполнитель сможет изменить способ оплаты остатка в карточке заказа.</p>
     <form class="form" method="post" action="/admin/exchange#order-${r.id}">${identity(r)}
        <input type="hidden" name="paymentSeq" value="${r.payment_seq}">
        <label>Сумма перевода, ₽<input name="amount" inputmode="decimal" maxlength="13" required></label>
        <button class="btn small" name="action" value="partialPayment">Внести частичную оплату</button>
     </form></details>`}
   ${r.can_demo_points&&html`<form method="post" action="/admin/exchange#order-${r.id}">${identity(r)}
     <button class="ex-option" name="action" value="demoPoints">Две тестовые точки по этому адресу</button>
   </form>`}
   ${r.demo_points&&!cancelled&&html`<p>Две тестовые точки подготовлены. Возобновите передачу, если она приостановлена.
      Исполнитель выбирает точку в <a href="/manager/v2-orders/${r.id}">карточке заказа № ${r.id}</a>.</p>`}
   ${bankHistory(r,rows)}
   ${!cancelled&&r.state==='accepted'&&r.ut_revision===r.edit_revision&&
     (r.active||!r.issue&&!r.shipped&&!Number(r.paid)&&!rows.some(a=>['paid','unknown'].includes(a.fact)))&&html`<details>
     <summary>Проверка расхождения с 1С</summary>
     <p>При сверке имитатор прибавит 1 ₽ к первой строке и итогу. Заказ и счёт останутся прежними.</p>
     <form method="post" action="/admin/exchange#order-${r.id}">${identity(r)}
       <input type="hidden" name="incidentRev" value="${r.generation||0}">
       <button class="ex-option" name="action" value="${r.active?'clearIncident':'simulatePrice'}">${r.active?'Снять тестовое расхождение':'Показать расхождение в 1 ₽'}</button>
     </form></details>`}
   <form class="iam-actions" method="post" action="/admin/exchange#order-${r.id}">${identity(r)}
     ${Object.entries(labels).filter(([k])=>(!cancelled||k==='refresh')&&(k!=='transfer'||r.payment==='qr_cash')&&
       !(r.ut_revision===r.edit_revision&&(k==='partial'&&(r.ready||r.shipped)||k==='ready'&&r.shipped)))
       .map(([k,title])=>html`<button class="ex-option" name="action" value="${k}">${title}</button>`)}
   </form>
 </section>`;
}
module.exports={order};
