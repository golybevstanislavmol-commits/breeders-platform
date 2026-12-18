const test = require('node:test');
const assert = require('node:assert/strict');
const {
  Invalid, actions, hookToken, reconcile, refundRequest, registration, snapshot,
} = require('../src/payments/model');

const body = { price: '125,01', points: '25', delivery: '4.5' };
const amount = 10451, bonus = 2300, cash = amount - bonus;
const now = Date.UTC(2026, 2, 1, 12);
const orderId = '00000000-0000-4000-8000-000000000001';
const pending = {
  id: '00000000-0000-4000-8000-000000000002', number: 'KMT-00000000000000000001',
  order_id: orderId, form_url: 'https://ecomtest.sberbank.ru/pp/pay?orderId=' + orderId,
  snapshot: snapshot(body), expires_at: new Date(now + 60000), state: 'pending', cancelled: false,
  approved_by: null, operation: null, receipt_status: [], cash: 0, bonus: 0, refunded: 0, restored: 0,
};
const paid = { ...pending, state: 'paid', cash, bonus };
const review = { ...paid, state: 'refund_review', cancelled: true };
const approved = { ...review, state: 'refund_pending', approved_by: 7, operation: 'autoRefund' };
const bank = { errorCode: '0', actionCode: 0, orderId, orderNumber: pending.number, amount, currency: '643' };
const deposited = {
  ...bank, orderStatus: 2,
  paymentAmountInfo: { paymentState: 'DEPOSITED', depositedAmount: cash, refundedAmount: 0 },
  loyaltyOperations: [{ serviceName: 'sbrf_spasibo', depositedAmount: bonus, refundedAmount: 0 }],
};
function returned(cashBack, bonusBack) {
  return {
    ...bank, orderStatus: 4,
    paymentAmountInfo: { ...deposited.paymentAmountInfo, paymentState: 'REFUNDED', refundedAmount: cashBack },
    loyaltyOperations: [{ ...deposited.loyaltyOperations[0], refundedAmount: bonusBack }],
  };
}
const allowed = (bill, action) => actions(bill, true, true, now).includes(action);

test('Счёт рассчитывается из цены, целых баллов клуба и доставки, поля покупателя игнорируются', () => {
  assert.deepEqual(snapshot({ ...body, amount: 1, items: [], phone: 'ignored' }), {
    items: [{ sku: 'TEST-1', name: 'Тестовый товар', price: 12501, qty: 1 }],
    points: 25, delivery: 450, amount,
  });
  assert.equal(snapshot({ price: '0.01', points: '0', delivery: '0' }).amount, 1);
  for (const bad of [{ price: '25' }, { price: '1e3' }, { price: '125.011' }, { price: '1000000' },
    { delivery: '-1' }, { delivery: '' }, { points: '1.0' }, { points: 0 }, { points: '126' }]) {
    assert.throws(() => snapshot({ ...body, ...bad }), Invalid);
  }
});

test('Регистрация привязана к номеру, сроку и снимку счёта, возврат из формы ведёт в админку', () => {
  const base = 'https://shop.example.test', secret = 'fixture';
  const data = registration({ ...pending, expires_at: new Date(Date.now() + 3600000) }, base, secret);
  assert.equal(data.amount, amount);
  assert.equal(data.orderBundle.total, amount);
  assert.equal(data.orderNumber, pending.number);
  assert.equal(data.currency, '643');
  assert.equal(data.sessionTimeoutSecs, 1200);
  assert.equal(data.returnUrl, base + '/admin/payments/' + pending.id);
  assert.equal(data.failUrl, data.returnUrl);
  const token = hookToken(pending.number, secret);
  assert.equal(data.dynamicCallbackUrl, base + '/hooks/sber/test/' + token);
  assert.notEqual(token, hookToken(pending.number + '2', secret));
  assert.notEqual(token, hookToken(pending.number, secret + '2'));
});

test('Ссылка и СМС доступны только для актуальной формы своего счёта', () => {
  const issued = { ...pending, state: 'issued', order_id: null, form_url: null };
  for (const b of [issued, pending]) {
    assert.ok(allowed(b, 'start') && allowed(b, 'sms'));
    assert.ok(!actions(b, true, false, now).includes('sms'));
    assert.ok(!actions(b, false, true, now).includes('start'));
    for (const patch of [{ cancelled: true }, { expires_at: new Date(now + 5000) }, { state: 'registering' }]) {
      assert.ok(!allowed({ ...b, ...patch }, 'start'));
      assert.ok(!allowed({ ...b, ...patch }, 'sms'));
    }
  }
  assert.ok(!allowed({ ...pending, form_url: pending.form_url.replace(orderId, pending.id) }, 'start'));
  assert.ok(allowed({ ...issued, state: 'expired' }, 'retry'));
  for (const patch of [{ cancelled: true }, { cash: 1 }, { bonus: 1 }, { refunded: 1 }]) {
    assert.ok(!allowed({ ...issued, state: 'expired', ...patch }, 'retry'));
  }
});

test('Потеря ответа при регистрации требует сверки, оплаченный счёт не откатывается в ожидание', () => {
  const lost = { ...pending, order_id: null, state: 'review' };
  assert.ok(!allowed({ ...lost, state: 'registering' }, 'sync'));
  assert.ok(allowed(lost, 'sync'));
  const result = reconcile(lost, deposited);
  assert.equal(result.order_id, orderId);
  assert.equal(result.state, 'paid');
  assert.equal(result.cash, cash);
  assert.equal(result.bonus, bonus);
  assert.equal(result.next_check, null);
  for (const response of [{ ...bank, orderStatus: 0 }, { ...bank, orderStatus: 6 },
    { ...deposited, amount: amount + 1 }, { ...deposited, orderId: pending.id },
    { ...deposited, loyaltyOperations: [] }]) {
    const delta = reconcile(paid, response);
    assert.equal(delta.state, 'review');
    assert.ok(delta.error);
    assert.equal(delta.restored, undefined);
    assert.equal(delta.cash, undefined);
  }
});

test('Запоздалая оплата отменённого счёта ожидает ручного решения, одобрение не повторяется', () => {
  const cancelled = { ...pending, state: 'cancelled', cancelled: true };
  const stillPending = reconcile(cancelled, { ...bank, orderStatus: 0 });
  assert.equal(stillPending.state, 'cancelled');
  assert.ok(stillPending.next_check instanceof Date);
  const late = reconcile(cancelled, deposited);
  assert.equal(late.state, 'refund_review');
  assert.ok(allowed({ ...cancelled, ...late }, 'approve'));
  assert.equal(late.restored, undefined);
  assert.ok(!actions(review, false, true, now).includes('approve'));
  for (const patch of [{ state: 'paid' }, { cancelled: false }, { approved_by: 7 }, { order_id: null },
    { cash: cash - 1 }, { refunded: 1 }, { state: 'partial' }]) {
    assert.ok(!allowed({ ...review, ...patch }, 'approve'));
  }
  const waiting = reconcile(approved, deposited);
  assert.equal(waiting.state, 'refund_pending');
  assert.ok(waiting.next_check instanceof Date);
  assert.ok(!allowed({ ...approved, ...waiting }, 'approve'));
  assert.equal(waiting.restored, undefined);
});

test('Возврат с бонусами отправляется через autoRefund с общей суммой, отмена сохраняет корзину', () => {
  const ordinary = { ...review, cash: amount, bonus: 0 };
  const mixed = refundRequest(review, 'refund');
  assert.equal(mixed.operation, 'autoRefund');
  assert.equal(mixed.data.compositeAmount, amount);
  assert.equal(mixed.data.amount, undefined);
  assert.equal(mixed.data.orderId, orderId);
  assert.equal(mixed.data.orderBundle.total, amount);
  assert.equal(mixed.data.orderBundle.receiptType, 'sell_refund');
  for (const [b, operation] of [[ordinary, 'refund'], [ordinary, 'reverse'], [review, 'reverse']]) {
    const req = refundRequest(b, operation);
    assert.equal(req.operation, operation);
    assert.equal(req.data.amount, amount);
    assert.equal(req.data.compositeAmount, undefined);
    assert.deepEqual(req.data.orderBundle, mixed.data.orderBundle);
  }
  for (const invalid of ['autoRefund', 'decline', '', undefined]) {
    assert.throws(() => refundRequest(review, invalid), Invalid);
  }
  for (const patch of [{ refunded: 1 }, { bonus: bonus - 1 }, { cash: cash + 1 }]) {
    assert.throws(() => refundRequest({ ...review, ...patch }, 'refund'), Invalid);
  }
});

test('Частичный возврат или подмена разбивки не восстанавливает клубные баллы', () => {
  const partial = reconcile(approved, returned(cash, bonus - 1));
  assert.equal(partial.state, 'partial');
  assert.equal(partial.refunded, amount - 1);
  assert.equal(partial.restored, undefined);
  assert.ok(!allowed({ ...approved, ...partial }, 'approve'));
  const smaller = reconcile({ ...approved, ...partial }, returned(cash, 0));
  assert.equal(smaller.state, 'review');
  assert.equal(smaller.refunded, undefined);
  const different = { ...deposited, loyaltyOperations: [],
    paymentAmountInfo: { ...deposited.paymentAmountInfo, depositedAmount: amount } };
  assert.equal(reconcile(approved, different).state, 'review');
  const complete = reconcile({ ...approved, ...partial }, returned(cash, bonus));
  assert.equal(complete.state, 'refunded');
  assert.equal(complete.refunded, amount);
  assert.equal(complete.restored, pending.snapshot.points);
  const finalBill = { ...approved, ...complete };
  const wrongSplit = { ...bank, orderStatus: 4, paymentAmountInfo: {
    paymentState: 'REFUNDED', depositedAmount: amount, refundedAmount: amount,
  } };
  for (const response of [deposited, wrongSplit]) {
    const stale = reconcile(finalBill, response);
    assert.ok(stale.error);
    const updated = { ...finalBill, ...stale };
    assert.equal(updated.state, 'refunded');
    assert.equal(updated.restored, pending.snapshot.points);
    assert.equal(updated.cash, cash);
    assert.equal(updated.bonus, bonus);
  }
  assert.ok(!allowed(finalBill, 'approve'));
});

test('Баллы восстанавливаются только при подтверждении выбранного сотрудником вида операции', () => {
  const reversal = { ...bank, orderStatus: 3, paymentAmountInfo: { paymentState: 'REVERSED', reversedAmount: amount } };
  const reversing = { ...approved, operation: 'reverse' };
  for (const [b, response] of [[review, reversal], [review, returned(cash, bonus)], [approved, reversal],
    [reversing, returned(cash, bonus)], [{ ...approved, operation: 'refund' }, returned(cash, bonus)]]) {
    const delta = reconcile(b, response);
    assert.ok(delta.error);
    assert.equal(delta.restored, undefined);
  }
  const reversed = reconcile(reversing, reversal);
  assert.equal(reversed.state, 'reversed');
  assert.equal(reversed.refunded, amount);
  assert.equal(reversed.restored, pending.snapshot.points);
});

test('Обычный возврат восстанавливает только списанные баллы и повторная сверка не удваивает их', () => {
  const bill = { ...approved, operation: 'refund', cash: amount, bonus: 0 };
  const result = { ...bank, orderStatus: 4, paymentAmountInfo: {
    paymentState: 'REFUNDED', depositedAmount: amount, refundedAmount: amount,
  } };
  const once = { ...bill, ...reconcile(bill, result) };
  const twice = { ...once, ...reconcile(once, result) };
  for (const updated of [once, twice]) {
    assert.equal(updated.state, 'refunded');
    assert.equal(updated.refunded, amount);
    assert.equal(updated.restored, bill.snapshot.points);
    assert.ok(!allowed(updated, 'approve'));
  }
});

test('Закрытие доступно после успешного чека прихода и блокируется после выдачи или отмены', () => {
  const ready = { ...paid, cash: amount, bonus: 0, receipt_status: [{ type: 'sell', status: 3 }] };
  assert.ok(allowed(ready, 'finish'));
  assert.ok(!actions(ready, false, false, now).includes('finish'));
  for (const patch of [{ state: 'review' }, { cancelled: true }, { receipt_status: [] },
    { receipt_status: [{ type: 'sell_refund', status: 3 }] }, { receipt_status: [{ type: 'sell', status: 2 }] },
    { settlement_at: new Date(now) }]) assert.ok(!allowed({ ...ready, ...patch }, 'finish'));
  assert.ok(!allowed({ ...ready, settlement_at: new Date(now) }, 'cancel'));
});
