const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const express = require('express');
const session = require('express-session');
const { startLocal } = require('../scripts/local-test');
const { passwordError } = require('../src/password');

test('Новые пароли учитывают ограничение bcrypt в байтах', () => {
  for (const bad of [null, 'tiny', '        ', 'я'.repeat(37)]) assert.ok(passwordError(bad));
  assert.equal(passwordError('я'.repeat(36)), null);
});

test('Регистрация и восстановление с имитацией SMSC', async t => {
  const { db, close } = await startLocal();
  const url = new URL(process.env.TEST_DATABASE_URL);
  url.pathname = '/' + db.database;
  Object.assign(process.env, {
    NODE_ENV: 'test', DATABASE_URL: url.href, SESSION_SECRET: randomBytes(32).toString('hex'),
    SMSC_LOGIN: 'fake', SMSC_PASSWORD: 'fake', PGSSL: 'false',
  });
  const { pool } = require('../src/db');
  const { loadUser, auth } = require('../src/http/access');
  const { loginAttempt, requiresSms } = require('../src/authSecurity');
  const app = express();
  const outbox = [];
  let online = true;
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false }));
  app.use(loadUser);
  require('../src/routes/auth')(app, {
    deliver: async (phone, code) => { outbox.push({ phone, code }); return online; },
  });
  delete process.env.TELEGRAM_BOT_TOKEN;
  require('../src/routes/cart')(app);
  require('../src/routes/checkout')(app);
  require('../src/phones').routes(app, {
    auth, wrap: require('../src/http/access').wrap, ...require('../src/http/pages'),
    normPhone: require('../src/input').normPhone, pool, inTx: require('../src/db/transaction').inTx,
    deliver: async (phone, code) => { outbox.push({ phone, code }); return true; },
  });
  app.get('/app', auth, (req, res) => res.send(req.user.phone));
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => { server.close(); await pool.end(); await close(); });
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const one = async (q, p) => (await db.query(q, p)).rows[0];
  const age = () => db.query("UPDATE phone_challenges SET created=now()-interval '2 minutes'");
  function client() {
    let cookie = '', token;
    const call = async (path, data) => {
      const r = await fetch(base + path, { method: data ? 'POST' : 'GET', redirect: 'manual', headers: { cookie },
        body: data && new URLSearchParams({ token, ...data }) });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      const body = await r.text();
      token = body.match(/name="token" value="([^"]+)"/)?.[1] || token;
      return { cookie, status: r.status, body, to: r.headers.get('location'), cache: r.headers.get('cache-control') };
    };
    return call;
  }
  const phone = '+79000000042', password = 'correct-test-password', changed = 'new-test-password';
  const reg = '/register', reset = '/recover';
  const request = { phone, consent: 'on', action: 'send' };
  const resend = { action: 'resend' };
  const form = { action: 'verify', password, consent: 'on', name: 'Тест' };
  const signup = client();
  const member = () => one('SELECT * FROM users WHERE phone=$1', [phone]);
  const recover = code => ({ action: 'verify', password: changed, password2: changed, code });

  await t.test('Без SMSC рабочий режим закрыт, без токена отправок нет', async () => {
    assert.ok(requiresSms({ NODE_ENV: 'production' }) && requiresSms({ RAILWAY_ENVIRONMENT_ID: 'test' }));
    assert.equal(requiresSms({ NODE_ENV: 'test' }), false);
    assert.equal((await signup(reg, request)).status, 403);
    delete process.env.SMSC_PASSWORD;
    const entry = await signup(reg);
    assert.match(entry.body, /недоступно/);
    assert.equal(entry.cache, 'no-store');
    await signup('/login');
    assert.equal((await signup(reg, { ...form, phone })).status, 200);
    assert.equal(await member(), undefined);
    assert.equal(outbox.length, 0);
    process.env.SMSC_PASSWORD = 'fake';
  });

  await t.test('До подтверждения учётной записи нет, действуют лимит, привязка к номеру, сеансу и цели', async () => {
    const owner = await one('SELECT referral_code FROM users WHERE is_admin');
    await signup(reg + '?ref=' + owner.referral_code);
    assert.equal((await signup(reg, request)).to, reg);
    const pin = outbox.at(-1).code;
    const page = await signup(reg);
    assert.ok(!page.body.includes(pin) && page.body.includes('•• 0042'));
    assert.equal(await member(), undefined);
    await signup(reg, resend);
    assert.equal(outbox.length, 1);
    const foreign = client();
    await foreign(reg);
    await foreign(reg, { ...form, code: pin });
    await signup(reg, { ...form, code: pin, phone: '+79000000043' });
    await signup(reset, recover(pin));
    assert.equal(await member(), undefined);
    for (let i = 0; i < 5; i++) await signup(reg, { ...form, code: '000000' });
    await signup(reg, { ...form, code: pin });
    assert.equal(await member(), undefined);
    assert.equal((await one('SELECT attempts FROM phone_challenges WHERE phone=$1', [phone])).attempts, 5);
  });

  await t.test('Один подтверждённый номер, одно начисление и новый сеанс даже при повторной отправке', async () => {
    await age();
    const before = await signup(reg, resend);
    const code = outbox.at(-1).code;
    const attempts = await Promise.all([signup(reg, { ...form, code }), signup(reg, { ...form, code })]);
    assert.equal(attempts.filter(x => x.to === '/app').length, 1);
    assert.notEqual(attempts.find(x => x.to === '/app').cookie, before.cookie);
    const user = await member();
    assert.deepEqual(await one('SELECT phone,main FROM verified_phones WHERE uid=$1', [user.id]), { phone, main: true });
    assert.equal((await one("SELECT count(*)::int AS n FROM points WHERE user_id=$1 AND reason='referral_welcome'", [user.id])).n, 1);
    assert.equal((await one('SELECT digest FROM phone_challenges ORDER BY id DESC LIMIT 1')).digest, null);
  });

  await t.test('Старый клиент подтверждает номер и возвращается к заказу без ограничения по наличию', async () => {
    const phone = '+79000000095', session = client();
    const u = await one(`INSERT INTO users(phone,name,referral_code,password_hash)
      SELECT $1,'Клиент','OLD95',password_hash FROM users WHERE id=$2 RETURNING id`,[phone,(await member()).id]);
    const p = await one(`INSERT INTO products(brand,name,price,in_stock,stock,store_stock)
      VALUES('Тест','Фасовка без остатка',12.15,false,0,'{}') RETURNING id`);
    await session('/login');
    assert.equal((await session('/login',{phone,password})).to,'/app');
    await session('/app/cart',{product_id:p.id,qty:5});
    assert.equal((await session('/app/checkout')).to, '/app/phones');
    const before = await session('/app/phones');
    assert.match(before.body, /Перед оформлением/);
    await session('/app/phones/send',{});
    assert.equal(outbox.at(-1).phone, phone);
    const proof = await session('/app/phones/verify',{code:outbox.at(-1).code});
    assert.equal(proof.to, '/app/checkout');
    const page = await session(proof.to);
    const checkout_key = page.body.match(/name="checkout_key" value="([^"]+)"/)[1];
    const fields = {checkout_key,method:'courier',payment:'card',city:'Москва',street:'Тестовая 1'};
    const created = await session('/app/order', fields);
    assert.match(created.to,/^\/app\/orders\/\d+\?new=1$/);
    const order = await one('SELECT items,total FROM orders WHERE user_id=$1',[u.id]);
    assert.equal(order.items[0].qty,5);
    assert.equal(order.total,60.75);
    assert.equal((await one('SELECT stock FROM products WHERE id=$1',[p.id])).stock,0);
    await session('/app/cart',{product_id:p.id,qty:12});
    fields.checkout_key = (await session('/app/checkout')).body.match(/name="checkout_key" value="([^"]+)"/)[1];
    await db.query('DELETE FROM verified_phones WHERE uid=$1',[u.id]);
    assert.equal((await session('/app/order',fields)).to, '/app/phones');
    assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1',[u.id])).n,1);
    assert.equal((await one('SELECT qty FROM cart_items WHERE user_id=$1',[u.id])).qty,12);
  });

  await t.test('Связанные номера, неподтверждённые аккаунты, гости и сотрудники исключены', async () => {
    const user = await member();
    const extra = '+79000000043';
    await db.query('INSERT INTO verified_phones(phone,uid) VALUES($1,$2)', [extra, user.id]);
    const clientB = client();
    await clientB(reg);
    const count = outbox.length;
    await clientB(reg, { ...request, phone: extra });
    await age();
    await clientB(reset, { ...request, phone: extra });
    for (const [i, role] of ['breeder', 'manager', 'admin', 'guest'].entries()) {
      const n = '+7900000005' + i;
      const { id } = await one(`INSERT INTO users(phone,password_hash,name,role,desk_guest,is_admin,referral_code)
        VALUES($1,'disabled','Тест',$2,$3,$4,$5) RETURNING id`, [n, role === 'guest' ? 'breeder' : role, role === 'guest', role === 'admin', 'TEST' + i]);
      if (i) await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,true)', [n, id]);
      const visitor = client();
      await visitor(reset);
      assert.equal((await visitor(reset, { ...request, phone: n })).to, reset);
    }
    assert.equal(outbox.length, count);
  });

  await t.test('Неудачная доставка, истечение срока или смена прав делают код недействительным', async () => {
    const c = client();
    await c(reset);
    await age();
    online = false;
    await c(reset, request);
    assert.equal((await one('SELECT digest FROM phone_challenges ORDER BY id DESC LIMIT 1')).digest, null);
    online = true;
    await age();
    await c(reset, request);
    await db.query("UPDATE phone_challenges SET created=now()-interval '6 minutes'");
    assert.match((await c(reset, recover(outbox.at(-1).code))).body, /Проверьте код/);
    await c(reset, resend);
    await db.query("UPDATE users SET role='manager' WHERE phone=$1", [phone]);
    await db.query("UPDATE users SET role='breeder' WHERE phone=$1", [phone]);
    assert.match((await c(reset, recover(outbox.at(-1).code))).body, /Проверьте код/);
  });

  await t.test('Смена пароля отзывает старый сеанс, восстановление не выполняет вход', async () => {
    const old = client();
    await old('/login');
    assert.equal((await old('/login', { phone, password })).to, '/app');
    assert.equal((await old('/app')).status, 200);
    const c = client();
    for (let i = 0; i < 10; i++) await loginAttempt(phone, '192.0.2.1');
    await c('/login');
    assert.equal((await c('/login', { phone, password })).to, '/login');
    assert.match((await c('/login')).body, /Слишком много попыток/);
    await c(reset);
    await age();
    await c(reset, request);
    assert.equal((await c(reset, recover(outbox.at(-1).code))).to, '/login');
    assert.equal((await c('/app')).to, '/login');
    assert.equal((await old('/app')).to, '/login');
    await c('/login');
    assert.equal((await c('/login', { phone, password })).to, '/login');
    assert.equal((await c('/login', { phone, password: changed })).to, '/app');
  });

  await t.test('Лимит входа устойчив к одновременным запросам по номеру и по адресу', async () => {
    const reserve = (n, fn) => Promise.all(Array.from({ length: n }, (_, i) => fn(i)));
    const account = await reserve(12, i => loginAttempt('+79000000055', '192.0.2.' + i));
    assert.equal(account.filter(Boolean).length, 10);
    const network = await reserve(42, i => loginAttempt('+79000000' + (100 + i), '192.0.2.90'));
    assert.equal(network.filter(Boolean).length, 40);
    await db.query("UPDATE login_attempts SET created=now()-interval '16 minutes'");
    assert.ok(await loginAttempt('+79000000055', '192.0.2.90'));
  });
});
