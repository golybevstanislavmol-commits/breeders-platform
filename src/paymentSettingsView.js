const { html } = require('./html');
const { checkoutPayments, paymentOption, onecForms, onReceipt } = require('./paymentMethods');
const { labelLimit, hintLimit } = require('./paymentSettings');

function selectForm(name, label, selected = '') {
  return html`<label>Форма оплаты в 1С
    <select name="${name}" aria-label="Форма оплаты в 1С для способа «${label}»">
      ${Object.entries(onecForms).map(([value, text]) => html`<option value="${value}" ${selected === value && 'selected'}>${text}</option>`)}
    </select>
  </label>`;
}

function fields(labelName, hintName, item) {
  return html`<label>Название на сайте
      <input name="${labelName}" value="${item.label}" maxlength="${labelLimit}" placeholder="Например, картой курьеру">
    </label>
    <label>Подсказка покупателю <span class="muted">Необязательно</span>
      <input name="${hintName}" value="${item.hint}" maxlength="${hintLimit}" placeholder="Как и когда оплатить">
    </label>`;
}

function settings(cfg) {
  const draft = cfg.newPayment || {};
  const row = (key, custom) => {
    const [label, hint] = paymentOption(cfg, key);
    return html`<div class="co-pay-row">
      <label class="chk-l"><input type="checkbox" name="payments" value="${key}" ${cfg.payments.includes(key) && 'checked'}>
        <span>${label}
          ${custom && html`<small>${onReceipt(key) ? 'Принимать деньги при получении' : 'При выдаче деньги не принимать'}</small>`}
          ${hint && html`<small class="muted">${hint}</small>`}
        </span>
      </label>
      ${selectForm('onec_form_' + key, label, cfg.onecPaymentForms?.[key])}
      ${custom && html`<details class="co-pay-edit">
        <summary>Изменить название и подсказку</summary>
        <div class="co-pay-fields">${fields('payment_label_' + key, 'payment_hint_' + key, custom)}</div>
      </details>`}
    </div>`;
  };
  return html`<h3 id="payment">Оплата</h3>
    <p class="muted small co-pay-note">Отметьте способы, доступные покупателям и менеджерам. Форма оплаты передаётся в новые заказы и счета 1С. «Любая» оставляет поле пустым.</p>
    ${checkoutPayments.map(key => row(key))}
    ${cfg.customPayments?.map(p => row(p.key, p))}
    <details class="co-pay-add" ${cfg.newPayment && 'open'}>
      <summary>Добавить способ оплаты</summary>
      <div class="co-pay-fields">
        ${fields('new_payment_label', 'new_payment_hint', draft)}
        <label>Когда принимать оплату
          <select name="new_payment_mode">
            <option value="" ${!draft.mode && 'selected'}>Выберите условие</option>
            <option value="receipt" ${draft.mode === 'receipt' && 'selected'}>При получении</option>
            <option value="prepaid" ${draft.mode === 'prepaid' && 'selected'}>Заранее</option>
          </select>
        </label>
        ${selectForm('new_payment_onec','Новый способ',draft.form)}
      </div>
      <label class="chk-l"><input type="checkbox" name="new_payment_enabled" value="1" ${draft.enabled && 'checked'}>
        Включить сразу после сохранения
      </label>
      <p class="small muted co-pay-note">Для оплаты заранее курьер получит указание проверить оплату у менеджера. Сайт не создаёт платёжную ссылку автоматически.</p>
    </details>`;
}
module.exports = {settings};
