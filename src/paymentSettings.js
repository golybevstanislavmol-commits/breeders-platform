const { randomBytes } = require('node:crypto');
const { PAYMENTS, checkoutPayments, isCustomPayment, validOnecForm } = require('./paymentMethods');

const version = 3;
const labelLimit = 80;
const hintLimit = 180;
const keys = items => [...checkoutPayments, ...items.map(p => p.key)];
const clean = text => typeof text === 'string' ? text.trim().replace(/\s+/gu, ' ') : '';
const valid = (text, limit) => typeof text === 'string' && text.length <= limit && !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(text);

function configure(stored) {
  const customPayments = [];
  const seen = new Set();
  for (const p of Array.isArray(stored?.customPayments) ? stored.customPayments : []) {
    if (!isCustomPayment(p?.key) || seen.has(p.key) || !valid(p.label, labelLimit) ||
        !clean(p.label) || !valid(p.hint ?? '', hintLimit)) continue;
    seen.add(p.key);
    customPayments.push({key:p.key, label:clean(p.label), hint:clean(p.hint)});
  }
  const all = keys(customPayments);
  const enabled = stored?.paymentOptionsVersion === version && Array.isArray(stored.payments)
    ? all.filter(k => stored.payments.includes(k)) : [];
  const onecPaymentForms = Object.fromEntries(all.map(key => {
    const value = stored?.onecPaymentForms?.[key];
    return [key, validOnecForm(value) ? value : ''];
  }));
  return { customPayments, payments:enabled.length ? enabled : [...checkoutPayments], onecPaymentForms };
}

function fromForm(b, current, errors) {
  const selected = Array.isArray(b.payments) ? b.payments : [b.payments];
  const onecPaymentForms = {};
  const nameKey = value => clean(value).normalize('NFKC').toLowerCase().replaceAll('ё','е');
  const names = new Set(checkoutPayments.map(k => nameKey(PAYMENTS[k][0])));
  function item(label, hint, key) {
    const name = nameKey(label);
    if (!name || !valid(label, labelLimit)) errors.push('Укажите название способа оплаты до 80 символов.');
    else if (names.has(name)) errors.push('Такой способ оплаты уже есть. Укажите другое название.');
    else names.add(name);
    if (!valid(hint, hintLimit)) errors.push('Подсказка об оплате должна быть не длиннее 180 символов.');
    return {key, label:clean(label), hint:clean(hint)};
  }
  const customPayments = (current.customPayments || []).map(p =>
    item(b['payment_label_' + p.key] ?? p.label, b['payment_hint_' + p.key] ?? p.hint, p.key));
  const all = keys(customPayments);
  const payments = all.filter(k => selected.includes(k));
  for (const key of all) {
    const previous = current.onecPaymentForms?.[key] || '';
    const form = b['onec_form_' + key] ?? previous;
    if (!validOnecForm(form)) errors.push('Выберите форму оплаты из списка 1С.');
    onecPaymentForms[key] = validOnecForm(form) ? form : previous;
  }
  const result = {paymentOptionsVersion:version, payments, customPayments, onecPaymentForms};
  const { new_payment_label:label = '', new_payment_hint:hint = '', new_payment_mode:mode = '',
    new_payment_onec:form = '', new_payment_enabled:enabled } = b;
  if (label || hint || form || enabled || mode === 'prepaid') {
    const key = 'custom_' + (mode === 'receipt' ? 'r_' : 'p_') + randomBytes(8).toString('hex');
    const payment = item(label, hint, key);
    if (!['receipt','prepaid'].includes(mode)) errors.push('Укажите, принимать ли деньги при получении.');
    if (!validOnecForm(form)) errors.push('Выберите форму оплаты из списка 1С для нового способа.');
    if (!errors.length && (payments.length || enabled === '1')) {
      customPayments.push(payment);
      onecPaymentForms[key] = form;
      if (enabled === '1') payments.push(key);
    } else {
      // Для повторного показа формы с ошибками. В настройки черновик не записывается.
      result.newPayment = {label:payment.label, hint:payment.hint, mode, form, enabled:enabled === '1'};
    }
  }
  return result;
}

module.exports = { configure, fromForm, labelLimit, hintLimit };
