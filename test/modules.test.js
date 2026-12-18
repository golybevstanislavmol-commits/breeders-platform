const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { inventory, markdown } = require('../scripts/routes');
const { checkRelease } = require('../scripts/check-release');
const { sessionSecret, useDemoCatalog } = require('../src/config');

test('Список маршрутов соответствует документации, у закрытых страниц есть проверка прав', () => {
  const calls = inventory();
  const guards = new Map();
  for (const [method, path, chain] of calls) {
    const direct = chain.split(',');
    const inherited = [...guards].filter(([base]) => path === base || path.startsWith(base + '/')).flatMap(([,f]) => f);
    if (method === 'use') {
      guards.set(path, [...(guards.get(path) || []), ...direct]);
      continue;
    }
    const role = path.split('/')[1];
    const expected = { admin:'admin', manager:'auth', app:'auth' }[role];
    if (expected) assert.ok([...direct, ...inherited].includes(expected), method + ' ' + path);
  }
  assert.equal(markdown(calls), readFileSync(join(__dirname, '../docs/routes.md'), 'utf8'),
    'Изменились адреса, порядок или проверки доступа. Проверьте изменения и выполните npm run routes');
});

test('Рабочий запуск без секрета запрещён, демонстрационный каталог доступен только локально', () => {
  const prod = { NODE_ENV:'production' };
  for (const value of ['', undefined, ' ', 'dev-secret-change-me']) {
    assert.throws(() => sessionSecret({ ...prod, SESSION_SECRET:value }), /SESSION_SECRET/);
  }
  assert.throws(() => sessionSecret({RAILWAY_ENVIRONMENT_ID:'test'}), /SESSION_SECRET/);
  assert.equal(useDemoCatalog(prod, ''), false);
  assert.equal(useDemoCatalog({ RAILWAY_ENVIRONMENT_ID:'example' }, null), false);
  assert.equal(useDemoCatalog({ NODE_ENV:'test' }, ''), true);
  assert.equal(useDemoCatalog({}, 'https://example.invalid'), false);
});

const env = { NODE_ENV:'production', SESSION_SECRET:'test-value', PUBLIC_URL:'https://example.invalid',
  DATABASE_URL:'postgres://localhost/example', SMSC_LOGIN:'test-sms', SMSC_PASSWORD:'test-sms', ONEC_ODATA_URL:'https://example.invalid/odata/standard.odata',
  ONEC_USER:'example', ONEC_PASSWORD:'test-secret' };
const id = '00000000-0000-0000-0000-000000000001';

test('Геокодеры необязательны, при включении Яндекса проверяется ключ без его вывода', () => {
  const enabled = { ...env, YANDEX_GEOCODER_ENABLED:'1' };
  assert.match(checkRelease(enabled).errors.join(), /YANDEX_GEOCODER_KEY/);
  assert.match(checkRelease({ ...env, YANDEX_GEOCODER_ENABLED:'yes' }).errors.join(), /YANDEX_GEOCODER_ENABLED/);
  const result = checkRelease({ ...enabled, YANDEX_GEOCODER_KEY:'private-key', DADATA_TOKEN:'private-token' });
  assert.deepEqual(result.errors, []);
  assert.doesNotMatch(JSON.stringify(result), /private-key|private-token/);
});

test('До запуска регистрации нужны оба ключа СМС, порог потерь каталога ограничен', () => {
  const result = checkRelease({ ...env, SMSC_LOGIN:'', SMSC_PASSWORD:'', CATALOG_MAX_LOSS_PERCENT:'120' });
  assert.match(result.errors.join(), /SMSC_LOGIN, SMSC_PASSWORD/);
  assert.match(result.errors.join(), /CATALOG_MAX_LOSS_PERCENT/);
});

test('Выпуск без записи в УТ не требует таблиц НДС и складов', () => {
  assert.deepEqual(checkRelease(env).errors, []);
  const auto = { ...env, ONEC_ORDER_AUTO:'1' };
  assert.match(checkRelease(auto).errors.join(), /ONEC_ORDER_EXCHANGE/);
  const clients = { ...auto, ONEC_ORDER_EXCHANGE:'1', ONEC_NEW_CLIENTS:'1' };
  assert.equal(checkRelease(clients).errors.length, 2);
  const configured = { ...clients, ONEC_VAT_RATES:JSON.stringify({[id]:22}),
    ONEC_PICKUP_WAREHOUSES:JSON.stringify({пункт:id}) };
  assert.deepEqual(checkRelease(configured).errors, []);
  assert.equal(checkRelease({ ...configured, ONEC_VAT_RATES:JSON.stringify({[id]:21}) }).errors.length, 1);
});

test('Проверка настроек выявляет неполные интеграции и не печатает значения', () => {
  const result = checkRelease({ ...env, SMSC_LOGIN:'', PUBLIC_URL:'http://example.invalid', ONEC_USER:'',
    CATALOG_S3_ACCESS_KEY_ID:'hidden-field', SMSC_PASSWORD:'secret-example',
    ONEC_ORDER_EXCHANGE:'1', ONEC_VAT_RATES:'hidden-field', CATALOG_FEED_HOURS:'-1' });
  assert.doesNotMatch(JSON.stringify(result), /secret-example|hidden-field|test-secret|example\.invalid/);
  for (const name of ['SMSC_LOGIN','CATALOG_S3_REGION','PUBLIC_URL','ONEC_USER','ONEC_VAT_RATES','CATALOG_FEED_HOURS']) {
    assert.match(result.errors.join(), new RegExp(name));
  }
});
