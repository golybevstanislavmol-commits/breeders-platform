const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { MemoryStore } = require('express-session');
const { startLocal } = require('../scripts/local-test');
const { pool } = require('../src/db');
const { createApp } = require('../src/app');
const { onUpdate } = require('../src/telegram');
const { notifyManagers } = require('../src/notify');
const { drain } = require('../src/adminOrderWorker');
const { linkLogin } = require('../src/tgapp');

test('Telegram в рабочем месте менеджера', async t => {
  const { db, close, password } = await startLocal();
  t.after(close);
  // В стенде один pg.Client на параллельные чтения приложения и проверки теста.
  let pending = Promise.resolve();
  const query = (...args) => {
    const next = pending.then(() => db.query(...args));
    pending = next.catch(() => {});
    return next;
  };
  t.mock.method(pool, 'query', query);
  t.mock.method(pool, 'connect', async () => ({ query, release() {} }));

  const keys = ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'PUBLIC_URL'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  process.env.TELEGRAM_BOT_TOKEN = 'local-test';
  delete process.env.PUBLIC_URL;
  delete process.env.TELEGRAM_CHAT_ID;
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  });
  const server = createApp({ store: new MemoryStore() }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const nativeFetch = global.fetch, messages = [];
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      if (url.endsWith('/sendMessage')) messages.push(JSON.parse(options.body));
      return Response.json({ ok: true, result: { username: 'manager_test_bot' } });
    }
    assert.equal(new URL(url).origin, base);
    return nativeFetch(url, options);
  });

  function browser() {
    let cookie = '';
    return async function request(path, data, origin = base) {
      const r = await fetch(base + path, {
        headers: { cookie, origin, referer: base + '/manager/orders' },
        method: data ? 'POST' : 'GET', redirect: 'manual', body: data && new URLSearchParams(data),
      });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status: r.status, to: r.headers.get('location'), html: await r.text() };
    };
  }
  for (const role of ['manager', 'lead_manager']) await t.test(role, async () => {
    const request = browser();
    const login = 'test.' + role, chat = role === 'manager' ? 12345 : 12346;
    const { rows: [user] } = await query(`INSERT INTO users(name,staff_login,role,password_hash,referral_code)
      SELECT 'Сотрудник',$1,$2,password_hash,$1 FROM users WHERE is_admin LIMIT 1 RETURNING id,access_epoch`, [login, role]);
    const read = async () => (await query('SELECT * FROM users WHERE id=$1', [user.id])).rows[0];
    const message = text => onUpdate({ message: { chat: { id: chat, type: 'private' }, text } });
    const link = '/app/telegram/link', unlink = '/app/telegram/unlink';
    async function startCode() {
      const redirect = new URL((await request(link)).to);
      assert.equal(redirect.origin + redirect.pathname, 'https://t.me/manager_test_bot');
      const code = redirect.searchParams.get('start');
      assert.ok(code);
      return '/start ' + code;
    }
    async function checkPages(connected) {
      for (const path of ['/manager/orders', '/app/profile']) {
        const page = await request(path);
        assert.equal(page.status, 200);
        assert.equal(page.html.includes('href="' + link + '"'), !connected);
        assert.equal(page.html.includes('action="' + unlink + '"'), connected);
        assert.doesNotMatch(page.html, /\/app\/telegram\/settings/);
      }
    }
    assert.equal((await request('/login', { phone: login, password })).to, '/manager/orders');
    await checkPages(false);
    assert.equal((await request(link, null, 'https://other.invalid')).status, 403);
    assert.equal((await read()).tg_link_code, null);
    await message(await startCode());
    const linked = await read();
    assert.equal(linked.tg_chat_id, String(chat));
    assert.equal(linked.tg_user_id, null);
    assert.equal(await linkLogin(user.id, chat, user.access_epoch), false);
    assert.ok(messages.some(m => String(m.chat_id) === String(chat) && /заказ/i.test(m.text)));
    await checkPages(true);
    assert.equal((await request('/app/telegram/settings', { freq: 'weekly' })).status, 403);
    assert.equal((await request(unlink, {}, 'https://other.invalid')).status, 403);
    assert.equal((await read()).tg_chat_id, String(chat));

    if (role === 'manager') assert.equal((await request(unlink, {})).to, '/manager/orders');
    else await message('/stop');
    assert.equal((await read()).tg_chat_id, null);
    await checkPages(false);
    const pending = await startCode();
    await query("UPDATE users SET role='staff_disabled' WHERE id=$1", [user.id]);
    await message(pending);
    assert.equal((await read()).tg_chat_id, null);
    assert.equal((await request(link)).to, '/login');
  });

  await t.test('Оформление на сайте один раз уведомляет отдел и служебный чат, не раскрывая контакты в личных сообщениях', async () => {
    const buyer = browser();
    const phone = '70000000012';
    assert.equal((await buyer('/register', { name: 'Покупатель', phone, password, consent: '1' })).to, '/app');
    await query(`INSERT INTO users(name,staff_login,role,password_hash,referral_code,tg_chat_id)
      SELECT 'Подписчик',login,v.role,password_hash,login,chat FROM users
      CROSS JOIN (VALUES ('first.m','manager',101),('head.m','lead_manager',102),
        ('silent.m','manager',NULL),('disabled.m','staff_disabled',103)) v(login,role,chat)
      WHERE is_admin`);
    await query('UPDATE users SET tg_chat_id=CASE WHEN is_admin THEN 104 ELSE 105 END WHERE is_admin OR phone=$1', ['+' + phone]);
    const {rows:[product]} = await query('UPDATE products SET price=235.50 WHERE id=(SELECT min(id) FROM products WHERE active) RETURNING id,sku,price');
    await buyer('/app/cart', {product_id: product.id, qty: 2});
    const key = (await buyer('/app/checkout')).html.match(/name="checkout_key" value="([^"]+)"/)[1];
    const form = {checkout_key:key, method:'courier', payment:'qr_cash', city:'Москва', street:'Тестовая 1', comment:'Секрет'};
    process.env.PUBLIC_URL = 'https://shop.example';
    process.env.TELEGRAM_CHAT_ID = '-202';
    messages.length = 0;
    const submitted = await buyer('/app/order', form);
    assert.equal(submitted.to, '/app/orders/1?new=1');
    await buyer('/app/order', form);
    await pending;
    const recipients = () => messages.map(m => String(m.chat_id)).sort();
    assert.deepEqual(recipients(), ['-202','101','102']);
    for (const m of messages.filter(m => m.chat_id !== '-202')) {
      assert.equal(m.text, 'Новый заказ № 1 · 471 ₽');
      assert.equal(m.reply_markup.inline_keyboard[0][0].url, 'https://shop.example/manager/orders/1');
      assert.doesNotMatch(JSON.stringify(m), /Покупатель|70000000012|Тестовая|Секрет/);
    }
    messages.length = 0;
    await drain(pool);
    await drain(pool);
    assert.deepEqual(recipients(), ['104']);
    assert.equal(messages[0].text,'Новый заказ № 1\nС сайта · 471 ₽');
    assert.equal(messages[0].reply_markup.inline_keyboard[0][0].url, 'https://shop.example/admin/desk/1');
    const staff = browser(), customer = browser();
    const path = '/manager/orders/1';
    assert.equal((await staff(path)).to, '/login');
    assert.equal((await staff('/login', {phone: 'first.m', password})).to, path);
    assert.equal((await staff(path)).status, 200);
    assert.equal((await customer(path)).to, '/login');
    assert.equal((await customer('/login', {phone, password})).to, '/app');
    assert.equal((await customer(path)).status, 403);
    messages.length = 0;
    delete process.env.TELEGRAM_CHAT_ID;
    await notifyManagers('Новый отзыв');
    assert.deepEqual(recipients(), ['104']);
    messages.length = 0;
    const { rows: [order] } = await query('SELECT * FROM orders WHERE id=1');
    await query(`INSERT INTO analytics_actions(subject,manager,result,note)
      SELECT $1,id,'assigned','' FROM users WHERE staff_login='first.m'`, ['u' + order.user_id]);
    await notifyManagers('Заказ', order);
    assert.deepEqual(recipients(), ['101','102']);
    // Уведомления администратору идут из зафиксированной транзакции,
    // повторное оповещение отдела не порождает дубликат.
    messages.length=0;
    process.env.TELEGRAM_CHAT_ID='104';
    await notifyManagers('Секрет',order);
    await drain(pool);
    assert.deepEqual(recipients(), ['101','102']);
    delete process.env.TELEGRAM_CHAT_ID;
    const page=await staff('/manager/orders/new');
    const value=name=>page.html.match(new RegExp('name="'+name+'" value="([^"]+)"'))[1];
    const data={token:value('token'),revision:value('revision'),key:require('node:crypto').randomUUID(),
      subject:'u'+order.user_id,lines:JSON.stringify([{...product,qty:1}]),method:'courier',
      city:'Москва',street:'Тестовая 1',payment:'qr_cash',expected_delivery:'0'};
    messages.length=0;
    const submit=()=>staff('/manager/orders/new',data);
    const created=await submit();
    assert.equal(created.status,200,created.html.slice(0,200));
    assert.equal(JSON.parse(created.html).url,'/manager/orders/2');
    await submit();
    await drain(pool);
    assert.deepEqual(recipients(), ['104']);
    assert.equal(messages[0].text,'Новый заказ № 2\nМенеджер · 235,5 ₽');
    messages.length = 0;
    await query("UPDATE users SET role='staff_disabled' WHERE staff_login='head.m'");
    await notifyManagers('Заказ', {...order, points_used: 50, details: {delivery_price: 120}});
    assert.deepEqual(recipients(), ['101']);
    assert.match(messages.find(m => m.chat_id === '101').text, /541 ₽/);
    messages.length = 0;
    process.env.TELEGRAM_CHAT_ID = '101';
    await notifyManagers('Секрет', order);
    assert.deepEqual(recipients(), ['101']);
    assert.equal(messages[0].text, 'Новый заказ № 1 · 471 ₽');
    assert.equal(messages[0].reply_markup.inline_keyboard[0][0].url, 'https://shop.example/manager/orders/1');
    delete process.env.TELEGRAM_CHAT_ID;
    messages.length = 0;
    await query("UPDATE users SET role='manager' WHERE phone=$1", ['+' + phone]);
    await notifyManagers('Заказ', order);
    assert.deepEqual(recipients(), []);
  });
});
