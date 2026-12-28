const {html,rub}=require('./html');
const {paymentLabel}=require('./paymentMethods');
const {paymentPanel}=require('./payments/orderLinkView');

function editor(o,action,token) {
  const edit=o.paymentEditor;
  if(!token || o.readOnly || !edit?.version || !Number.isSafeInteger(edit.due) || edit.due<=0 ||
      !Array.isArray(edit.options)) return '';
  const fields=html`<input type="hidden" name="token" value="${token}">
    <input type="hidden" name="version" value="${edit.version}">`;
  if(o.payment_choice) {
    if(!o.payment_choice.error || edit.mode!=='retry' || edit.options.length!==1 ||
        edit.options[0].key!==o.payment_choice.payment) return '';
    return html`<form method="post" action="${action}" data-payment-retry data-write>
      ${fields}
      <input type="hidden" name="payment" value="${o.payment_choice.payment}">
      <button type="submit" class="ds-btn" aria-describedby="ds-payment-change">Повторить</button>
    </form>`;
  }
  if(!['local','sync'].includes(edit.mode)) return '';
  const options=edit.options.filter(option=>option.key!==o.details?.payment);
  if(!options.length) return '';
  return html`<details class="ds-pay-method" data-payment-choice data-write>
    <summary class="ds-btn ds-soft">Изменить оплату</summary>
    <form method="post" action="${action}">
      ${fields}
      <fieldset>
        <legend>Способ оплаты остатка · ${rub(edit.due/100)}</legend>
        ${options.map(option=>html`<label><input type="radio" name="payment" value="${option.key}" required>
          <span>${option.label}</span></label>`)}
      </fieldset>
      ${o.ut_payment?.state==='partial' && o.bank_history===false && options.some(p=>p.key==='online') &&
        html`<small>Часть заказа оплачена в 1С. Ссылка на остаток автоматически не появится.</small>`}
      <button type="submit" class="ds-btn">Сохранить</button>
    </form>
  </details>`;
}

function progress(o,compact=false) {
  const choice=o.payment_choice;
  if(!choice) {
    if(!compact && !o.readOnly && o.exchange==='error' && o.exchange_error?.startsWith('Смена оплаты. '))
      return html`<div role="alert" class="ds-pay-change ds-pay-error">${o.exchange_error}</div>`;
    return '';
  }
  const title=html`Меняем способ оплаты · ${paymentLabel(choice)}`;
  const message=choice.error && html`<span>${choice.error}</span>`;
  if(compact) return html`<small class="${choice.error?'ds-warn':''}">${title}${message && html`<br>${message}`}</small>`;
  return html`<div id="ds-payment-change" class="ds-pay-change ${choice.error?'ds-pay-error':''}"
      data-payment-change role="${choice.error?'alert':'status'}">
    <b>${title}</b>${message}
  </div>`;
}

function panel(o,action,token) {
  if(!o.payment_choice) return paymentPanel(o,action,token);
  // Пока меняется способ, можно проверить банк, но нельзя отправить или продлить прежнюю ссылку.
  if(!o.checkoutLink) return '';
  return paymentPanel({...o,checkoutLink:{...o.checkoutLink,url:null,canPay:false,renew:false}},action,token);
}

module.exports={editor,progress,panel};
