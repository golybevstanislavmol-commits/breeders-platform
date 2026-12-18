const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, createHmac, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { MemoryStore } = require('express-session');
const { startLocal } = require('../scripts/local-test');
const { ensureAdmin } = require('../src/bootstrap');
const { pool } = require('../src/db');
const { createApp } = require('../src/app');
const tg = require('../src/tgapp');
const { onUpdate } = require('../src/telegram');

function dataFor(tgId, token, age = 0) {
  const values = new URLSearchParams({
    auth_date: String(Math.floor(Date.now() / 1000) - age), user: JSON.stringify({ id: tgId }),
  });
  const key = createHmac('sha256', 'WebAppData').update(token).digest();
  const data = [...values].map(([key, value]) => key + '=' + value).sort().join('\n');
  values.set('hash', createHmac('sha256', key).update(data).digest('hex'));
  return values.toString();
}

function browser(base) {
  let cookie = '';
  return async (url, data) => {
    const headers = { origin: base, cookie };
    const json = url === '/tg/auth';
    if (json) headers['content-type'] = 'application/json';
    const response = await fetch(base + url, {
      method: data ? 'POST' : 'GET', redirect: 'manual', headers,
      body: !data ? undefined : json ? JSON.stringify(data) : new URLSearchParams(data),
    });
    if (response.headers.get('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    const text = await response.text();
    return { status: response.status, location: response.headers.get('location'),
      cookie, go: json && response.ok ? JSON.parse(text).go : null };
  };
}

test('Сеансы, права сотрудников и доступ Telegram', async t => {
  const { db, close, adminPhone, password, base } = await startLocal();
  t.after(close);
  t.mock.method(pool, 'query', (...args) => db.query(...args));
  t.mock.method(pool, 'connect', async () => ({ query: (...args) => db.query(...args), release() {} }));
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const phone = '+79000000028';
  const uid = (await one(`INSERT INTO users (phone,name,password_hash,referral_code)
    SELECT $1,'Тест',password_hash,'ACCESS' FROM users WHERE is_admin LIMIT 1 RETURNING id`, [phone])).id;
  const read = () => one('SELECT * FROM users WHERE id=$1', [uid]);
  const admin = () => one('SELECT * FROM users WHERE is_admin LIMIT 1');

  await t.test('Начальная настройка не повышает права чужого аккаунта и не сбрасывает пароль администратора', async () => {
    const oldAdmin = await admin(), oldMember = await read();
    await assert.rejects(ensureAdmin({ ADMIN_PHONE: phone, ADMIN_PASSWORD: password }), /занят/);
    assert.deepEqual(await read(), oldMember);
    await ensureAdmin({ ADMIN_PHONE: adminPhone, ADMIN_PASSWORD: password + 'changed' });
    assert.deepEqual(await admin(), oldAdmin);
    const extra = '+79000000029';
    await db.query('INSERT INTO verified_phones(uid,phone) VALUES ($1,$2)', [uid, extra]);
    await assert.rejects(ensureAdmin({ ADMIN_PHONE: extra, ADMIN_PASSWORD: password }), /занят/);
    assert.equal(await one('SELECT id FROM users WHERE phone=$1', [extra]), undefined);
    const guest = '+79000000030';
    await db.query(`INSERT INTO users (phone,name,password_hash,referral_code,desk_guest)
      VALUES ($1,'Гость','!','GUEST',true)`, [guest.slice(1)]);
    await assert.rejects(ensureAdmin({ ADMIN_PHONE: guest, ADMIN_PASSWORD: password }), /занят/);
    await assert.rejects(ensureAdmin({ ADMIN_PHONE: guest }), /ADMIN_PASSWORD/);
    await assert.rejects(ensureAdmin({ ADMIN_PHONE: '+79000000031', ADMIN_PASSWORD: 'short' }), /ADMIN_PASSWORD/);
  });

  const member = browser(base), stale = browser(base);
  const updated = password + 'b';
  await t.test('После смены пароля остаётся только новый сеанс текущего устройства', async () => {
    const initial = await member('/login', { phone, password });
    assert.equal(initial.location, '/app');
    assert.equal((await stale('/login', { phone, password })).location, '/app');
    await db.query(`UPDATE users SET tg_user_id=31415,tg_chat_id=31415,tg_auto=true,
      tg_link_code='invalid',tg_link_until=now()+interval '10 minutes' WHERE id=$1`, [uid]);
    const change = current => member('/app/password', { current, password: updated, password2: updated });
    await change('wrong');
    assert.equal((await stale('/app/profile')).status, 200);
    const next = await change(password);
    assert.notEqual(next.cookie, initial.cookie);
    assert.equal(next.location, '/app/profile');
    assert.equal((await member('/app/profile')).status, 200);
    assert.equal((await stale('/app/profile')).location, '/login');
    const saved = await read();
    assert.equal(saved.access_epoch, 1);
    assert.equal(saved.tg_auto, false);
    for (const field of ['tg_chat_id', 'tg_user_id', 'tg_link_code', 'tg_link_until']) assert.equal(saved[field], null);
  });

  // Тестовый сервер без фоновых задач. Сессии живут в памяти, все запросы
  // идут в изолированную базу startLocal, транспорт Telegram подменён.
  const fakeToken = randomBytes(32).toString('hex');
  const previous = process.env.TELEGRAM_BOT_TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = fakeToken;
  t.after(() => {
    if (previous == null) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = previous;
  });
  const server = createApp({ store: new MemoryStore() }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const address = 'http://127.0.0.1:' + server.address().port;
  const telegram = browser(address), id = 31415, initData = dataFor(id, fakeToken);
  const nativeFetch = global.fetch;
  t.mock.method(global, 'fetch', (url, options) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      return Promise.resolve(Response.json({ ok: true, result: { username: 'test_bot' } }));
    }
    assert.ok([base, address].includes(new URL(url).origin));
    return nativeFetch(url, options);
  });

  await t.test('Ссылка бота одноразовая, истекает, подключение уведомлений не даёт права входа', async () => {
    const code = randomBytes(12).toString('base64url');
    const digest = createHash('sha256').update(code).digest('hex');
    await db.query('UPDATE users SET tg_link_code=$1,tg_link_until=now() WHERE id=$2', [digest, uid]);
    const start = chat => onUpdate({ message: { chat: { id: chat, type: 'private' }, text: '/start ' + code } });
    await start(id);
    assert.equal((await read()).tg_chat_id, null);
    await db.query("UPDATE users SET tg_link_until=now()+interval '1 minute',tg_auto=true WHERE id=$1", [uid]);
    await start(id);
    await start(id + 1);
    assert.equal((await read()).tg_chat_id, String(id));
    assert.equal((await telegram('/tg/auth', { initData: dataFor(id, fakeToken, 90000) })).status, 401);
    assert.equal((await telegram('/tg/auth', { initData: dataFor(id, 'wrong') })).status, 401);
    assert.equal((await telegram('/tg/auth', { initData })).go, '/login');
    assert.equal((await telegram('/app')).location, '/login');
    // Старая версия запоминала и вход по одному только чату уведомлений.
    await db.query('UPDATE users SET tg_user_id=$1 WHERE id=$2', [id, uid]);
    assert.equal((await telegram('/tg/auth', { initData })).go, '/login');
  });

  await t.test('Явный вход в Mini App привязывает заводчика, смена роли отзывает оба вида сеансов', async () => {
    assert.equal((await telegram('/login', { phone, password: updated })).location, '/app');
    assert.equal((await read()).tg_user_id, String(id));
    assert.equal((await telegram('/tg/auth', { initData })).go, '/app');
    assert.equal((await telegram('/app/profile')).status, 200);
    await db.query("UPDATE users SET role='manager' WHERE id=$1", [uid]);
    assert.equal((await member('/app/profile')).location, '/login');
    assert.equal((await telegram('/app/profile')).location, '/login');
    const staff = await read();
    assert.equal(staff.access_epoch, 2);
    assert.equal(staff.tg_chat_id, null);
    assert.equal(staff.tg_user_id, null);
    assert.equal(staff.tg_login_epoch, null);
    assert.equal(await tg.linkLogin(uid, id, staff.access_epoch), false);
    assert.equal((await telegram('/tg/auth', { initData })).go, '/login');
    assert.equal((await member('/login', { phone, password: updated })).location, '/manager/orders');
    assert.equal((await member('/manager')).status, 200);
    await db.query("UPDATE users SET role='breeder' WHERE id=$1", [uid]);
    assert.equal((await member('/manager')).status, 403);
    assert.equal((await member('/app/profile')).location, '/login');
    assert.equal(await tg.linkLogin(uid, id, 1), false);
  });

  await t.test('Оставшаяся старая привязка Telegram не даёт входа администратору', async () => {
    await db.query('UPDATE users SET tg_user_id=$1,tg_auto=true,tg_login_epoch=access_epoch WHERE is_admin', [id]);
    assert.equal((await telegram('/tg/auth', { initData, to: 'admin' })).go, '/login');
    assert.equal((await telegram('/admin')).status, 403);
  });
});
