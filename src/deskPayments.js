const { PAYMENTS, isCustomPayment, onReceipt } = require('./paymentMethods');

// При правке разрешён прежний способ именно этого заказа, даже если он
// больше недоступен в новой форме. Проведённый заказ остаётся на оплате при получении.
function editPaymentConfig(cfg, previous, linked) {
  const { payment: key, paymentLabel: label } = previous;
  const payments = [...cfg.payments];
  let customPayments = cfg.customPayments || [];
  const saved = isCustomPayment(key) && typeof label === 'string' && label.length > 0;
  if (saved) {
    // На форме и при сохранении используем название на момент заказа.
    customPayments = [...customPayments.filter(p => p.key !== key), { key, label, hint: '' }];
  }
  if ((Object.hasOwn(PAYMENTS, key) || saved) && !payments.includes(key)) payments.push(key);
  return { ...cfg, customPayments, payments: linked ? payments.filter(onReceipt) : payments };
}

module.exports = { editPaymentConfig };
