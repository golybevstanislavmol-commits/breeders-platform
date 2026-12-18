const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const tls = require('node:tls');
const { X509Certificate } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { configured, createGateway, inspectStatus, statusShape, validForm } = require('../src/payments/gateway');

const env = { SBER_TEST_USERNAME: 'example-user', SBER_TEST_PASSWORD: 'example-pass' };
const orderId = 'a67b0ced-c9a4-4cfb-bce3-b9595afaafc1';
const another = 'a67b0ced-c9a4-4cfb-bce3-b9595afaafc2';
const orderNumber = 'shop-00001-1';
const amount = 237700;
const expected = { orderId, orderNumber, amount };
const origin = 'https://ecomtest.sberbank.ru';
const formUrl = origin + '/pp/pay_ru?orderId=' + orderId;
const paid = {
  errorCode: '0', actionCode: 0, orderStatus: 2, orderNumber, amount, currency: '643',
  attributes: [{ name: 'mdOrder', value: orderId }],
  paymentAmountInfo: { approvedAmount: amount, depositedAmount: amount, refundedAmount: 0, paymentState: 'DEPOSITED' },
};
const withInfo = (patch, extra = {}) => ({ ...paid, ...extra, paymentAmountInfo: { ...paid.paymentAmountInfo, ...patch } });
const success = { errorCode: '0' };
const mock = response => createGateway(env, async () => Response.json(response));
const unknown = { code: 'unknown' };

test('Без тестовых реквизитов и при неизвестном методе сетевого запроса нет', async () => {
  let calls = 0;
  const request = async () => { calls++; };
  assert.equal(configured(env), true);
  for (const settings of [{}, { ...env, SBER_TEST_USERNAME: '' }, { ...env, SBER_TEST_PASSWORD: ' ' }]) {
    assert.equal(configured(settings), false);
    await assert.rejects(createGateway(settings, request).call('register', {}), unknown);
  }
  const gateway = createGateway(env, request);
  for (const fn of ['register.do', 'constructor', '__proto__', 'https://example.org/', 'register/../reverse']) {
    await assert.rejects(gateway.call(fn, {}), unknown);
  }
  await assert.rejects(gateway.call('reverse', { orderId: 'broken' }), unknown);
  assert.equal(calls, 0);
});

test('У тестового банка и его кассы разные пути, суффиксы и форматы успеха', async () => {
  const cases = [
    ['register', 'v1/register.do', { ...success, orderId, formUrl }],
    ['getOrderStatusExtended', 'v1/getOrderStatusExtended.do', paid],
    ['decline', 'v1/decline.do', success],
    ['reverse', 'v1/reverse.do', success],
    ['refund', 'v1/refund.do', success],
    ['autoRefund', 'v1/autoRefund', success],
    ['doReceipt', 'ofd/v1/doReceipt', { message: 'Успешно', orderId }],
    ['getReceiptStatus', 'ofd/v1/getReceiptStatus', { orderId, receipts: [] }],
    ['retryReceipt', 'ofd/v1/retryReceipt', { message: 'Успешно', retryResult: [] }],
  ];
  for (const [operation, path, result] of cases) {
    const calls = [];
    const gateway = createGateway(env, async (...args) => { calls.push(args); return Response.json(result); });
    const data = { userName: 'wrong', password: 'wrong', orderNumber, jsonParams: { missing: null }, amount };
    assert.deepEqual(await gateway.call(operation, data), result);
    assert.equal(calls.length, 1);
    const [[url, options]] = calls;
    assert.equal(url, origin + '/ecomm/gw/partner/api/' + path);
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(options.body), {
      userName: env.SBER_TEST_USERNAME, password: env.SBER_TEST_PASSWORD, orderNumber, jsonParams: {}, amount,
    });
  }
});

test('Форма ограничена тестовым шлюзом и выданным им номером заказа', async () => {
  assert.equal(validForm(formUrl, orderId), true);
  for (const url of [null, 'javascript:1', 'https://epay.sberbank.ru/pp/pay_ru?orderId=' + orderId,
    formUrl.replace('https:', 'http:'), formUrl.replace('.ru/', '.ru.example.com/'),
    formUrl.replace('ecomtest', 'user:pass@ecomtest'), formUrl.replace('/pp/', '/pp/../'),
    formUrl + '&orderId=' + orderId, formUrl.replace(orderId, another), formUrl + '\r\n']) {
    assert.equal(validForm(url, orderId), false);
    await assert.rejects(mock({ ...success, orderId, formUrl: url }).call('register', {}), unknown);
  }
  assert.equal(validForm(formUrl.replace(orderId, 'bad'), 'bad'), false);
  await assert.rejects(mock({ ...success, formUrl }).call('register', {}), unknown);
  await assert.rejects(mock({ ...success, orderId, formUrl, orderNumber: 'other' }).call('register', { orderNumber }), unknown);
  await assert.rejects(mock({ orderId: another, receipts: [] }).call('getReceiptStatus', { orderId }), unknown);
});

test('Сетевые ошибки, редиректы и неоднозначные ответы не повторяются и не раскрывают данные', async () => {
  for (const [response, code = 'unknown'] of [
    [new Error('example-pass')], [new Response('example-pass')],
    [Response.json(success, { status: 500 })], [{ redirected: true, ok: true, status: 200, json: () => success }],
    [Response.json({})], [Response.json({ errorCode: 'example-pass' })],
    [Response.json({ errorCode: 5, errorMessage: 'example-pass' }), '5'],
    [Response.json({ errorCode: '1', errorMessage: 'example-pass' }), '1'],
  ]) {
    let calls = 0;
    const gateway = createGateway(env, async () => {
      calls++;
      if (response instanceof Error) throw response;
      return response;
    });
    await assert.rejects(gateway.call('refund', { orderId, amount }), err => {
      assert.equal(err.code, code);
      assert.doesNotMatch(err.stack + JSON.stringify(err), /example-pass|example-user/);
      return true;
    });
    assert.equal(calls, 1);
  }
});

test('Ошибки доверия и таймаута различаются без передачи сообщений банка', async () => {
  for (const [cause, code] of [
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'tls'], ['ERR_TLS_CERT_ALTNAME_INVALID', 'tls'],
    ['CERT_HAS_EXPIRED', 'tls'], ['ETIMEDOUT', 'timeout'], ['UND_ERR_CONNECT_TIMEOUT', 'timeout'],
    ['ECONNRESET', 'unknown'],
  ]) {
    const gateway = createGateway(env, async () => { throw new Error('example-pass', { cause: { code: cause } }); });
    await assert.rejects(gateway.call('reverse', { orderId, amount }), { code });
  }
});

test('Дополнительный CA привязан к запросу на ecomtest, TLS проверяется и редиректы отклоняются', async t => {
  const calls = [];
  let status = 200, response = Buffer.from(JSON.stringify(success));
  t.mock.method(https, 'request', (url, options, handle) => {
    const req = new EventEmitter();
    req.end = body => {
      calls.push({ url, options, body });
      handle(Object.assign(Readable.from([response]), { statusCode: status }));
    };
    return req;
  });
  const opts = { ...env, SBER_TEST_CA_PEM: tls.rootCertificates[0].replaceAll('\n', '\\n') };
  const gateway = createGateway(opts);
  await assert.rejects(createGateway({ ...env, SBER_TEST_CA_PEM: 'invalid' }).call('refund', { orderId, amount }), { code: 'tls' });
  assert.equal(calls.length, 0);
  assert.deepEqual(await gateway.call('refund', { orderId, amount }), success);
  const { url, options, body } = calls[0];
  assert.equal(url, origin + '/ecomm/gw/partner/api/v1/refund.do');
  assert.equal(JSON.parse(body).orderId, orderId);
  assert.equal(options.method, 'POST');
  assert.equal(options.agent, false);
  assert.equal(options.ca.length, tls.rootCertificates.length + 1);
  assert.equal(new X509Certificate(options.ca.at(-1)).fingerprint256, new X509Certificate(tls.rootCertificates[0]).fingerprint256);
  assert.equal(options.checkServerIdentity, tls.checkServerIdentity);
  assert.equal(options.rejectUnauthorized, true);
  assert.equal(options.minVersion, 'TLSv1.2');
  assert.ok(options.signal instanceof AbortSignal);
  status = 302;
  await assert.rejects(gateway.call('refund', { orderId, amount }), unknown);
  status = 200;
  response = Buffer.from(' '.repeat(2 * 1024 * 1024) + JSON.stringify(success));
  await assert.rejects(gateway.call('refund', { orderId, amount }), unknown);
  assert.equal(calls.length, 3);
  assert.deepEqual(await createGateway(opts, async () => Response.json(success)).call('refund', { orderId, amount }), success);
  assert.equal(calls.length, 3);
});

test('Сверка обычной оплаты по номеру банка и восстановление идентификатора после потери ответа', () => {
  const result = { state: 'paid', cash: amount, bonus: 0, refunded: 0 };
  assert.deepEqual(inspectStatus(paid, expected), result);
  assert.deepEqual(inspectStatus({ ...paid, attributes: undefined }, expected), result);
  assert.deepEqual(inspectStatus(paid, { orderNumber, amount }), { ...result, orderId });
  assert.equal(inspectStatus({ ...paid, attributes: undefined }, { orderNumber, amount }).state, 'review');
});

test('Чужие, неполные и противоречивые ответы нельзя принимать за оплату', () => {
  for (const row of [null, {}, { ...paid, orderId: another }, { ...paid, mdOrder: another },
    { ...paid, attributes: [...paid.attributes, { name: 'mdOrder', value: another }] },
    { ...paid, amount: amount - 1 }, { ...paid, currency: '840' }, { ...paid, orderNumber: 'other' },
    { ...paid, actionCode: 1 }, { ...paid, errorCode: '5' }, { ...paid, orderStatus: 0 }, { ...paid, success: false },
    { ...paid, paymentAmountInfo: undefined }, withInfo({ depositedAmount: amount - 1 }),
    withInfo({ refundedAmount: -1 }), withInfo({ paymentState: 'APPROVED' }), withInfo({ depositedAmount: '237700' }),
    withInfo({ refundedAmount: 0.1 }), withInfo({ refundedAmount: amount + 1 }), withInfo({ bonusAmount: 50000 }),
    withInfo({ reversedAmount: amount }),
    { ...paid, loyaltyOperations: [{ serviceName: 'sbrf_spasibo', bonusBalance: 100 }] },
  ]) assert.equal(inspectStatus(row, expected).state, 'review');
});

test('Ожидание, удержание, отклонение и отмена не означают оплату', () => {
  for (const [orderStatus, paymentState, state] of [
    [0, 'CREATED', 'pending'], [1, 'APPROVED', 'pending'], [5, undefined, 'pending'],
    [6, 'DECLINED', 'expired'], [3, 'REVERSED', 'reversed'], [9, undefined, 'review'],
  ]) {
    const row = withInfo({ depositedAmount: 0, paymentState }, { orderStatus, actionCode: orderStatus === 6 ? -2007 : 0 });
    assert.equal(inspectStatus(row, expected).state, state);
  }
});

test('СберСпасибо и денежная часть должны сходиться, возврат проверяется отдельно по каждой части', () => {
  const bonus = 50000, cash = amount - bonus;
  const loyalty = { serviceName: 'sbrf_spasibo', depositedAmount: bonus, refundedAmount: 0 };
  const mixed = withInfo({ approvedAmount: cash, depositedAmount: cash }, { loyaltyOperations: [loyalty] });
  assert.deepEqual(inspectStatus(mixed, expected), { state: 'paid', cash, bonus, refunded: 0 });
  assert.equal(inspectStatus({ ...mixed, loyaltyOperations: [] }, expected).state, 'review');
  assert.equal(inspectStatus({ ...mixed, loyaltyOperations: [loyalty, loyalty] }, expected).state, 'review');
  const partial = { ...mixed, paymentAmountInfo: { ...mixed.paymentAmountInfo, refundedAmount: 10000 },
    loyaltyOperations: [{ ...loyalty, refundedAmount: 1000 }] };
  assert.deepEqual(inspectStatus(partial, expected), { state: 'partial', cash, bonus, refunded: 11000 });
  const full = { ...mixed, orderStatus: 4, paymentAmountInfo: { ...mixed.paymentAmountInfo, paymentState: 'REFUNDED', refundedAmount: cash },
    loyaltyOperations: [{ ...loyalty, refundedAmount: bonus }] };
  assert.deepEqual(inspectStatus(full, expected), { state: 'refunded', cash, bonus, refunded: amount });
  full.loyaltyOperations[0].refundedAmount++;
  assert.equal(inspectStatus(full, expected).state, 'review');
  const ordinary = withInfo({ paymentState: 'REFUNDED', refundedAmount: amount }, { orderStatus: 4 });
  assert.deepEqual(inspectStatus(ordinary, expected), { state: 'refunded', cash: amount, bonus: 0, refunded: amount });
});

test('Диагностика содержит только названия разрешённых полей', () => {
  assert.deepEqual(statusShape({ orderNumber, cardAuthInfo: { amount }, [orderId]: 'x',
    loyaltyOperations: [{ serviceName: 'example', depositedAmount: amount, customer: 'private' }] }),
  ['loyaltyOperations[]', 'loyaltyOperations[].depositedAmount', 'loyaltyOperations[].serviceName', 'orderNumber']);
});
