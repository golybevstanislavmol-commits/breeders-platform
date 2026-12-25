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
  await db.query("INSERT INTO settings (key,value) VALUES ('sms_templates',$1)",
    [JSON.stringify({ register: 'Для регистрации {code}', recover: 'Для смены пароля {code}' })]);
  let online = true;
  app.use(express.urlencoded({ extended: false }));
  app.use(session({ secret: process.env.SESSION_SECRET, resave: false, saveUninitialized: false }));
  app.use(loadUser);
  require('../src/routes/auth')(app, {
    deliver: async (phone, code, purpose) => require('../src/phones').send(phone, code, purpose,
      async (url, { body }) => {
        outbox.push({ phone, code, message: body.get('mes') });
        return { ok: online, json: async () => ({ cnt: 1, id: 1 }) };
      }),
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
  const verify = code => ({ action: 'verify', code });
  const form = { action: 'complete', password, consent: 'on', name: 'Тест' };
  const formId = body => body.match(/name="registrationId" value="(\d+)"/)?.[1];
  const finish = registrationId => ({ ...form, registrationId });
  const signup = client();
  const member = (number = phone) => one('SELECT * FROM users WHERE phone=$1', [number]);
  const latest = number => one(`SELECT id, attempts, digest, registration_verified_at FROM phone_challenges
    WHERE purpose='register' AND phone=$1 ORDER BY id DESC LIMIT 1`, [number]);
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
    assert.equal(outbox.at(-1).message, 'Для регистрации ' + pin);
    const page = await signup(reg);
    assert.ok(!page.body.replace(/name="token" value="[^"]+"/g, '').includes(pin) && page.body.includes('0042'));
    assert.match(page.body, /name="code"/);
    assert.doesNotMatch(page.body, /name="(password|name|registrationId)"/);
    assert.equal(await member(), undefined);
    await signup(reg, resend);
    assert.equal(outbox.length, 1);
    const foreign = client();
    await foreign(reg);
    await foreign(reg, verify(pin));
    assert.equal(formId((await foreign(reg)).body), undefined);
    await signup(reg, { ...verify(pin), phone: '+79000000043' });
    await signup(reset, recover(pin));
    assert.equal((await latest(phone)).registration_verified_at, null);
    assert.equal(await member(), undefined);
    for (let i = 0; i < 5; i++) await signup(reg, verify('000000'));
    await signup(reg, verify(pin));
    assert.equal(await member(), undefined);
    const challenge = await latest(phone);
    assert.equal(challenge.attempts, 5);
    assert.equal(challenge.registration_verified_at, null);
    assert.equal(formId((await signup(reg)).body), undefined);
  });

  await t.test('Проверка кода открывает анкету, без аккаунта и начислений. Ошибка в анкете сохраняет подтверждение', async () => {
    await age();
    assert.equal((await signup(reg, resend)).to, reg);
    const sent = outbox.length;
    const code = outbox.at(-1).code;
    assert.equal((await signup(reg, verify(code))).to, reg);
    const proof = await latest(phone);
    assert.ok(proof.registration_verified_at);
    assert.equal(proof.digest, null);
    const page = await signup(reg);
    assert.match(page.body, /name="name"/);
    assert.match(page.body, /name="password"/);
    assert.match(page.body, /name="action" value="complete"/);
    assert.doesNotMatch(page.body, /name="code"/);
    assert.equal(formId(page.body), String(proof.id));
    assert.equal(await member(), undefined);
    assert.equal(await one('SELECT FROM verified_phones WHERE phone=$1', [phone]), undefined);
    assert.equal(await one("SELECT FROM points WHERE reason='referral_welcome'"), undefined);
    const foreign = client();
    await foreign(reg);
    await foreign(reg, finish(proof.id));
    assert.equal(await member(), undefined);
    const invalid = await signup(reg, { ...finish(proof.id), password: 'short' });
    assert.equal(formId(invalid.body), String(proof.id));
    assert.doesNotMatch(invalid.body, /name="code"/);
    assert.equal(await member(), undefined);
    assert.equal(outbox.length, sent);
  });

  await t.test('Анкету можно сохранить спустя 10 минут. Повторная отправка создаёт один кабинет и одно начисление', async t => {
    const proof = await latest(phone);
    const later = Date.now() + 10 * 60_000;
    t.mock.method(Date, 'now', () => later);
    await db.query(`UPDATE phone_challenges SET created=now()-interval '10 minutes',
      registration_verified_at=now()-interval '10 minutes' WHERE id=$1`, [proof.id]);
    const before = await signup(reg);
    const id = formId(before.body);
    assert.equal(id, String(proof.id));
    const attempts = await Promise.all([signup(reg, finish(id)), signup(reg, finish(id))]);
    assert.equal(attempts.filter(x => x.to === '/app').length, 1);
    assert.notEqual(attempts.find(x => x.to === '/app').cookie, before.cookie);
    const user = await member();
    assert.equal((await latest(phone)).registration_verified_at, null);
    assert.deepEqual(await one('SELECT phone,main FROM verified_phones WHERE uid=$1', [user.id]), { phone, main: true });
    assert.equal((await one("SELECT count(*)::int AS n FROM points WHERE user_id=$1 AND reason='referral_welcome'", [user.id])).n, 1);
    assert.equal((await one("SELECT sum(amount)::int AS points FROM points WHERE user_id=$1 AND reason='referral_welcome'", [user.id])).points,
      require('../src/points').RULES.referralWelcome);
  });

  await t.test('Идентификатора без проверки недостаточно, просроченный код не открывает анкету', async () => {
    const c = client(), number = '+79000000044';
    await c(reg);
    assert.equal((await c(reg, { ...request, phone: number })).to, reg);
    const id = (await latest(number)).id;
    await c(reg, finish(id));
    assert.equal(await member(number), undefined);
    await db.query("UPDATE phone_challenges SET created=now()-interval '6 minutes' WHERE id=$1", [id]);
    await c(reg, verify(outbox.at(-1).code));
    assert.equal((await latest(number)).registration_verified_at, null);
    assert.equal(formId((await c(reg)).body), undefined);
  });

  await t.test('Анкету нельзя привязать к другому номеру или чужому подтверждению', async () => {
    const c = client(), number = '+79000000046', other = '+79000000047';
    await c(reg);
    assert.equal((await c(reg, { ...request, phone: number })).to, reg);
    assert.equal((await c(reg, verify(outbox.at(-1).code))).to, reg);
    const id = formId((await c(reg)).body);
    assert.ok(id);
    await c(reg, { ...finish(id), phone: other });
    await c(reg, finish((await latest(phone)).id));
    assert.equal(await member(number), undefined);
    assert.equal(await member(other), undefined);
    assert.equal((await c('/app')).to, '/login');
    assert.equal((await c(reg, { action: 'change', challengeId: id })).to, reg);
    assert.equal((await latest(number)).registration_verified_at, null);
    const start = await c(reg);
    assert.match(start.body, /name="phone"/);
    assert.doesNotMatch(start.body, /name="(password|code|registrationId)"/);
    await c(reg, { ...request, phone: other });
    await c(reg, verify(outbox.at(-1).code));
    await c(reg, finish(id));
    assert.equal(await member(number), undefined);
    assert.equal(await member(other), undefined);
    assert.equal(formId((await c(reg)).body), String((await latest(other)).id));
  });

  await t.test('Через час подтверждение истекает, старый код и готовая анкета не дают доступ', async () => {
    const c = client(), number = '+79000000045';
    await c(reg);
    assert.equal((await c(reg, { ...request, phone: number })).to, reg);
    const pin = outbox.at(-1).code;
    assert.equal((await c(reg, verify(pin))).to, reg);
    const id = formId((await c(reg)).body);
    assert.ok(id);
    await db.query(`UPDATE phone_challenges SET created=now()-interval '62 minutes',
      registration_verified_at=now()-interval '61 minutes' WHERE id=$1`, [id]);
    await c(reg, finish(id));
    await c(reg, verify(pin));
    await c(reg, finish(id));
    assert.equal(await member(number), undefined);
    assert.equal(await one('SELECT FROM verified_phones WHERE phone=$1', [number]), undefined);
    assert.equal((await c('/app')).to, '/login');
  });

  await t.test('Клиент без подтверждённого телефона оформляет заказ без СМС. Архив открывается только после проверки кода', async () => {
    const phone = '+79000000095', session = client();
    const u = await one(`INSERT INTO users(phone,name,referral_code,password_hash)
      SELECT $1,'Клиент','OLD95',password_hash FROM users WHERE id=$2 RETURNING id`,[phone,(await member()).id]);
    const p = await one(`INSERT INTO products(brand,name,price,in_stock,stock,store_stock)
      VALUES('Тест','Фасовка без остатка',12.15,false,0,'{}') RETURNING id`);
    await db.query("INSERT INTO archive_contacts(phone,disposition,address) VALUES($1,'customer','Архивная улица')",[phone]);
    await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES(gen_random_uuid(),'ARCHIVE-95',now(),true,'Закрыт',100,'RUB',$1,$2)`,
      [[phone],{lines:[{name:'Архивный товар',qty:1}]}]);
    await session('/login');
    assert.equal((await session('/login',{phone,password})).to,'/app');
    const messages = outbox.length;
    await session('/app/cart',{product_id:p.id,qty:5});
    const page = await session('/app/checkout');
    assert.equal(page.status, 200);
    assert.doesNotMatch(page.body, /Перед оформлением подтвердите|ARCHIVE-95|Архивная улица/);
    const checkout_key = page.body.match(/name="checkout_key" value="([^"]+)"/)[1];
    const fields = {checkout_key,method:'courier',payment:'qr_cash',city:'Москва',street:'Тестовая 1'};
    const created = await session('/app/order', fields);
    assert.match(created.to,/^\/app\/orders\/\d+\?new=1$/);
    assert.equal((await session('/app/order', fields)).to, created.to);
    const order = await one('SELECT items,total FROM orders WHERE user_id=$1',[u.id]);
    assert.equal(order.items[0].qty,5);
    assert.equal(order.total,60.75);
    assert.equal((await one('SELECT stock FROM products WHERE id=$1',[p.id])).stock,0);
    assert.equal(await one('SELECT FROM verified_phones WHERE uid=$1',[u.id]), undefined);
    assert.equal(await one('SELECT FROM phone_challenges WHERE uid=$1',[u.id]), undefined);
    assert.equal(await one('SELECT FROM cart_items WHERE user_id=$1',[u.id]), undefined);
    assert.doesNotMatch((await session('/app/orders')).body, /ARCHIVE-95|Архивный товар/);
    const before = await session('/app/phones');
    assert.match(before.body, /Получить код по СМС/);
    assert.doesNotMatch(before.body, /ARCHIVE-95|Архивный товар|Перед оформлением/);
    assert.equal(outbox.length, messages);
    await session('/app/phones/send',{});
    assert.equal(outbox.at(-1).phone, phone);
    const proof = await session('/app/phones/verify',{code:outbox.at(-1).code});
    assert.equal(proof.to, '/app/phones');
    assert.match((await session(proof.to)).body, /ARCHIVE-95/);
    await session('/app/cart',{product_id:p.id,qty:12});
    fields.checkout_key = (await session('/app/checkout')).body.match(/name="checkout_key" value="([^"]+)"/)[1];
    await db.query('DELETE FROM verified_phones WHERE uid=$1',[u.id]);
    assert.match((await session('/app/order',fields)).to, /^\/app\/orders\/\d+\?new=1$/);
    assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1',[u.id])).n,2);
    assert.equal(outbox.length, messages + 1);
    assert.doesNotMatch((await session('/app/phones')).body, /ARCHIVE-95/);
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
    assert.equal(outbox.at(-1).message, 'Для смены пароля ' + outbox.at(-1).code);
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
