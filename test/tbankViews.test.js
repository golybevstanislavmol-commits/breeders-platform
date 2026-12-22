const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const {html} = require('../src/html');
const {dashboard, detail} = require('../src/payments/tbankViews');
const sber = require('../src/payments/views');

const bill = {
  id:'3df9438f-ce25-4cab-aef0-55c5c3349143', number:'TB-TEST-1', amount:120045,
  state:'pending', created_at:new Date('2026-03-01T22:24:00Z'), checked_at:null,
  expires_at:new Date(Date.now()+30*60*1000),
  payment_id:'12345678901234567', error_code:null, url:'https://pay.tbank.ru/new/test-example',
};
const ctx = {ready:true, token:'test-token', nonce:'one-use'};
const path = '/admin/payments/tbank/' + bill.id;
const normalize = value => String(value).replace(/\s/g,' ');
const card = patch => normalize(detail({...ctx, bill:{...bill, ...patch}}));

test('Без настроек видны только имена переменных и история, операции недоступны', () => {
  const disabled = {...ctx, ready:false};
  for (const view of [dashboard({...disabled, bills:[bill]}), detail({...disabled, bill})]) {
    const text = normalize(view);
    assert.match(text, /Т-Банк · Тестовый контур/);
    assert.match(text, /TBANK_TEST_TERMINAL_KEY/);
    assert.match(text, /TBANK_TEST_PASSWORD/);
    assert.match(text, /TB-TEST-1/);
    assert.doesNotMatch(text, /<form|<input|test-token|one-use|securepay|tbank-copy|pay\.tbank/);
  }
});

test('Новый тестовый платёж принимает только сумму и служебные поля, архив открывается отдельно', () => {
  const text = normalize(dashboard({...ctx, bills:[bill], legacy:html`<form action="/admin/payments/new"></form>`}));
  assert.ok(text.includes('action="/admin/payments/tbank/new" method="post"'));
  assert.ok(text.includes('href="/admin/payments?bank=sber">Архив Сбера'));
  assert.ok(text.includes('href="' + path + '"'));
  assert.match(text, /1 200,45 ₽/);
  assert.match(text, /02\.03\.2026, 01:24 МСК/);
  assert.match(text, /не отправляет СМС и не формирует кассовый чек/);
  assert.doesNotMatch(text, /securepay|TBANK_TEST|action="\/admin\/payments\/new"/);
  assert.deepEqual([...text.matchAll(/<input [^>]*name="(\w+)"/g)].map(m=>m[1]),['token','nonce','amount']);
  assert.match(text, /type="hidden" name="nonce" value="one-use"/);
  assert.match(text, /type="hidden" name="token" value="test-token"/);
  const field = text.match(/<input name="amount"[^>]+>/)[0];
  for (const attr of ['type="number"','min="1.00"','max="10000.00"','step="0.01"','value="10.00"','required'])
    assert.ok(field.includes(attr),attr);
});

test('Активная ссылка на форму банка доступна для перехода и копирования отдельно от сверки', () => {
  const text = card();
  assert.ok(text.includes('href="/admin/payments"'));
  assert.ok(text.includes('href="' + bill.url + '" target="_blank" rel="noreferrer"'));
  assert.ok(text.includes('action="' + path + '/sync" method="post"'));
  assert.ok(text.includes(bill.payment_id));
  assert.match(text, /Ожидает оплаты/);
  assert.match(text, /type="hidden" name="token" value="test-token"/);
  assert.match(text, /type="button" data-tbank-copy>Копировать ссылку<\/button>/);
  assert.match(text, /role="status" data-tbank-feedback>Ссылка действует до/);
  assert.match(text, /src="\/tbank-copy\.js\?v=1" defer/);
  assert.ok(text.includes('readonly data-tbank-url value="' + bill.url + '"'));
  assert.equal(text.match(/data-tbank-url/g).length,1);
  assert.equal(text.match(/<input/g).length,2);
  assert.equal(text.match(/<form/g).length,1);
  assert.doesNotMatch(text.slice(text.indexOf('<form')),/data-tbank|pay\.tbank/);
});

test('Нельзя открыть или скопировать просроченную или непроверенную ссылку', () => {
  for (const expires_at of [null, undefined, new Date(0), new Date('invalid')])
    assert.doesNotMatch(card({expires_at}), /Открыть форму|tbank-copy|data-tbank-url|pay\.tbank/);
  for (const url of [null, 'javascript:alert(1)', 'http://example.org', 'https://example.org/new/test', 'https://user:password@example.org'])
    assert.doesNotMatch(card({url}), /Открыть форму|javascript:|example\.org|tbank-copy|data-tbank-url/);
});

test('Скрипт копирует URL, при отказе выделяет его вручную и скрывает по истечении срока', async () => {
  const source = readFileSync(require.resolve('../public/tbank-copy.js'),'utf8');
  let now = 10, removed = false, focused = false, selected, timer;
  const feedback = {}, actions = {}, written = [];
  const nodes = {
    '[data-tbank-feedback]':feedback,
    '[data-tbank-url]':{
      value:bill.url, focus(){focused=true;}, select(){},
      setSelectionRange(start,end){selected=[start,end];},
    },
    '[data-tbank-copy]':{addEventListener(_,fn){actions.copy=fn;}},
    '[data-tbank-open]':{addEventListener(_,fn){actions.open=fn;}},
  };
  const document = {querySelector:selector=>nodes[selector]};
  nodes['[data-tbank-link]'] = {...document,dataset:{expiresAt:'110'}, remove(){removed=true;}};
  const navigator = {clipboard:{writeText:async value=>written.push(value)}};
  runInNewContext(source,{document,navigator,Date:{now:()=>now},setTimeout(fn,delay){timer=fn; assert.equal(delay,100);}});
  await actions.copy();
  assert.deepEqual(written,[bill.url]);
  assert.equal(feedback.textContent,'Ссылка скопирована.');
  navigator.clipboard.writeText=async()=>{throw new Error('denied');};
  await actions.copy();
  assert.ok(focused);
  assert.deepEqual(selected,[0,bill.url.length]);
  assert.match(feedback.textContent,/вручную/);
  now=110;
  timer();
  assert.ok(removed);
  assert.match(feedback.textContent,/Срок ссылки истёк/);
  navigator.clipboard.writeText=async value=>written.push(value);
  await actions.copy();
  assert.deepEqual(written,[bill.url]);
  let blocked=false;
  actions.open({preventDefault(){blocked=true;}});
  assert.ok(blocked);
});

test('Авторизация и оплата различаются, при других состояниях форма банка недоступна', () => {
  for (const [state, label] of Object.entries({
    starting:'Создаётся', authorized:'Авторизован', paid:'Оплачен', expired:'Срок истёк',
    rejected:'Отклонён', review:'Требует проверки', refunded:'Возвращён', partial:'Частичный возврат',
    reversed:'Оплата отменена', failed:'Ошибка', unknown:'Требует проверки',
  })) {
    const text = card({state});
    assert.ok(text.includes(label), state);
    assert.doesNotMatch(text, /securepay|pay\.tbank|tbank-copy|data-tbank-url|\/(?:approve|refund|cancel|charge|confirm|sms)"/);
  }
  assert.doesNotMatch(card({state:'authorized'}), /Оплачен/);
  assert.match(card({state:'review', checked_at:new Date('2026-03-01T22:29:00Z')}), /01:29 МСК/);
});

test('Подсказка о причине заменяет общий текст проверки и видна при отказе банка', () => {
  const issue='Проверьте настройки терминала.';
  for (const state of ['review','failed']) {
    const text = card({state,issue,error_code:'18'});
    assert.ok(text.includes(issue));
    assert.match(text,/Код ошибки<\/dt><dd>18/);
    assert.doesNotMatch(text,/Проверьте результат в банке/);
  }
  assert.match(card({state:'review',issue:null}),/Проверьте результат в банке/);
  assert.doesNotMatch(card({state:'paid',issue:null}),/Проверьте результат в банке/);
});

test('Номера, подсказка и код ошибки экранируются, полный ответ банка не попадает в HTML', () => {
  const unsafe = '"><img src=x onerror=alert(1)>';
  const text = card({number:unsafe, payment_id:unsafe, error_code:unsafe, issue:unsafe, raw:'private-data'});
  assert.doesNotMatch(text, /<img|private-data/);
  assert.equal(text.match(/&quot;&gt;&lt;img/g).length,4);
});

const old = {
  id:bill.id, number:'SB-TEST', state:'pending', version:2, created_at:bill.created_at,
  snapshot:{amount:12500, delivery:2500, items:[{name:'Товар', price:10000, qty:1}]},
  bonus:250, actions:['issue','retry','cancel','approve','finish','sms','start','sync','receipts'],
};
const archive = {...ctx, archive:true, bill:old, link:'https://example.test/admin/payments/'+old.id+'/pay'};

test('Архив Сбера ведёт к старым карточкам, без создания счетов и подсказок по настройке', () => {
  for (const ready of [true,false]) {
    const text = normalize(sber.dashboard({...archive, ready, bills:[old]}));
    assert.match(text, /<h1>Архив Сбера<\/h1>/);
    assert.ok(text.includes('href="/admin/payments"'));
    assert.ok(text.includes('href="/admin/payments/'+old.id+'"'));
    assert.doesNotMatch(text, /<form|<input|пароль|реквизиты|Создать черновик/i);
  }
  assert.match(normalize(sber.dashboard(archive)), /В архиве нет тестовых заказов/);
});

test('В архивных карточках Сбера разрешены только сверка платежа и проверка чеков', () => {
  for (const state of ['issued','pending','paid','refund_review']) {
    const data = {...archive, bill:{...old,state}};
    for (const view of [sber.detail,sber.payPage]) {
      const text = normalize(view(data));
      assert.ok(text.includes('href="/admin/payments?bank=sber"'));
      assert.deepEqual([...text.matchAll(/<form action="([^"]+)"/g)].map(m=>m[1]),
        ['sync','receipts'].map(action=>'/admin/payments/'+old.id+'/'+action));
      assert.doesNotMatch(text, /\/pay"|Ссылка на оплату|создать заказ|подтвердить возврат/i);
      assert.doesNotMatch(normalize(view({...data,ready:false})), /<form|пароль|\/pay"/);
    }
  }
  assert.doesNotMatch(normalize(sber.detail({...archive, bill:{...old,actions:[]}})), /<form/);
});
