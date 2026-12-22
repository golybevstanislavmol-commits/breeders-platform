const test = require('node:test');
const assert = require('node:assert/strict');
const { paymentURL } = require('../src/payments/tbankURL');

const id = '1a475df2-3dc3-4d2e-ae6c-e9c78d9b6381';
const form = 'https://pay.tbank.ru/new/Wq1-o_a';

test('Т-Банк принимает исходную ссылку формы по правилам её домена', () => {
  for (const url of [
    form,
    form + '/?language=en&theme=light',
    'https://pay.tbank-online.com/new/abc-123?theme=dark&language=ru',
    'https://pay.tinkoff.ru/new/' + id,
    'https://securepay.tinkoff.ru/rest/Authorize/A_B-2',
    'https://securepay.tbank.ru/rest/Authorize/' + id + '/',
    'https://securepayments.tinkoff.ru/' + id + '?language=ru',
    'https://securepayments.tbank.ru/' + id.toUpperCase() + '/',
  ]) assert.equal(paymentURL(url), url);
});

test('Т-Банк отклоняет другие домены, адреса API и подмену пути', () => {
  for (const url of [
    null, {}, '', '/', 'https:', form + 'a'.repeat(2048),
    'http://pay.tbank.ru/new/id', 'https://other.pay.tbank.ru/new/id',
    'https://pay.tbank.ru.example/new/id', 'https://pay.tbank-online.com.example/new/id',
    'https://pay.tbank.ru@other.ru/new/id', 'https://user@pay.tbank.ru/new/id',
    'https://pay.tbank.ru:444/new/id', 'https://pay.tbank.ru./new/id',
    'https://securepayments.tinkoff.ru/checkout', 'https://securepayments.tbank.ru/new/' + id,
    'https://securepayments.tinkoff.ru/' + id + '/other', 'https://pay.tbank.ru/' + id,
    'https://securepay.tinkoff.ru/v2/Init', 'https://pay.tbank-online.com/redirect',
    'https://pay.tbank.ru/other/../new/id', 'https://pay.tbank.ru/%2e%2e/new/id',
    form + '/..', form + '%2fabc', form + '\\abc', form + '\n', form + '#', form + '#other',
  ]) assert.equal(paymentURL(url), null, String(url));
});

test('Т-Банк допускает только однозначный язык и тему без перенаправлений', () => {
  for (const query of [
    'redirect=https://example.org', 'theme=dark&next=https://example.org',
    'language=ru&language=en', 'theme=dark&theme=dark', 'language=de',
    'theme=light%26redirect%3Dabc', 'theme=dark#redirect', 'language=ru&',
  ]) assert.equal(paymentURL(form + '?' + query), null, query);
});
