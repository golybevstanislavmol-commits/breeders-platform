const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');

test('Управление товарными акциями — доступ, проверка условий, версии и статистика', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, values) => (await db.query(sql, values)).rows[0];
  const account = async (role, phone) => {
    if (role !== 'admin') await db.query(`INSERT INTO users(name,phone,role,password_hash,referral_code)
      SELECT 'Тест',$1,$2,password_hash,$3 FROM users WHERE is_admin LIMIT 1`, [phone, role, randomUUID()]);
    const login = await fetch(base + '/login', { method: 'POST', redirect: 'manual', headers: { origin: base },
      body: new URLSearchParams({ phone, password }) });
    assert.equal(login.status, 302);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    return async (url, body, expected = 200) => {
      const res = await fetch(base + '/manager/offers' + url, { method: body ? 'POST' : 'GET',
        headers: { cookie, origin: base }, redirect: 'manual', body: body && new URLSearchParams(body) });
      const text = await res.text();
      assert.equal(res.status, expected, url + ' ' + text.slice(0, 150));
      return text;
    };
  };
  const admin = await account('admin', adminPhone);
  const lead = await account('lead_manager', '+79000000057');
  const manager = await account('manager', '+79000000058');
  const customer = await account('breeder', '+79000000059');
  for (const request of [manager, customer]) {
    for (const path of ['', '/new', '/catalog', '/1']) await request(path, null, 403);
    await request('', { rule: '{}' }, 403);
    await request('/1/state', { version: 1, enabled: 0 }, 403);
  }
  assert.match(await lead(''), /Акции на товары/);
  assert.match(await admin('/new'), /Проверить и сохранить/);
  const product = (name, available = true) => one(`INSERT INTO products(brand,name,price,in_stock) VALUES('Тестовый бренд',$1,100,$2) RETURNING id`, [name, available]);
  const p = await product('Корм'), gift = await product('Бонус'), missing = await product('Отсутствует', false);
  assert.ok(JSON.parse(await lead('/catalog')).some(item => item.id === p.id));
  const save = (data, status = 200) => lead('', { rule: JSON.stringify(data) }, status);
  const baseRule = { title: 'Проба <script>', start: '2030-11-20', end: '2030-11-25', mode: 'pct',
    pct: 20, enabled: true, ids: [p.id], exclude: [], brands: [], tier: null, warehouse: null, first: false, channel: 'all' };
  const giveaway = { mode: 'gift', buy: 2, bonus: 1, repeat: false, gift: gift.id };
  for (const bad of [{ pct: 100 }, { pct: -2 }, { pct: 1.25 }, { start: '2030-02-31' }, { end: '2029-11-25' },
    { mode: 'fixed', fixed: 3.332 }, { mode: 'min', scope: 'items', min: 0 }, { ids: [] }, { ids: [2147483647] },
    { exclude: [p.id] }, { tier: 2147483647 }, { brands: ['Неизвестный бренд'] }, { first: 'true' },
    { warehouse: 'Краснодар' }, { ...giveaway, gift: missing.id }, { ...giveaway, gift: p.id }]) {
    await save({ ...baseRule, ...bad }, 400);
  }
  const { id } = JSON.parse(await save({ ...baseRule, giftProduct: gift, saving: -7 }));
  const lookup = () => one('SELECT * FROM product_offers WHERE id=$1', [id]);
  const stored = await lookup();
  assert.equal(stored.rule.pct, 20);
  assert.equal(stored.rule.giftProduct, undefined);
  assert.equal(stored.rule.saving, undefined);
  assert.equal(stored.version, 1);
  assert.doesNotMatch(await admin('/' + id), /Проба <script>/);
  assert.match(await lead('/' + id + '?copy=1'), /Копия · Проба/);
  await admin('/' + id + '/state', { enabled: 0, version: 1 }, 302);
  assert.equal((await lookup()).enabled, false);
  await save({ ...baseRule, id, version: 1 }, 409);
  await save({ ...baseRule, ...giveaway, id, version: 2, ids: [], brands: ['Тестовый бренд'] });
  assert.deepEqual((await lookup()).rule.exclude, [gift.id]);
  await lead('/' + id + '/state', { enabled: 0, version: 3 }, 302);
  await db.query('UPDATE products SET in_stock=false WHERE id=$1', [gift.id]);
  await lead('/' + id + '/state', { enabled: 1, version: 4 }, 302);
  assert.equal((await lookup()).enabled, false);
  await db.query(`INSERT INTO orders(user_id,items,address,total,status,details)
    SELECT id,'[]','',100,s,$1 FROM users CROSS JOIN unnest('{new,cancelled}'::text[]) s WHERE is_admin`,
  [{ offer: { id, saving: 15 } }]);
  const list = await admin('');
  assert.match(list, /Заказов<strong>1<\/strong>/);
  assert.match(list, /Выгода клиентов<strong>15 ₽/);
});
