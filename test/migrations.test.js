const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { migrate, pool } = require('../src/db');

test('Повторная миграция заполненной базы сохраняет заказы и не загружает примеры в production', async t => {
  const { db, close } = await startLocal();
  t.after(close);
  // Все запросы идут через соединение со случайной базой, уже созданной локальным стендом.
  t.mock.method(pool, 'query', (...args) => db.query(...args));
  t.mock.method(pool, 'connect', async () => ({ query:db.query.bind(db), release() {} }));
  const mode = process.env.NODE_ENV;
  t.after(() => {
    if (mode === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = mode;
  });
  process.env.NODE_ENV = 'production';
  await db.query("INSERT INTO settings (key,value) VALUES ('feed_url','') ON CONFLICT(key) DO UPDATE SET value=''");
  await db.query("UPDATE products SET description='Перед миграцией' WHERE external_id IS NOT NULL");
  const count = (await db.query("SELECT count(*)::int AS n FROM products WHERE external_id IS NOT NULL")).rows[0].n;
  assert.ok(count > 0);
  const { rows: [order] } = await db.query(`INSERT INTO orders (user_id,items,total,address)
    SELECT id,'[]'::jsonb,123.45,'Самовывоз' FROM users WHERE is_admin LIMIT 1 RETURNING *`);
  await db.query("DELETE FROM settings WHERE key='archive_client_labels_v1'");
  const phone='+79000000011';
  await db.query("INSERT INTO archive_contacts(phone) VALUES ($1)",[phone]);
  await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
    VALUES (gen_random_uuid(),'Тест',now(),true,'Закрыт',300,'руб',ARRAY[$1::text],$2)`,
    [phone,{name:'Павловский Посад',address:'г. Павловский Посад',note:'Питомник Лотос\nОльга\n'+phone,lines:[{qty:1}]}]);
  const contact=async()=> (await db.query('SELECT display_name,kennel,revision FROM archive_contacts WHERE phone=$1',[phone])).rows[0];
  await migrate();
  assert.deepEqual(await contact(),{display_name:'Ольга',kennel:'Лотос',revision:1});
  await db.query("UPDATE archive_contacts SET display_name='Ручное имя', kennel='' WHERE phone=$1",[phone]);
  await migrate();
  assert.deepEqual(await contact(),{display_name:'Ручное имя',kennel:'',revision:1});
  const after = await db.query("SELECT count(*)::int AS n FROM products WHERE external_id IS NOT NULL AND description='Перед миграцией'");
  assert.equal(after.rows[0].n, count);
  assert.deepEqual((await db.query('SELECT * FROM orders WHERE id=$1',[order.id])).rows[0], order);
});
