const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { startLocal } = require('../scripts/local-test');
const { fingerprint } = require('../src/onec/exchange');
const { service, panel, customerPanel, methodChanged } = require('../src/payments/orderLinks');
const { paymentPanel, publicRoutes } = require('../src/payments/orderLinkView');
const { callback } = require('../src/payments/managedLinks');
const { PaymentError, message } = require('../src/payments/orderBill');
const { parts } = require('../public/smsText');

const env = {
  SESSION_SECRET: 'test-only', PUBLIC_URL: 'https://shop.example', SBER_ORDER_LINKS: '1',
  SBER_PROD_USERNAME: 'example', SBER_PROD_PASSWORD: 'example', SMSC_LOGIN: 'mock', SMSC_PASSWORD: 'mock',
};
const unpaid = { state: 'unpaid', closed: false, paid: 0, total: 2300, due: 2300 };
const publicUrl = id => env.PUBLIC_URL + '/p/' + id;
const callbackToken = registration => new URL(registration.dynamicCallbackUrl).pathname.split('/').at(-1);

test('СМС с номером заказа и постоянной ссылкой помещается в одну часть даже при доплате', () => {
  const domain = 'https://www.ligalap.ru';
  const code = 'aB_9-'.repeat(4) + 'AZ';
  for (const order_id of [101, 2147483647]) {
    const link = { order_id, managed: true, public_code: code, code: 'B'.repeat(22),
      credit_kopecks: 606000, amount_kopecks: 151500 };
    const legacy = message({ PUBLIC_URL: domain }, link);
    assert.equal(legacy, '№' + order_id + ' ' + domain + '/pay#' + code);
    assert.equal(parts(legacy), 1);
    const sms = message({ PUBLIC_URL: domain }, { ...link, by_number: true });
    assert.equal(sms, '№' + order_id + ' https://www.ligalap.ru/p/' + order_id);
    if (order_id === 101) assert.equal(sms.length, 33);
    assert.equal(parts(sms), 1);
  }
});

async function resolveUrl(api, url, expected) {
  const number = new URL(url).pathname.split('/').at(-1);
  assert.equal(url, publicUrl(number));
  const code = await api.resolveNumber(number);
  assert.equal(code, expected);
  return code;
}

async function sendPreview({ api, req, sent }, order, staff, url) {
  assert.equal(url, publicUrl(order.id));
  assert.equal(staff.url, url);
  assert.equal(staff.message, '№' + order.id + ' ' + url);
  assert.equal(sent.length, 0);
  await api.execute(req(order, 'sms', staff.code, { recipient: 'buyer', phone: '+79000009999' }));
  assert.deepEqual(sent, [[order.details.phone, staff.message]]);
}

function checkTotals(summary, total, paid) {
  assert.equal(summary.total, total);
  assert.equal(summary.paid, paid);
  assert.equal(summary.due, Math.max(total - paid, 0));
  assert.equal(summary.overpaid, Math.max(paid - total, 0));
  assert.ok(!summary.redirect);
}

async function offer(api, code, total = 2300, paid = 0) {
  const summary = await api.summary(code, false);
  checkTotals(summary, total, paid);
  assert.equal(summary.canPay, true);
  assert.ok(summary.ticket);
  return summary.ticket;
}

async function blocked(api, code, ticket) {
  await assert.rejects(api.confirm(code, ticket), PaymentError);
  const summary = await api.summary(code, false);
  assert.equal(summary.canPay, false);
  assert.ok(!summary.ticket && !summary.redirect);
}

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

async function numberRoute({ sub, api }) {
  const express = require('express');
  const app = express();
  app.use(express.urlencoded({extended:false}));
  require('../src/photos').photoRoutes(app);
  publicRoutes(app, api);
  const server = app.listen(0, '127.0.0.1');
  sub.after(() => server.close());
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = (path, fields) => fetch(base + path, {
    method:'POST', body:new URLSearchParams(fields), redirect:'manual',
  });
  return { base, post };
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
        if (this.missingRegistration) throw Object.assign(Error('no response'), { code: 'unknown' });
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
        if (this.declineFails) throw Object.assign(Error('timeout'), { code: 'timeout' });
        attempt.state = 'expired';
        return { errorCode: '0' };
      }
      assert.equal(op, 'getOrderStatusExtended');
      if (this.timeout) throw Object.assign(Error('timeout'), { code: 'timeout' });
      if (!attempt) throw Object.assign(Error('lookup'), this.lookupError || { code: '5', reason: 'order_not_found' });
      const { orderId, orderNumber, amount, state } = attempt;
      const result = { orderId, orderNumber, amount, errorCode: '0', currency: '643' };
      if (state === 'paid') return { ...result, orderStatus: 2, actionCode: 0,
        paymentAmountInfo: { paymentState: 'DEPOSITED', depositedAmount: amount, refundedAmount: 0 } };
      if (state === 'partial') return { ...result, orderStatus: 2, actionCode: 0,
        paymentAmountInfo: { paymentState: 'PARTIALLY_REFUNDED', depositedAmount: amount, refundedAmount: 300 } };
      if (state === 'expired') return { ...result, orderStatus: 6, paymentAmountInfo: { paymentState: 'EXPIRED' } };
      if (state === 'processing') return { ...result, orderStatus: 5, paymentAmountInfo: { paymentState: 'PENDING' } };
      if (state === 'approved') return { ...result, orderStatus: 1,
        paymentAmountInfo: { paymentState: 'APPROVED', approvedAmount: amount } };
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
    const order = async ({ managed = true, ready = true, byNumber = true, payment = 'online', synced = true } = {}) => {
      const details = { method: 'pickup', payment, delivery_price: 0, phone: buyer.phone };
      if (managed) details.sberLink = true;
      if (managed && byNumber) details.sberNumberLink = true;
      const o = await first("INSERT INTO orders(user_id,created_by,status,onec_auto,total,items,details,address) VALUES ($1,$2,'new',true,23,$3,$4,'') RETURNING *",
        [buyer.id, manager.id, JSON.stringify([{ name: 'Корм', sku: '231244', qty: 1, price: 23 }]), details]);
      const job = {
        ref: randomUUID(), version: 'v1', number: '00УТ-019570', posted: true, action: 'poll',
        dispatch: true, map: { retail: true }, warehouse: 'locked', remote: 'КОбеспечению',
        hash: fingerprint(o), shipment: { paymentReady: ready }, doc: { СуммаДокумента: 23 },
      };
      if (synced) await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)", [o.id, job]);
      return synced ? { ...o, exchange: 'synced', remote_ref: job.ref, remote_shipment: job.shipment, job }
        : { ...o, job };
    };
    const req = (o, action, code, body = {}) => ({
      user: manager, params: { id: String(o.id) },
      session: { accessEpoch: manager.access_epoch, staffEpoch: manager.staff_epoch },
      body: { action, edit_revision: String(o.edit_revision), kopecks: String(o.total * 100), code, ...body },
    });
    const bank = mockBank(), sent = [], notifications = [], verified = [], reads = [], payments = new Map();
    const settings = {...env};
    const makeApi = (options = {}) => service({
      db, tx, env:settings, bank,
      verify: async (o, job) => { verified.push([o.id, job.ref]); return true; },
      readPayments: async refs => { reads.push(...refs); return new Map(refs.map(ref => [ref, payments.get(ref) || unpaid])); },
      send: async (...args) => { sent.push(args); return true; },
      notify: async o => { notifications.push(o.id); },
      ...options,
    });
    const due = async o => {
      await db.query('UPDATE orders SET sber_next_try=NULL WHERE id=$1', [o.id]);
      await db.query('UPDATE order_payment_links SET next_check=now() WHERE order_id=$1', [o.id]);
    };
    // Тот же документ УТ после очередного импорта. Снимок и ответ при свежем чтении
    // отражают сумму в 1С независимо от того, что уже подтвердил Сбер.
    const resize = async (o, total, paid = 0, credits = paid ? [{ cash: false, amount: paid }] : []) => {
      const updated = await first(`UPDATE orders SET total=$2::numeric,
        items=jsonb_set(items,'{0,price}',to_jsonb($2::numeric)),
        edit_revision=edit_revision+1 WHERE id=$1 RETURNING *`, [o.id, total / 100]);
      const job = { ...o.job, hash: fingerprint(updated), version: 'v' + (updated.edit_revision + 1),
        doc: { ...o.job.doc, СуммаДокумента: updated.total } };
      await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1', [o.id, job]);
      const state = !paid ? 'unpaid' : paid < total ? 'partial' : paid === total ? 'paid' : 'extra';
      payments.set(job.ref, { state, closed: false, paid, total, due: total - paid, credits });
      await db.query(`INSERT INTO ut_payment_snapshots(ref,state,total,paid,due,source_version,checked_at,next_check)
        VALUES($1,$2,$3,$4,$5,$6,now(),now()+interval '5 minutes')
        ON CONFLICT (ref) DO UPDATE SET state=EXCLUDED.state,total=EXCLUDED.total,paid=EXCLUDED.paid,
          due=EXCLUDED.due,source_version=EXCLUDED.source_version`,
        [job.ref, state, total, paid, total - paid, job.version]);
      return { ...o, ...updated, job };
    };
    const api = makeApi();
    const poll = async o => {
      for (let i = 0; i < 3; i++) {
        await due(o);
        await api.tick();
      }
    };
    const link = o => first('SELECT * FROM order_payment_links WHERE order_id=$1 AND closed_at IS NULL', [o.id]);
    const status = o => first('SELECT * FROM order_payment_checks WHERE order_id=$1', [o.id]);
    await run({ sub, api, makeApi, order, req, bank, sent, verified, reads, notifications, due, link, status, resize, poll, payments, settings });
  });

  async function checkItems(ctx, routes, o, { digits=buyer.phone.slice(-4), status=200, code } = {}) {
    const calls = () => [ctx.bank.calls.length, ctx.reads.length, ctx.verified.length, ctx.sent.length];
    const before = calls();
    const response = await routes.post('/p/' + o.id + '/items', { digits });
    const html = await response.text();
    assert.deepEqual(calls(), before);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('set-cookie'), null);
    for (const secret of [buyer.phone, o.job.number, o.job.ref, code].filter(Boolean))
      assert.ok(!html.includes(secret), secret);
    assert.doesNotMatch(html, /1С|name="code"|ticket|История платежей|epay\.sberbank\.ru|Своя цена|seriesChoice|base_price/);
    if (status !== 200) {
      assert.doesNotMatch(html, /Корм|231244/);
      return html;
    }
    const text = html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    assert.match(text, /Состав заказа.*Корм/);
    assert.match(text, /\b231244\b/);
    assert.match(text, /\b1\s*(?:шт|×)/);
    assert.match(text, new RegExp('\\b' + o.items[0].price + '\\s*₽'));
    if (o.items[0].price === 30) assert.doesNotMatch(text, /\b23\s*₽/);
    return html;
  }

  // До первой регистрации копируется постоянный адрес, а действия с деньгами закрыты.
  async function checkWaiting(ctx, routes, o, attempt) {
    const { api, bank, reads, verified, sent } = ctx;
    const { base, post } = routes;
    const number = String(o.id), path = '/p/' + number;
    const calls = () => [bank.calls.length, reads.length, verified.length, sent.length];
    const before = calls();
    const staff = await panel(db, o, env);
    assert.equal(staff.url, publicUrl(o.id));
    assert.ok(!staff.canPay && !staff.contacts && !staff.message);
    const panelHtml = String(paymentPanel({ ...o, checkoutLink: staff }, '/test', 'token'));
    assert.ok(panelHtml.includes('readonly value="' + staff.url + '"'));
    assert.match(panelHtml, /data-copy-payment/);
    assert.doesNotMatch(panelHtml, /value="sms"|Отправить по СМС/);
    assert.ok(!(await customerPanel(db, o, env))?.url);
    assert.equal(await api.resolveNumber(number), null);
    const preview = await api.preview(number);
    assert.equal(preview.state, attempt ? 'review' : 'waiting');
    assert.ok(!preview.ticket && !preview.canPay);
    const response = await fetch(base + path, { redirect:'manual' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const html = await response.text();
    if (!attempt) assert.match(html, /Заказ согласовывается/);
    assert.doesNotMatch(html, /Обновить статус|Проверить оплату/);
    assert.doesNotMatch(html, /\/pay\/(confirm|open)|ticket|name="code"|>Оплатить|>Доплатить|СМС|1С|sberbank\.ru/i);
    for (const value of [o.job.number, buyer.phone, 'Корм', '231244', attempt?.code].filter(Boolean))
      assert.ok(!html.includes(value));
    const blocked = await post('/pay/confirm', { number, ticket:'A'.repeat(43) });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.headers.get('location'), null);
    assert.deepEqual(calls(), before);
  }

  await scenario('Старые заказы и неполная готовность склада не запускают регистрацию', async ({ api, order, bank }) => {
    const old = await order({ managed: false });
    await api.tick();
    assert.equal(await panel(db, old, env), null);
    const waiting = await order({ ready: false });
    await api.tick();
    assert.equal((await customerPanel(db, waiting, env)).state, 'waiting');
    assert.equal(await api.resolveNumber(String(waiting.id)), null);
    assert.equal(bank.calls.length, 0);
    assert.equal((await db.query('SELECT 1 FROM order_payment_links')).rowCount, 0);
  });

  const hold = o => db.query(`UPDATE orders SET payment_choice='{"payment":"qr_cash"}' WHERE id=$1`,[o.id]);

  async function changePayment(o,online=false){
    const details={...o.details,payment:online?'online':'qr_cash'};
    if(online) details.sberLink=details.sberNumberLink=true;
    else { delete details.sberLink; delete details.sberNumberLink; }
    const updated=await first(`UPDATE orders SET payment_choice=NULL,details=$2,edit_revision=edit_revision+1
      WHERE id=$1 RETURNING *`,[o.id,details]);
    const job={...o.job,hash:fingerprint(updated),version:'rev'+updated.edit_revision};
    await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
    await methodChanged(db,o.id);
    return {...o,...updated,job};
  }

  await scenario('Оплата переключена на получение. Позднее зачисление видно, отмены и новой выдачи нет',async ctx=>{
    const {api,bank,order,link,status,req,notifications,sent}=ctx;
    const o=await order();
    await api.tick();
    const {code}=await link(o);
    const ticket=await offer(api,code);
    await hold(o);
    const pending=await panel(db,o,env);
    assert.doesNotMatch(String(paymentPanel({...o,payment_choice:{payment:'qr_cash'},checkoutLink:pending},'/test','token')),
      /Сверьте платёж с банком/);
    const updated=await changePayment(o);
    assert.equal(await api.preview(String(o.id)),null);
    assert.equal(await api.resolveNumber(String(o.id)),null);
    await blocked(api,code,ticket);
    const staff=await panel(db,updated,env);
    assert.ok(staff.sync && !staff.url && !staff.renew && !staff.canPay && !staff.message);
    await api.execute(req(updated,'sync',code));
    await assert.rejects(api.execute(req(updated,'sms',code,{recipient:'buyer'})),PaymentError);
    assert.equal(sent.length,0);
    assert.equal((await link(o)).decline_attempted_at,null);
    bank.attempt(o.job.number).state='paid';
    await callback(callbackToken(bank.registrations()[0]),db,env);
    await api.tick();
    assert.equal((await status(o)).state,'paid');
    assert.equal((await panel(db,updated,env)).history[0].state,'paid');
    assert.deepEqual(notifications,[o.id]);
    assert.ok(bank.calls.slice(1).every(c=>c.op==='getOrderStatusExtended'));
  });

  await scenario('Повторный выбор ссылки до опроса банка не открывает прежнюю форму и не создаёт вторую',async ctx=>{
    const {api,order,bank,poll,link}=ctx;
    const o=await order();
    await api.tick();
    const {code}=await link(o);
    const ticket=await offer(api,code);
    const back=await changePayment(await changePayment(o),true);
    await poll(back);
    await blocked(api,code,ticket);
    assert.ok(bank.calls.slice(1).every(c=>c.op==='getOrderStatusExtended'));
    assert.equal((await link(back)).code,code);
    assert.equal((await panel(db,back,env)).url,undefined);
    assert.equal((await api.preview(String(o.id))).canPay,false);
    bank.attempt(o.job.number).state='expired';
    await poll(back);
    assert.deepEqual(bank.registrations().map(r=>r.orderNumber),[o.job.number,o.job.number+'/1']);
    assert.equal(bank.calls.some(c=>c.op==='decline'),false);
    await assert.rejects(api.confirm(code,ticket),PaymentError);
    await offer(api,code);
  });

  await scenario('Смена оплаты до первой выдачи блокирует автоматическую регистрацию и адрес менеджера',async ctx=>{
    const o=await ctx.order();
    await hold(o);
    await ctx.poll(o);
    assert.equal(ctx.bank.calls.length,0);
    assert.equal(await ctx.link(o),undefined);
    assert.equal((await panel(db,o,env)).url,undefined);
    assert.equal((await ctx.api.preview(String(o.id))).state,'review');
  });

  await scenario('При смене способа старая форма, номер и код закрыты. Банк только опрашивается до зачисления',async ctx=>{
    const { api, order, link, req, bank, status, due, sent, notifications }=ctx;
    const o=await order(), number=String(o.id);
    await api.tick();
    const { code }=await link(o);
    const ticket=await offer(api,code);
    await hold(o);
    const staff=await panel(db,o,env);
    assert.equal(staff.history[0].state,'pending');
    for (const data of [staff,await customerPanel(db,o,env),await api.preview(number)]) {
      assert.equal(data.state,'review');
      assert.ok(!data.url && !data.canPay && !data.ticket && !data.message && !data.renew);
    }
    assert.equal(await api.resolveNumber(number),null);
    await blocked(api,code,ticket);
    const {post,base}=await numberRoute(ctx);
    assert.doesNotMatch(await (await fetch(base+'/p/'+number)).text(),/\/pay\/(confirm|open)|name="ticket"/);
    for (const fields of [{code,ticket},{number,ticket}]) {
      const response=await post('/pay/confirm',fields);
      assert.equal(response.status,409);
      assert.equal(response.headers.get('location'),null);
    }
    await assert.rejects(api.execute(req(o,'sms',code,{recipient:'buyer'})),PaymentError);
    assert.equal(sent.length,0);
    await db.query(`UPDATE ut_orders SET job=jsonb_set(job,'{shipment,paymentConflict}','true') WHERE order_id=$1`,[o.id]);
    await api.execute(req(o,'sync',code));
    assert.equal((await link(o)).decline_attempted_at,null);
    bank.attempt(o.job.number).state='paid';
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state,'paid');
    assert.equal((await panel(db,o,env)).history[0].state,'paid');
    assert.deepEqual(notifications,[o.id]);
    assert.ok(bank.calls.slice(1).every(c=>c.op==='getOrderStatusExtended'));
  });

  await scenario('Способ изменён во время проверки старой формы. Переход блокируется даже без смены версии заказа',async ctx=>{
    const { api, order, link, makeApi, bank }=ctx;
    const o=await order({byNumber:false});
    await api.tick();
    const { code }=await link(o);
    const ticket=await offer(api,code);
    const concurrent=makeApi({verify:async()=>{await hold(o); return true;}});
    await assert.rejects(concurrent.confirm(code,ticket),PaymentError);
    assert.equal((await api.summary(code)).state,'review');
    assert.ok(bank.calls.slice(1).every(c=>c.op==='getOrderStatusExtended'));
  });

  await scenario('После смены способа менеджер не продлевает просроченную ссылку',async ctx=>{
    const { api, order, link, req, bank, due }=ctx;
    const o=await order();
    await api.tick();
    const { code }=await link(o);
    bank.attempt(o.job.number).state='expired';
    await db.query("UPDATE order_payment_links SET created_at=now()-interval '8 days',expires_at=now()-interval '1 minute' WHERE code=$1",[code]);
    await due(o);
    await api.tick();
    assert.equal((await panel(db,o,env)).renew,true);
    await hold(o);
    assert.equal((await panel(db,o,env)).renew,false);
    await assert.rejects(api.execute(req(o,'renew',code)),PaymentError);
    assert.equal(bank.registrations().length,1);
  });

  await scenario('У заказа, оформленного до включения коротких ссылок, доступен только прежний адрес', async ctx => {
    const { api, order, link } = ctx;
    const o = await order({ byNumber: false });
    await api.tick();
    const { code } = await link(o);
    assert.equal(ctx.bank.registrations()[0].returnUrl, env.PUBLIC_URL + '/pay/result#' + code);
    assert.equal(await api.returnNumber((await link(o)).bank_id),null);
    const url = env.PUBLIC_URL + '/pay#' + code;
    assert.equal((await panel(db, o, env)).url, url);
    assert.equal((await customerPanel(db, o, env)).url, url);
    assert.equal(await api.resolveNumber(String(o.id)), null);
    await offer(api, code);
    const routes = await numberRoute(ctx);
    await checkItems(ctx, routes, o, { status:404, code });
    const legacy = await routes.post('/pay/open', { code, digits:buyer.phone.slice(-4) });
    assert.equal(legacy.status, 200);
    assert.doesNotMatch(await legacy.text(), /Корм|231244/);
  });

  await scenario('До регистрации страница по номеру недоступна старым заказам и оплате при получении', async ctx => {
    const { api, order, bank, reads } = ctx;
    const { base, post } = await numberRoute(ctx);
    for (const options of [{ byNumber:false }, { payment:'qr_cash' }, { managed:false }]) {
      const o = await order({ ...options, ready:false });
      const number = String(o.id);
      assert.equal((await fetch(base + '/p/' + number)).status, 404);
      await checkItems(ctx, { post }, o, { status:404 });
      assert.equal((await post('/pay/confirm', { number, ticket:'A'.repeat(43) })).status, 409);
      assert.equal(await api.resolveNumber(number), null);
      assert.ok(!(await panel(db, o, env))?.url);
    }
    assert.equal(bank.calls.length, 0);
    assert.equal(reads.length, 0);
  });

  await scenario('До согласования учитываются доставка и баллы. Отменённый заказ не ждёт оплаты', async ctx => {
    const { api, order, bank, reads } = ctx;
    const o=await order({synced:false}), number=String(o.id);
    await db.query(`UPDATE orders SET points_used=2,details=details||'{"delivery_price":5.75,"method":"courier"}'
      WHERE id=$1`,[o.id]);
    const page=await api.preview(number);
    assert.equal(page.total,2675);
    assert.equal(page.state,'waiting');
    await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[o.id]);
    const cancelled=await api.preview(number);
    assert.equal(cancelled.state,'cancelled');
    assert.ok(!cancelled.canPay && !cancelled.ticket);
    assert.equal(await api.resolveNumber(number),null);
    assert.equal(bank.calls.length+reads.length,0);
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
    const { api, order, req, bank, reads, verified, link, status, due } = ctx;
    const o = await order();
    await api.tick();
    assert.deepEqual(verified[0], [o.id, o.job.ref]);
    assert.equal(reads[0], o.job.ref);
    const current = await link(o);
    assert.equal(current.managed, true);
    assert.equal(current.bank_number, o.job.number);
    assert.equal((await status(o)).state, 'pending');
    const { code } = current;
    assert.equal(bank.registrations()[0].amount, 2300);
    assert.equal(bank.registrations()[0].orderNumber, o.job.number);
    const staff = await panel(db, o, env), buyerView = await customerPanel(db, o, env);
    const url = staff.url;
    const resolved = await resolveUrl(api, url, code);
    assert.equal(url, publicUrl(o.id));
    assert.equal(await api.resolveNumber(String(o.id + 1)), null);
    for (const invalid of ['0', '0' + o.id, code, '2147483648', [String(o.id)], String(o.id) + '.webp']) {
      await assert.rejects(api.resolveNumber(invalid));
    }
    assert.equal(bank.registrations()[0].returnUrl, url);
    for (const view of [staff, buyerView]) {
      assert.equal(view.state, 'pending');
      assert.equal(view.canPay, true);
      assert.equal(view.amount, 2300);
      assert.equal(view.url, url);
    }
    assert.equal(staff.code, code);
    assert.ok(!buyerView.contacts && !buyerView.code && !buyerView.message);
    await due(o);
    await api.tick();
    await api.execute(req(o, 'sync', code));
    await assert.rejects(api.customer(code, false), PaymentError);
    const ticket = await offer(api, resolved);
    await assert.rejects(api.confirm(code, ticket + 'x'), PaymentError);
    assert.equal((await api.confirm(resolved, ticket)).redirect, current.form_url);
    checkTotals(await api.summary(code, true), 2300, 0);
    await assert.rejects(api.execute(req(o, 'renew', code)));
    await assert.rejects(api.execute(req(o, 'sms', code, { recipient: 'buyer', kopecks: '1' })));
    await sendPreview(ctx, o, staff, url);
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('При заказе для другого человека состав доступен только по четырём цифрам покупателя', async ctx => {
    const o = await ctx.order({ synced:false });
    const item = { ...o.items[0], name:'Корм <i>тест</i>', base_price:873,
      seriesChoice:[{ id:randomUUID(), label:'СкрытаяСерия', packs:1 }] };
    const details = { ...o.details, name:'СкрытоеИмя', email:'hidden@example.org',
      for_other:true, phone:'+79000001234', buyer:{ phone:'+79000000008', name:'СкрытыйПокупатель' } };
    await db.query(`UPDATE orders SET items=$2, address='СкрытыйАдрес', comment='СкрытаяЗаметка',
      details=$3 WHERE id=$1`, [o.id, JSON.stringify([item]), details]);
    const routes = await numberRoute(ctx);
    for (const digits of ['', '008', '00008', '000х', ' 0008'])
      await checkItems(ctx, routes, o, { digits, status:400 });
    const repeated = await routes.post('/p/' + o.id + '/items', [['digits','0008'], ['digits','0008']]);
    assert.equal(repeated.status, 400);
    assert.doesNotMatch(await repeated.text(), /Корм|231244/);
    await checkItems(ctx, routes, o, { digits:'1234', status:403 });
    await checkItems(ctx, routes, o, { status:403 });
    const html = await checkItems(ctx, routes, o, { digits:'0008' });
    assert.match(html, /Корм &lt;i&gt;тест/);
    assert.doesNotMatch(html, /<i>тест|Скрыт[аоы]|hidden@example\.org|873\s*₽|79000001234|79000000008|value="0008"/);
    assert.ok(!html.includes(item.seriesChoice[0].id));
    await checkItems(ctx, routes, o, { digits:'1234', status:403 });
  });

  await scenario('Пять ошибок закрывают только состав одного заказа, в том числе после перезапуска', async ctx => {
    const o = await ctx.order();
    await ctx.api.tick();
    const routes = await numberRoute(ctx);
    for (let i = 0; i < 5; i++)
      await checkItems(ctx, routes, o, { digits:'9999', status:403 });
    const restart = await numberRoute({ ...ctx, api:ctx.makeApi() });
    await checkItems(ctx, restart, o, { status:429 });
    await checkItems(ctx, restart, await ctx.order({ synced:false }));
    const number = String(o.id);
    const page = await (await fetch(restart.base + '/p/' + number)).text();
    assert.doesNotMatch(page, /Корм|231244/);
    const ticket = page.match(/name="ticket" value="([^"]+)"/)[1];
    const payment = await restart.post('/pay/confirm', { number, ticket });
    assert.equal(payment.status, 303);
    assert.equal(payment.headers.get('location'), (await ctx.link(o)).form_url);
    await db.query("UPDATE order_item_attempts SET created=created-interval '16 minutes' WHERE order_id=$1", [o.id]);
    await checkItems(ctx, restart, o);
  });

  await scenario('Открытая страница по номеру сайта показывает только оплату. Устаревшая сумма не ведёт в банк', async ctx => {
    const {api, order, bank, reads, link, resize, poll} = ctx;
    const routes=await numberRoute(ctx), {base, post}=routes;
    const o=await order({synced:false}), number=String(o.id), url=base+'/p/'+number;
    await checkWaiting(ctx, routes, o);
    assert.ok((await (await fetch(url)).text()).includes('Заказ № '+number+'<'));
    await checkItems(ctx, routes, o);
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'synced',$2)",
      [o.id, {...o.job, shipment:{ paymentReady:false }}]);
    await checkWaiting(ctx, routes, o);
    assert.ok((await (await fetch(url)).text()).includes('Заказ № '+number+' — 19570<'));
    await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1', [o.id, o.job]);
    await api.tick();
    const issued=await link(o);
    assert.equal((await panel(db, o, env)).url, publicUrl(o.id));
    const before=[bank.calls.length,reads.length];
    const read=async(response)=>{
      assert.equal(response.headers.get('cache-control'),'no-store');
      const html=await response.text();
      assert.ok(html.includes('Заказ № '+number+' — 19570<'));
      if (html.includes('action="/pay/')) assert.ok(html.includes('name="number" value="'+number+'"'));
      assert.doesNotMatch(html,/Обновить статус|Проверить оплату/);
      for (const secret of [o.job.number,issued.code,buyer.phone,'Корм','231244','name="code"','История платежей','epay.sberbank.ru'])
        assert.ok(!html.includes(secret),secret);
      return html;
    };
    const page=await read(await fetch(url));
    const digits=buyer.phone.slice(-4);
    await checkItems(ctx, routes, o, { code:issued.code });
    await read(await fetch(url+'?digits='+digits));
    assert.match(page,/Оплатить 23\s*₽/);
    const ticket=page.match(/name="ticket" value="([^"]+)"/)[1];
    assert.equal((await fetch(base+'/p/0'+number)).status,404);
    assert.equal((await fetch(base+'/p/2147483648')).status,404);
    assert.deepEqual([bank.calls.length,reads.length],before);
    assert.equal((await post('/pay/open',{number,code:issued.code})).status,409);
    await read(await post('/pay/open',{number,back:'1'}));
    await read(await post('/pay/open',{number,back:'1',digits}));
    const updated=await resize(o,3000);
    await poll(updated);
    await checkItems(ctx, routes, updated, { code:issued.code });
    const stale=await post('/pay/confirm',{number,ticket,digits});
    assert.equal(stale.status,409);
    assert.equal(stale.headers.get('location'),null);
    const fresh=await read(stale);
    assert.match(fresh,/Оплатить 30\s*₽/);
    const confirmed=await post('/pay/confirm',{number,ticket:fresh.match(/name="ticket" value="([^"]+)"/)[1]});
    assert.equal(confirmed.status,303);
    assert.equal(confirmed.headers.get('location'),(await link(updated)).form_url);
    bank.attempt(o.job.number+'/1').state='paid';
    const paidReturn=await post('/pay/open',{number,back:'1'});
    assert.equal(paidReturn.status,303);
    assert.equal(paidReturn.headers.get('location'),'/p/'+number);
    const paidPage=await read(await fetch(url));
    assert.match(paidPage,/Оплачено/);
    assert.doesNotMatch(paidPage,/\/pay\/confirm/);
    await checkItems(ctx, routes, updated, { code:issued.code });
    await read(await fetch(url));
  });

  await scenario('Возврат Сбера по ID операции проверяет привязку, дожидается подтверждения и возвращает на номер', async ctx => {
    const {api,bank,order,link,reads,notifications}=ctx;
    const {post,base}=await numberRoute(ctx);
    const o=await order(), number=String(o.id);
    await api.tick();
    const {bank_id:bankId,code}=await link(o);
    assert.equal(await api.returnNumber(bankId),number);
    const before=bank.calls.length, utReads=reads.length;
    for (const params of [{bankId,number:String(o.id+1)},{bankId,code},{bankId:randomUUID()},
      {bankId,back:'0'},{bankId:'bad'},{bankId:[bankId,bankId]}]) {
      const r=await post('/pay/open',{back:'1',...params});
      assert.equal(r.status,409);
      assert.equal(r.headers.get('location'),null);
    }
    await fetch(base+'/p/'+number+'?orderId='+bankId+'&status=paid');
    assert.equal(bank.calls.length,before);
    const call=bank.call.bind(bank);
    bank.call=async(op,data)=>{
      const response=await call(op,data);
      bank.attempt(o.job.number).state='paid';
      return response;
    };
    const response=await post('/pay/open',{bankId,back:'1'});
    assert.equal(response.status,303);
    assert.equal(response.headers.get('location'),'/p/'+number);
    assert.deepEqual(bank.calls.slice(before).map(c=>c.op),['getOrderStatusExtended','getOrderStatusExtended']);
    assert.equal(reads.length,utReads);
    assert.deepEqual(notifications,[o.id]);
    assert.match(await (await fetch(base+'/p/'+number)).text(),/Спасибо за заказ/);
    const legacy=await post('/pay/open',{code,back:'1'});
    assert.equal(legacy.status,303);
    assert.equal(legacy.headers.get('location'),'/p/'+number);
    assert.deepEqual(notifications,[o.id]);
  });

  await scenario('Отключение выдачи блокирует переход, уведомление банка запускает только сверку', async ctx => {
    const { sub, api, order, bank, makeApi, link, status, notifications } = ctx;
    const post = await callbackRoute(sub, db);
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    const ticket = await offer(api, code);
    const token = callbackToken(bank.registrations()[0]);
    const disabled = { ...env, SBER_ORDER_LINKS: '0' };
    const readonly = makeApi({ env: disabled });
    assert.ok(!(await customerPanel(db, o, disabled))?.url);
    await blocked(readonly, code, ticket);
    // Ограничение выдачи меняет доступность оплаты на сайте. Статус конкретной
    // операции Сбера и сводка на сайте меняются только после опроса банка.
    const before = await status(o);
    const calls = bank.calls.length;
    assert.equal(before.state, 'pending');
    assert.equal((await link(o)).bank_state, 'pending');
    bank.attempt(o.job.number).state = 'paid';
    assert.equal((await post(token + 'x')).status, 404);
    await readonly.tick();
    assert.deepEqual(await status(o), before);
    assert.equal((await link(o)).bank_state, 'pending');
    assert.equal((await post(token)).status, 200);
    assert.equal((await post(token)).status, 200);
    assert.deepEqual(await status(o), before);
    assert.equal((await link(o)).bank_state, 'pending');
    assert.equal(bank.calls.length, calls);
    await readonly.tick();
    assert.deepEqual(bank.calls.slice(calls).map(c => c.op), ['getOrderStatusExtended']);
    assert.equal((await status(o)).state, 'paid');
    assert.deepEqual(notifications, [o.id]);
    assert.equal(bank.registrations().length, 1);
  });

  async function adminAlerts(sub,o) {
    const old=process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN='local-test';
    sub.after(()=>{
      if (old===undefined) delete process.env.TELEGRAM_BOT_TOKEN;
      else process.env.TELEGRAM_BOT_TOKEN=old;
    });
    await db.query('UPDATE users SET tg_chat_id=201 WHERE is_admin');
    return async()=> (await db.query(`SELECT unnest(parts) AS part FROM tg_admin_orders
      WHERE order_id=$1 AND origin='Банк' ORDER BY id`,[o.id])).rows.map(r=>r.part);
  }

  await scenario('Обычный опрос 1С не меняет ожидание оплаты и не создаёт пару ложных уведомлений', async ctx => {
    const {sub,api,order,due,status,link,bank}=ctx;
    const o=await order();
    await api.tick();
    const alerts=await adminAlerts(sub,o);
    const {code}=await link(o);
    const ticket=await offer(api,code);
    await db.query("UPDATE ut_orders SET state='working',updated_at=now() WHERE order_id=$1",[o.id]);
    await due(o);
    await api.tick();
    assert.equal((await link(o)).bank_state,'pending');
    assert.equal((await status(o)).state,'pending');
    assert.deepEqual(await alerts(),[]);
    assert.equal((await api.preview(String(o.id))).canPay,false);
    await assert.rejects(api.confirm(code,ticket),PaymentError);
    await db.query("UPDATE ut_orders SET state='synced' WHERE order_id=$1",[o.id]);
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state,'pending');
    assert.deepEqual(await alerts(),[]);
    assert.equal((await api.preview(String(o.id))).canPay,true);
    assert.equal(bank.registrations().length,1);
    assert.ok(!bank.calls.some(c=>c.op==='decline'));
  });

  await scenario('При опросе 1С сообщения о проверке банка, оплате и возврате приходят сразу', async ctx => {
    const {sub,api,order,due,status,bank,notifications}=ctx;
    const o=await order();
    await api.tick();
    const alerts=await adminAlerts(sub,o);
    await db.query("UPDATE ut_orders SET state='working',updated_at=now() WHERE order_id=$1",[o.id]);
    bank.attempt(o.job.number).state='processing';
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state,'review');
    assert.deepEqual(await alerts(),['Проверить оплату']);
    bank.attempt(o.job.number).state='paid';
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state,'paid');
    assert.deepEqual(await alerts(),['Проверить оплату','Оплачен']);
    assert.deepEqual(notifications,[o.id]);
    bank.attempt(o.job.number).state='partial';
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state,'partial');
    assert.deepEqual(await alerts(),['Проверить оплату','Оплачен','Частичный возврат']);
    assert.deepEqual(notifications,[o.id]);
  });

  await scenario('Зависший опрос, ошибка обмена, изменение версии или суммы требуют сверки', async ctx => {
    const {api,order,due,status}=ctx;
    const o=await order();
    await api.tick();
    for (const {delay=0,version=null,error=null,change} of [
      {delay:180}, {version:'v2'}, {error:'Ошибка обмена'}, {change:{doc:{СуммаДокумента:24}}},
      {change:{forceRead:'conflict'}}, {change:{action:'edit'}},
      {change:{shipment:{...o.job.shipment,uncertain:true}}},
    ]) {
      await db.query(`UPDATE ut_orders SET state='working',updated_at=now()-$2*interval '1 second',
        observed_version=$3,error=$4,job=$5 WHERE order_id=$1`,[o.id,delay,version,error,{...o.job,...change}]);
      await due(o);
      await api.tick();
      assert.equal((await status(o)).state,'review');
      assert.equal((await api.preview(String(o.id))).canPay,false);
    }
  });

  await scenario('Фоновая сверка подтверждает оплату один раз и не меняет статус заказа', async ctx => {
    const { api, order, bank, req, link, status, due, notifications } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    const url = (await panel(db, o, env)).url;
    const ticket = await offer(api, code);
    bank.attempt(o.job.number).state = 'paid';
    await due(o);
    await api.tick();
    assert.equal((await status(o)).state, 'paid');
    const paidView = await customerPanel(db, o, env);
    assert.equal(paidView.state, 'paid');
    assert.equal(paidView.canPay, false);
    const staff = await panel(db, o, env);
    assert.equal(staff.url, url);
    assert.equal(staff.canPay, false);
    assert.equal((await api.confirm(code, ticket)).paid, true);
    const summary = await api.summary(code, true);
    checkTotals(summary, 2300, 2300);
    assert.equal(summary.canPay, false);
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
    const ticket = await offer(api, l.code);
    const temporary = makeApi({ readPayments: async () => new Map([[o.job.ref, { state: 'review', reason: 'pending' }]]) });
    await blocked(temporary, l.code, ticket);
    assert.equal((await link(o)).invalidated_at, null);
    assert.equal((await api.confirm(l.code, await offer(api, l.code))).redirect, l.form_url);
    assert.equal(bank.calls.some(c => c.op === 'decline'), false);
  });

  await scenario('Сверка отзывает ссылку при подтверждённом расхождении в 1С до принятия новой суммы на сайте', async ctx => {
    const { api, order, bank, due, link } = ctx;
    const o = await order();
    await api.tick();
    const l = await link(o);
    const ticket = await offer(api, l.code);
    await db.query("UPDATE ut_orders SET state='error',job=jsonb_set(job,'{shipment,paymentConflict}','true') WHERE order_id=$1", [o.id]);
    await due(o);
    await api.tick();
    await blocked(api, l.code, ticket);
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
    await checkWaiting(ctx, await numberRoute(ctx), o, attempt);
    await assert.rejects(api.execute(req(o, 'renew', attempt.code)));
    await due(o);
    await api.tick();
    bank.timeout = false;
    bank.attempt(o.job.number).state = 'paid';
    await due(o);
    await api.tick();
    assert.ok(bank.calls.some(c => c.op === 'getOrderStatusExtended' && c.data.orderNumber === o.job.number));
    assert.equal((await status(o)).state, 'paid');
    assert.equal((await panel(db, o, env)).url, publicUrl(o.id));
    assert.equal((await api.preview(String(o.id))).state, 'paid');
    assert.equal(sent.length, 0);
    assert.equal(bank.registrations().length, 1);
  });

  // Потерянный ответ сам по себе не даёт разрешения на повторную регистрацию.
  async function failedRegistration(ctx, { existing, requested = true } = {}) {
    const { order, payments, bank, api, link } = ctx;
    const o = await order();
    payments.set(o.job.ref, { ...unpaid, credits: [] });
    bank.missingRegistration = !existing;
    bank.timeout = !!existing;
    await api.tick();
    bank.missingRegistration = bank.timeout = false;
    if (existing) bank.attempt(o.job.number).state = existing;
    const row = await link(o);
    assert.ok(row.failed_at && !row.bank_id && !row.form_url && !row.refused);
    await db.query(`UPDATE order_payment_links SET created_at=now()-interval '10 minutes',
      failed_at=now()-interval '9 minutes' WHERE code=$1`, [row.code]);
    if (requested) ctx.settings.SBER_ORDER_RETRY=[o.id,o.job.number,2300,Math.floor(Date.now()/1000)].join('|');
    return { o, code: row.code };
  }

  await scenario('Разовая заявка повторно проверяет ордер, расчёты и банк, сохраняя номер и адрес оплаты', async ctx => {
    const { api, bank, verified, reads, status, link, sent, poll } = ctx;
    const { o, code } = await failedRegistration(ctx);
    await api.tick();
    const current = await link(o);
    assert.ok(current.retry_started_at && !current.failed_at && current.form_url);
    assert.equal(current.code, code);
    assert.equal(current.bank_id, bank.attempt(o.job.number).orderId);
    assert.equal((await status(o)).state, 'pending');
    assert.deepEqual(verified, [[o.id, o.job.ref], [o.id, o.job.ref]]);
    assert.deepEqual(reads, [o.job.ref, o.job.ref]);
    const retry = bank.calls.findIndex((call, i) => i > 0 && call.op === 'register');
    assert.ok(retry > 1);
    assert.deepEqual(bank.calls[retry - 1], { op: 'getOrderStatusExtended', data: { orderNumber: o.job.number, language: 'ru' } });
    const [original, repeated] = bank.registrations();
    assert.equal(repeated.orderNumber, original.orderNumber);
    assert.equal(repeated.amount, original.amount);
    assert.equal(repeated.returnUrl, original.returnUrl);
    assert.equal(await api.resolveNumber(String(o.id)), code);
    assert.equal((await api.preview(String(o.id))).canPay, true);
    await poll(o);
    assert.equal(bank.registrations().length, 2);
    assert.equal((await db.query('SELECT 1 FROM order_payment_links WHERE order_id=$1', [o.id])).rowCount, 1);
    assert.deepEqual(sent, []);
  });

  await scenario('Ранее разрешённый повтор регистрации не запускается после смены способа',async ctx=>{
    const {o}=await failedRegistration(ctx);
    await hold(o);
    await ctx.api.tick();
    assert.equal((await ctx.link(o)).retry_started_at,null);
    assert.equal(ctx.bank.registrations().length,1);
  });

  await scenario('Без заявки даже несколько ответов «Заказ не найден» не создают новую оплату', async ctx => {
    const { o } = await failedRegistration(ctx, { requested: false });
    await ctx.poll(o);
    assert.equal(ctx.bank.registrations().length, 1);
    assert.equal((await ctx.link(o)).retry_started_at, null);
  });

  await scenario('Устаревшая команда и несовпадающие номер или сумма не разрешают регистрацию',async ctx=>{
    const {o}=await failedRegistration(ctx);
    const now=Math.floor(Date.now()/1000);
    for(const value of [
      [o.id,o.job.number,2300,now-901],[o.id,o.job.number,2300,now+600],
      [o.id+1,o.job.number,2300,now],[o.id,'00УТ-012345',2300,now],
      [o.id,o.job.number,2301,now],[o.id,o.job.number,2300,'invalid']
    ]){
      ctx.settings.SBER_ORDER_RETRY=value.join('|');
      await ctx.makeApi().tick();
      assert.equal((await ctx.link(o)).retry_started_at,null);
    }
    assert.equal(ctx.bank.registrations().length,1);
  });

  await scenario('Запоздалый ответ старой проверки не подменяет результат повторной регистрации', async ctx => {
    const { api, req, link, bank, makeApi, status }=ctx;
    const { o,code }=await failedRegistration(ctx,{existing:'pending',requested:false});
    const late=makeApi({bank:{async call(op,data) {
      const answer=await bank.call(op,data);
      await db.query('UPDATE order_payment_links SET retry_started_at=now() WHERE code=$1',[code]);
      return answer;
    }}});
    await assert.rejects(late.execute(req(o,'sync',code)),PaymentError);
    assert.equal((await link(o)).bank_id,null);
    const before=bank.calls.length;
    await assert.rejects(api.execute(req(o,'sync',code)),PaymentError);
    assert.equal(bank.calls.length,before);
    assert.equal(await status(o),undefined);
    await db.query("UPDATE order_payment_links SET retry_started_at=now()-interval '3 minutes' WHERE code=$1",[code]);
    bank.attempt(o.job.number).state='paid';
    await api.execute(req(o,'sync',code));
    assert.equal((await status(o)).state,'paid');
  });

  await scenario('После повторного сбоя перезапуск и опросы не повторяют регистрацию', async ctx => {
    const { o } = await failedRegistration(ctx);
    ctx.bank.missingRegistration = true;
    await ctx.api.tick();
    const row = await ctx.link(o);
    assert.ok(row.retry_started_at && row.failed_at && !row.form_url);
    ctx.bank.missingRegistration = false;
    await ctx.due(o);
    await ctx.makeApi().tick();
    await ctx.poll(o);
    assert.equal(ctx.bank.registrations().length, 2);
    assert.equal((await ctx.api.preview(String(o.id))).canPay, false);
  });

  await scenario('Отказ Сбера при повторе не позволяет привязать чужую оплату с тем же номером', async ctx => {
    const { o } = await failedRegistration(ctx);
    ctx.bank.refused = true;
    await ctx.api.tick();
    assert.equal(ctx.bank.registrations().length, 2);
    ctx.bank.attempt(o.job.number).state = 'paid';
    await ctx.poll(o);
    const row = await ctx.link(o);
    assert.ok(row.retry_started_at && row.refused && !row.bank_id && !row.form_url);
    assert.equal(await ctx.status(o), undefined);
    assert.equal(ctx.bank.registrations().length, 2);
  });

  for (const [reason, changes] of [
    ['код 5 без уточнения', { lookupError: { code: '5' } }],
    ['банк запретил доступ', { lookupError: { code: '5', reason: 'access_denied' } }],
    ['таймаут проверки', { lookupError: { code: 'timeout' } }],
    ['есть неоплаченная операция', { existing: 'pending' }],
    ['есть оплаченная операция', { existing: 'paid' }],
    ['не прошла минута с регистрации', { guard: 'created_at=now(), failed_at=now()' }],
    ['срок оплаты истёк', { guard: "expires_at=now()-interval '1 minute'" }],
    ['уже был явный отказ', { guard: 'refused=true' }],
    ['сумма в заявке изменена', { guard: 'amount_kopecks=2400' }],
    ['уже была попытка повторной регистрации', { guard: 'retry_started_at=now()' }],
    ['1С вернула другую сумму', { settlement: { total: 2400, due: 2400 } }],
    ['есть частичная оплата', { settlement: { state: 'partial', paid: 500, due: 1800 } }],
    ['нет детализации поступлений', { settlement: { credits: undefined } }],
    ['есть движения при нулевом итоге', { settlement: { credits: [{ amount: 100 }, { amount: -100 }] } }],
    ['склад не подтвердил состав', { verify: async () => false }],
    ['номер 1С изменился', { changeNumber: true }],
    ['заказ изменился во время сверки', { changeRevision: true }],
  ]) {
    await scenario('Разовая регистрация заблокирована — ' + reason, async ctx => {
      const { o, code } = await failedRegistration(ctx, changes);
      ctx.bank.lookupError = changes.lookupError;
      if (changes.guard) await db.query('UPDATE order_payment_links SET ' + changes.guard + ' WHERE code=$1', [code]);
      if (changes.settlement) ctx.payments.set(o.job.ref, { ...unpaid, credits: [], ...changes.settlement });
      if (changes.changeNumber) await db.query(`UPDATE ut_orders
        SET job=jsonb_set(job,'{number}',to_jsonb('00УТ-019571'::text)) WHERE order_id=$1`, [o.id]);
      const options = {};
      if (changes.verify) options.verify = changes.verify;
      if (changes.changeRevision) options.verify = async () => {
        await db.query('UPDATE orders SET edit_revision=edit_revision+1 WHERE id=$1', [o.id]);
        return true;
      };
      await ctx.makeApi(options).tick();
      assert.equal(ctx.bank.registrations().length, 1);
      assert.equal((await ctx.api.preview(String(o.id))).canPay, false);
      assert.deepEqual(ctx.sent, []);
    });
  }

  await scenario('После изменения суммы ссылка блокируется. Банк проверяется до и после единственного decline', async ctx => {
    const { api, order, req, bank, sent, due, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    const ticket = await offer(api, code);
    await db.query("UPDATE orders SET total=24,items=jsonb_set(items,'{0,price}','24'),edit_revision=edit_revision+1 WHERE id=$1", [o.id]);
    await blocked(api, code, ticket);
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
    const ticket = await offer(api, code);
    bank.attempt(o.job.number).state = 'processing';
    await db.query("UPDATE ut_orders SET job=jsonb_set(jsonb_set(job,'{shipment,paymentReady}','false'),'{shipment,paymentConflict}','true') WHERE order_id=$1", [o.id]);
    await due(o);
    await api.tick();
    assert.ok(!(await customerPanel(db, o, env))?.url);
    await blocked(api, code, ticket);
    assert.equal(bank.calls.some(c => c.op === 'decline'), false);
    assert.equal(bank.registrations().length, 1);
  });

  await scenario('Новая попытка только по команде менеджера после подтверждения истечения первой', async ctx => {
    const { api, order, bank, due, req, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    const url = (await panel(db, o, env)).url;
    const ticket = await offer(api, code);
    bank.attempt(o.job.number).state = 'expired';
    await db.query("UPDATE order_payment_links SET created_at=now()-interval '8 days', expires_at=now()-interval '1 minute' WHERE code=$1", [code]);
    await due(o);
    await api.tick();
    const expired = await panel(db, o, env);
    assert.equal(expired.url, url);
    assert.equal(expired.state, 'expired');
    assert.equal(expired.renew, true);
    assert.equal(bank.registrations().length, 1);
    await api.execute(req(o, 'renew', code));
    await api.tick();
    const latest = await link(o);
    assert.notEqual(latest.code, code);
    assert.equal(latest.bank_number, o.job.number + '/1');
    const previousToken = callbackToken(bank.registrations()[0]);
    const calls = bank.calls.length;
    await callback(previousToken, db, env);
    await api.tick();
    assert.equal(bank.calls.length, calls+1);
    assert.equal(bank.calls.at(-1).op, 'getOrderStatusExtended');
    assert.equal(bank.calls.at(-1).data.orderId, bank.attempt(o.job.number).orderId);
    assert.equal((await link(o)).code, latest.code);
    await assert.rejects(api.execute(req(o, 'renew', code)));
    await assert.rejects(api.confirm(code, ticket), PaymentError);
    const renewed = await panel(db, o, env);
    await sendPreview(ctx, o, renewed, url);
    const resolved = await resolveUrl(api, url, code);
    assert.equal((await api.confirm(resolved, await offer(api, resolved))).redirect, latest.form_url);
    assert.equal(bank.registrations().length, 2);
  });

  await scenario('Позднее зачисление прежней попытки блокирует новый переход и засчитывается однократно', async ctx => {
    const { api, order, bank, resize, poll, link } = ctx;
    const o=await order();
    await api.tick();
    const initial=await link(o);
    const updated=await resize(o,3000);
    await poll(updated);
    const latest=await link(updated);
    const ticket=await offer(api,initial.code,3000);
    bank.attempt(o.job.number).state='paid';
    await assert.rejects(api.confirm(initial.code,ticket), PaymentError);
    assert.ok((await first('SELECT invalidated_at FROM order_payment_links WHERE code=$1',[latest.code])).invalidated_at);
    await poll(updated);
    checkTotals(await api.summary(initial.code,false),3000,2300);
    assert.deepEqual(bank.registrations().map(r=>r.amount),[2300,3000,700]);
    assert.equal(bank.registrations()[2].orderNumber,o.job.number+'/2');
  });

  await scenario('До оплаты новая сумма доступна по первой ссылке только после отмены прежней попытки', async ctx => {
    const { api, order, bank, resize, poll, link } = ctx;
    const o = await order();
    await api.tick();
    const old = await link(o);
    const url = (await panel(db, o, env)).url;
    const ticket = await offer(api, old.code);
    const updated = await resize(o, 3000);
    await assert.rejects(api.confirm(old.code, ticket), PaymentError);
    await poll(updated);
    const current = await link(updated);
    assert.notEqual(current.code, old.code);
    assert.equal(current.bank_number, o.job.number + '/1');
    assert.deepEqual(bank.registrations().map(r => r.amount), [2300, 3000]);
    const ops = bank.calls.map(c => c.op);
    const decline = ops.indexOf('decline');
    assert.equal(ops.filter(op => op === 'decline').length, 1);
    assert.equal(ops[decline - 1], 'getOrderStatusExtended');
    assert.ok(ops.slice(decline + 1, ops.lastIndexOf('register')).includes('getOrderStatusExtended'));
    const closed = await first('SELECT * FROM order_payment_links WHERE code=$1', [old.code]);
    assert.ok(closed.closed_at && closed.decline_attempted_at);
    assert.equal(closed.bank_state, 'expired');
    assert.equal((await customerPanel(db, updated, env)).url, url);
    await sendPreview(ctx, updated, await panel(db, updated, env), url);
    const resolved = await resolveUrl(api, url, old.code);
    await assert.rejects(api.confirm(old.code, ticket), PaymentError);
    const fresh = await offer(api, resolved, 3000);
    assert.notEqual(fresh, ticket);
    assert.equal((await api.confirm(resolved, fresh)).redirect, current.form_url);
  });

  await scenario('После замены суммы и последующей доплаты нумерация Сбера продолжается через косую черту', async ctx => {
    const { api, order, bank, resize, poll, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    const url = (await panel(db, o, env)).url;
    const changed = await resize(o, 3000);
    await poll(changed);
    const replaced = await link(changed);
    assert.equal(replaced.bank_number, '00УТ-019570/1');
    bank.attempt(replaced.bank_number).state = 'paid';
    await poll(changed);
    const changedAgain = await resize(changed, 3400, 3000,
      [{cash:false, amount:3000, bankId:bank.attempt(replaced.bank_number).orderId}]);
    await poll(changedAgain);
    assert.deepEqual(bank.registrations().map(r => [r.orderNumber, r.amount]), [
      ['00УТ-019570', 2300], ['00УТ-019570/1', 3000], ['00УТ-019570/2', 400],
    ]);
    const current = await link(changedAgain);
    assert.equal(current.bank_number, '00УТ-019570/2');
    const staff = await panel(db, changedAgain, env);
    assert.equal(staff.url, url);
    await resolveUrl(api, staff.url, code);
    assert.equal(staff.code, current.code);
    assert.deepEqual(staff.history.map(h => [h.number, h.amount]), [
      ['00УТ-019570', 2300], ['00УТ-019570/1', 3000], ['00УТ-019570/2', 400],
    ]);
    const ticket = await offer(api, code, 3400, 3000);
    assert.equal((await api.confirm(code, ticket)).redirect, current.form_url);
  });

  for (const approved of [false, true]) {
    const title = approved ? 'Банк уже заблокировал деньги' : 'Банк не подтвердил отмену';
    await scenario(title + '. После изменения цены повторная регистрация запрещена', async ctx => {
      const { api, order, bank, resize, poll, link } = ctx;
      const o = await order();
      await api.tick();
      const { code } = await link(o);
      const ticket = await offer(api, code);
      if (approved) bank.attempt(o.job.number).state = 'approved';
      else bank.declineFails = true;
      const updated = await resize(o, 3000);
      await poll(updated);
      await blocked(api, code, ticket);
      assert.equal(bank.calls.filter(c => c.op === 'decline').length, approved ? 0 : 1);
      assert.equal(bank.registrations().length, 1);
      assert.equal((await link(updated)).code, code);
    });
  }

  await scenario('При ручной сверке сохраняются первый платёж и остаток. Доплата возможна только после восстановления',async ctx=>{
    const {api,order,bank,resize,poll,link}=ctx;
    const o=await order();
    await api.tick();
    const {code,bank_id}=await link(o);
    bank.attempt(o.job.number).state='paid';
    await poll(o);
    const updated=await resize(o,3000,2300,[{cash:false,amount:2300,bankId:bank_id}]);
    await hold(o);
    await poll(updated);
    const staff=await panel(db,updated,env);
    checkTotals(staff,3000,2300);
    assert.equal(staff.history[0].paid,2300);
    assert.ok(!staff.canPay && !staff.url);
    assert.equal(bank.registrations().length,1);
    await db.query('UPDATE orders SET payment_choice=NULL WHERE id=$1',[o.id]);
    await poll(updated);
    assert.deepEqual(bank.registrations().map(r=>r.amount),[2300,700]);
    await offer(api,code,3000,2300);
  });

  for (const reflected of [0, 2300]) {
    const title = reflected ? '1С уже отражает первый платёж' : '1С ещё не отражает платёж';
    await scenario(title + '. По постоянной ссылке доплачивается только разница', async ctx => {
      const { api, order, bank, resize, poll, link, req, sent, status } = ctx;
      const o = await order();
      await api.tick();
      const { code } = await link(o);
      const url = (await panel(db, o, env)).url;
      const originalTicket = await offer(api, code);
      bank.attempt(o.job.number).state = 'paid';
      await poll(o);
      assert.equal((await status(o)).state, 'paid');
      const updated = await resize(o, 3000, reflected, reflected ?
        [{cash:false,amount:reflected,bankId:bank.attempt(o.job.number).orderId}] : []);
      await poll(updated);
      const extra = await link(updated);
      assert.deepEqual(bank.registrations().map(r => r.amount), [2300, 700]);
      assert.equal(extra.bank_number, o.job.number + '/1');
      assert.equal(bank.registrations()[1].returnUrl, publicUrl(o.id));
      assert.equal(Number(extra.total_kopecks), 3000);
      assert.equal(Number(extra.credit_kopecks), 2300);
      assert.equal(Number(extra.amount_kopecks), 700);
      assert.notEqual(extra.bank_id, bank.attempt(o.job.number).orderId);
      assert.notEqual(extra.code, code);
      const staff = await panel(db, updated, env);
      assert.equal(staff.code, extra.code);
      assert.equal(staff.url, url);
      assert.equal(staff.amount, 3000);
      assert.equal(staff.history.length, 2);
      assert.equal((await customerPanel(db, updated, env)).url, staff.url);
      await assert.rejects(api.execute(req(updated, 'sms', code, { recipient: 'buyer' })), PaymentError);
      await sendPreview(ctx, updated, staff, url);
      assert.ok(!sent[0][1].includes(extra.code));
      const resolved = await resolveUrl(api, url, code);
      await assert.rejects(api.confirm(code, originalTicket), PaymentError);
      const ticket = await offer(api, resolved, 3000, 2300);
      assert.equal((await api.confirm(resolved, ticket)).redirect, extra.form_url);
      bank.attempt(extra.bank_number).state = 'paid';
      const token = callbackToken(bank.registrations()[1]);
      await callback(token, db, env);
      await callback(token, db, env);
      await api.tick();
      const paid = await api.summary(code, true);
      checkTotals(paid, 3000, 3000);
      assert.equal(paid.canPay, false);
      assert.ok(!paid.ticket);
      assert.equal((await api.confirm(code, ticket)).paid, true);
      const firstToken = callbackToken(bank.registrations()[0]);
      const before = bank.calls.length;
      await callback(firstToken, db, env);
      await api.tick();
      assert.ok(bank.calls.slice(before).some(c => c.op === 'getOrderStatusExtended' &&
        c.data.orderId === bank.attempt(o.job.number).orderId));
      await poll(updated);
      const summary = await status(updated);
      assert.equal(summary.state, 'paid');
      assert.equal(Number(summary.amount_kopecks), 3000);
      assert.equal(summary.edit_revision, updated.edit_revision);
      assert.equal(await link(updated), undefined);
      const records = await db.query(`SELECT bank_state,bank_checked_at,amount_kopecks,refunded_kopecks
        FROM order_payment_links WHERE order_id=$1 ORDER BY amount_kopecks DESC`, [o.id]);
      assert.deepEqual(records.rows.map(r => Number(r.amount_kopecks)), [2300, 700]);
      assert.ok(records.rows.every(r => r.bank_state === 'paid' && r.bank_checked_at && Number(r.refunded_kopecks) === 0));
      assert.equal(bank.registrations().length, 2);
      assert.equal(bank.calls.some(c => c.op === 'decline'), false);
    });
  }

  await scenario('При уменьшении цены видна переплата без повторного списания и автоматического возврата', async ctx => {
    const { api, order, bank, resize, poll, link } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    bank.attempt(o.job.number).state = 'paid';
    await poll(o);
    const updated = await resize(o, 2000);
    await poll(updated);
    const summary = await api.summary(code, false);
    checkTotals(summary, 2000, 2300);
    assert.equal(summary.canPay, false);
    assert.ok(!summary.ticket);
    assert.equal(await link(updated), undefined);
    assert.equal(bank.registrations().length, 1);
    assert.ok(bank.calls.every(c => ['register', 'getOrderStatusExtended'].includes(c.op)));
    const events = await db.query("SELECT note FROM order_events WHERE order_id=$1 AND source='sber' AND note LIKE 'Переплата%'", [o.id]);
    assert.equal(events.rowCount, 1);
  });

  await scenario('После частичного возврата сайт не запрашивает возвращённую сумму заново', async ctx => {
    const { api, order, bank, poll, link, status } = ctx;
    const o = await order();
    await api.tick();
    const { code } = await link(o);
    bank.attempt(o.job.number).state = 'paid';
    await poll(o);
    bank.attempt(o.job.number).state = 'partial';
    await poll(o);
    const summary = await api.summary(code, false);
    checkTotals(summary, 2300, 2000);
    assert.equal(summary.canPay, false);
    assert.ok(!summary.ticket);
    assert.equal((await status(o)).state, 'partial');
    const attempt = await first('SELECT refunded_kopecks FROM order_payment_links WHERE code=$1', [code]);
    assert.equal(Number(attempt.refunded_kopecks), 300);
    assert.equal(bank.registrations().length, 1);
  });

  for (const [reason, paid, credits] of [
    ['В 1С другая сумма оплаты', 500],
    ['В 1С безналичный перевод той же суммы без идентификатора', 2300],
    ['В 1С другой банковский платёж той же суммы', 2300, [{cash:false,amount:2300,bankId:randomUUID()}]],
    ['В 1С такая же сумма наличными', 2300, [{ cash: true, amount: 2300 }]],
    ['В 1С та же сумма двумя другими платежами', 2300, [{ cash: false, amount: 300 }, { cash: false, amount: 2000 }]],
  ]) {
    await scenario(reason + '. Доплата заблокирована до сверки', async ctx => {
      const { api, order, bank, resize, poll, link } = ctx;
      const o = await order();
      await api.tick();
      const { code } = await link(o);
      const ticket = await offer(api, code);
      bank.attempt(o.job.number).state = 'paid';
      await poll(o);
      const updated = await resize(o, 3000, paid, credits);
      await poll(updated);
      await blocked(api, code, ticket);
      assert.equal((await panel(db, updated, env)).state, 'review');
      assert.equal(await link(updated), undefined);
      assert.equal(bank.registrations().length, 1);
    });
  }
});
