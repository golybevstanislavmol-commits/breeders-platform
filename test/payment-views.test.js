const test = require('node:test');
const assert = require('node:assert/strict');
const { dashboard, detail, payPage } = require('../src/payments/views');

const bill = {
  id:'9b38e084-a3fa-4886-a9c2-48ab2358a8ca', number:'SB-TEST', version:7, state:'issued',
  snapshot:{ items:[{ name:'Тестовый товар', sku:'TEST-1', price:212725, qty:1 }],
    points:100, delivery:35000, amount:237725 },
  created_at:'2026-03-01T22:24:00Z', expires_at:'2026-03-02T22:24:00Z',
  cash:0, bonus:0, refunded:0, restored:0, actions:['start','sms','cancel'],
};
const path = '/admin/payments/' + bill.id;
const link = 'https://www.ligalap.ru' + path + '/pay';
const context = { token:'test-token', ready:true, bill, link };
const render = (overrides = {}) => String(detail({ ...context, bill:{ ...bill, ...overrides } }));

test('Заказ создаётся с тестовой почтой и суммами в рублях, список показывает копейки и московское время', () => {
  const html = String(dashboard({ ...context, nonce:'unique', bills:[bill] })).replace(/\s/g,' ');
  assert.ok(html.includes('action="/admin/payments/new" method="post"'));
  for (const [field, value] of Object.entries({
    nonce:'unique', token:'test-token', price:'2127', points:'100', delivery:'350', email:'buyer@example.com',
  })) assert.match(html, new RegExp('name="' + field + '"[^>]*value="' + value + '"'));
  assert.match(html, /type="hidden" name="email"/);
  assert.ok(html.includes('href="' + path + '"'));
  assert.ok(html.includes('2 377,25 ₽'));
  assert.ok(html.includes('02.03.2026, 01:24 МСК'));
});

test('В админке видна ссылка, для платной СМС нужно подтверждение, причина отмены обязательна', () => {
  const html = render();
  assert.ok(html.includes('href="' + link + '"'));
  assert.doesNotMatch(html, /\/start"/);
  assert.match(html, /\/sms" method="post"[^]*реальную плату[^]*name="checked" value="1" required[^]*Отправить тестовую СМС себе/);
  assert.match(html, /\/cancel" method="post"[^]*name="reason" required pattern="\.\*\\S\.\*"/);
  assert.doesNotMatch(render({ actions:[] }), /<form/);
  assert.doesNotMatch(render({ cancelled:true }), /\/pay"|\/sms"/);
  for (const href of ['javascript:alert(1)', link + '?token=foo', link + '/wrong', 'https://user:pass@site.test' + path + '/pay']) {
    assert.doesNotMatch(String(detail({ ...context, link:href })), /Открыть страницу оплаты|\/sms"/);
  }
});

test('Переход в банк доступен только на странице оплаты, форма не собирает личных данных', () => {
  const html = String(payPage(context));
  assert.ok(html.includes('action="' + path + '/start" method="post"'));
  assert.match(html, /тестовую карту/);
  assert.deepEqual([...html.matchAll(/<input type="hidden" name="(\w+)" value="([^"]+)"/g)].map(m => m.slice(1)),
    [['token','test-token'],['version','7']]);
  assert.equal(html.match(/<input/g).length, 2);
  for (const change of [{ ready:false },{ bill:{ ...bill, cancelled:true } },{ bill:{ ...bill, actions:[] } }]) {
    assert.doesNotMatch(String(payPage({ ...context, ...change })), /\/start"/);
  }
});

test('Сверка и возврат разделены, подтверждение требует выбора операции и флажка', () => {
  const html = render({
    state:'refund_review', cancelled:true, actions:['approve','sync','receipts'], reason:'Ошибка состава',
    cash:200000, bonus:37725, order_id:'bank-1',
  }).replace(/\s/g,' ');
  for (const text of ['2 000 ₽','377,25 ₽','Ошибка состава','autoRefund','bank-1','/sync"','/receipts"']) {
    assert.ok(html.includes(text), text);
  }
  assert.match(html, /\/approve" method="post".*select name="operation" required.*value="reverse".*value="refund".*name="checked" value="1" required/);
  assert.doesNotMatch(html, /\/finish"|\/start"|\/sms"|name="reason"/);
  assert.match(render({ state:'paid', actions:['finish'] }), /\/finish"/);
  assert.doesNotMatch(render({ state:'paid', actions:[] }), /\/finish"/);
});

test('Статусы чеков расшифрованы, для СберСпасибо с платной доставкой указана причина блокировки', () => {
  const html = render({ state:'paid', actions:['receipts'], bonus:1000, cash:236725,
    receipt_status:[0,1,2,3,4,5,6].map(status => ({ status, type:'sell', id:'check-' + status })) });
  assert.match(html, /Реквизиты заданы/);
  assert.match(html, /нужна разбивка бонусов СберСпасибо/);
  assert.doesNotMatch(html, /\/finish"/);
  ['Неизвестно','Ждёт отправки','Ждёт результата','Готов','Ошибка','Ошибка','Ошибка'].forEach(
    (label, i) => assert.ok(html.includes(label + ' · ' + i)));
  assert.doesNotMatch(render({ state:'paid', actions:['finish'], bonus:1000, snapshot:{ ...bill.snapshot, delivery:0 } }),
    /нужна разбивка/);
});

test('Шаблон экранирует поля заказа, ответ банка и журнал', () => {
  const x = '"><img src=x onerror=alert(1)>';
  const html = String(detail({
    ...context, token:x, events:[{ action:x, state:x, actor_id:x, reason:x }],
    bill:{ ...bill, number:x, order_id:x, error:x, reason:x, shape:[x],
      receipt_status:[{ type:x, status:x, id:x }], snapshot:{ ...bill.snapshot, items:[{ name:x, sku:x, qty:1, price:100 }] } },
  }));
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&quot;&gt;&lt;img/);
});
