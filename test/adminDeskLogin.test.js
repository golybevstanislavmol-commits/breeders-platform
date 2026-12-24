const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');

test('Переход из Telegram в заказы администратора', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const manager = '+79000000011', buyer = '+79000000012';
  await db.query(`INSERT INTO users (phone, name, role, password_hash, referral_code)
    SELECT phone_in, role_in, role_in, password_hash, role_in FROM users
    CROSS JOIN (VALUES ($1::text, 'manager'), ($2::text, 'breeder')) AS v(phone_in, role_in)
    WHERE is_admin`, [manager, buyer]);
  function session() {
    let cookie = '';
    return async (path, data) => {
      const res = await fetch(base + path, {
        headers: { cookie, origin: base }, redirect: 'manual',
        method: data ? 'POST' : 'GET', body: data && new URLSearchParams(data),
      });
      if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
      await res.text();
      return { status: res.status, to: res.headers.get('location') };
    };
  }
  const desk = '/admin/desk', card = desk + '/17';
  for (const path of [desk, card]) {
    const request = session();
    assert.equal((await request(path)).to, '/login');
    assert.equal((await request('/login', { phone: adminPhone, password })).to, path);
  }
  for (const [phone, home] of [[manager, '/manager/orders'], [buyer, '/app']]) {
    const request = session();
    assert.equal((await request(card)).to, '/login');
    assert.equal((await request('/login', { phone, password })).to, home);
    assert.equal((await request(card)).status, 403);
  }
  const denied = session();
  for (const path of ['/admin', desk + '/new', desk + '/0', desk + '/2147483648', card + '/edit', card + '?next=//example.org']) {
    assert.equal((await denied(path)).status, 403);
  }
  assert.equal((await denied(card, {})).status, 403);
  assert.equal((await denied('/login', { phone: adminPhone, password })).to, '/admin');
  const expired = session();
  assert.equal((await expired(card)).to, '/login');
  await db.query(`UPDATE "session" SET sess=jsonb_set(sess::jsonb, '{afterLoginOrder,until}', '0')
    WHERE sess->'afterLoginOrder' IS NOT NULL`);
  assert.equal((await expired('/login', { phone: adminPhone, password })).to, '/admin');
});
