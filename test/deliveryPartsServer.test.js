const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize, load, save, ckadTemplate, mkadTemplate } = require('../src/delivery/config');
const { quote } = require('../src/delivery/engine');

const city = '1850091'; // городской округ Майкоп
const box = (x,y,u,v) => [[x,y],[u,y],[u,v],[x,v]];
const east = { id:'part-east', parent:city, name:'Восток', polygon:box(40.10,44.50,40.25,44.74) };
const north = { id:'part-north', parent:east.id, name:'Север', polygon:box(40,44.61,40.25,44.74) };
const route = { id:'ad', name:'Адыгея', warehouse:'Краснодар', active:true, days:[3], price:500 };
const point = (lon, lat) => ({ lon, lat, exact:true });
const addr = (x, y=44.609) => ({ ...point(x,y), region:'Республика Адыгея', city:'Майкоп' });
const westHome = addr(40.09), eastHome = addr(40.12), northHome = addr(40.12,44.63);
const make = (...zones) => normalize({ zones, splits:[east,north] });

test('Остаток района и части можно назначать на разные рейсы, в том числе после повторного деления', () => {
  const all = make({ ...route, districts:[city,east.id,north.id] });
  const cut = make(
    { ...route, districts:[city,north.id] },
    { ...route, id:'other', districts:[east.id], price:250, days:[5] },
  );
  for (const address of [westHome,eastHome,northHome]) assert.equal(quote(all,address).price,500);
  assert.equal(quote(cut,westHome).zoneId,'ad');
  assert.equal(quote(cut,eastHome).zoneId,'other');
  assert.equal(quote(cut,northHome).zoneId,'ad');
  assert.equal(quote(cut,addr(40.10001)).price,250);
  assert.match(quote(cut,addr(40.1)).reason,/границ/);
  assert.match(quote(cut,addr(40.13,44.61)).reason,/границ/);
  assert.equal(quote(cut,point(40.18,44.29)).matched,false);
  assert.equal(quote(cut,{ ...westHome, exact:false }).matched,false);
});

test('Удаление части из текстового или нарисованного рейса не затрагивает остальные маршруты', () => {
  const other = { ...route, id:'other', districts:[east.id], price:200, priority:-1 };
  for (const rule of [
    { include:['Адыгея / Майкоп'] },
    { polygon:box(39,44,41,45) },
    { districts:[city,north.id], include:['Майкоп'], polygon:box(39,44,41,45) },
  ]) {
    const masked = { ...route, ...rule, omitDistricts:[east.id] };
    const conf = make(masked);
    assert.equal(quote(conf,eastHome).matched,false);
    assert.equal(quote(conf,westHome).zoneId,'ad');
    assert.equal(quote(conf,northHome).zoneId,'ad');
    assert.equal(quote(conf,{ ...eastHome, exact:false }).matched,false);
    assert.equal(quote(conf,addr(40.1)).matched,false);
    assert.equal(quote(make(masked,other),eastHome).zoneId,'other');
  }
  const text = { ...route, include:['Майкоп','Краснодар'], omitDistricts:[city] };
  const config = normalize({ zones:[text] });
  assert.equal(quote(config,westHome).matched,false);
  assert.equal(quote(config,{ city:'Майкоп' }).matched,false);
  assert.equal(quote(config,{ region:'Краснодарский край', city:'Краснодар' }).zoneId,'ad');
  assert.equal(quote(make(text),eastHome).zoneId,'ad');
});

test('Изменение разреза в черновике не меняет исходный район и другие настройки', () => {
  const plain = normalize({ zones:[{ ...route, districts:[city] }] });
  const split = normalize({ zones:plain.zones, splits:[east] });
  const draft = structuredClone(split);
  draft.splits[0].polygon = box(40.14,44.50,40.25,44.74);
  for (const data of [plain,draft,split,plain,split,draft]) {
    assert.equal(quote(data,eastHome).matched,data !== split);
  }
});

test('Сначала вырезаются кольцевые зоны. Домам внутри колец не назначаются части района', () => {
  const rings = [mkadTemplate(),ckadTemplate()];
  const istra = { ...east, parent:'184072', polygon:box(36.84,55.85,37.13,55.99) };
  const config = normalize({ splits:[istra], zones:[...rings,
    { ...route, districts:[istra.id], warehouse:'Москва', priority:10000 }] });
  assert.equal(quote(config,point(36.86,55.915)).zoneId,'ad');
  assert.equal(quote(config,point(37.079,55.814)).zoneId,'mk-ckad');
  assert.equal(quote(config,point(37.604,55.765)).zoneId,'mk-mkad');
  const inside = { ...istra, polygon:box(37.07,55.81,37.08,55.82) };
  assert.throws(() => normalize({ splits:[inside], zones:rings }));
  for (const ring of rings) {
    assert.throws(() => normalize({ zones:[{ ...ring, omitDistricts:[city] }] }),/КАД/);
  }
});

test('Разделения и исключения проходят сохранение в настройках без клиентской геометрии', async () => {
  const raw = { ...east, name:'  Восток   города ', polygons:[], box:[], polygon:[...east.polygon,east.polygon[0]] };
  const source = { splits:[raw,north], zones:[{ ...route, districts:[city], omitDistricts:[east.id,east.id] }] };
  const original = structuredClone(source);
  const config = normalize(source);
  assert.deepEqual(config.splits,[{ ...east,name:'Восток города' },north]);
  assert.deepEqual(config.zones[0].omitDistricts,[east.id]);
  assert.equal(config.enabled,false);
  assert.deepEqual(normalize(config),config);
  assert.deepEqual(source,original);
  let rows = [];
  const db = { async query(sql,args) {
    if (sql.startsWith('SELECT')) return { rows };
    assert.match(sql,/^INSERT INTO settings/);
    rows = [{ value:args[0], version:'1' }];
    return { rowCount:1 };
  } };
  const { revision } = await load(db);
  assert.ok(await save(db,config,revision));
  assert.deepEqual((await load(db)).config,config);
  assert.deepEqual(normalize({ splits:[],zones:[{ ...route, districts:[city], omitDistricts:[] }] }),
    normalize({ zones:[{ ...route, districts:[city] }] }));
});

test('Проверяются порядок разрезов, корректность контуров и ссылки на территории', () => {
  const many = Array.from({length:501},(_,i) => [40+Math.cos(i/80),44+Math.sin(i/80)]);
  for (const splits of [
    null, {}, [null], [east,east], [north,east], Array(101).fill(east),
    ...[{id:'part-'},{id:city},{parent:east.id},{parent:'123456789012'},
      {name:'  '},{name:'я'.repeat(121)},{polygon:[]},{polygon:many},
      {polygon:box(39,43,42,45)},{polygon:box(1,1,2,2)},
      {polygon:[[40,44],[41,45],[40,45],[41,44]]},
    ].map(fields => [{ ...east,...fields }]),
  ]) assert.throws(() => normalize({ zones:[],splits }));
  for (const changes of [
    { districts:['part-missing'] }, { omitDistricts:['part-missing'] }, { omitDistricts:[123] },
    { omitDistricts:[city],districts:[city] }, { omitDistricts:[east.id],districts:[east.id] },
  ]) assert.throws(() => make({ ...route, include:['Майкоп'], ...changes }),/район/);
});
