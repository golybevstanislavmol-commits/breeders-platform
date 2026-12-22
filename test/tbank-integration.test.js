const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { Invalid } = require('../src/payments/model');
const { service } = require('../src/payments/tbankService');
const { token } = require('../src/payments/tbank');

const root = '/admin/payments';
const path = root + '/tbank';
const env = {
  PUBLIC_URL: 'https://ligalap.example',
  TBANK_TEST_TERMINAL_KEY: '123456DEMO',
  TBANK_TEST_PASSWORD: 'secret',
};
const formURL = 'https://pay.tbank.ru/new/abcdEfGH';
const fields = (amount = '23.00') => ({ nonce: randomUUID(), amount });
const sign = body => ({ ...body, Token: token(body, env.TBANK_TEST_PASSWORD) });

function fakeBank() {
  const payments = new Map();
  const calls = [];
  return {
    payments, calls,
    async call(op, data) {
      calls.push({ op, data: structuredClone(data) });
      if (op === 'Init') {
        if (this.decline) return { Success: false, ErrorCode: '18' };
        const payment = {
          Success: true, ErrorCode: '0', Status: 'NEW', TerminalKey: env.TBANK_TEST_TERMINAL_KEY,
          PaymentId: String(12345 + payments.size), OrderId: data.OrderId, Amount: data.Amount,
        };
        payments.set(payment.PaymentId, payment);
        if (this.earlyNotice) await this.earlyNotice(payment);
        if (this.timeout) throw new Error('Ответ банка потерян');
        return { ...payment, PaymentURL: formURL };
      }
      if (op === 'CheckOrder') return {
        Success: true, ErrorCode: '0', TerminalKey: env.TBANK_TEST_TERMINAL_KEY, OrderId: data.OrderId,
        Payments: [...payments.values()].filter(p => p.OrderId === data.OrderId),
      };
      if (op === 'GetState') return { ...payments.get(String(data.PaymentId)) };
      throw new Error('Неожиданный метод ' + op);
    },
  };
}

test('Т-Банк DEMO · доступ, создание и сверка платежа без изменения заказов магазина', async t => {
  const { db, close, base, adminPhone, password } = await startLocal();
  t.after(close);
  const { rows: [admin] } = await db.query('SELECT id FROM users WHERE is_admin LIMIT 1');
  const { rows: [manager] } = await db.query(`INSERT INTO users (phone,name,password_hash,referral_code,role)
    SELECT '+79000000012','Менеджер',password_hash,'TB012','manager'
    FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`);
  const counters = async () => (await db.query(`SELECT
    (SELECT count(*) FROM orders) AS orders, (SELECT count(*) FROM users) AS users,
    (SELECT count(*) FROM points) AS points, (SELECT count(*) FROM ut_orders) AS ut,
    (SELECT count(*) FROM order_payment_links) AS links, (SELECT count(*) FROM order_payment_sms) AS sms,
    (SELECT count(*) FROM order_payment_checks) AS checks, (SELECT count(*) FROM sber_test_bills) AS sber`)).rows[0];
  const before = await counters();
  let cookie = '';
  async function http(url, body, origin = base) {
    const r = await fetch(base + url, { redirect: 'manual', headers: { cookie, origin },
      method: body ? 'POST' : 'GET', body: body && new URLSearchParams(body) });
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
    return { status: r.status, to: r.headers.get('location'), policy: r.headers.get('referrer-policy'), text: await r.text() };
  }

  assert.equal((await http(root)).status, 403);
  assert.equal((await http(path + '/new', fields())).status, 403);
  assert.equal((await http('/login', { phone: adminPhone, password })).to, '/admin');
  const dashboard = await http(root);
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.policy, 'same-origin');
  assert.match(dashboard.text, /TBANK_TEST_TERMINAL_KEY/);
  assert.match(dashboard.text, /TBANK_TEST_PASSWORD/);
  assert.doesNotMatch(dashboard.text, /action="\/admin\/payments\/tbank\/new"/);
  assert.equal((await http(path + '/new', fields())).status, 403);
  const invalid = { token: 'invalid' };
  assert.equal((await http(path + '/new', { ...fields(), ...invalid })).status, 403);
  assert.equal((await http('/hooks/tbank/test', {})).status, 404);
  // У отключённого терминала формы нет. Проверяем прохождение защит с токеном этой сессии.
  const { rows: [session] } = await db.query(`SELECT sess->>'paymentToken' AS token FROM "session"
    WHERE sess->>'paymentToken' IS NOT NULL LIMIT 1`);
  const posted = { ...fields(), token: session.token };
  for (const origin of ['null', 'https://other.example']) {
    const denied = await http(path + '/new', posted, origin);
    assert.equal(denied.status, 403);
    assert.match(denied.text, /Запрос отклонён/);
  }
  const accepted = await http(path + '/new', posted);
  assert.equal(accepted.status, 303);
  assert.equal(accepted.to, root);
  assert.match((await http(root)).text, /Укажите реквизиты тестового терминала/);

  // У локального web нет реквизитов. Для сервиса используем ту же БД и имитацию банка.
  const bank = fakeBank();
  const s = service({ db, env, bank });
  const disabled = service({ db, env: { PUBLIC_URL: env.PUBLIC_URL }, bank });
  await assert.rejects(disabled.create(admin.id, fields()), Invalid);
  await assert.rejects(s.create(manager.id, fields()), Invalid);
  await assert.rejects(s.create(admin.id, { amount: '23.00' }), Invalid);
  for (const amount of ['0.99', '10000.01', '-1', '1.001', '1e2', 'NaN', '']) {
    await assert.rejects(s.create(admin.id, fields(amount)), Invalid);
  }
  assert.equal(bank.calls.length, 0);
  const input = fields();
  const bill = await s.create(admin.id, input);
  assert.equal(bill.state, 'pending');
  assert.equal(bill.amount, 2300);
  assert.equal(bill.payment_id, '12345');
  assert.equal(bill.url, formURL);
  assert.equal((await s.create(admin.id, input)).id, bill.id);
  await assert.rejects(s.create(admin.id, { ...input, amount: '99' }), Invalid);
  const different = service({ db, env: { ...env, TBANK_TEST_TERMINAL_KEY: '654321DEMO' }, bank });
  assert.ok(!(await different.detail(bill.id)).url);
  await assert.rejects(different.sync(bill.id), Invalid);
  assert.deepEqual((await s.list()).map(b => b.id), [bill.id]);
  assert.equal(bank.calls.length, 1);
  const [{ op, data }] = bank.calls;
  assert.equal(op, 'Init');
  assert.equal(data.OrderId, bill.number);
  assert.equal(data.Amount, 2300);
  assert.equal(data.PayType, 'O');
  assert.equal(data.DATA.OperationInitiatorType, '0');
  for (const key of ['TerminalKey', 'Password', 'Token', 'Receipt', 'CustomerKey', 'Recurrent']) {
    assert.ok(!Object.hasOwn(data, key), key);
  }
  assert.equal(data.NotificationURL, env.PUBLIC_URL + '/hooks/tbank/test');
  const page = path + '/' + bill.id;
  for (const url of [data.SuccessURL, data.FailURL]) {
    assert.equal(new URL(url).origin, env.PUBLIC_URL);
    assert.equal(new URL(url).pathname, page);
  }

  assert.equal((await http(page + '/sync', {})).status, 403);
  const hidden = await http(page);
  assert.equal(hidden.status, 200);
  assert.equal(hidden.policy, 'same-origin');
  assert.ok(!hidden.text.includes(formURL));
  cookie = '';
  assert.equal((await http('/login', { phone: manager.phone, password })).status, 302);
  assert.equal((await http(root)).status, 403);
  assert.equal((await http(page)).status, 403);
  assert.equal((await http(page + '/sync', invalid)).status, 403);
  assert.equal((await http(path + '/new', { ...fields(), ...invalid })).status, 403);

  // Подписанное уведомление только ставит сверку в очередь. Статус берём из GetState.
  const payment = bank.payments.get(bill.payment_id);
  const notice = { ...payment, Status: 'CONFIRMED' };
  assert.equal(await s.notify({ ...sign(notice), Status: 'AUTHORIZED' }), false);
  for (const change of [{ TerminalKey: '654321DEMO' }, { PaymentId: '54321' },
    { OrderId: 'foreign' }, { Amount: 2301 }]) {
    assert.equal(await s.notify(sign({ ...notice, ...change })), false);
  }
  assert.equal(await s.notify(sign(notice)), true);
  assert.equal((await s.detail(bill.id)).state, 'pending');
  assert.equal(bank.calls.length, 1);
  payment.Status = 'AUTHORIZED';
  await s.tick();
  assert.deepEqual(bank.calls[1], { op: 'GetState', data: { PaymentId: bill.payment_id } });
  assert.equal((await s.detail(bill.id)).state, 'authorized');
  payment.Status = 'CONFIRMED';
  await s.sync(bill.id);
  const paid = await s.detail(bill.id);
  assert.equal(paid.state, 'paid');
  assert.ok(!paid.url);
  payment.Status = 'AUTHORIZED';
  assert.equal(await s.notify(sign(payment)), true);
  await s.tick();
  assert.equal((await s.detail(bill.id)).state, 'paid');

  const other = await s.create(admin.id, fields('11,11'));
  assert.equal(other.amount, 1111);
  Object.assign(bank.payments.get(other.payment_id), { Status: 'CONFIRMED', Amount: 1110 });
  await s.sync(other.id);
  assert.equal((await s.detail(other.id)).state, 'review');
  assert.equal((await s.detail(bill.id)).state, 'paid');

  bank.timeout = true;
  const retry = fields('1.00');
  const lost = await s.create(admin.id, retry);
  assert.equal(lost.state, 'review');
  assert.ok(!lost.url);
  assert.equal((await s.create(admin.id, retry)).id, lost.id);
  assert.equal(bank.calls.filter(c => c.op === 'Init').length, 3);
  const recovered = [...bank.payments.values()].find(p => p.OrderId === lost.number);
  recovered.Status = 'CONFIRMED';
  await s.sync(lost.id);
  assert.deepEqual(bank.calls.slice(-2), [
    { op: 'CheckOrder', data: { OrderId: lost.number } },
    { op: 'GetState', data: { PaymentId: recovered.PaymentId } },
  ]);
  assert.equal((await s.detail(lost.id)).state, 'paid');
  // Уведомление может прийти раньше таймаута Init. Привязка должна сохраниться.
  bank.earlyNotice = async payment => {
    payment.Status = 'CONFIRMED';
    assert.equal(await s.notify(sign(payment)), true);
  };
  const early = await s.create(admin.id, fields('99'));
  assert.ok(early.payment_id);
  await s.tick();
  assert.equal((await s.detail(early.id)).state, 'paid');
  assert.equal(bank.calls.filter(c => c.op === 'CheckOrder').length, 1);
  bank.timeout = false;
  bank.decline = true;
  const refused = await s.create(admin.id, fields('10000'));
  assert.equal(refused.state, 'failed');
  assert.equal(refused.error_code, '18');
  assert.equal(refused.amount, 1000000);
  assert.ok(!refused.url);
  // Ошибка соединения до получения PaymentId. Сверка не отправляет Init повторно.
  const calls = [];
  const broken = service({ db, env, bank: { async call(op) {
    calls.push(op);
    if (op === 'Init') throw Object.assign(new Error('private-detail'), { code: 'tls' });
    return { Success: false, ErrorCode: 335, Message: 'private-detail', Details: 'private-detail' };
  } } });
  const input10 = fields('10');
  const failed = await broken.create(admin.id, input10);
  assert.equal(failed.state, 'review');
  assert.equal(failed.error_code, null);
  assert.match(failed.issue, /сертификат/);
  assert.equal((await broken.create(admin.id, input10)).id, failed.id);
  const missing = await broken.sync(failed.id);
  assert.equal(missing.error_code, '335');
  assert.match(missing.issue, /не нашёл заказ/);
  assert.equal(missing.url, null);
  assert.deepEqual(calls, ['Init', 'CheckOrder']);
  assert.equal((await broken.sync(refused.id)).error_code, '18');
  assert.equal((await db.query("SELECT count(*) AS n FROM tbank_test_bills b WHERE b::text LIKE '%private-detail%'")).rows[0].n, '0');

  const link = 'https://securepayments.tinkoff.ru/1a475df2-3dc3-4d2e-ae6c-e9c78d9b6381';
  let current, nextId = 78900;
  const gateway = { async call(op, data) {
    if (op === 'Init') {
      current = {
        Success: true, ErrorCode: '0', Status: 'NEW', TerminalKey: env.TBANK_TEST_TERMINAL_KEY,
        PaymentId: String(++nextId), OrderId: data.OrderId, Amount: data.Amount,
      };
      return { ...current, PaymentURL: this.url };
    }
    if (this.offline) throw Object.assign(new Error('private-detail'), { code: 'timeout' });
    return this.reply || current;
  } };
  const demo = service({ db, env, bank: gateway });
  const shortLink = 'https://pay.tbank-online.com/Ab2dE7xY';
  const foreign = 'https://wrong.example/private-detail';
  for (const [url, code, message] of [
    [undefined, 'missing', /не вернул ссылку/],
    [foreign, 'unsafe_domain', /домен/i],
    [shortLink + '/private-detail', 'unsafe_path', /путь/i],
    [shortLink + '?token=private-detail', 'unsafe_query', /параметр/i],
    ['private-detail', 'unsafe_format', /формат/i],
  ]) {
    gateway.url = url;
    const invalidLink = await demo.create(admin.id, fields());
    assert.equal(invalidLink.url, null);
    assert.equal(invalidLink.state, 'review');
    assert.match(invalidLink.issue, message);
    assert.doesNotMatch(invalidLink.issue, /private-detail/);
    const pending = await demo.sync(invalidLink.id);
    assert.equal(pending.url, null);
    assert.match(pending.issue, message);
    gateway.offline = true;
    await assert.rejects(demo.sync(pending.id), Invalid);
    gateway.offline = false;
    assert.match((await demo.detail(pending.id)).issue, message);
    assert.deepEqual((await db.query('SELECT form_url, error_code FROM tbank_test_bills WHERE id=$1', [pending.id])).rows[0],
      { form_url: null, error_code: code });
    current.PaymentURL = link;
    assert.equal((await demo.sync(pending.id)).url, link);
  }
  gateway.url = shortLink;
  const rotating = await demo.create(admin.id, fields());
  assert.equal(rotating.url, shortLink);
  assert.equal((await demo.sync(rotating.id)).url, shortLink);
  gateway.reply = { ...current, Amount: 1, PaymentURL: link };
  assert.equal((await demo.sync(rotating.id)).url, null);
  gateway.reply = null;
  current.PaymentURL = '';
  assert.equal((await demo.sync(rotating.id)).url, shortLink);
  current.PaymentURL = link;
  assert.equal((await demo.sync(rotating.id)).url, link);
  current.PaymentURL = foreign;
  const blocked = await demo.sync(rotating.id);
  assert.equal(blocked.url, null);
  assert.match(blocked.issue, /домен/i);
  assert.doesNotMatch(blocked.issue, /private-detail/);
  delete current.PaymentURL;
  assert.equal((await demo.sync(rotating.id)).url, null);
  assert.equal((await db.query("SELECT count(*) AS n FROM tbank_test_bills b WHERE b::text LIKE '%private-detail%'")).rows[0].n, '0');

  gateway.url = link;
  const active = await demo.create(admin.id, fields());
  assert.ok(active.expires_at > Date.now());
  assert.equal(active.url, link);
  assert.equal(active.issue, null);
  gateway.offline = true;
  await assert.rejects(demo.sync(active.id), /не ответил вовремя/);
  assert.equal((await demo.detail(active.id)).url, link);
  gateway.offline = false;
  gateway.reply = { ...current, Amount: 1, PaymentURL: formURL };
  const mismatch = await demo.sync(active.id);
  assert.equal(mismatch.url, null);
  assert.match(mismatch.issue, /не совпали/);
  gateway.reply = { Success: false, ErrorCode: '123', Message: 'private-detail' };
  const unavailable = await demo.sync(active.id);
  assert.equal(unavailable.error_code, '123');
  assert.equal(unavailable.url, null);
  assert.doesNotMatch(unavailable.issue, /private-detail/);
  gateway.reply = null;
  assert.equal((await demo.sync(active.id)).url, link);
  await db.query("UPDATE tbank_test_bills SET expires_at=now()-interval '1 second' WHERE id=$1", [active.id]);
  const expired = await demo.detail(active.id);
  assert.equal(expired.url, null);
  assert.match(expired.issue, /Срок ссылки истёк/);
  current.Status = 'CONFIRMED';
  const completed = await demo.sync(active.id);
  assert.equal(completed.state, 'paid');
  assert.equal(completed.issue, null);
  assert.equal(completed.url, null);
  assert.deepEqual(await counters(), before);
});
