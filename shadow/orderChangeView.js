'use strict';
const {html,rub,time,tokenField}=require('./view').helpers;
const {base}=require('./v2Checkout');
const {identifier,proof}=require('./orderChanges');
function actions(s,token){
  if(!s||!token)return '';
  const editable=s.canEdit||s.canPay;
  const history=s.history||[];
  if(!editable&&!history.length&&!s.reason)return '';
  const trial=s.source==='trial',key=identifier(s);
  const due=s.due??Math.round(s.record?.total*100)-(s.paid||0);
  return html`<section class="oc" aria-label="Изменение заказа">
    ${editable&&html`<div class="oc-actions">
      ${s.canEdit&&html`<a class="oc-button" href="${base}/new?edit=${key}">${trial?'Изменить черновик':'Изменить заказ'}</a>`}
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
    ${s.source==='site'&&(editable||s.local)&&html`<small>Изменения видны только сотрудникам в Shadow. Документы 1С и платежи останутся без изменений.</small>`}
    ${s.reason&&html`<small>${s.reason}</small>`}
    ${history.length>0&&html`<details class="oc-log"><summary>История изменений · ${history.length}</summary>
      ${history.map(h=>html`<div><small>${time(h.at)} · ${h.actor}</small><p>${h.label}</p></div>`)}
    </details>`}
  </section>`;
}
module.exports={actions};
