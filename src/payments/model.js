const { createHmac } = require('node:crypto');
const { inspectStatus, statusShape, validForm } = require('./gateway');
const { bundle } = require('./fiscal');

class Invalid extends Error {}
function check(condition, message = 'Обновите страницу и проверьте состояние счёта.') {
  if (!condition) throw new Invalid(message);
}
const uuid = v => typeof v === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
const email = 'buyer@example.com';
const hookToken = (number, secret) => createHmac('sha256', secret).update('sber-test:v1:' + number).digest('hex');
function kopecks(input) {
  check(typeof input === 'string' && /^\d{1,6}([.,]\d{1,2})?$/.test(input), 'Укажите сумму в рублях с точностью до копейки.');
  const [whole, fraction = ''] = input.split(/[.,]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}
function snapshot(body) {
  const price = kopecks(body.price), delivery = kopecks(body.delivery);
  check(typeof body.points === 'string' && /^\d{1,6}$/.test(body.points), 'Укажите целое число баллов.');
  const points = Number(body.points);
  check(price > points * 100, 'После списания баллов стоимость товара должна быть положительной.');
  const items = [{ sku:'TEST-1', name:'Тестовый товар', price, qty:1 }];
  return { items, points, delivery, amount: price - points * 100 + delivery };
}
function actions(b, ready, sms, now = Date.now()) {
  const out = [];
  const current = new Date(b.expires_at).getTime() > now + 5000;
  if (b.state === 'draft') out.push('issue');
  if (!b.cancelled && !b.settlement_at && ['draft','issued','pending','paid','review'].includes(b.state)) out.push('cancel');
  if (b.state === 'expired' && !b.cancelled && !b.cash && !b.bonus && !b.refunded) out.push('retry');
  if (!ready) return out;
  if (!b.cancelled && current && (b.state === 'issued' ||
      b.state === 'pending' && validForm(b.form_url, b.order_id))) {
    out.push('start');
    if (sms) out.push('sms');
  }
  if (b.order_id || b.state === 'review') out.push('sync');
  if (b.order_id) out.push('receipts');
  if (b.order_id && b.state === 'refund_review' && b.cancelled && !b.approved_by &&
      b.cash + b.bonus === b.snapshot.amount && !b.refunded) out.push('approve');
  if (b.state === 'paid' && !b.cancelled && !b.settlement_at && !(b.bonus && b.snapshot.delivery) &&
      b.receipt_status.some(r => r.type === 'sell' && r.status === 3)) out.push('finish');
  return out;
}

function registration(b, base, secret) {
  const back = base + '/admin/payments/' + b.id;
  return {
    orderNumber: b.number, amount: b.snapshot.amount, currency: '643',
    description: 'Тестовый заказ ' + b.number, email, returnUrl: back, failUrl: back,
    sessionTimeoutSecs: Math.min(1200, Math.max(1, Math.floor((b.expires_at - Date.now()) / 1000))),
    dynamicCallbackUrl: base + '/hooks/sber/test/' + hookToken(b.number, secret),
    orderBundle: bundle(b.snapshot,'prepay'),
  };
}
function refundRequest(b, operation, part = 'all') {
  check(operation === 'refund' || operation === 'reverse', 'Укажите вид операции.');
  check(['all','goods','delivery'].includes(part),'Укажите состав возврата.');
  check(part === 'all' || (b.snapshot.delivery > 0 && operation === 'refund'),
    'Частичный возврат доступен только после взаиморасчётов для заказа с платной доставкой.');
  check(b.cash + b.bonus === b.snapshot.amount && b.refunded === 0);
  const orderBundle = bundle(b.snapshot,'refund');
  if (part !== 'all') {
    // В учебном заказе один товар, скидка клуба относится только к нему.
    orderBundle.cartItems.items = orderBundle.cartItems.items.filter(item =>
      (item.itemCode === 'delivery') === (part === 'delivery'));
    orderBundle.total = orderBundle.cartItems.items.reduce((sum,row) => sum + row.itemAmount,0);
    orderBundle.payments[0].sum = orderBundle.total;
  }
  const amount = orderBundle.total;
  check(Number.isSafeInteger(amount) && amount > 0 && amount <= b.snapshot.amount);
  const mixed = operation === 'refund' && b.bonus > 0;
  return { operation: mixed ? 'autoRefund' : operation, data: {
    orderId:b.order_id, ...(mixed ? { compositeAmount:amount } : { amount }),
    orderBundle,
  }};
}

// Уведомления и возврат из формы никогда не устанавливают статус платежа.
// Только проверка шлюза может подтвердить списание или исполнение решения сотрудника.
function reconcile(b, response) {
  const result = inspectStatus(response, { orderId:b.order_id, orderNumber:b.number, amount:b.snapshot.amount });
  const changes = { error:null, shape:statusShape(response), last_check:new Date(), next_check:null };
  if (result.orderId) changes.order_id = result.orderId;
  const review = () => ({ ...changes, state:b.restored ? b.state : 'review',
    error:'Проверьте статус, сумму и разбивку платежа в Сбере.' });
  const paidBefore = b.cash + b.bonus > 0;
  if (['refunded','reversed'].includes(b.state) && result.state !== b.state) {
    return { ...changes, error:'Повторная сверка расходится с подтверждённым возвратом.' };
  }
  switch (result.state) {
    case 'paid':
      if (b.refunded || paidBefore && (b.cash !== result.cash || b.bonus !== result.bonus)) return review();
      changes.state = b.approved_by ? 'refund_pending' : b.cancelled ? 'refund_review' : 'paid';
      changes.cash = result.cash;
      changes.bonus = result.bonus;
      break;
    case 'expired':
    case 'pending':
      if (paidBefore || b.refunded || b.approved_by) return review();
      changes.state = b.cancelled ? 'cancelled' : result.state;
      break;
    case 'partial':
    case 'refunded':
    case 'reversed':
      if (result.state === 'reversed' && paidBefore && response.paymentAmountInfo?.reversedAmount !== b.snapshot.amount) return review();
      if (result.state !== 'reversed' && paidBefore && (b.cash !== result.cash || b.bonus !== result.bonus)) return review();
      if (result.refunded < b.refunded && result.state !== 'reversed') return review();
      if (result.state !== 'reversed') {
        changes.cash = result.cash;
        changes.bonus = result.bonus;
      }
      changes.state = result.state;
      changes.refunded = result.state === 'reversed' ? b.cash + b.bonus : result.refunded;
      if (b.approved_by && changes.refunded === (b.requested || b.snapshot.amount) &&
          (result.state === 'reversed' ? b.operation === 'reverse' :
            b.operation === (result.bonus ? 'autoRefund' : 'refund'))) {
        changes.restored = b.refund_part === 'delivery' ? 0 : b.snapshot.points;
      } else if (paidBefore || result.refunded) changes.error = 'Сверьте возврат с решением сотрудника. Баллы сохранены без изменений.';
      break;
    default: return review();
  }
  if (['pending','refund_pending'].includes(changes.state) || (b.cancelled && result.state === 'pending')) {
    changes.next_check = new Date(Date.now() + 60000);
  }
  return changes;
}
module.exports = { Invalid, check, uuid, email, hookToken, snapshot, actions, registration, refundRequest, reconcile };
