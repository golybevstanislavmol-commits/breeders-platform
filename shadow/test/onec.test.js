'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
const { createOnec } = require('../onec.cts');

const ref = '00000000-2222-3333-4444-9999999999aa';
const product = '00000000-2222-3333-4444-9999999999bb';
const invoice = '00000000-2222-3333-4444-9999999999cc';
const config = { url: 'https://ut.invalid/test/odata/standard.odata/$metadata', user: 'Тест', password: 'dummy' };
const line = {
  Номенклатура_Key: product, LineNumber: 1, Количество: 4, КоличествоУпаковок: 2, Сумма: 123.45,
  Отменено: false, Серия_Key: '00000000-0000-0000-0000-000000000000', Комментарий: 'private'
};
const header = {
  DataVersion: 'version1', Number: '0001', Date: '2026-12-29T01:02:03', DeletionMark: false,
  Posted: true, СуммаДокумента: '123.450', АдресДоставки: 'private'
};
const order = { ...header, Ref_Key: ref, Статус: 'КОбеспечению', Товары: [line] };
const bill = { ...header, Ref_Key: invoice, ДокументОснование: ref, Аннулирован: false,
  ДокументОснование_Type: 'StandardODATA.Document_ЗаказКлиента' };

function fake(t, responses) {
  const calls = [];
  t.mock.method(https, 'get', (url, options, receive) => {
    calls.push({ url, options });
    const request = new EventEmitter();
    const response = responses.shift();
    if (!response) throw new Error('unexpected HTTPS GET');
    if (response.error) {
      queueMicrotask(() => request.emit('error', response.error));
      return request;
    }
    const stream = Readable.from(response.chunks ?? [Buffer.from(JSON.stringify(response.json))]);
    stream.statusCode = response.status ?? 200;
    stream.headers = { 'content-type': 'application/json;charset=utf-8', ...response.headers };
    queueMicrotask(() => receive(stream));
    return request;
  });
  return calls;
}

const page = (...rows) => ({ json: { value: rows } });

test('1С получает только два ограниченных GET по связанному GUID, без ссылок, комментариев и контактов', async t => {
  const calls = fake(t, [page(order), page(bill)]);
  const result = await createOnec(config)(ref.toUpperCase());
  assert.equal(calls.length, 2);
  for (const [i, { url, options }] of calls.entries()) {
    assert.equal(url.origin, 'https://ut.invalid');
    assert.equal(decodeURIComponent(url.pathname), '/test/odata/standard.odata/Document_' +
      (i ? 'СчетНаОплатуКлиенту' : 'ЗаказКлиента'));
    assert.equal(url.searchParams.get('$filter'), i
      ? "ДокументОснование eq cast(guid'" + ref + "', 'Document_ЗаказКлиента')"
      : "Ref_Key eq guid'" + ref + "'");
    assert.equal(url.searchParams.get('$top'), i ? '33' : '2');
    assert.equal(url.searchParams.get('$format'), 'json');
    assert.doesNotMatch(url.href, /dummy|private|Post\(/);
    assert.doesNotMatch(url.searchParams.get('$select'), /Назначение|Адрес|Имя|Комментарий/);
    assert.equal(options.method, 'GET');
    assert.equal(options.rejectUnauthorized, true);
    assert.equal(options.body, undefined);
    assert.deepEqual(Object.keys(options.headers).sort(), ['Accept', 'Accept-Encoding', 'Authorization']);
    assert.equal(options.headers.Authorization, 'Basic ' + Buffer.from('Тест:dummy').toString('base64'));
    assert.ok(options.signal instanceof AbortSignal);
  }
  assert.equal(calls[0].options.signal, calls[1].options.signal);
  assert.equal(result.ref, ref);
  assert.equal(result.totalCents, 12345);
  assert.equal(result.status, order.Статус);
  assert.equal(result.version, order.DataVersion);
  assert.equal(result.items[0].amountCents, 12345);
  assert.equal(result.items[0].series, null);
  assert.equal(result.items[0].product, product);
  assert.equal(result.invoices[0].totalCents, 12345);
  assert.equal(result.invoices[0].ref, invoice);
  assert.doesNotMatch(JSON.stringify(result), /private|dummy/);
});

test('Некорректный адрес, авторизация или GUID не вызывают сетевых обращений', async t => {
  const calls = fake(t, []);
  for (const url of ['http://ut.invalid', 'https://x:y@ut.invalid', 'https://ut.invalid/?a=b',
    'https://ut.invalid/#q', 'bad', 'https://ut.invalid/\n']) {
    assert.throws(() => createOnec({ ...config, url }), { message: 'onec_config' });
  }
  assert.throws(() => createOnec({ ...config, user: 'a:b' }), { message: 'onec_config' });
  assert.throws(() => createOnec({ ...config, password: '' }), { message: 'onec_config' });
  for (const value of [null, [], { ref }, '00000000-0000-0000-0000-000000000000',
    ref + "' or Posted eq true", ref + '/Post()', ref + '?', ref + '\n']) {
    await assert.rejects(createOnec(config)(value), { message: 'onec_read' });
  }
  assert.equal(calls.length, 0);
});

test('Ошибки транспорта, перенаправление, превышение ограничений и чужой заказ не допускают второго запроса', async t => {
  const responses = [
    { error: new Error('private https://dummy@ut.invalid/') },
    { status: 302, headers: { location: 'https://other.invalid' }, json: 'dummy' },
    { status: 401, json: 'dummy' },
    { status: 206, json: { value: [order] } },
    { headers: { 'content-type': 'text/html' }, json: { value: [order] } },
    { headers: { 'content-length': 5_000_000 }, json: { value: [order] } },
    { chunks: [Buffer.alloc(2 * 1024 * 1024), Buffer.alloc(1)] },
    { chunks: [Buffer.from('{private')] },
    page(), page({ ...order, Ref_Key: product }), page(order, order),
    { json: { value: [order], '@odata.nextLink': 'https://other.invalid' } },
    { json: { value: [order], 'odata.count': 2 } },
    page({ ...order, Товары: [line, line] }),
    page({ ...order, СуммаДокумента: 123.451 }),
    page({ ...order, Posted: 'false' })
  ];
  const n = responses.length;
  const calls = fake(t, responses);
  const read = createOnec(config);
  for (let i = 0; i < n; i++) {
    const message = [401, 403, 429].includes(responses[0].status) ? 'onec_pause' : 'onec_read';
    await assert.rejects(read(ref), { message });
    assert.equal(calls.length, i + 1);
  }
});

test('Счета от чужого документа, повторы и неполные страницы исключаются из сверки', async t => {
  const bills = [
    page({ ...bill, ДокументОснование: product }),
    page({ ...bill, ДокументОснование_Type: 'StandardODATA.Document_Другой' }),
    page(bill, bill),
    { json: { d: { results: [bill], __next: 'https://other.invalid' } } },
    page(...Array(33).fill(bill))
  ];
  const calls = fake(t, bills.flatMap(b => [page(order), b]));
  for (let i = 0; i < bills.length; i++) {
    await assert.rejects(createOnec(config)(ref), { message: 'onec_read' });
    assert.equal(calls.length, (i + 1) * 2);
  }
});

test('Изменения версии, цены и отменённой строки читаются заново, в отсутствие счёта возвращается пустой список', async t => {
  const changed = { ...order, Статус: 'Закрыт', DataVersion: 'new', СуммаДокумента: 0,
    Товары: [{ ...line, Отменено: true }] };
  const calls = fake(t, [page(order), page(), { json: { d: { results: [changed] } } }, page({ ...bill, Аннулирован: true })]);
  const read = createOnec({ ...config, url: 'https://ut.invalid/test/odata/standard.odata' });
  assert.deepEqual((await read(ref)).invoices, []);
  const next = await read(ref);
  assert.equal(next.version, 'new');
  assert.equal(next.status, 'Закрыт');
  assert.equal(next.totalCents, 0);
  assert.equal(next.items[0].cancelled, true);
  assert.equal(next.invoices[0].annulled, true);
  assert.equal(calls.length, 4);
});

test('Отказ в доступе и лимит запросов 1С приостанавливают чтение',async t=>{
  const calls=fake(t,[{status:401,json:{}},{status:403,json:{}},{status:429,json:{}}]);
  const read=createOnec(config);
  for(let i=0;i<3;i++)await assert.rejects(read(ref),{message:'onec_pause'});
  assert.equal(calls.length,3);
});

test('Расширенная сверка читает два документа повторно только при разнице сумм',async t=>{
  const other={...bill,СуммаДокумента:130};
  const calls=fake(t,[page(order),page(bill),page(order),page(other),page(order),page(other)]);
  const read=createOnec(config);
  assert.equal((await read(ref,{inspect:true})).diagnostic,undefined);
  assert.equal(calls.length,2);
  assert.equal((await read(ref,{inspect:true})).diagnostic.state,'incomplete');
  assert.equal(calls.length,6);
  for(const {url,options} of calls.slice(4)){
    assert.equal(options.method,'GET');
    assert.equal(url.searchParams.get('$top'),'2');
    assert.ok(url.searchParams.get('$filter').includes(ref));
    assert.ok(url.searchParams.get('$select').includes('ЭтапыГрафикаОплаты'));
    assert.doesNotMatch(url.href,/Post\(|dummy|private/);
  }
});

test('Счётчики GET ограничены пятью минутами, не содержат запросов и не меняют число обращений',async t=>{
  const {metrics}=require('../onecRead.cts');
  let now=Date.parse('2050-01-01T12:00:00Z');
  t.mock.method(Date,'now',()=>now);
  const calls=fake(t,[page(order),page(bill),page(order),page(bill),
    {status:403,json:{}},{status:429,json:{}},{error:Object.assign(Error('private'),{code:'ETIMEDOUT'})},
    {json:{value:[],'odata.nextLink':'https://outside.invalid/private'}},page(order),page(bill)]);
  const read=createOnec(config);
  await read(ref);await read(ref);
  for(const reason of ['onec_pause','onec_pause','onec_read','onec_read'])
    await assert.rejects(read(ref),{message:reason});
  const first=metrics();
  const stats=first.current.counts.documents;
  assert.equal(calls.length,8);
  assert.deepEqual([stats.requests,stats.repeated,stats.ok,stats.denied,stats.throttled,stats.timeout,stats.invalid],
    [8,6,4,1,1,1,1]);
  assert.ok(stats.bytes>0&&stats.durationMs>=stats.maxMs);
  assert.doesNotMatch(JSON.stringify(first),/private|9999999999aa|ut\.invalid|outside|dummy|Basic|filter|Тест/);
  now+=300000;
  await read(ref);
  const next=metrics();
  assert.equal(calls.length,10);
  assert.deepEqual(next.previous,first.current);
  assert.equal(next.current.counts.documents.repeated,0);
  first.current.counts.documents.requests=999;
  assert.equal(metrics().previous.counts.documents.requests,8);
  now+=600000;
  assert.equal(metrics().previous,null);
  assert.deepEqual(metrics().current.counts,{});
});

test('Общая граница GET не допускает смену узла и ограничивает учёт повторов',async t=>{
  const {reader,metrics}=require('../onecRead.cts');
  t.mock.method(Date,'now',()=>Date.parse('2050-01-02T12:00:00Z'));
  const calls=fake(t,Array.from({length:1027},()=>page()));
  const options={source:'documents',check:assert.ok,maxBytes:1024};
  const first=reader(config,options),other=reader(config,{...options,source:'history'});
  const request={entity:'Catalog_Склады',fields:'Ref_Key',filter:'',top:1,signal:AbortSignal.timeout(10000)};
  for(const entity of ['https://outside.invalid/','//outside.invalid','../','Document_Order/Post()'])
    await assert.rejects(first({...request,entity}));
  assert.equal(calls.length,0);
  for(let n=0;n<1025;n++)await first({...request,filter:'Code eq '+n});
  await other({...request,filter:'Code eq 0'});
  await other({...request,filter:'Code eq 1024'});
  const {documents,history}=metrics().current.counts;
  assert.equal(calls.length,1027);
  assert.equal(documents.untracked,1);
  assert.equal(history.repeated,1);
  assert.equal(history.untracked,1);
});
