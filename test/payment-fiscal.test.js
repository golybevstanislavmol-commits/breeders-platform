const test = require('node:test');
const assert = require('node:assert/strict');
const { bundle, receiptStatus } = require('../src/payments/fiscal');

const product = { sku: 'TEST-1', name: 'Тестовый товар', price: 25011, qty: 1 };
const order = { items: [product], points: 15, delivery: 0, amount: 23511 };

function checkTotals(receipt, expected) {
  const lines = receipt.cartItems.items;
  assert.equal(receipt.total, expected);
  assert.equal(receipt.payments[0].sum, expected);
  assert.equal(lines.reduce((sum, line) => sum + line.itemAmount, 0), expected);
  assert.equal(new Set(lines.map(line => line.itemCode)).size, lines.length);
  for (const [i, line] of lines.entries()) {
    assert.equal(line.positionId, String(i + 1));
    assert.ok(Number.isSafeInteger(line.itemPrice) && line.itemPrice > 0);
    assert.ok(Number.isSafeInteger(line.quantity.value) && line.quantity.value > 0);
    assert.equal(line.itemPrice * line.quantity.value, line.itemAmount);
  }
}

test('Сбер · чек предоплаты ФФД 1.2, клубные баллы и платная доставка', () => {
  const company = { email: 'shop@example.test', inn: '0000000000', sno: 'osn', paymentAddress: 'https://example.test' };
  const receipt = bundle({ ...order, amount: 26511, delivery: 3000, company: { ...company, other: 'ignored' } }, 'prepay');
  checkTotals(receipt, 26511);
  assert.equal(receipt.ffdVersion, '1.2');
  assert.equal(receipt.receiptType, 'sell');
  assert.deepEqual(receipt.company, company);
  assert.deepEqual(receipt.payments, [{ type: 1, sum: 26511 }]);
  assert.deepEqual(receipt.cartItems.items[0], {
    positionId: '1', itemCode: 'TEST-1', name: 'Тестовый товар', quantity: { value: 1, measure: '0' },
    itemPrice: 23511, itemAmount: 23511, paymentMethod: 'full_prepayment', paymentObject: '1', tax: { taxType: 0 },
  });
  const delivery = receipt.cartItems.items[1];
  assert.equal(delivery.paymentObject, '4');
  assert.equal(delivery.itemAmount, 3000);
});

test('Сбер · неизменная корзина для возврата, СберСпасибо вручную вычитается только при зачёте предоплаты', () => {
  const snapshot = structuredClone(order);
  const original = bundle(snapshot, 'prepay');
  const refund = bundle(snapshot, 'refund', 4001);
  const settlement = bundle(snapshot, 'settle', 4001);
  assert.deepEqual(refund, { ...original, receiptType: 'sell_refund' });
  assert.equal(Object.hasOwn(original, 'company'), false);
  checkTotals(refund, 23511);
  checkTotals(settlement, 19510);
  assert.equal(settlement.receiptType, 'sell');
  assert.deepEqual(settlement.payments, [{ type: 2, sum: 19510 }]);
  assert.deepEqual(settlement.cartItems.items[0], {
    ...original.cartItems.items[0], itemPrice: 19510, itemAmount: 19510, paymentMethod: 'full_payment',
  });
  assert.deepEqual(snapshot, order);
});

test('Сбер · разбиение неделимой скидки, уникальные и стабильные идентификаторы', () => {
  const items = [{ ...product, qty: 3, price: 200 }, { ...product, price: 300 }];
  for (let points = 0; points < 5; points++) {
    const sample = { items, points, delivery: 0, amount: 900 - points * 100 };
    const original = bundle(sample, 'prepay');
    if (points === 1) {
      // Стоимость первой позиции 533 копейки после пропорционального округления.
      assert.deepEqual(original.cartItems.items.map(l => l.itemAmount), [177, 356, 267]);
    }
    for (const kind of ['prepay', 'settle', 'refund']) {
      const receipt = bundle(sample, kind);
      checkTotals(receipt, sample.amount);
      const lines = receipt.cartItems.items;
      assert.equal(lines.reduce((sum, item) => sum + item.quantity.value, 0), 4);
      assert.deepEqual(lines.map(l => l.itemCode), original.cartItems.items.map(l => l.itemCode));
    }
  }
  const thirds = { items: [items[0]], points: 1, amount: 500, delivery: 0 };
  const lines = bundle(thirds, 'prepay').cartItems.items;
  assert.deepEqual(lines.map(l => [l.quantity.value, l.itemPrice]), [[1, 166], [2, 167]]);
});

test('Сбер · без точной разбивки СберСпасибо закрывающий чек не формируется', () => {
  const paidDelivery = { ...order, amount: 24511, delivery: 1000 };
  assert.throws(() => bundle(paidDelivery, 'settle', 100), /СберСпасибо/);
  checkTotals(bundle(paidDelivery, 'refund', 100), 24511);
  const pack = { ...order, items: [{ ...product, qty: 3 }], amount: 73533 };
  assert.throws(() => bundle(pack, 'settle', 101), /СберСпасибо/);
  checkTotals(bundle(pack, 'settle', 102), 73431);
});

test('Сбер · недопустимые деньги, количество и несовпадение суммы останавливают формирование чека', () => {
  for (const invalid of [
    { amount: 23512 }, { points: 0.1 }, { points: -1 }, { delivery: -1 }, { amount: '23511' },
    { items: [] }, { items: [null] }, { items: [{ ...product, price: 1.01 }] },
    { items: [{ ...product, qty: 0 }] }, { items: [{ ...product, qty: 0.5 }] },
    { items: [{ ...product, qty: Number.MAX_SAFE_INTEGER }] }, { company: {} },
  ]) assert.throws(() => bundle({ ...order, ...invalid }, 'prepay'));
  for (const bonus of [null, 1.5, -1, 23511, 23512]) assert.throws(() => bundle(order, 'settle', bonus));
  assert.throws(() => bundle(order, 'unknown'));
});

test('Сбер · getReceiptStatus возвращает только идентификаторы, числовые статусы и типы', () => {
  const id = '00000000-0000-4000-8000-000000000001', other = '00000000-0000-4000-8000-000000000002';
  const sell = { receiptId: id, receiptStatus: 3, receiptType: 'sell', payload: { phone: 'ignored' } };
  const refund = { receiptId: other, receiptStatus: 4, receiptType: 'SELL_REFUND', error: { message: 'ignored' } };
  assert.deepEqual(receiptStatus({ receipts: [sell, refund] }), [
    { id, status: 3, type: 'sell' }, { id: other, status: 4, type: 'sell_refund' },
  ]);
  assert.deepEqual(receiptStatus({ errorCode: '5', receipts: [sell] }), []);
  for (const invalid of [{ receiptId: 'email@example.test' }, { receiptStatus: 7 }, { receiptType: 'unknown' }]) {
    assert.deepEqual(receiptStatus({ receipts: [sell, { ...refund, ...invalid }] }), []);
  }
  assert.deepEqual(receiptStatus(null), []);
});
