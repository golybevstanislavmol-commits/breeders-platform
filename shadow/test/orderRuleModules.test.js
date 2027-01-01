'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const actions = require('../orderActions.mts');
const rules = require('../checkoutTerms.mts');
const prices = require('../discountPrice.mts');

test('Согласованная цена сохраняет копейки и исходную акцию только при точном совпадении', () => {
  const rate = { before: 10705, percent: 10, campaignId: 'accepted' };
  const line = { unit: 9635, qty: 3 };
  prices.record(line, rate);
  assert.deepEqual(line, {
    unit: 9635, qty: 3, sum: 28905, base_price: 107.05,
    priceSource: 'campaign', discountPercent: 10, campaignId: 'accepted'
  });
  assert.deepEqual(prices.agreed({ ...line, base_price: '107.05' }), { ...rate, cents: 9635 });
  for (const change of [{ unit: 9636 }, { discountPercent: 11 }, { manualPrice: true }, { base_price: null }]) {
    assert.equal(prices.agreed({ ...line, ...change }), undefined);
  }
  assert.equal(prices.agreed({ unit: 990 }), undefined);
  assert.deepEqual(prices.agreed({ unit: 990, manual: false }), { before: 990, cents: 990, percent: 0 });
});

test('Ручная цена и зафиксированная сумма не получают дополнительную скидку', () => {
  const line = { unit: 1234, qty: 2, cash: 0, sum: 2390, manual: true };
  prices.record(line, { before: 1900, percent: 10, campaignId: 'later' });
  assert.deepEqual(line, { unit: 1234, qty: 2, cash: 0, sum: 2390, manual: true, priceSource: 'manual' });
  assert.equal(prices.agreed(line), undefined);
  assert.equal(actions.eligible({ p: { id: 4, sku: 'S4', manualPrice: true }, qty: 1 }), true);
});

test('Смена цвета и роли обновляет представление скидки, исходный каталог не меняется', () => {
  const item = { id: 4, sku: 'S4', pack: '1 кг' };
  const source = require('../catalog.cts').build({
    readOnly: true, source: 'test', expected: 1, rows: [{ ...item, name: 'Корм', linked: true, cents: 1100 }]
  }, 'test', 1);
  const campaign = {
    id: 'sale', name: 'Акция', start: 0, end: 2000, percent: 10,
    items: [item], channels: ['shop'], roles: ['owner'], flag: 'red'
  };
  const red = prices.project(source, [campaign], 'owner');
  assert.equal(prices.project(source, [{ ...campaign }], 'owner'), red);
  assert.equal(prices.project(source, [campaign], 'breeder'), source);
  const yellow = prices.project(source, [{ ...campaign, flag: 'yellow' }], 'owner');
  assert.equal(red.products[0].discount.flag, 'red');
  assert.equal(yellow.products[0].discount.flag, 'yellow');
  assert.equal(yellow.products[0].owner, 990);
  assert.equal(source.products[0].owner, 1100);
  assert.equal(source.products[0].discount, undefined);
});

test('Альтернативы оплаты учитывают канал заказа и настройки той же формы оформления', () => {
  const custom = { key: 'custom_r_0123456789abcdef', label: 'Терминал', hint: 'В пункте' };
  const config = {
    payments: ['online', 'qr_cash', 'disabled', custom.key],
    customPayments: [custom], onecPaymentForms: { [custom.key]: 'ПлатежнаяКарта' }
  };
  const receipt = actions.alternatives(config, 'online', rules.onReceipt);
  assert.deepEqual(receipt, [
    { key: 'qr_cash', label: rules.paymentOption(config, 'qr_cash')[0], form: '' },
    { key: custom.key, label: 'Терминал', form: 'ПлатежнаяКарта' }
  ]);
  assert.deepEqual(actions.alternatives(config, 'qr_cash', key => key === 'online'), [
    { key: 'online', label: rules.paymentOption(config, 'online')[0], form: '' }
  ]);
  const linked = rules.editPaymentConfig(config, { payment: custom.key, paymentLabel: 'Старая подпись' }, true);
  assert.deepEqual(actions.alternatives(linked, custom.key), []);
  assert.equal(rules.paymentOption(linked, custom.key)[0], 'Старая подпись');
  assert.equal(rules.paymentOption(config, custom.key)[0], 'Терминал');
});

test('Запрет редактирования и смены оплаты сохраняет причину и не раскрывает непроверенный остаток', () => {
  const data = { status: 'confirmed', bank: false, warehouse: 'clear', lines: [{ qty: 2 }], total: 1200, paid: 100, due: 1100 };
  for (const [changes, block] of [
    [{ block: 'profile', status: 'cancelled' }, 'profile'],
    [{ bank: true, warehouse: 'locked' }, 'warehouse'],
    [{ bank: true, block: 'processing' }, 'bank'],
    [{ block: 'staleBalance' }, 'staleBalance'],
    [{ paid: '100' }, 'check'],
    [{ due: 1099 }, 'check'],
    [{ paid: 1201, due: -1 }, 'extra']
  ]) {
    const result = actions.decide({ ...data, ...changes });
    assert.equal(result.block, block);
    assert.equal(result.canEdit || result.canPay, false);
    assert.equal(result.paid, null);
    assert.equal(result.due, null);
  }
});
