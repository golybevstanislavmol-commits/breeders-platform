const { PAYMENTS, onReceipt } = require('./paymentMethods');

// При правке разрешён прежний способ именно этого заказа, даже если он
// больше недоступен в новой форме. Проведённый заказ остаётся на оплате при получении.
function editPayments(available, original, linked) {
  const methods = [...available];
  if (Object.hasOwn(PAYMENTS, original) && !methods.includes(original)) methods.push(original);
  return linked ? methods.filter(onReceipt) : methods;
}

module.exports = { editPayments };
