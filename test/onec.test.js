const test = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('../src/onec/metadata');
const env = { ONEC_ODATA_URL: 'https://example.invalid/ut/odata/standard.odata/', ONEC_USER: 'Обмен', ONEC_PASSWORD: 'dummy' };
const xml = `<edmx:Edmx xmlns:edmx="http://schemas.microsoft.com/ado/2007/06/edmx">
<edmx:DataServices><Schema Namespace="StandardODATA" xmlns="http://schemas.microsoft.com/ado/2009/11/edm">
<EntityType Name="Document_ЗаказКлиента">
<Property Name="Ref_Key" Type="Edm.Guid"/>
<Property Name="Товары" Type="Collection(StandardODATA.Document_ЗаказКлиента_Товары_RowType)"/>
</EntityType>
<ComplexType Name="Document_ЗаказКлиента_Товары_RowType"><Property Name="Количество" Type="Edm.Decimal"/></ComplexType>
<EntityContainer Name="Container">
<EntitySet Name="Document_ЗаказКлиента" EntityType="StandardODATA.Document_ЗаказКлиента"/>
<EntitySet Name="Catalog_Прочее" EntityType="StandardODATA.Catalog_Прочее"/>
<FunctionImport Name="AccumulationRegister_ТоварыНаСкладах_Balance"/>
</EntityContainer></Schema></edmx:DataServices></edmx:Edmx>`;

test('Запрашивается только схема, включая табличные части', async () => {
  for (const suffix of ['', '$metadata']) {
    const report = await inspect({ ...env, ONEC_ODATA_URL: env.ONEC_ODATA_URL + suffix }, async (url, options) => {
      assert.equal(url.href, env.ONEC_ODATA_URL + '$metadata');
      assert.equal(options.method, 'GET');
      assert.equal(options.redirect, 'manual');
      assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('Обмен:dummy').toString('base64'));
      return new Response(xml);
    });
    assert.equal(report.ok, true, report.error);
    assert.equal(report.count, 2);
    assert.equal(report.objects.length, 1);
    assert.equal(report.objects[0].fieldTypes.Ref_Key, 'Edm.Guid');
    assert.deepEqual(report.objects[0].fields, ['Ref_Key', 'Товары']);
    assert.deepEqual(report.objects[0].tables, [{ name: 'Товары', fields: ['Количество'] }]);
    assert.deepEqual(report.functions, ['AccumulationRegister_ТоварыНаСкладах_Balance']);
  }
});
test('Без HTTPS, с параметрами или паролем в адресе запрос не отправляется', async () => {
  let sent = false;
  for (const address of ['http://example.invalid/', 'https://example.invalid/?password=dummy', 'https://a:dummy@example.invalid']) {
    const report = await inspect({ ...env, ONEC_ODATA_URL: address }, () => { sent = true; });
    assert.equal(report.ok, false);
    assert.doesNotMatch(report.error, /dummy/);
  }
  assert.equal(sent, false);
});
test('Перенаправления, ошибки и посторонний XML не раскрывают данные', async () => {
  for (const response of [new Response('dummy', { status: 302 }), new Response('dummy', { status: 401 }),
    new Response('<html>dummy</html>'), new Response('<!DOCTYPE test><test/>'), new Error('dummy')]) {
    const report = await inspect(env, async () => { if (response instanceof Error) throw response; return response; });
    assert.equal(report.ok, false);
    assert.doesNotMatch(report.error, /dummy|example.invalid/);
  }
});

test('Сводка Railway не содержит произвольных полей, данных входа или ответов 1С', async () => {
  const { summary } = require('../src/onec/probe');
  const report = await inspect(env, async () => new Response(xml.replace('Name="Ref_Key"', 'Name="dummy"')));
  assert.deepEqual(summary(report), ['sets=2', 'Document_ЗаказКлиента Товары', 'Document_ЗаказКлиента.Товары Количество']);
});

test('Проверка из рабочего потока учитывает запрет HTTP и не сохраняет ошибку как успех', async () => {
  const { startup } = require('../src/onec/probe');
  const before = { ...process.env };
  const queries = [];
  const db = { query: async sql => { queries.push(sql); return { rowCount: 0 }; } };
  const warn = console.warn;
  const messages = [];
  try {
    Object.assign(process.env, env, { ONEC_ODATA_URL: 'http://example.invalid/' });
    console.warn = (...args) => messages.push(args.join(' '));
    await startup(db);
    assert.deepEqual(queries, ['SELECT 1 FROM settings WHERE key=$1']);
    assert.match(messages[0], /HTTPS/);
    assert.doesNotMatch(messages[0], /dummy|example.invalid/);
  } finally {
    console.warn = warn;
    for (const key of Object.keys(env)) {
      if (before[key] == null) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

const { preview, diagnostics } = require('../src/onec/products');
const schema = async () => ({ ok: true, objects: [{ name: 'Catalog_Номенклатура', fields: [
  'Description', 'Ref_Key', 'Артикул', 'Code', 'IsFolder', 'ЕдиницаИзмерения_Key', 'Комментарий',
], fieldTypes: {} }] });
const db = { query: async sql => {
  assert.match(sql, /^SELECT sku, external_id FROM products WHERE active$/);
  return { rows: [{ sku: '001', external_id: 'p' }, { sku: '002' }, { sku: '002' }] };
} };
test('Просмотр товаров читает только номенклатуру и не принимает повторы за уникальные совпадения', async () => {
  const request = async (url, opts) => {
    assert.equal(decodeURIComponent(url.pathname), '/ut/odata/standard.odata/Catalog_Номенклатура');
    assert.equal(url.searchParams.get('$top'), '100');
    assert.equal(url.searchParams.get('$filter'), 'DeletionMark eq false and IsFolder eq false');
    assert.doesNotMatch(url.searchParams.get('$select'), /Комментарий/);
    assert.equal(opts.redirect, 'manual');
    assert.equal(opts.method, 'GET');
    return Response.json({ value: [
      { Ref_Key: 'p', Артикул: '001', Description: 'А', Code: '01', Комментарий: 'secret', ЕдиницаИзмерения_Key: 'u' },
      { Ref_Key: 'q', Артикул: '001', Description: 'Б', Code: '002', ЕдиницаИзмерения_Key: 'u' },
      { Ref_Key: 'r', IsFolder: true }, { Ref_Key: 's', DeletionMark: true },
      { Ref_Key: 't', Артикул: '002', Code: '001', ЕдиницаИзмерения_Key: '00000000-0000-0000-0000-000000000000' },
    ] });
  };
  const report = await preview(db, schema, request, env);
  assert.equal(report.items.length, 3);
  assert.equal(report.units, 1);
  assert.equal(report.coverage.ЕдиницаИзмерения_Key, 2);
  assert.equal(report.matches[0].ambiguous, 2);
  assert.equal(report.matches[1].unique, 1);
  assert.equal(report.matches[2].unique, 1);
  assert.doesNotMatch(JSON.stringify(report), /secret/);
  assert.equal(diagnostics(report, false).length, 1);
  assert.equal(diagnostics({ ...report, items: [...report.items, ...report.items] }, true).length, 6);
  assert.deepEqual(diagnostics(report, true)[1], { name: 'А', sku: '001', code: '01' });
});
test('Ошибка авторизации не передаёт тело ответа или секреты и не вызывает повторов', async () => {
  let calls = 0;
  const report = await preview(db, schema, async () => { calls++; return new Response('sensitive', { status: 401 }); }, env);
  assert.deepEqual(report, { error: 'HTTP 401' });
  assert.equal(calls, 1);
});
test('Повтор с базовыми полями допускается только при HTTP 400', async () => {
  let calls = 0;
  const report = await preview(db, schema, async url => {
    if (++calls === 1) return new Response('bad field', { status: 400 });
    assert.equal(url.searchParams.get('$filter'), 'DeletionMark eq false');
    return Response.json({ value: [] });
  }, env);
  assert.equal(calls, 2);
  assert.deepEqual(report.items, []);
});
test('Адресная сверка экранирует артикул, сохраняет нули и не дублирует товары', async () => {
  const skus = ["А'Б&1+", ...Array.from({ length: 10 }, (_, n) => '00' + n)];
  const filters = [];
  const report = await preview({ query: async () => ({ rows: skus.map(sku => ({ sku })) }) }, schema, async url => {
    filters.push(url.searchParams.get('$filter'));
    return Response.json({ value: [{ Ref_Key: 'key', Code: '001', Артикул: skus[0] }] });
  }, env, true);
  assert.equal(filters.length, 2);
  assert.match(filters.join(' '), /Артикул eq 'А''Б&1\+'/);
  assert.match(filters[0], /Code eq '001'/);
  assert.equal(report.checked, 11);
  assert.equal(report.items.length, 1);
  assert.equal(report.matches[0].unique, 1);
  assert.doesNotMatch(JSON.stringify(diagnostics(report, false)), /А'Б/);
});
