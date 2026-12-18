const test = require('node:test');
const assert = require('node:assert/strict');
const directory = require('../public/districts/index.json');
const { indexDistricts, build, view, inScope } = require('../public/deliveryCoverageModel');
const unpack = require('../public/deliveryDistricts');
const districts = require('../src/delivery/districts');
const { regionalPlan, load } = require('../src/delivery/config');
const plan = regionalPlan();
const areas = unpack.territories(directory).flatMap(({code, region, group, warehouse}) =>
  require('../public/districts/' + code + '.json').map(d => ({ ...unpack(d, region), group, warehouse })));
const catalog = indexDistricts(areas, plan);
const initial = async () => (await load({query:async () => ({rows:[]})})).config.zones;
const statuses = rows => rows.reduce((acc,r) => {
  const { status } = view(r, '', 0);
  acc[status] = (acc[status] || 0) + 1;
  return acc;
}, {});

test('Справочник 38 регионов. 47 остановок в 45 округах, все 37 правил районов однозначны', async () => {
  assert.equal(Object.keys(directory.regions).length,38);
  assert.equal(catalog.byId.size,1096);
  const cityIds = new Set(), districtIds = new Set();
  for (const stop of plan.flatMap(z => z.cities)) {
    const matches = catalog.lookup(stop.rule);
    assert.equal(matches.length,1,stop.rule);
    cityIds.add(matches[0].id);
    if (stop.districtRule) {
      const pairs = catalog.lookup(stop.districtRule);
      assert.equal(pairs.length,1,stop.districtRule);
      assert.equal(pairs[0].entire,true,stop.districtRule);
      districtIds.add(pairs[0].id);
    }
  }
  assert.equal(cityIds.size,45);
  assert.equal(districtIds.size,37);
  const map = build(catalog, await initial());
  assert.deepEqual(map.unknown,[]);
  assert.deepEqual(statuses(map.rows), { full:37, partial:17, empty:875, off:19 });
  assert.equal(catalog.lookup('Орловская область / Орёл')[0].id ===
    catalog.lookup('Орловская область / Орловский район')[0].id,false);
});

test('Пробный ЦКАД не меняет ни исходный контур, ни статусы обычной карты',async () => {
  const zones = await initial();
  zones.find(z => z.id === 'mk-ckad').active = false;
  const copy = structuredClone(zones);
  const { rows, rings } = build(catalog,zones,true);
  assert.equal(rings.length,2);
  assert.equal(rows.length,948);
  assert.equal(rows.filter(r => r.clipped).length,16);
  assert.equal(rows.filter(r => r.region === 'Москва').length,3);
  assert.equal(rows.filter(r => r.region === 'Московская область').length,37);
  const outer = rings.find(r => r.id === 'mk-ckad');
  assert.equal(outer.polygons[0].length,2);
  assert.equal(view(outer,'Москва',5).status,'full');
  assert.equal(view(outer,'Краснодар',5).status,'empty');
  assert.deepEqual(zones,copy);
  const normal = build(catalog,zones);
  assert.equal(view(normal.rings.find(r => r.id === 'mk-ckad'),'',0).status,'off');
  assert.deepEqual(statuses(normal.rows),statuses(rows));
  assert.ok(!rows.some(d=>d.hits.some(h=>h.zone.id==='mk-ckad' || h.zone.id==='mk-mkad')));
});

test('Недельная сводка разделяет выключенные рейсы, другие дни и правила вне карты',async () => {
  const zones = await initial();
  zones.find(z => z.id === 'mk-2-1').include.push('Чужая область / Пример');
  const { rows, unknown } = build(catalog,zones);
  assert.deepEqual(unknown.map(m => m.rule),['Чужая область / Пример']);
  const kolomna = rows.find(r => r.id === '181356');
  assert.equal(view(kolomna,'Москва',2).status,'full');
  assert.equal(view(kolomna,'Москва',3).status,'other');
  const spb = rows.filter(r => r.region === 'Санкт-Петербург');
  assert.deepEqual(statuses(spb),{off:18});
  const len = rows.filter(r => r.region === 'Ленинградская область');
  assert.deepEqual(statuses(len),{empty:18});
  const chosen = {...zones.find(z => z.id === 'mk-2-1'),include:[], districts:len.slice(0,2).map(d=>d.id)};
  assert.deepEqual(statuses(build(catalog,[chosen]).rows),{full:2, empty:1094});
  const guarded = {...chosen,exclude:['Неизвестный посёлок']};
  assert.deepEqual(statuses(build(catalog,[guarded]).rows),{partial:2, empty:1094});
});

test('Округа распределены по складам, Нижегородская область остаётся в московских рейсах', async () => {
  const { rows } = build(catalog, await initial());
  const codes = unpack.territories(directory).map(a => a.code);
  assert.deepEqual(codes.sort(), Object.keys(directory.regions).sort());
  for (const [group, warehouse, regions, count] of [
    ['ЦФО','Москва',18,478], ['СЗФО','Санкт-Петербург',11,217],
    ['ЮФО','Краснодар',8,203], ['ПФО','Москва',1,50],
  ]) {
    const subset = rows.filter(r => inScope(r,group,''));
    assert.equal(new Set(subset.map(d => d.region)).size,regions);
    assert.equal(subset.length,count);
    for (const row of subset) {
      assert.equal(districts.get(row.id).warehouse,warehouse);
      assert.ok(inScope(row,row.region,warehouse));
    }
  }
  const ad = rows.filter(r => inScope(r,'Республика Адыгея','Краснодар'));
  assert.deepEqual(statuses(ad),{empty:9});
  assert.equal(ad.filter(r => /район/.test(r.name)).length,7);
  assert.equal(rows.filter(r => inScope(r,'','Краснодар')).length,203);
  assert.equal(rows.filter(r => inScope(r,'','Санкт-Петербург')).length,217);
  assert.equal(rows.filter(r => inScope(r,'','Москва')).length,528);
  const other = { ...ad[0], hits:[{ zone:{ warehouse:'Москва' } }] };
  assert.ok(inScope(other,'','Москва'));
  assert.ok(!inScope(other,'ЦФО','Москва'));
  assert.ok(!inScope(other,'','Санкт-Петербург'));
  assert.equal(catalog.lookup('Адыгея / Яблоновский')[0].id,'365285');
});

test('Карта делит покрытие между остатком и частью, исключение действует только в выбранном рейсе', () => {
  const parent = '1850091';
  const cut = { parent, id:'part-east', name:'Восток Майкопа',
    polygon:[[40.10,44.50],[40.25,44.50],[40.25,44.74],[40.10,44.74]] };
  const shared = { active:true, days:[3], warehouse:'Краснодар', include:[], exclude:[], polygon:[] };
  const text = { ...shared, id:'text', include:['Адыгея / Майкоп'], omitDistricts:[cut.id] };
  const explicit = { ...shared, id:'both', districts:[parent,cut.id], warehouse:'Москва' };
  const eastOnly = { ...shared, id:'east', polygon:cut.polygon };
  const map = build(catalog,[text,explicit,eastOnly],false,[cut]);
  const west = map.rows.find(r => r.id === parent), east = map.rows.find(r => r.id === cut.id);
  assert.equal(east.name,cut.name);
  assert.equal(east.region,west.region);
  assert.equal(east.baseId,parent);
  assert.equal(west.baseId,parent);
  assert.deepEqual(west.hits.map(h => h.zone.id),['text','both']);
  assert.deepEqual(east.hits.map(h => h.zone.id),['both','east']);
  assert.deepEqual(view(east,'Краснодар',0).omitted,[text]);
  assert.deepEqual(view(east,'Москва',0).omitted,[]);
  assert.equal(view(east,'Краснодар',0).status,'full');
  assert.equal(view(west,'Краснодар',0).status,'partial');
  assert.deepEqual(map.unknown,[]);
  const restored = build(catalog,[{ ...text,omitDistricts:[] }],false,[cut]);
  assert.deepEqual(restored.rows.filter(r => r.hits.length).map(r => r.id),[parent,cut.id]);
  assert.ok(!catalog.byId.has(cut.id));
});
