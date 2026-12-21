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

test('KLATZ — все страницы, разные основания отбора, сверка состава и выгрузка', async () => {
  const { collect, csv } = require('../src/onec/klatz');
  const id = i => '00000000-0000-0000-0000-' + String(i).padStart(12, '0');
  const item = (i, title, other) => ({ Ref_Key: id(i), Description: title, IsFolder: false,
    Артикул: String(i), ТипНоменклатуры: 'Товар', ...other });
  const rows = [
    item(1, 'KLATZ!', { IsFolder: true }), item(2, 'Корм', { IsFolder: true, Parent_Key: id(1) }),
    item(3, 'Корм', { Parent_Key: id(2) }), item(4, 'Клатц 10 кг', { Описание: 'я'.repeat(800) }),
    item(5, 'Корм', { Марка_Key: id(11) }), item(6, 'Другой'), item(7, 'Буклет klatz!'),
    item(8, 'Корм 1 кг'), item(9, 'SKLATZ'), item(10, 'KLATZ!', { Артикул: '4' }),
  ];
  const schema = async () => ({ ok: true, objects: [
    { name: 'Catalog_Номенклатура', fields: { includes: () => true } }, { name: 'Catalog_Марки' }] });
  const db = { query: async () => ({ rows: [{ brand: 'KLATZ!', sku: '8' }] }) };
  let omit = false;
  const request = async (url, opts) => {
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'manual');
    const q = url.searchParams, filter = q.get('$filter');
    assert.ok(filter.includes('DeletionMark eq false'));
    if (q.has('$skip')) {
      assert.equal(q.get('$orderby'), 'Ref_Key');
      const skip = Number(q.get('$skip'));
      const source = decodeURI(url.pathname).endsWith('_Марки') ? [item(11, 'Klatz')] : rows;
      return Response.json({ value: source.slice(skip, skip + 3) });
    }
    return Response.json({ value: rows.filter(r => filter.includes(r.Ref_Key)).slice(+omit) });
  };
  const report = await collect(db, { env, request, schema });
  assert.equal(report.stats.matched, 6);
  assert.equal(report.stats.onSite, 1);
  assert.equal(report.stats.brand, 1);
  assert.equal(report.stats.folderOnly, 1);
  assert.equal(report.stats.repeated, 2);
  assert.equal(report.stats.review, 4);
  assert.ok(csv(report.items).includes('я'.repeat(800)));
  assert.match(csv([{ Description: ' =bad;"' }]), /' =bad;""/);
  omit = true;
  await assert.rejects(collect(db, { env, request, schema }), /incomplete/);
});

test('Сверка KLATZ разделяет склады, нули, пропуски и периоды цен', () => {
  const { balances, priceCell } = require('../src/onec/table');
  const r = { Склад_Key:'a', ВНаличииBalance:'5', ВРезервеBalance:'0', КОтгрузкеBalance:2 };
  assert.deepEqual(balances([r,r,{...r,Склад_Key:'b'}],[r],'a'), [10,0,4,2]);
  assert.deepEqual(balances([r],[],'a'), [5,null,2,null]);
  const prices = [1,3,2].map(n=>({Цена:n,Period:'2026-01-0'+n+'T00:00:00'}));
  assert.match(String(priceCell(prices, Date.parse('2026-01-02T12:00:00Z'))), /<summary>2<\/summary>/);
});

test('Сверка отгрузок различает нули, пропуски и суммы по одному складу', () => {
  const {compare}=require('../src/onec/free');
  const row=(s,n)=>({Номенклатура_Key:'p',Склад_Key:s,КОтгрузкеBalance:n});
  const result=compare([row('a',1),row('a',2),row('b',0),row('c',2)],[row('a',3),row('c',1),row('d',2)]);
  assert.deepEqual(result.map(r=>r.category),['same','missingZero','different','missingOther']);
});

test('KLATZ — отгрузка учтена один раз, планы отдельно от свободного остатка', () => {
  const {group}=require('../src/onec/availability');
  const id={Номенклатура_Key:'n',Склад_Key:'a'};
  const a={...id,ВНаличииBalance:1544}, b={...id,КОтгрузкеBalance:395,ВРезервеBalance:1};
  const c={...id,ВНаличииBalance:1149,РезервироватьНаСкладеBalance:1,ПоступитBalance:0,ЗаблокированоВНаличииBalance:0};
  const future={...c,ВНаличииBalance:0,РезервироватьНаСкладеBalance:0,ПоступитBalance:80,ДатаСобытия:'2027-03-01T00:00:00'};
  const rows=group([a],[b],[c,future,future,{...future,Склад_Key:'b',ДатаСобытия:'0001-01-01'}]);
  assert.deepEqual(rows[0].values,[1544,1,395,1148]);
  assert.deepEqual(rows[0].dates,[['2027-03-01',160]]);
  assert.deepEqual(rows[1].values,[0,0,0,0]);
  assert.deepEqual(rows[1].dates,[['',80]]);
  assert.equal(group([a],[b],[])[0].values[3],null);
  assert.equal(group([a],[b],[{...c,ЗаблокированоВНаличииBalance:1}])[0].values[3],null);
  assert.equal(group([a],[{...b,КОтгрузкеBalance:1544,ВРезервеBalance:0}],[])[0].values[3],0);
});

test('Отправители KLATZ — закупка и перемещение в один день показаны отдельно', async () => {
  const {senders}=require('../src/onec/senders');
  const {group}=require('../src/onec/availability');
  const {condition}=require('../src/onec/audit');
  const id=i=>'00000000-0000-0000-0000-00000000000'+i;
  const meta={objects:[{name:'Document_ЗаказНаПеремещение',fields:['СкладОтправитель_Key']},
    {name:'Document_ЗаказПоставщику',fields:['Контрагент_Key']}]};
  const data={Document_ЗаказНаПеремещение:{Ref_Key:id(1),СкладОтправитель_Key:id(3)},
    Document_ЗаказПоставщику:{Ref_Key:id(2),Контрагент_Key:id(4)},
    Catalog_Склады:{Ref_Key:id(3),Description:'Север'},Catalog_Контрагенты:{Ref_Key:id(4),Description:'Фирма'}};
  const rows=['ЗаказНаПеремещение','ЗаказПоставщику','Неизвестный'].map((name,i)=>({
    Заказ_Type:'StandardODATA.Document_'+name,Заказ:id(i+1),ДатаСобытия:'2027-01-03',
    ПоступитBalance:10,Номенклатура_Key:'n',Склад_Key:'w',ВНаличииBalance:0,
    РезервироватьНаСкладеBalance:0,ЗаблокированоВНаличииBalance:0}));
  const calls=[],logs=[];
  await senders(rows,meta,async name=>{calls.push(name);return [data[name]]},condition,(name,x)=>logs.push(x));
  assert.equal(calls.length,4);
  assert.doesNotMatch(JSON.stringify(logs),/Фирма|Север/);
  const [result]=group([],[],rows);
  assert.equal(result.expected,30);
  assert.deepEqual(result.dates.map(r=>r[2]),['Со склада · Север','Поставщик · Фирма','Отправитель не определён']);
});

test('Диагностика скидок разделяет ручные и автоматические и скрывает детали', () => {
  const {summarize}=require('../src/onec/discounts');
  const r=summarize([{ПроцентРучнойСкидки:10,СуммаАвтоматическойСкидки:5,Цена:987654,Клиент:'secret'},
    {ПроцентАвтоматическойСкидки:12}]);
  assert.equal(r.both,1);
  assert.equal(r.auto,2);
  assert.deepEqual(r.manualRates,[10]);
  assert.doesNotMatch(JSON.stringify(r),/secret|987654/);
});

test('Отбор скидки отличает список от исключений',()=>{
  const {decoded,parseFilter}=require('../src/onec/offers');
  const id='00000000-0000-0000-0000-000000000001';
  const xml='<filter><comparisonType>InList</comparisonType><value type="CatalogRef.Номенклатура">'+id+'</value></filter>';
  const data=decoded(require('node:zlib').deflateSync(xml).toString('base64'));
  const r=parseFilter(data,new Map());
  assert.equal(r.simple,true);
  assert.deepEqual(r.refs,[id]);
  assert.equal(parseFilter(xml.replace('InList','NotInList'),new Map()).simple,false);
});

test('Дата применения учитывает только проведённые документы и скидку в нужной строке',()=>{
  const {usage}=require('../src/onec/validity');
  const d={Date:'2026-03-15T12:00:00',Posted:true,СкидкиНаценки:[{СкидкаНаценка_Key:'A',Сумма:20,КлючСвязи:1}],
    Товары:[{Номенклатура_Key:'p',КлючСвязи:1,СуммаАвтоматическойСкидки:20}]};
  const r=usage([d,{...d,Posted:false},{...d,Date:'2026-04-20',Товары:[{...d.Товары[0],КлючСвязи:2}]}],'A',new Map([['p','100']]));
  assert.equal(r.matched,1);
  assert.equal(r.last,'2026-03-15');
});

test('Проверка общей карточки возвращает только статистику, без контактов',()=>{
  const {stats}=require('../src/onec/retail');
  const data=stats([{Комментарий:'Тест +7 (900) 000-00-01',ТелефонПолучателя:'89000000002'},{}]);
  assert.equal(data.commentPhone,1);
  assert.equal(data.phone,1);
  assert.doesNotMatch(JSON.stringify(data),/900|Тест/);
});

test('Сверка комментария и доставки нормализует номера и выделяет противоречия',()=>{
  const {overlap}=require('../src/onec/retail');
  const r=overlap([{Комментарий:'Заводчик +7 (900) 000-00-01',АдресДоставки:'89000000001'},
    {Комментарий:'89000000001',АдресДоставки:'89000000002'},{}]);
  assert.equal(r.same,1);
  assert.equal(r.conflict,1);
  assert.equal(r.markedWithOne,1);
  assert.equal(r.missing,1);
  assert.doesNotMatch(JSON.stringify(r),/900/);
});

test('История розницы — дедупликация по всем годам и контроль полного набора',async()=>{
  const {scan}=require('../src/onec/retail');
  const rows=['+7 900 000 00 01','8(900)000-00-01','89000000002, 89000000003',''].map((Комментарий,i)=>({
    Комментарий,Date:(2020+i)+'-01-02T00:00:00',Ref_Key:String(i),Posted:i!==2,DeletionMark:false}));
  const read=async(n,f,q,t,sort,skip)=>rows.slice(skip,skip+2);
  const data=await scan(read,'',()=>true,()=>{});
  assert.equal(data.checked,4);
  assert.equal(data.all.unique,3);
  assert.equal(data.all.uniqueSingle,1);
  assert.equal(data.all.first,'2020-01-02');
  assert.equal(data.posted.total,3);
  assert.equal(data.posted.unique,1);
  assert.doesNotMatch(JSON.stringify(data),/900/);
  await assert.rejects(scan(async(...args)=>args[1].length===1?[]:read(...args),'',()=>true,()=>{}),/changed/);
});

test('Анализ комментариев не возвращает номера или исходные строки и отделяет конфликт от совпадения',async()=>{
  const {scan}=require('../src/onec/retail');
  const a='89000000001',b='89000000002',c='89000000003';
  const rows=[{Комментарий:a},{Комментарий:'Питомник: Пример, Заказчик: '+a+' Получатель: '+b,АдресДоставки:a},
    {Комментарий:b,АдресДоставки:c},{Комментарий:[a,b,c].join(' ')}].map((r,i)=>({...r,Ref_Key:String(i),Posted:true,DeletionMark:false,Date:'2025-11-26'}));
  const {analysis:r}=await scan(async(...args)=>args.at(-1)?[]:rows,'',()=>true,()=>{});
  assert.equal(r.multi.two,2);
  assert.equal(r.multi.more,1);
  assert.equal(r.multi.twoConflict,1);
  assert.equal(r.multi.labelBuyer,1);
  assert.equal(r.multi.labelRecipient,1);
  assert.equal(r.history.alsoShared,1);
  assert.equal(r.comments.namedKennel,1);
  assert.doesNotMatch(JSON.stringify(r),/8900000|Пример/);
});

test('Прямое указание служебного телефона отличается от повторения пары',()=>{
  const {createStats}=require('../src/onec/commentStats');
  const stats=createStats(s=>new Set((s.match(/8\d{10}/g)||[]).map(n=>n.slice(-10))),n=>n);
  for (const Комментарий of ['89000000001','89000000001, курьер: 89000000002','89000000002 89000000001'])stats.add({Комментарий});
  const {detail}=stats.result();
  assert.equal(detail.serviceDirect,1);
  assert.equal(detail.serviceExtended,1);
  assert.equal(detail.repeatPairs,1);
  assert.equal(detail.serviceOtherSolo,1);
  assert.doesNotMatch(JSON.stringify(detail),/8900000/);
});

test('Частота закупок по дням и возврат после перерыва',()=>{
 const rows=[0,0,10,11,45,95,115,175].map((t,i)=>({d:new Date(t*86400000).toISOString().slice(0,10),
  posted:i!==4,status:'Закрыт',ok:true,owner:i===7?null:i===3?'b':'a',phones:i===7?['a','b']:['a']}));
 const s=require('../src/onec/frequency').summarize(rows);
 assert.equal(s.coverage.used,6);
 assert.equal(s.coverage.days,5);
 assert.equal(s.frequency.second[1],10);
 assert.deepEqual(s.inactive.past[0],[60,1,1]);
 assert.deepEqual(s.inactive.all,[2,2,2,1,1,0]);
 assert.equal(JSON.stringify(s).includes('"a"'),false);
});

test('Оборот по окнам 90 и 180 дней, фасовка и отмена',()=>{
 const {weight,calculate}=require('../src/onec/value');
 assert.equal(weight('1,5 кг'),1.5);
 assert.equal(weight('100 г'),.1);
 assert.equal(weight('8 л'),0);
 const rows=[0,90,179].map((t,id)=>({d:new Date(t*86400000).toISOString().slice(0,10),owner:'x',ok:true,posted:true,id,status:id?'Закрыт':'КОбеспечению',total:300}));
 const s=calculate(rows,new Map([['x',{a:[0,90,179],age:100,first:279}]]),new Map(rows.map(r=>[r.id,[{name:'KLATZ! 1,5 кг',qty:2,amount:300},{qty:3,cancelled:true}]])),new Map());
 assert.equal(s.stats.half,900);
 assert.equal(s.stats.total,600);
 assert.deepEqual(s.monthly,[['KLATZ',1,200,2,200,2]]);
});

test('Аналитика различает риск, возврат, прогноз и общий номер',()=>{
 const {analyze,day,iso}=require('../src/analytics');
 const orders=[];
 for(const [key,days] of Object.entries({c1:[0,20,40],c2:[0,10,140],c3:[90,110,130],c4:[0,30,60]})){
   for(const d of days)orders.push({key,src:'retail',rub:300,kg:2,day:d,closed:true,missing:0,lines:[{name:'KLATZ',rub:300,kg:2}]});
 }
 const r=analyze(orders,150,new Map([['c4',145]]));
 const c=id=>r.clients.find(p=>p.key===id);
 assert.equal(c('c1').state,'lost');
 assert.equal(c('c2').state,'back');
 assert.equal(c('c3').next.rub,300);
 assert.equal(c('c4').state,'check');
 assert.equal(r.sources.all.windows[30].brands[0].kept,1);
 assert.equal(iso(day(Date.parse('2026-01-01T21:00:00Z'))),'2026-01-02');
});

test('Статистика полей заказа не возвращает содержимое контактов',()=>{
 const {counts}=require('../src/onec/orderStudy');
 assert.deepEqual(counts([{phone:'private',details:[1,2],id:'00000000-0000-0000-0000-000000000000'},{phone:'private',details:[]}],['phone','details','id']),
  {phone:[2,1],details:[1,1],id:[0,0]});
});

test('Настройки УТ — ограничения схемы и агрегаты без реквизитов',()=>{
 const {describe}=require('../src/onec/metadata');
 const {populated,enums}=require('../src/onec/settingsStudy');
 const m=describe(xml.replace('Name="Ref_Key"','Name="Ref_Key" Nullable="false"'));
 assert.deepEqual(m.objects[0].notNull,['Ref_Key']);
 assert.deepEqual(populated([{phone:'private'},{}],['phone']),{phone:1});
 assert.deepEqual(enums([{s:'Действует'},{s:'Действует'},{s:'private#1'}],'s'),[['Действует',2]]);
});

test('Симулятор отделяет получателя, счёт и баллы, не передаёт контакты при сверке',async()=>{
 const {lookup,build,view}=require('../src/onec/simulator');
 const queries=[];
 const live=await lookup(['230810'],'KM-000015',async(name,fields,filter)=>{
   queries.push(filter);
   if(name==='Document_ЗаказКлиента')return [{Ref_Key:'existing'}];
   if(name==='Catalog_Номенклатура')return [{Артикул:'230810'},{Артикул:'230810'}];
   return [];
 });
 const o={id:15,status:'confirmed',verified:['+79000000001'],details:{buyer:{name:'<А>',phone:'89000000001'},for_other:true,name:'Получатель',phone:'89000000002',payment:'invoice',method:'courier',delivery_price:350},total:1000,points_used:200,items:[{name:'Корм',product_id:7,price:500,qty:2}]};
 const s=build(o,new Map([[7,{sku:'230810'}]]),live);
 assert.equal(s.payable,1150);assert.equal(s.matched,0);
 assert.equal(s.verified,true);assert.equal(s.name,'<А>');
 assert.equal(s.live.duplicate,true);
 assert.match(String(view(s,[])),/&lt;А&gt;/);
 assert.doesNotMatch(queries.join(' '),/8900000000|Получатель/);
 const offline=await lookup(['230810'],s.external,async()=>{throw Error('offline')});
 assert.equal(offline.duplicate,null);assert.equal(offline.limited,true);
});

test('Симулятор сохраняет итог сайта до копейки без отдельной строки баллов',()=>{
 const {build}=require('../src/onec/simulator');
 const o={id:1,status:'confirmed',verified:[],details:{method:'pickup'},total:400,points_used:99,items:[{price:100,qty:3},{price:100,qty:1}]};
 const s=build(o,new Map(),{items:new Map()});
 assert.deepEqual(s.lines.map(l=>l.net),[225.75,75.25]);
 assert.equal(s.payable,301);
 assert.ok(!s.issues.some(v=>/балл/i.test(v)));
 const fractional=build({...o,total:300,points_used:1,items:[o.items[0]]},new Map(),{items:new Map()});
 assert.equal(fractional.lines[0].unit,null);
 assert.equal(fractional.lines[0].net,299);
});

test('Товары: разные даты, строки одного заказа, анонимные покупки и прошлый период',()=>{
 const line={id:'a',title:'Корм',name:'Марка',qty:2,rub:100,kg:3};
 const order=(day,key,lines=[line])=>({day,key,src:'retail',lines,rub:100*lines.length,kg:3*lines.length,missing:0});
 const w=require('../src/analytics').analyze([order(70,'c'),order(71,'c',[line,line]),order(71,'d'),order(71,'d'),order(100,'c'),order(99,null)],100).sources.all.windows[30];
 const p=w.products[0];
 assert.deepEqual([p.count,p.qty,p.rub,p.before,p.kg,p.buyers,p.repeat,p.kept],[5,12,600,100,18,2,1,1]);
 assert.equal(w.trend.at(-1).before.rub,100);
});

test('Сводка снимает только одну копию, сохраняя другие покупки в тот же день',()=>{
 const order=(src,sku,key='u1')=>({src,key,day:100,rub:100,kg:1,missing:0,lines:[{id:sku,sku,name:'A',qty:1,rub:100,kg:1}]});
 const r=require('../src/analytics').analyze([order('retail','A'),order('site','A'),order('site','A'),order('site','B'),order('retail','A',null)],100);
 assert.equal(r.sources.all.windows[30].current.rub,400);
 assert.equal(r.clients[0].life,300);
 assert.equal(r.sources.all.windows[30].products[0].count,3);
});

test('Карточка товара: история, пауза, другие покупки и границы графика',()=>{
 const {analyze}=require('../src/analytics'),{insights}=require('../src/productInsights');
 const order=(key,day,id='P')=>({key,day,src:'retail',rub:300,kg:3,missing:0,lines:[{id,name:id,kg:3,qty:2,rub:300}]});
 const r=analyze([order('a',1),order('a',16),order('a',31),order('a',119,'Q'),order('b',92),order('b',92),order(null,121)],121);
 const p=r.history[r.sources.all.windows[30].products.find(p=>p.title==='P').id];
 const x=insights(p,r.clients,121,30);
 assert.deepEqual(x.people.map(c=>[c.state,c.cycle,c.monthly,c.formerKg]),[['other',15,0,3],['once',null,6,2]]);
 assert.equal(x.buckets[0].buyers,1);
 assert.equal(x.buckets.at(-1).count,1);
 assert.equal(x.unknown,1);
 assert.equal(x.current.kg,9);
});

test('Поля нового заказа УТ, контроль итогов и идентификаторов',()=>{
 const {orderFields,prepareOrder}=require('../src/onec/orderFields');
 const line={qty:1,unit:512,net:512,match:{Ref_Key:'sku',СтавкаНДС_Key:'vat'}};
 const s={external:'KM-1',lines:[line,line],consistent:true,priceKnown:true,shipping:0,matched:2,goods:1024,payable:1024,o:{status:'confirmed'}};
 const f=orderFields(s,new Date('2026-12-16T21:10:00Z'));
 assert.equal(f.ДатаСогласования,'2026-12-17T00:00:00');
 assert.deepEqual(f.Товары.map(t=>t.КлючСвязи),['1','2']);
 assert.notEqual(f.Товары[0].ИдентификаторСтроки,f.Товары[1].ИдентификаторСтроки);
 const mapped={...f,ЦенаВключаетНДС:true,Согласован:true,Товары:f.Товары.map(t=>({...t,Упаковка_Key:'pack',Склад_Key:'wh',СуммаНДС:92.33}))};
 const draft=prepareOrder(mapped,f);
 assert.equal(draft.СкидкиРассчитаны,true);
 assert.equal(draft.Posted,false);
 assert.equal(draft.Согласован,undefined);
 assert.deepEqual(prepareOrder(mapped,f),draft);
 assert.throws(()=>prepareOrder(mapped,orderFields({...s,shipping:1})));
 mapped.Товары[0].Цена=511;
 assert.throws(()=>prepareOrder(mapped,f));
});

test('Оптовый прайс сохраняет копейки, исключает будущие цены, дубли и резерв',async()=>{
 const {wholesale,latest}=require('../src/onec/wholesale');
 const {totalFor}=require('../src/money');
 const id=require('node:crypto').randomUUID;
 const w=id(),p=id(),t=id();
 const base={Номенклатура_Key:p,Склад_Key:w};
 const row={...base,ВидЦены_Key:t,Period:'2025-01-01T00:00:00',Цена:11.48};
 const at=Date.parse('2025-02-01');
 assert.equal(latest([row,{...row,Цена:12}],t,at).get(p).price,0);
 const query=async(path,f,c,n,o,skip)=>{
  if(path==='Catalog_Склады')return ['Варшавка','Краснодар','СПБ'].map((Description,i)=>({Description,Ref_Key:i?id():w}));
  if(path==='Catalog_ВидыЦен')return [{Description:'Оптовый прайс',Ref_Key:t}];
  if(path==='Catalog_Номенклатура')return skip?[]:[{Артикул:'A',Ref_Key:p},{Артикул:'B',Ref_Key:id()}];
  if(path.startsWith('InformationRegister'))return [row,{...row,Period:'2025-03-01T00:00:00',Цена:50}];
  if(path.includes('ТоварыНа'))return [{...base,ВНаличииBalance:9}];
  if(path.includes('КОтгрузке'))return [{...base,КОтгрузкеBalance:2,ВРезервеBalance:0}];
  return [{...base,Склад:w,ВНаличииBalance:7,РезервироватьНаСкладеBalance:3,ЗаблокированоВНаличииBalance:0,ПоступитBalance:0}];
 };
 const items=['B','B','B','C'].map((sku,i)=>({sku,onec_ref:i?id():p,onec_pack:id(),onec_units:1,price:98,qty:3}));
 await wholesale(items,query,at);
 assert.deepEqual(items.map(x=>[x.price,x.stock]),[[11.48,4],[0,0],[0,0],[0,0]]);
 assert.equal(totalFor(items),34.44);
 assert.deepEqual(items[0].store_stock,{"Варшавка":4});
});

test('Города в подписях складов и пунктов самовывоза',()=>{
 const label=require('../src/warehouseLabel');
 assert.equal(label('Варшавка'),'Москва');
 assert.equal(label('СПБ'),'Санкт-Петербург');
 assert.equal(label('СПб · адрес'),'Санкт-Петербург · адрес');
 assert.equal(label('СПБ (Просрок)'),'Санкт-Петербург (Просрок)');
 assert.equal(label('Краснодар'),'Краснодар');
 assert.equal(label('ул. Варшавка, 1'),'ул. Варшавка, 1');
});

test('Покупатель видит остатки по складам только на странице товара',()=>{
 const {cardsHtml}=require('../src/shopViews');
 const p={id:1,brand:'A',name:'B',stock:9,price:50,store_stock:{Варшавка:4,СПБ:5,Выставка:123}};
 const second={...p,id:2,store_stock:{Краснодар:7}};
 const render=item=>String(cardsHtml([item],new Map()));
 const detail=item=>String(require('../src/shopViews').productPage({p:item,facets:{},related:[],cart:new Map()}));
 assert.doesNotMatch(render(p),/store-stock/);
 assert.doesNotMatch(render({...p,variants:[p,second]}),/store-stock/);
 const card=detail(p);
 assert.match(card,/Москва.*4 шт.*Краснодар.*Нет.*Санкт-Петербург.*5 шт./s);
 assert.doesNotMatch(card,/Варшавка|Выставка|123 шт./);
 assert.match(detail(second),/Краснодар.*7 шт./s);
 assert.doesNotMatch(detail({...p,store_stock:null}),/store-stock/);
});

test('Галерея плитки учитывает уникальные фото и разрешение оригинала',()=>{
 const {cardsHtml}=require('../src/shopViews');
 const p={id:1,brand:'A',name:'B',price:50,image:'a.400.jpg'};
 const render=images=>String(cardsHtml([{...p,images}],new Map()));
 assert.doesNotMatch(render(['a.970.jpg','a.970.jpg']),/tile-dots/);
 const gallery=render(['a.970.jpg','b.970.jpg']);
 assert.match(gallery,/tile-dots/);
 assert.doesNotMatch(gallery,/tile-thumbs|photo-next/);
 assert.equal(gallery.match(/Показать фото/g).length,2);
 assert.match(gallery,/b.400.jpg 400w, b.970.jpg 970w/);
 assert.equal(gallery.match(/class="pcard-img"/g).length,2);
});

test('Fresh Comfort — вес через запятую и тире, без потери десятичной части',()=>{
 const {parseFeed}=require('../src/feed');
 const items=parseFeed('<yml_catalog><shop><offers>'+[', 4 кг',' - 12 кг',', 1,5 кг',' 1,5 кг'].map((suffix,i)=>
   `<offer id="${i+1}"><vendor>Fresh Comfort</vendor><name>Fresh Comfort Наполнитель${suffix}</name></offer>`).join('')+'</offers></shop></yml_catalog>');
 assert.deepEqual(items.map(p=>p.pack),['4 кг','12 кг','1,5 кг',null]);
 assert.equal(items[0].name,items[1].name);
 assert.equal(items[3].name,'Наполнитель 1,5 кг');
});

test('Витрина показывает цену за кг только для сухого корма при однозначном весе и точки при нескольких фото',()=>{
 const {cardsHtml}=require('../src/shopViews');
 const render=(pack,images,category='dry',name='Корм')=>String(cardsHtml([{id:1,category,brand:'Марка',name,pack,images,price:512}],new Map()));
 const page=render('1,5 кг',['a.jpg','b.jpg']);
 assert.match(page,/341,33 ₽\/кг/);
 assert.match(page,/Показать фото 2/);
 assert.match(render('500 г',[]),/1.024 ₽\/кг/);
 assert.ok(!render('35 г',[],'dry','Сухой шампунь').includes('₽/кг'));
 for(const category of ['wet','treats','litter','other','supplements',null]){
  const card=render('1,5 кг',[],category);
  assert.ok(!card.includes('₽/кг'));
  assert.match(card,/512 ₽/);
 }
 for(const pack of ['5 л','75 г х 12 шт','10 таблеток',null]){
  assert.doesNotMatch(render(pack,['a.jpg']),/₽\/кг|tile-dots/);
 }
});
