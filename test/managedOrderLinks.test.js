const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { startLocal } = require('../scripts/local-test');
const { fingerprint } = require('../src/onec/exchange');
const { service, panel, customerPanel } = require('../src/payments/orderLinks');
const { callback } = require('../src/payments/managedLinks');

const env = {
  SESSION_SECRET: 'test-only', PUBLIC_URL: 'https://shop.example', SBER_ORDER_LINKS: '1',
  SBER_PROD_USERNAME: 'example', SBER_PROD_PASSWORD: 'example', SMSC_LOGIN: 'mock', SMSC_PASSWORD: 'mock',
};
const unpaid = { state: 'unpaid', closed: false, paid: 0, total: 2300, due: 2300 };

async function callbackRoute(t, db) {
  const app = require('express')();
  require('../src/payments/routes').callback(app, {}, {});
  t.mock.method(require('../src/db').pool, 'query', (...args) => db.query(...args));
  const server = app.listen(0, '127.0.0.1');
  const previous = { PUBLIC_URL: process.env.PUBLIC_URL, SESSION_SECRET: process.env.SESSION_SECRET };
  t.after(() => {
    server.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  process.env.PUBLIC_URL = 'https://' + host;
  process.env.SESSION_SECRET = env.SESSION_SECRET;
  return token => fetch('http://' + host + '/api/sber/orders/' + token, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation: 'deposited', status: 1 }),
  });
}

function mockBank() {
  const attempts = new Map(), calls = [];
  return {
    calls,
    registrations: () => calls.filter(c => c.op === 'register').map(c => c.data),
    attempt: number => attempts.get(number),
    async call(op, data) {
      calls.push({ op, data });
      if (op === 'register') {
        const orderId = randomUUID(), formUrl = 'https://epay.sberbank.ru/pp/pay_ru?orderId=' + orderId;
        const attempt = { orderId, formUrl, orderNumber: data.orderNumber, amount: data.amount, state: 'pending' };
        attempts.set(orderId, attempt);
        attempts.set(data.orderNumber, attempt);
        if (this.refused) throw Object.assign(Error('duplicate'), { code: '1' });
        if (this.timeout) throw Object.assign(Error('timeout'), { code: 'timeout' });
        return { errorCode: '0', orderId, formUrl };
      }
      const attempt = attempts.get(data.orderId || data.orderNumber);
      if (op === 'decline') {
        assert.equal(data.orderId, attempt.orderId);
        assert.equal(attempt.state, 'pending');
        attempt.state = 'expired';
        return { errorCode: '0' };
      }
      assert.equal(op, 'getOrderStatusExtended');
      if (this.timeout) throw Object.assign(Error('timeout'), { code: 'timeout' });
      const { orderId, orderNumber, amount, state } = attempt;
      const result = { orderId, orderNumber, amount, errorCode: '0', currency: '643' };
      if (state === 'paid') return { ...result, orderStatus: 2, actionCode: 0,
        paymentAmountInfo: { paymentState: 'DEPOSITED', depositedAmount: amount, refundedAmount: 0 } };
      if (state === 'expired') return { ...result, orderStatus: 6, paymentAmountInfo: { paymentState: 'EXPIRED' } };
      if (state === 'processing') return { ...result, orderStatus: 5, paymentAmountInfo: { paymentState: 'PENDING' } };
      return { ...result, orderStatus: 0, actionCode: -100, paymentAmountInfo: { paymentState: 'CREATED' } };
    },
  };
}

test('Автоматические ссылки Сбера после проверки склада и оплаты в 1С', async t => {
  const { db, close } = await startLocal();
  t.after(close);
  const first = async (sql, params) => (await db.query(sql, params)).rows[0];
  const manager = await first("INSERT INTO users(phone,name,role,password_hash,referral_code) SELECT '+79000000001','Менеджер','manager',password_hash,'test-m' FROM users WHERE is_admin LIMIT 1 RETURNING *");
  const buyer = await first("INSERT INTO users(phone,name,password_hash,referral_code) SELECT '+79000000002','Клиент',password_hash,'test-b' FROM users WHERE is_admin LIMIT 1 RETURNING *");

  // Каждый сценарий видит только собственные задания и попытки оплаты.
  const scenario = (title, run) => t.test(title, async sub => {
    await db.query('BEGIN');
    sub.after(() => db.query('ROLLBACK'));
    const tx = async fn => {
      await db.query('SAVEPOINT payment');
      try { return await fn(db); }
      catch (e) { await db.query('ROLLBACK TO payment'); throw e; }
      finally { await db.query('RELEASE SAVEPOINT payment'); }
    };
    const order = async ({ managed = true, ready = true } = {}) => {
      const details = { method: 'pickup', payment: 'online', delivery_price: 0, phone: buyer.phone };
      if (managed) details.sberLink = true;
      const o = await first("INSERT INTO orders(user_id,created_by,status,onec_auto,total,items,details,address) VALUES ($1,$2,'new',true,23,$3,$4,'') RETURNING *",
        [buyer.id, manager.id, JSON.stringify([{ name: 'Корм', sku: '231244', qty: 1, price: 23 }]), details]);
      const job = {
        ref: randomUUID(), version: 'v1', number: '00УТ-019570', posted: true, action: 'poll',
        dispatch: true, map: { retail: true }, warehouse: 'locked', remote: 'КОбеспечению',
        hash: fingerprint(o), shipment: { paymentReady: ready }, doc: { СуммаДокумента: 23 },
      };
      await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)", [o.id, job]);
      return { ...o, exchange: 'synced', remote_ref: job.ref, remote_shipment: job.shipment, job };
    };
    const req = (o, action, code, body = {}) => ({
      user: manager, params: { id: String(o.id) },
      session: { accessEpoch: manager.access_epoch, staffEpoch: manager.staff_epoch },
      body: { action, edit_revision: String(o.edit_revision), kopecks: String(o.total * 100), code, ...body },
    });
    const bank = mockBank(), sent = [], notifications = [], verified = [], reads = [];
    const makeApi = (options = {}) => service({
      db, tx, env, bank,
      verify: async (o, job) => { verified.push([o.id, job.ref]); return true; },
      readPayments: async refs => { reads.push(...refs); return new Map(refs.map(ref => [ref, unpaid])); },
      send: async (...args) => { sent.push(args); return true; },
      notify: async o => { notifications.push(o.id); },
      ...options,
    });
    const due = async o => {
      await db.query('UPDATE orders SET sber_next_try=NULL WHERE id=$1', [o.id]);
      await db.query('UPDATE order_payment_links SET next_check=now() WHERE order_id=$1', [o.id]);
    };
    const link = o => first('SELECT * FROM order_payment_links WHERE order_id=$1 AND closed_at IS NULL', [o.id]);
    const status = o => first('SELECT * FROM order_payment_checks WHERE order_id=$1', [o.id]);
    await run({ sub, api: makeApi(), makeApi, order, req, bank, sent, verified, reads, notifications, due, link, status });
  });

  await scenario('Старые заказы и неполная готовность склада не запускают регистрацию', async ({ api, order, bank }) => {
    const old = await order({ managed: false });
    await api.tick();
    assert.equal(await panel(db, old, env), null);
    const waiting = await order({ ready: false });
    await api.tick();
    assert.equal((await customerPanel(db, waiting, env)).state, 'waiting');
    assert.equal(bank.calls.length, 0);
    assert.equal((await db.query('SELECT 1 FROM order_payment_links')).rowCount, 0);
  });

  await scenario('Нет выдачи без положительной сверки и точного неоплаченного остатка', async ({ makeApi, order, bank, due, link }) => {
    const o = await order();
    for (const options of [
      { env: { ...env, SBER_ORDER_LINKS: '0' } }, { verify: async () => false },
      { readPayments: async () => new Map() },
      ...[{ state: 'paid', paid: 2300, due: 0 }, { state: 'partial', paid: 500, due: 1800 },
        { closed: true }, { total: 2400, due: 2400 }].map(change => ({
        readPayments: async () => new Map([[o.job.ref, { ...unpaid, ...change }]]),
      })),
    ]) {
      await due(o);
      await makeApi(options).tick();
      assert.equal(await link(o), undefined);
      assert.equal(bank.calls.length, 0);
    }
  });

  await scenario('Заказ получает одну ссылку. Менеджер отправляет её вручную только на телефон заказа', async ctx => {
    const { api, order, req, bank, sent, reads, verified, link, status, due } = ctx;
    const o = await order();
    await api.tick();
    assert.deepEqual(verified[0], [o.id, o.job.ref]);
    assert.equal(reads[0], o.job.ref);
    const current = await link(o);
    assert.equal(current.managed, true);
    assert.equal(current.bank_number, o.job.number);
    assert.equal((await status(o)).state, 'pending');
    const { code } = current, url = env.PUBLIC_URL + '/pay#' + code;
    assert.equal(bank.registrations()[0].amount, 2300);
    assert.equal(bank.registrations()[0].orderNumber, o.job.number);
    const staff = await panel(db, o, env), buyerView = await customerPanel(db, o, env);
    for (const view of [staff, buyerView]) {
      assert.equal(view.state, 'pending');
      assert.equal(view.amount, 2300);
      assert.equal(view.url, url);
    }
    assert.equal(staff.code, code);
    assert.ok(!buyerView.contacts && !buyerView.code && !buyerView.message);
    await due(o);
    await api.tick();
    await api.execute(req(o, 'sync', code));
    assert.equal((await api.customer(code, false)).redirect, current.form_url);
    assert.equal((await api.customer(code, true)).paid, false);
    await assert.rejects(api.execute(req(o, 'renew', code)));
    await assert.rejects(api.execute(req(o, 'sms', code, { recipient: 'buyer', kopecks: '1' })));
    assert.equal(sent.length, 0);
    await api.execute(req(o, 'sms', code, { recipient: 'buyer', phone: '+79000009999' }));
    assert.equal(sent.length, 1);
    assert.equal(sent[0][0], buyer.phone);
    assert.ok(sent[0][1].includes(url));
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('Отключение выдачи блокирует переход, уведомление банка запускает только сверку', async ctx => {
    const { sub, api, order, bank, makeApi, link, status, notifications } = ctx;
    const post = await callbackRoute(sub, db);
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    const token = new URL(bank.registrations()[0].dynamicCallbackUrl).pathname.split('/').at(-1);
    const disabled = { ...env, SBER_ORDER_LINKS: '0' };
    const readonly = makeApi({ env: disabled });
    assert.ok(!(await customerPanel(db, o, disabled))?.url);
    await assert.rejects(readonly.customer(code, false));
    bank.attempt(o.job.number).state = 'paid';
    assert.equal((await post(token + 'x')).status, 404);
    await readonly.tick();
    assert.equal((await status(o)).state, 'pending');
    assert.equal((await post(token)).status, 200);
    assert.equal((await post(token)).status, 200);
    assert.equal((await status(o)).state, 'pending');
    await readonly.tick();
    assert.equal((await status(o)).state, 'paid');
    assert.deepEqual(notifications, [o.id]);
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('Фоновая сверка подтверждает оплату один раз и не меняет статус заказа', async ctx => {
    const { api, order, bank, req, link, status, due, notifications } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    bank.attempt(o.job.number).state = 'paid';
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state, 'paid');
    assert.equal((await customerPanel(db, o, env)).state, 'paid');
    assert.ok(!(await panel(db, o, env)).url);
    await assert.rejects(api.execute(req(o, 'renew', code)));
    await due(o);
    await api.tick();
    assert.deepEqual(notifications, [o.id]);
    assert.equal(bank.registrations().length, 1);
    assert.equal((await first('SELECT status FROM orders WHERE id=$1', [o.id])).status, 'new');
  });

  await scenario('Явный отказ в регистрации не связывает заказ с чужой попыткой по такому же номеру', async ctx => {
    const { api, order, bank, due, req, link, status } = ctx;
    const o = await order();
    bank.refused = true;
    await api.tick();
    const l = await link(o);
    bank.attempt(o.job.number).state = 'paid';
    await due(o);
    await api.tick();
    await assert.rejects(api.execute(req(o, 'sync', l.code)));
    assert.equal(await status(o), undefined);
    assert.deepEqual(bank.calls.map(c => c.op), ['register']);
    assert.equal((await customerPanel(db, o, env)).state, 'review');
  });

  await scenario('Неполный ответ 1С при открытии блокирует переход до успешной проверки без отзыва ссылки', async ctx => {
    const { api, order, bank, makeApi, link } = ctx;
    const o = await order();
    await api.tick();
    const l = await link(o);
    const temporary = makeApi({ readPayments: async () => new Map([[o.job.ref, { state: 'review', reason: 'pending' }]]) });
    await assert.rejects(temporary.customer(l.code, false));
    assert.equal((await link(o)).invalidated_at, null);
    assert.equal((await api.customer(l.code, false)).redirect, l.form_url);
    assert.equal(bank.calls.some(c => c.op === 'decline'), false);
  });

  await scenario('Сверка отзывает ссылку при подтверждённом расхождении в 1С до принятия новой суммы на сайте', async ctx => {
    const { api, order, bank, due, link } = ctx;
    const o = await order();
    await api.tick();
    const l = await link(o);
    await db.query("UPDATE ut_orders SET state='error',job=jsonb_set(job,'{shipment,paymentConflict}','true') WHERE order_id=$1", [o.id]);
    await due(o);
    await api.tick();
    await assert.rejects(api.customer(l.code, false));
    assert.equal(bank.calls.filter(c => c.op === 'decline').length, 1);
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('Таймаут регистрации не создаёт дубль. По номеру 1С находится уже оплаченная попытка', async ctx => {
    const { api, order, req, bank, due, link, status, sent } = ctx;
    const o = await order();
    bank.timeout = true;
    await api.tick();
    const attempt = await link(o);
    assert.equal(attempt.form_url, null);
    assert.ok(!(await customerPanel(db, o, env))?.url);
    await assert.rejects(api.execute(req(o, 'renew', attempt.code)));
    await due(o);
    await api.tick();
    bank.timeout = false;
    bank.attempt(o.job.number).state = 'paid';
    await due(o);
    await api.tick();
    assert.ok(bank.calls.some(c => c.op === 'getOrderStatusExtended' && c.data.orderNumber === o.job.number));
    assert.equal((await status(o)).state, 'paid');
    assert.equal(sent.length, 0);
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('После изменения суммы ссылка блокируется. Банк проверяется до и после единственного decline', async ctx => {
    const { api, order, req, bank, sent, due, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    await db.query("UPDATE orders SET total=24,items=jsonb_set(items,'{0,price}','24'),edit_revision=edit_revision+1 WHERE id=$1", [o.id]);
    await assert.rejects(api.customer(code, false));
    await assert.rejects(api.execute(req(o, 'sms', code, { recipient: 'buyer' })));
    await due(o);
    await api.tick();
    await due(o);
    await api.tick();
    const ops = bank.calls.map(c => c.op), index = ops.indexOf('decline');
    assert.ok(index > 0);
    assert.equal(ops[index - 1], 'getOrderStatusExtended');
    assert.ok(ops.slice(index + 1).includes('getOrderStatusExtended'));
    assert.equal(ops.filter(op => op === 'decline').length, 1);
    assert.equal(bank.registrations().length, 1);
    assert.equal(sent.length, 0);
  });

  await scenario('При начавшейся оплате снятый складской ордер не приводит к отмене операции в банке', async ctx => {
    const { api, order, bank, due, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    bank.attempt(o.job.number).state = 'processing';
    await db.query("UPDATE ut_orders SET job=jsonb_set(jsonb_set(job,'{shipment,paymentReady}','false'),'{shipment,paymentConflict}','true') WHERE order_id=$1", [o.id]);
    await due(o);
    await api.tick();
    assert.ok(!(await customerPanel(db, o, env))?.url);
    await assert.rejects(api.customer(code, false));
    assert.equal(bank.calls.some(c => c.op === 'decline'), false);
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('Новая попытка только по команде менеджера после подтверждения истечения первой', async ctx => {
    const { api, order, bank, due, req, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    bank.attempt(o.job.number).state = 'expired';
    await db.query("UPDATE order_payment_links SET created_at=now()-interval '8 days', expires_at=now()-interval '1 minute' WHERE code=$1", [code]);
    await due(o);
    await api.tick();
    const expired = await panel(db, o, env);
    assert.equal(expired.state, 'expired');
    assert.equal(expired.renew, true);
    assert.equal(bank.registrations().length, 1);
    await api.execute(req(o, 'renew', code));
    await api.tick();
    const latest = await link(o);
    assert.notEqual(latest.code, code);
    assert.ok(latest.bank_number.startsWith(o.job.number + '-'));
    const previousToken = new URL(bank.registrations()[0].dynamicCallbackUrl).pathname.split('/').at(-1);
    const calls = bank.calls.length;
    await callback(previousToken, db, env);
    await api.tick();
    assert.equal(bank.calls.length, calls);
    assert.equal((await link(o)).code, latest.code);
    await assert.rejects(api.execute(req(o, 'renew', code)));
    await assert.rejects(api.customer(code, false));
    assert.equal(bank.registrations().length, 2);
  });
});
