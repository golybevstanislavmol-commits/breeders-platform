'use strict';
const {html,rub,time,tokenField}=require('./view').helpers;
const {base}=require('./v2Checkout');
const {identifier,proof}=require('./orderChanges');
function reasonFor(s,admin){
  if(!s.reason||admin)return s.reason;
  if(s.block==='bank')return 'Платёж уже обрабатывается.';
  if(s.block==='extra')return 'Заказ оплачен с переплатой.';
  if(s.block&&['closed','cancelled','delivered','warehouse','status','paid'].includes(s.block))return s.reason;
  if(s.paid>0&&s.canPay)return 'Можно изменить способ оплаты остатка.';
  if(s.canEdit)return 'Способ оплаты пока изменить нельзя.';
  return 'Изменение заказа пока недоступно.';
}
function actions(s,token,admin=false){
  if(!s||!token)return '';
  const editable=s.canEdit||s.canPay;
  const reason=reasonFor(s,admin);
  if(!editable&&!reason)return '';
  const trial=s.source==='trial'&&!s.record?.shopPricing,key=identifier(s);
  const due=s.due??Math.round(s.record?.total*100)-(s.paid||0);
  return html`<section class="oc" aria-label="Изменение заказа">
    ${editable&&html`<div class="oc-actions">
      ${s.canEdit&&html`<a class="oc-button" href="${base}/new?edit=${key}">${require('./priceOrders').pending(s.record)?'Назначить цены':trial?'Изменить черновик':'Изменить заказ'}</a>`}
      ${s.canPay&&html`<details class="oc-payment">
        <summary class="oc-button">Изменить оплату</summary>
        <form method="post" action="${base}/payment-method">
          ${tokenField(token)}
          <input type="hidden" name="order" value="${key}">
          <input type="hidden" name="proof" value="${proof(s)}">
          <fieldset><legend>Способ оплаты ${s.paid?'остатка ':''}· ${rub(due)}</legend>
            ${s.paid>0&&html`<p>Уже оплачено · ${rub(s.paid)}. Сумма заказа сохранится.</p>`}
            ${s.options.map(p=>html`<label><input type="radio" name="payment" required value="${p.key}"> ${p.label}</label>`)}
          </fieldset>
          <button type="submit">Сохранить</button>
        </form>
      </details>`}
    </div>`}
    ${admin&&s.source==='site'&&(editable||s.local)&&html`<small>Изменения сохранятся в Shadow. Документы 1С и платежи останутся без изменений.</small>`}
    ${reason&&html`<small>${reason}</small>`}
  </section>`;
}
function timeline(state,prior){
  const history=state?.history||[];
  if(!history.length&&!prior)return '';
  return html`<details class="panel oc-log"><summary>История изменений${history.length&&!prior?' · '+history.length:''}</summary>
    ${history.map(h=>html`<div class="entry"><small>${time(h.at)} · ${h.actor}</small><p>${h.label}</p></div>`)}
    ${prior}
  </details>`;
}
module.exports={actions,timeline};
