'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { amounts } = require('../amount.mts');

test('Старые заказы · сумма, баллы и доставка округляются отдельно до копейки', () => {
  const order = {total: '100.125', points_used: '12.125', details: {method: 'courier', delivery_price: '9.375'}};
  assert.deepEqual(amounts(order), {base: 10013, fee: 938, goods: 8800, total: 9738, v2: false, provisional: false});
  assert.deepEqual(amounts({...order, details: {...order.details, method: 'pickup'}}),
    {base: 10013, fee: 0, goods: 8800, total: 8800, v2: false, provisional: false});
});

test('Заказы V2 · в итог уже входят доставка и списание баллов', () => {
  assert.deepEqual(amounts({total: '84.52', points_used: 9, details: {version: '2', feeCents: '1251', delivery_price: 50}}),
    {base: 8452, fee: 1251, goods: 7201, total: 8452, v2: true, provisional: false});
});

test('Сумма заказа · бесплатная и ещё не рассчитанная доставка различаются', () => {
  for (const [details, provisional] of [
    [null, false], [{method: 'courier'}, true], [{method: 'courier', delivery_price: null}, true],
    [{method: 'courier', delivery_price: 0}, false], [{method: 'pickup'}, false],
    [{version: 2}, false], [{version: 2, feeCents: null}, true], [{version: 2, feeCents: 0}, false]
  ]) {
    assert.deepEqual(amounts({total: 0, points_used: null, details}),
      {base: 0, fee: 0, goods: 0, total: 0, v2: details?.version === 2, provisional});
  }
});

test('Сумма заказа · некорректные суммы и переполнение не подменяются нулём', () => {
  for (const total of [null, undefined, '', 'не задано', NaN, Infinity, -1, Number.MAX_SAFE_INTEGER]) {
    assert.equal(amounts({total}), null);
  }
  for (const feeCents of [1001, -1, 0.5, 'некорректно']) {
    assert.equal(amounts({total: 10, details: {version: 2, feeCents}}), null);
  }
  assert.equal(amounts({total: 10, points_used: 11}), null);
  assert.equal(amounts({total: 10, details: {method: 'courier', delivery_price: ''}}), null);
  assert.equal(amounts({total: 89900000000000, details: {delivery_price: 10000000000000}}), null);
});
