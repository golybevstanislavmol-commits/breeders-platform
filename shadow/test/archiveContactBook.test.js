'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { fillContacts } = require('../archiveContactBook.mts');
const { archiveAddress } = require('../archiveAddress.mts');
const { list } = require('../../src/services/clientAddresses');

async function setup(t) {
  if (process.env.NODE_ENV !== 'test' || !process.env.TEST_DATABASE_URL) {
    const db = await require('../v2Memory.cts').openMemory();
    t.after(() => db.close());
    return db;
  }
  const { Client } = require('pg');
  const u = new URL(process.env.TEST_DATABASE_URL);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) && u.pathname === '/postgres' && !u.search);
  const name = 'archive_' + randomUUID().replaceAll('-', '');
  const owner = new Client({ connectionString: u.href });
  await owner.connect();
  await owner.query('CREATE DATABASE ' + name);
  u.pathname = '/' + name;
  const db = new Client({ connectionString: u.href });
  t.after(async () => {
    await db.end();
    await owner.query('DROP DATABASE ' + name);
    await owner.end();
  });
  await db.connect();
  await require('../../src/db').applySchema(db, true);
  return db;
}

const phone = id => '+7900000000' + id;
const empty = { contacts: 0, added: 0, enriched: 0 };
const home = 'Тула, ул. Садовая, д. 5';
async function order(db, contactId, orderId, line, extra = {}) {
  const at = '2025-01-' + String(orderId).padStart(2, '0') + 'T12:00:00Z';
  const data = { address: line, lines: [{ qty: 1 }], ...extra };
  await db.query(`INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
    VALUES($1,$2,$3,$4,true,'Закрыт',500,'RUB',ARRAY[$5::text],$6)`,
  [orderId, randomUUID(), String(orderId), at, phone(contactId), data]);
  const address = archiveAddress({ address: line });
  assert.ok(address);
  return { orderId, contactId, at, phone: phone(contactId), address };
}

test('Архивная книга менеджера · заполнение в транзакции с проверкой адресов через штатный список', async t => {
  const db = await setup(t);
  await db.query(`INSERT INTO archive_contacts(id,phone,disposition,suspect)
    VALUES(1,$1,'customer',false),(2,$2,'pending',false),(3,$3,'pending',true)`, [phone(1), phone(2), phone(3)]);
  const original = await order(db, 1, 1, home + ', подъезд 2');
  const flat = await order(db, 1, 2, 'г. Тула, Садовая улица, 5, кв. 7, этаж 3');
  const other = await order(db, 2, 3, home + ', кв. 9, домофон 155');
  const complementary = await order(db, 2, 4, home + ', этаж 7');
  const insert = async records => {
    await db.query('BEGIN');
    await db.query('SET LOCAL search_path=pg_catalog');
    const result = await fillContacts(db, records);
    await db.query('COMMIT');
    return result;
  };
  assert.deepEqual(await insert([original]), { contacts: 1, added: 1, enriched: 0 });
  const before = (await db.query('SELECT source_order_id,source_hash FROM archive_contact_addresses')).rows;
  const all = [other, flat, complementary, other];
  assert.deepEqual(await insert(all), { contacts: 2, added: 1, enriched: 1 });
  assert.deepEqual((await db.query('SELECT source_order_id,source_hash FROM archive_contact_addresses WHERE contact_id=1')).rows, before);
  assert.deepEqual(await list(db, 'c1'), [
    { city: 'Тула', street: 'ул. Садовая, д. 5', flat: '7', floor: '3', entrance: '2', day: '01.01.2025' }
  ]);
  assert.deepEqual(await list(db, 'c2'), [
    { city: 'Тула', street: 'ул. Садовая, д. 5', flat: '9', floor: '7', entrance: '', day: '04.01.2025' }
  ]);
  assert.deepEqual(await insert([...all, original]), empty);
  assert.equal((await db.query('SELECT * FROM archive_contact_addresses')).rows.length, 2);

  await t.test('Разные квартиры сохраняются отдельно, неоднозначный этаж не переносится', async () => {
    const line = 'Москва, ул. Тверская, 10';
    const records = [];
    for (const [i, part] of [', этаж 7', ', кв. 10', ', кв. 12'].entries())
      records.push(await order(db, 1, 5 + i, line + part));
    assert.deepEqual(await insert(records), { contacts: 1, added: 2, enriched: 0 });
    assert.deepEqual((await list(db, 'c1')).filter(a => a.city === 'Москва').map(a => [a.flat, a.floor]), [['12', ''], ['10', '']]);
    const a = await order(db, 2, 8, line + ', кв. 5, подъезд 1');
    const b = await order(db, 2, 9, line + ', кв. 5, подъезд 2');
    assert.deepEqual(await insert([a, b]), empty);
  });

  await t.test('Повторная проверка источника исключает самовывоз, другого получателя и неподтверждённые данные', async () => {
    const line = 'Казань, ул. Школьная, 88';
    const records = [];
    for (const [i, extra] of [{ note: 'Самовывоз' }, { delivery: 'Получатель другой человек' }, { redacted: true },
      { lines: [{ qty: 2, cancelled: true }] }, { service: [phone(1)] }].entries()) {
      records.push(await order(db, 1, 10 + i, line, extra));
    }
    const flagged = await order(db, 3, 15, line);
    const changed = await order(db, 1, 16, line);
    const cancelled = await order(db, 2, 17, line);
    await db.query("UPDATE archive_orders SET status='Отменён' WHERE id=17");
    assert.deepEqual(await insert([...records, flagged, cancelled,
      { ...changed, address: flat.address }, { ...changed, contactId: 2, phone: phone(2) },
      { ...changed, orderId: -333333333333 }]), empty);
  });

  await t.test('Изменённый источник скрывается и повторная обработка не перепривязывает старую запись', async () => {
    await db.query(`UPDATE archive_orders SET data=data||'{"note":"Самовывоз"}'::jsonb WHERE id=1`);
    assert.deepEqual(await insert([original]), empty);
    assert.ok(!(await list(db, 'c1')).some(a => a.city === 'Тула'));
    assert.deepEqual((await db.query('SELECT source_order_id,source_hash FROM archive_contact_addresses WHERE source_order_id=1')).rows, before);
  });
});
