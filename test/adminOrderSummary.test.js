const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { summary } = require('../src/adminOrderSummary');

test('Сводка заказов за московский день отдельно учитывает оформление, правки и отмены', async t => {
  const { db, close } = await startLocal();
  t.after(close);
  const { rows: [{ id: actor }] } = await db.query('SELECT id FROM users WHERE is_admin LIMIT 1');
  const before = '2026-12-23T20:59:59.999Z', midnight = '2026-12-23T21:00:00Z';
  const now = new Date('2026-12-24T18:00:00Z');
  const order = async (when, total, author = null, status = 'new', fee = 0, points = 0) => {
    const result = await db.query(`INSERT INTO orders
      (user_id, created_at, total, created_by, status, details, points_used, items, address)
      VALUES ($1,$2,$3,$4,$5,$6,$7,'[]','Скрытый адрес') RETURNING id`,
    [actor, when, total, author, status, { delivery_price: fee }, points]);
    return result.rows[0].id;
  };
  const event = (id, from, to, changes = null, time = midnight) => db.query(`INSERT INTO order_events
    (order_id, source, from_status, status, changes, created, note)
    VALUES ($1,'onec',$2,$3,$4,$5,'Скрытая заметка')`, [id, from, to, changes, time]);

  const old = await order(before, 999);
  const site = await order(midnight, 98.78, null, 'new', 11.25, 10);
  const manager = await order(now, 300.99, actor);
  await order('2026-12-24T18:01:00Z', 999);
  const cancelled = await order(midnight, 500, actor, 'cancelled');
  const previous = await order(before, 500, null, 'cancelled');

  const delta = JSON.stringify([{ label: 'Адрес доставки', personal: true, to: 'Скрытый адрес' }]);
  await event(manager, null, 'new', delta);
  await event(manager, 'new', 'new');
  await event(manager, 'new', 'new', '[]');
  await event(manager, 'new', 'confirmed', null, before);
  await event(site, 'new', 'new', delta);
  await event(site, 'new', 'new', delta);
  await event(old, 'confirmed', 'shipped');
  await event(cancelled, 'new', 'cancelled');
  await event(cancelled, 'cancelled', 'cancelled', delta);
  await event(previous, 'confirmed', 'cancelled');

  const text = await summary(db, now);
  assert.match(text, /24\.12\.2026, 21:00 МСК/);
  assert.match(text, /С сайта — 1 · 100,03 ₽/);
  assert.match(text, /Менеджерами — 1 · 300,99 ₽/);
  assert.match(text, /Итого — 2 · 401,02 ₽/);
  assert.match(text, /Изменено — 2 · Отменено — 2/);
  assert.doesNotMatch(text, /Скрыт/);
  const next = await summary(db, new Date('2026-12-24T21:00:00Z'));
  assert.match(next, /Итого — 0 · 0 ₽/);
  assert.match(next, /Изменено — 0 · Отменено — 0/);
});
