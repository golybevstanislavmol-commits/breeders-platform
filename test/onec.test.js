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
