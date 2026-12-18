const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { pool } = require('../src/db');
const { reindex } = require('../src/search');

test('Поисковый индекс обновляет только изменённые документы в выбранной группе товаров', async t => {
  const { db, close } = await startLocal();
  t.after(close);
  t.mock.method(pool, 'query', (...args) => db.query(...args));
  // Временная таблица скрыта от фоновой индексации при запуске тестового сервера.
  await db.query('CREATE TEMP TABLE products (LIKE public.products INCLUDING DEFAULTS)');
  await db.query(`INSERT INTO products(id, brand, name, price, pet, category, features, description)
    SELECT id, 'Клуб', 'Корм', 100, 'cat', 'wet', '[["Вкус","Кролик"]]', 'Рис'
    FROM generate_series(1, 501) AS id`);
  // PostgreSQL присваивает новую версию даже при записи прежнего значения.
  const snapshot = async () => (await db.query(`SELECT xmin::text AS version,
    search_doc @@ plainto_tsquery('russian','кошка влажный кролик рис') AS initial,
    search_doc @@ plainto_tsquery('russian','индейка') AS turkey
    FROM products ORDER BY id`)).rows;
  assert.equal(await reindex(), 501);
  const first = await snapshot();
  assert.ok(first.every(row => row.initial && !row.turkey));
  assert.equal(await reindex(), 501);
  assert.deepEqual(await snapshot(), first);

  await db.query("UPDATE products SET description='Индейка' WHERE id IN (1, 501)");
  const changed = await snapshot();
  assert.equal(await reindex([1, 2]), 2);
  const scoped = await snapshot();
  assert.ok(scoped[0].turkey && !scoped[0].initial);
  assert.deepEqual(scoped.slice(1), changed.slice(1));
  await reindex([1]);
  assert.deepEqual(await snapshot(), scoped);

  await reindex();
  const final = await snapshot();
  assert.ok(final[500].turkey && !final[500].initial);
  assert.deepEqual(final.slice(0, 500), scoped.slice(0, 500));
});
