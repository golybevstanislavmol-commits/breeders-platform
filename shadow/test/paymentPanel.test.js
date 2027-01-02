'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { paymentPanel } = require('../dist/server.cjs');

const controls = {
  action: '/orders/42/payment', token: 'csrf-test', proof: 'order-proof', sync: true,
  checked: 'Проверено в 15:00', message: 'Статус <обновлён>',
  buyer:'Покупатель · …0001'
};
const offer = {
  url: 'https://example.test/p/42', expiresAt: Date.now() + 60_000,
  balance: {due: '300 ₽', expires: '15:01'}, nonce: 'payment-nonce'
};

test('Проверка и отправка СМС разнесены, доступен только покупатель, номер не уходит в форму', () => {
  const html = paymentPanel({...offer, staff: true, controls});
  assert.match(html, /nonce="payment-nonce" src="\/paymentClient.js/);
  assert.match(html, /Статус &lt;обновлён&gt;/);
  assert.match(html, /<details class="oc-payment">/);
  const forms = html.match(/<form\b[^>]*>[\s\S]*?<\/form>/g);
  assert.equal(forms.length, 2);
  for (const form of forms) {
    assert.match(form, /method="post"/);
    assert.ok(form.includes('action="' + controls.action + '"'));
    assert.match(form, /name="token" value="csrf-test"/);
    assert.match(form, /name="proof" value="order-proof"/);
    assert.ok(!form.includes(offer.url));
  }
  assert.match(forms[0], /<button (?=[^>]*name="action")(?=[^>]*value="sync")/);
  assert.doesNotMatch(forms[0], /recipient|СМС/);
  assert.match(forms[1], /<button (?=[^>]*name="action")(?=[^>]*value="sms")/);
  assert.match(forms[1], /name="recipient" value="buyer"/);
  assert.doesNotMatch(forms[1], /type="radio"|Получатель/);
});

test('Один контакт показывается до подтверждения. Отправка скрыта без контакта, ссылки или прав', () => {
  const only = paymentPanel({...offer, staff: true, controls: {...controls, buyer: controls.buyer}});
  assert.match(only, /name="recipient" value="buyer"/);
  assert.match(only, /Покупатель · …0001/);
  assert.doesNotMatch(only, /type="radio"/);
  const none = paymentPanel({...offer, staff: true, controls: {...controls, buyer: undefined, message: undefined}});
  assert.doesNotMatch(none, /recipient|Отправить СМС|Подтвердить отправку/);
  assert.match(none, /Отправка СМС недоступна/);
  assert.match(none, /data-tbank-copy/);
  const status = paymentPanel({staff: true, controls});
  assert.match(status, /Проверить оплату/);
  assert.doesNotMatch(status, /data-tbank|СМС|recipient/);
  const customer = paymentPanel({...offer, staff: false, controls});
  assert.match(customer, /Перейти к оплате/);
  assert.doesNotMatch(customer, /<form|paymentClient|СМС|Проверить оплату|csrf-test|order-proof|…0001|…0002/);
});

test('При двух контактах выбирается один адресат СМС, по умолчанию покупатель', () => {
  const both = {...controls, recipient:'Получатель · …0002'};
  const html = paymentPanel({...offer, staff:true, controls:both});
  assert.match(html, /<legend>Кому отправить ссылку<\/legend>/);
  assert.match(html, /Покупатель · …0001/);
  assert.match(html, /Получатель · …0002/);
  const options = html.match(/<input [^>]*name="recipient"[^>]*>/g);
  assert.equal(options.length, 2);
  assert.ok(options.every(x => x.includes('type="radio"')));
  assert.match(options[0], /value="buyer"/);
  assert.match(options[0], /checked/);
  assert.match(options[1], /value="recipient"/);
  assert.doesNotMatch(options[1], /checked/);
  assert.equal(paymentPanel({...offer,staff:true,controls:both,preview:true}),html);
  for (const props of [{controls:{...both,proof:undefined}}, {staff:false}])
    assert.doesNotMatch(paymentPanel({...offer, staff:true, controls:both, ...props}),
      /Получатель · …0002|Покупатель · …0001|name="recipient"|Подтвердить отправку/);
});
