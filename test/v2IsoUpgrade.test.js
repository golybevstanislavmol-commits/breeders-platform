const test = require('node:test');
const assert = require('node:assert/strict');
const { pool } = require('../src/db');
const { upgrade } = require('./v2Upgrade');

const ctx = { adapters: { testDatabaseUrl: process.env.TEST_DATABASE_URL } };
const input = { fixture: 'legacy', runs: 2 };

test('ISO-03 Две миграции сохраняют пользователей, баллы, ссылки и заказы. Копия восстанавливается отдельно', async t => {
  // Любая попытка использовать пул приложения вместо выделенной копии — ошибка.
  t.mock.method(pool, 'connect', () => assert.fail('Миграция обратилась к общему пулу'));
  const result = await upgrade(ctx, input);
  const { before, first, retry, restored, databases } = result;

  assert.equal(new Set(databases).size, 3);
  assert.deepEqual(before.users, [
    { id: 1, referral_code: 'BREEDER', referred_by: null },
    { id: 2, referral_code: 'OWNER', referred_by: 1 },
  ]);
  assert.deepEqual(before.balances, [
    { user_id: 1, balance: 150, entries: 1 },
    { user_id: 2, balance: 75, entries: 2 },
  ]);
  assert.equal(before.openOrders, 2);
  assert.equal(before.orders.length, 4);
  assert.equal(before.links.length, 2);
  assert.equal(before.links[1].amount_kopecks, 19025);
  assert.equal(before.pages, null);
  assert.equal(before.publicUrl, 'https://preview.invalid/pay#legacy_payment_code_02');
  assert.deepEqual(first, {
    ...before,
    pages: [{ order_id: 1, code: 'legacy_payment_code_02', by_number: false,
      ut_ref: '11111111-1111-4111-8111-111111111111' }],
    attempts: [
      { total_kopecks: 19025, bank_state: 'expired' },
      { total_kopecks: 19025, bank_state: null },
    ],
  });
  assert.equal(result.changedOnRetry, 0);
  assert.deepEqual(retry, first);
  assert.deepEqual(restored, before);
});

test('ISO-03 Отклоняет внешнюю БД и подмену адреса через параметры до подключения', async () => {
  for (const testDatabaseUrl of ['postgres://example.invalid/postgres',
    'postgres://127.0.0.1/postgres?host=example.invalid', 'postgres://127.0.0.1/existing']) {
    await assert.rejects(upgrade({ adapters: { testDatabaseUrl } }, input), /TEST_DATABASE_URL/);
  }
});
