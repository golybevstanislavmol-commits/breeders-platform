const test = require('node:test');
const assert = require('node:assert/strict');
const { normalize, ckadTemplate } = require('../src/delivery/config');
const { quote } = require('../src/delivery/engine');
const { get, position } = require('../src/delivery/districts');
const unpack = require('../public/deliveryDistricts');
const { regions } = require('../public/districts/index.json');

const kolomna = '181356', stupino = '186463';
const zone = {
  id: 'regional', name: 'Коломна', warehouse: 'Москва', active: true,
  days: [2], price: 250.50, min: 1000, freeFrom: 3000, districts: [kolomna],
};
const point = (lon, lat) => ({ exact: true, lon, lat });
const home = { ...point(38.754, 55.104), region: 'Московская область', city: 'Коломна' };
const monday = new Date('2026-03-02T10:59:59Z');
const calc = (zones, address = home, goods = 2000, now = monday) =>
  quote(normalize({ enabled: false, zones }), address, goods, now);

test('Рейс по Адыгее учитывает все девять территорий, отдельно от Краснодара', () => {
  const ad = require('../public/districts/AD.json');
  const route = { ...zone, warehouse:'Краснодар', districts:ad.map(d => d.id) };
  for (const [lon,lat,id] of [[40.102,44.609,'1850091'], [39.19,44.88,'1850083'],
    [38.94,44.99,'365285'], [40.18,44.29,'365277']]) {
    const addr = point(lon,lat);
    assert.deepEqual(ad.filter(d => position(get(d.id),lon,lat) === 'inside').map(d=>d.id),[id]);
    manual(calc([{ ...route, active:false }],addr));
    assert.equal(calc([route],addr).warehouse,'Краснодар');
  }
  manual(calc([route],point(38.976,45.035)));
});

test('Назначение районов в новых регионах работает по координатам дома', () => {
  const zones = ['KGD','VOR','ROS'].map((code,i) => ({
    ...zone, id:code, districts:require('../public/districts/'+code+'.json').map(d=>d.id),
    warehouse:['Санкт-Петербург','Москва','Краснодар'][i],
  }));
  assert.equal(calc(zones,point(20.51058,54.71013)).zoneId,'KGD');
  assert.equal(calc(zones,point(39.2,51.66)).zoneId,'VOR');
  assert.equal(calc(zones,point(39.72,47.23)).zoneId,'ROS');
  manual(calc(zones,point(39.38627,51.826)));
});

function manual(result) {
  assert.equal(result.matched, false);
  assert.equal(result.zoneId, '');
  assert.equal(result.warehouse, '');
  assert.equal(result.price, null);
  assert.deepEqual(result.dates, []);
  assert.ok(result.reason);
}

test('Сервер находит каждый район карты по уникальному строковому ID', () => {
  const ids = new Set();
  for (const [code, region] of Object.entries(regions)) {
    const rows = require('../public/districts/' + code + '.json');
    assert.ok(rows.length, code);
    for (const item of rows) {
      assert.match(item.id, /^\d+$/);
      assert.ok(!ids.has(item.id), item.id);
      ids.add(item.id);
      const entry = get(item.id);
      assert.equal(entry.region, region);
      assert.equal(entry.item.name, item.name);
      const { polygons, margin } = unpack(item, region);
      assert.ok(margin > 0 && polygons.length, item.id);
      for (const poly of polygons) {
        assert.ok(poly.length, item.id);
        for (const ring of poly) {
          assert.ok(ring.length >= 4, item.id);
          assert.deepEqual(ring[0], ring.at(-1), item.id);
          assert.equal(position(entry, ...ring[0]), 'boundary', item.id);
        }
      }
    }
  }
});

test('Районы достаточны для активного маршрута, повторы удаляются, пустое поле не меняет старые настройки', () => {
  const districts = [stupino, kolomna, stupino];
  const config = normalize({ zones: [{ ...zone, districts }] });
  assert.deepEqual(config.zones[0].districts, [stupino, kolomna]);
  assert.deepEqual(normalize(config), config);
  assert.equal(config.enabled, false);
  assert.deepEqual(districts, [stupino, kolomna, stupino]);
  const legacy = { ...zone, include: ['Коломна'], districts: [] };
  assert.ok(!Object.hasOwn(normalize({ zones: [legacy] }).zones[0], 'districts'));
  assert.throws(() => normalize({ zones: [{ ...zone, districts: [] }] }), /адреса|границ/);
});

test('Настройки отклоняют ошибочные ID, более 1000 элементов и привязку района к ЦКАД', () => {
  for (const districts of [null, kolomna, [Number(kolomna)], [''], ['99999999999'], [{}], Array(1001).fill(kolomna)]) {
    assert.throws(() => normalize({ zones: [{ ...zone, districts }] }), /район/i);
  }
  assert.throws(() => normalize({ zones: [{ ...ckadTemplate(), districts: [kolomna] }] }), /ЦКАД/);
  manual(quote({ zones: [{ ...zone, districts: ['99999999999'] }] }, home, 2000, monday));
});

test('Точный адрес попадает в один из выбранных округов без текстовой привязки и получает тариф и рейс', () => {
  const zones = [{ ...zone, districts: [stupino, kolomna], closed: ['2026-03-10'], extra: ['2026-03-06'] }];
  assert.deepEqual(calc(zones, point('38.754', '55.104')), {
    matched: true, zoneId: 'regional', route: 'Коломна', warehouse: 'Москва', min: 1000,
    freeFrom: 3000, price: 250.50, belowMinimum: false, reason: '',
    dates: ['2026-03-03', '2026-03-06', '2026-03-17'],
  });
  const rural = { ...point(37.957, 55.128), settlement: 'рп Михнево' };
  assert.equal(calc(zones, rural, 3000).price, 0);
  assert.equal(calc(zones, rural, 999.99).belowMinimum, true);
  assert.equal(calc(zones, home, 2000, new Date('2026-03-02T11:00:00Z')).dates[0], '2026-03-06');
  manual(calc(zones, point(37.618, 55.75)));
  manual(calc(zones, point(home.lat, home.lon)));
  manual(calc([{ ...zone, active: false }]));
});

test('Отдельный городской округ внутри района и обе части составного района', () => {
  const yaroslavl = point(39.89, 57.627);
  const district = { ...zone, districts: ['942455'] };
  const city = { ...zone, id: 'city', districts: ['1701436'] };
  manual(calc([district], yaroslavl));
  assert.equal(calc([city, district], yaroslavl).zoneId, city.id);
  assert.equal(calc([city, district], point(40.022, 57.611)).zoneId, district.id);
  const poshekhonye = get('1549144');
  assert.equal(position(poshekhonye, 39.3056, 58.514), 'inside');
  assert.equal(position(poshekhonye, 38.6978, 58.7915), 'inside');
});

test('Ребро и полоса погрешности с обеих сторон требуют согласования даже при совпадении по названию', () => {
  const entry = get(kolomna);
  const { polygons, margin } = unpack(entry.item, entry.region);
  const ring = polygons[0][0];
  // Длинное ребро позволяет отступить по нормали в обе стороны вдали от вершины.
  const length = ([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const edge = ring.slice(1).map((b, i) => [ring[i], b]).sort((a, b) => length(b) - length(a))[0];
  const [[x, y], [u, v]] = edge;
  function offset(factor) {
    const k = factor * margin / 1e5 / length(edge);
    return [(x + u) / 2 + (v - y) * k, (y + v) / 2 - (u - x) * k];
  }
  for (const delta of [-0.5, 0, 0.5]) {
    const coords = offset(delta);
    assert.equal(position(entry, ...coords), 'boundary');
    manual(calc([{ ...zone, include: ['Коломна'] }], { ...home, ...point(...coords) }));
  }
  assert.deepEqual([-2, 2].map(n => position(entry, ...offset(n))).sort(), ['inside', 'outside']);
});

test('Приоритет решает спор геометрий, текст уступает району, ЦКАД сохраняет ежедневный рейс', () => {
  const text = { ...zone, id: 'text', districts: [], include: ['Коломна'], priority: 999 };
  const other = { ...zone, id: 'other' };
  assert.equal(calc([text, zone]).zoneId, zone.id);
  manual(calc([zone, other]));
  for (const pair of [[zone, other], [other, zone]]) {
    assert.equal(calc(pair.map(z => z === other ? { ...z, priority: 20 } : z)).zoneId, other.id);
  }
  const friday = new Date('2026-03-06T10:00:00Z');
  const ckad = { ...ckadTemplate(), active: true };
  const result = calc([{ ...zone, districts: ['173406'] }, ckad], point(37.729, 55.91), 2000, friday);
  assert.equal(result.zoneId, 'mk-ckad');
  assert.equal(result.dates[0], '2026-03-07');
  // Нечёткая граница Мытищ не перебивает однозначное попадание в приоритетный контур ЦКАД.
  const edge = point(37.45249,55.98283);
  assert.equal(calc([{ ...zone, districts: ['173406'] }, ckad], edge).zoneId, 'mk-ckad');
});

test('Исключения по названию и ФИАС действуют внутри района и не отменяют другой маршрут', () => {
  const id = '40228f1e-d470-47bc-bc89-2ba29e3d7517';
  const excluded = { ...zone, exclude: ['Московская область / Коломна'] };
  manual(calc([excluded]));
  manual(calc([excluded], { ...home, region: '' }));
  manual(calc([{ ...zone, exclude: ['ФИАС: ' + id] }], { ...home, cityId: id.toUpperCase() }));
  assert.equal(calc([excluded, { ...zone, id: 'local' }]).zoneId, 'local');
});

test('Без точного дома остаётся текстовый маршрут, если его не оспаривает район этого региона', () => {
  const text = { ...zone, id: 'text', districts: [], include: ['Московская область / Коломна'] };
  const spb = { ...zone, id: 'spb', districts: ['1114902'], warehouse: 'Санкт-Петербург' };
  for (const bad of [{ exact: false }, { exact: 'true' }, { lat: null }, { lon: '' }, { lat: 91 }, { lon: 181 }]) {
    const address = { ...home, ...bad };
    manual(calc([zone], address));
    manual(calc([text, zone], address));
    assert.equal(calc([text, spb], address).zoneId, 'text');
    assert.equal(calc([{ ...zone, include: text.include }], address).zoneId, 'regional');
  }
  const south = { ...zone, id: 'krd', districts: ['269701'], warehouse: 'Краснодар' };
  const zones = [zone, spb, south];
  assert.equal(calc(zones, home).warehouse, 'Москва');
  assert.equal(calc(zones, point(30.345, 59.932)).warehouse, 'Санкт-Петербург');
  assert.equal(calc(zones, point(38.976, 45.035)).warehouse, 'Краснодар');
});
