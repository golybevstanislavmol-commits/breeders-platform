const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrderGateway, liveForm, diagnostic } = require('../src/payments/gateway');
const { russianRootFingerprint } = require('../src/payments/bankTransport');
const { X509Certificate } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const https = require('node:https');
const tls = require('node:tls');
const { expiry, registration, verifyCallback } = require('../src/payments/sberRegistration');

const env = {
  PUBLIC_URL: 'https://shop.example/', SESSION_SECRET: 'test-only-secret',
  SBER_ORDER_LINKS: '1', SBER_PROD_USERNAME: 'example-user', SBER_PROD_PASSWORD: 'example-pass',
};
const link = {
  order_id: 46, bank_number: '00УТ-019570', amount_kopecks: '657550',
  code: 'qwerty-1234567890_AbCd', expires_at: new Date('2031-01-01T20:59:59Z'),
};
const orderId = 'a67b0ced-c9a4-4cfb-bce3-b9595afaafc1';
const formUrl = 'https://epay.sberbank.ru/pp/pay_ru?orderId=' + orderId;
const callback = data => new URL(data.dynamicCallbackUrl).pathname.split('/').at(-1);

test('Рабочий Сбер использует проверенный корень независимо от тестовой среды', async t => {
  let calls=0;
  t.mock.method(https,'request',(url,options,handle)=>{
    const req=new EventEmitter();
    calls++;
    assert.equal(url,'https://epay.sberbank.ru/ecomm/gw/partner/api/v1/register.do');
    assert.equal(options.rejectUnauthorized,true);
    assert.equal(options.checkServerIdentity,tls.checkServerIdentity);
    assert.equal(new X509Certificate(options.ca.at(-1)).fingerprint256,russianRootFingerprint);
    req.end=body=>{
      assert.equal(JSON.parse(body).orderNumber,link.bank_number);
      handle(Object.assign(Readable.from([Buffer.from(JSON.stringify({errorCode:'0',orderId,formUrl}))]),{statusCode:200}));
    };
    return req;
  });
  const request=registration(link,env);
  for (const SBER_TEST_CA_PEM of [undefined,'invalid',tls.rootCertificates[0]]) {
    assert.equal((await createOrderGateway({...env,SBER_TEST_CA_PEM}).call('register',request)).formUrl,formUrl);
  }
  await assert.rejects(createOrderGateway({...env,SBER_PROD_CA_PEM:'invalid'}).call('register',request),{code:'tls'});
  assert.equal(calls,3);
});

test('Отсутствие заказа подтверждается только явным ответом по его номеру', async () => {
  const data={orderNumber:link.bank_number,language:'ru'};
  const missing={errorCode:'5',errorMessage:'Заказ не найден'};
  for (const [patch,reason='bank_rejected',name='getOrderStatusExtended',body=data] of [
    [{},'order_not_found'],
    [{attributes:[]},'order_not_found'],
    [{attributes:null}], [{attributes:{}}], [{attributes:[{}]}], [{attributes:[],orderStatus:0}],
    [{attributes:[],errorMessage:'Терминал не найден в системе'}],
    [{errorCode:5,errorMessage:'Заказ не найден.'},'order_not_found'],
    [{errorMessage:'Доступ запрещен'},'access_denied'],
    [{errorMessage:'Мерчант не найден в системе'}], [{errorMessage:'Терминал не найден в системе'}],
    [{errorMessage:'Заказ не найден, подробности'}], [{errorMessage:undefined}], [{errorCode:7}],
    [{orderId}], [{orderStatus:0}], [{amount:657550}], [{attributes:[{name:'mdOrder',value:orderId}]}],
    [{paymentAmountInfo:{depositedAmount:657550}}], [{},'bank_rejected','getOrderStatusExtended',{orderId}],
    [{},'bank_rejected','register',registration(link,env)],
  ]) {
    const gateway=createOrderGateway(env,async()=>Response.json({...missing,...patch}));
    await assert.rejects(gateway.call(name,body),err=>diagnostic(err).reason===reason);
  }
});

test('Диагностика различает ошибки транспорта и формы без данных запроса и ответа', async () => {
  const privateText='secret-bank-payload';
  for (const [response,reason] of [
    [new Response(privateText,{status:429}),'http_429'],
    [new Response(privateText),'invalid_json'],
    [Response.json({errorCode:0,orderId,formUrl:privateText}),'invalid_form'],
    [Response.json({errorCode:0,orderId:privateText,formUrl}),'invalid_id'],
    [Response.json({errorCode:5,errorMessage:privateText}),'bank_rejected'],
    [Response.json({errorCode:0,orderId,orderNumber:privateText,formUrl}),'number_mismatch'],
  ]) {
    const bank=createOrderGateway(env,async()=>response);
    await assert.rejects(bank.call('register',registration(link,env)),err=>{
      assert.equal(diagnostic(err).reason,reason);
      assert.doesNotMatch(JSON.stringify(err)+err.stack,/secret-bank-payload|example-pass|example-user/);
      return true;
    });
  }
  assert.deepEqual(diagnostic({code:privateText,reason:privateText}),{code:'unknown',reason:'unknown'});
});

test('Срок ссылки заканчивается в 23:59:59 МСК через семь календарных дней', () => {
  for (const [now, end] of [
    ['2030-12-24T20:59:59.999Z', '2030-12-31'],
    ['2030-12-24T21:00:00.000Z', '2031-01-01'],
    ['2032-02-22T10:30:00.000Z', '2032-02-29'],
  ]) {
    const start = new Date(now);
    const expires = expiry(start);
    assert.equal(start.toISOString(), now);
    assert.equal(expires.toISOString(), end + 'T20:59:59.000Z');
    assert.equal(registration({ ...link, expires_at: expires }, env).expirationDate, end + 'T23:59:59');
  }
});

test('Регистрация передаёт только платёжные параметры и корректную почту покупателя при наличии', () => {
  const data = registration({ ...link, phone: 'not-sent', items: ['not-sent'] }, env);
  const token = callback(data);
  assert.deepEqual(data, {
    orderNumber: '00УТ-019570', amount: 657550, currency: '643', expirationDate: '2031-01-01T23:59:59',
    returnUrl: 'https://shop.example/pay/result#' + link.code,
    dynamicCallbackUrl: 'https://shop.example/api/sber/orders/' + token,
  });
  const email = 'buyer+order@example.org';
  assert.deepEqual(registration({ ...link, amount_kopecks: 657550, buyer_email: ' ' + email + ' ' }, env),
    { ...data, email });
  for (const buyer_email of ['', null, 5, 'bad', 'a @example.org', 'а@example.org', 'a'.repeat(127) + '@t.ru']) {
    assert.deepEqual(registration({ ...link, buyer_email }, env), data);
  }
});

test('У каждой попытки свой callback, подмена номера, подписи или ключа отклоняется', () => {
  const first = callback(registration(link, env));
  const nextNumber = link.bank_number + '-2';
  const second = callback(registration({ ...link, bank_number: nextNumber }, env));
  assert.equal(verifyCallback(first, env), link.bank_number);
  assert.equal(verifyCallback(second, { ...env, SBER_ORDER_LINKS: '0' }), nextNumber);
  assert.equal(verifyCallback(first, { SESSION_SECRET: 'rotated' }), null);
  assert.equal(verifyCallback(first, {}), null);
  const [number, signature] = first.split('.');
  for (const invalid of [null, [first], '', first + '=', first.slice(1), first + '\n', 'x'.repeat(3000),
    number + '.' + second.split('.')[1], second.split('.')[0] + '.' + signature]) {
    assert.equal(verifyCallback(invalid, env), null);
  }
});

test('Регистрация отклоняет некорректный номер, сумму, код, срок и настройки сайта', () => {
  for (const patch of [
    { bank_number: 'A'.repeat(37) }, { bank_number: 'a\nb' }, { bank_number: ' ' },
    { code: 'unsafe#' }, { code: link.code + '?' }, { expires_at: new Date(NaN) },
    ...[0, -1, 1.2, '1e2', '21.0', '1000000000000', [100]].map(amount_kopecks => ({ amount_kopecks })),
  ]) assert.throws(() => registration({ ...link, ...patch }, env));
  for (const patch of [
    { SESSION_SECRET: '' }, { PUBLIC_URL: 'http://shop.example' }, { PUBLIC_URL: 'https://user@shop.example' },
  ]) assert.throws(() => registration(link, { ...env, ...patch }));
});

test('Сбер получает register и decline только при явном включении, проверка доступна всегда', async () => {
  const data = registration(link, env);
  for (const flag of [undefined, '0', 'true', 1, '1']) {
    const requests = [];
    const bank = createOrderGateway({ ...env, SBER_ORDER_LINKS: flag }, async (url, options) => {
      requests.push({ url, method: options.method, redirect: options.redirect, body: JSON.parse(options.body) });
      return Response.json(url.endsWith('/register.do') ? { errorCode: '0', orderId, formUrl } : { errorCode: '0' });
    });
    const expected = [];
    const expectRequest = (name, payload) => expected.push({
      url: 'https://epay.sberbank.ru/ecomm/gw/partner/api/v1/' + name + '.do', method: 'POST', redirect: 'error',
      body: { ...payload, userName: env.SBER_PROD_USERNAME, password: env.SBER_PROD_PASSWORD },
    });
    for (const op of ['reverse', 'refund', 'autoRefund', 'registerPreAuth', '__proto__']) {
      await assert.rejects(bank.call(op, { orderId }));
    }
    if (flag === '1') {
      assert.equal((await bank.call('register', data)).formUrl, formUrl);
      expectRequest('register', data);
      await bank.call('decline', { orderId });
      expectRequest('decline', { orderId });
    } else {
      await assert.rejects(bank.call('register', data));
      await assert.rejects(bank.call('decline', { orderId }));
    }
    await bank.call('getOrderStatusExtended', { orderId });
    expectRequest('getOrderStatusExtended', { orderId });
    assert.deepEqual(requests, expected);
  }
});

test('Подмена формы банка отклоняется без повторного вызова register', async () => {
  assert.equal(liveForm(formUrl, orderId), true);
  assert.equal(liveForm('https://payeko.ru/new/pay_ru?orderId=' + orderId, orderId), true);
  const data = registration(link, env);
  for (const invalid of [formUrl + '#', formUrl + '&orderId=' + orderId, formUrl.replace('epay.', 'other.'),
    formUrl.replace('/pp/', '/pp/../pp/'), formUrl.replace('epay.', 'user@epay.'), formUrl.replace('afc1', 'afc2')]) {
    let calls = 0;
    const bank = createOrderGateway(env, async () => {
      calls++;
      return Response.json({ errorCode: '0', orderId, formUrl: invalid });
    });
    await assert.rejects(bank.call('register', data), { code: 'unknown' });
    assert.equal(calls, 1);
  }
});
