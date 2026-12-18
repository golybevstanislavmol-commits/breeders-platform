const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { createHash } = require('node:crypto');
const deliveryRings = require('../public/deliveryRings');
const unpack = require('../public/deliveryDistricts');

const box = (x, y, w, h = w) => [[x,y], [x+w,y], [x+w,y+h], [x,y+h]];
const district = (id, x, y, w, h = w) => ({
  id, name: 'Район ' + id, region: 'Область', hits: [{ live: true }],
  box: [x,y,x+w,y+h], polygons: [[box(x,y,w,h)]],
});
const ckad = polygon => ({ id: 'mk-ckad', polygon, active: false });
const mkad = polygon => ({ id: 'mk-mkad', polygon, active: false });
const area = polygons => polygons.reduce((sum, poly) => sum + poly.reduce((value, ring, i) => {
  let total = 0, [a,b] = ring.at(-1);
  for (const [x,y] of ring) {
    total += a * y - b * x;
    a = x;
    b = y;
  }
  return value + (i ? -1 : 1) * Math.abs(total / 2);
}, 0), 0);

test('Нет пригодных колец, исходный массив возвращается целиком', () => {
  const rows = [district(1, 0,0,10)];
  const other = { id: 'mk-2-1', polygon: box(0,0,10), active: true };
  for (const zones of [[], [other], [ckad([]), mkad([[1,1],[2,2]])], [ckad([[0,0],[1,1],[2,2]])]]) {
    const result = deliveryRings(rows, zones);
    assert.equal(result.outside, rows);
    assert.deepEqual(result.rings, []);
  }
});

test('Каждое кольцо работает отдельно даже при выключенном рейсе, касание сохраняет район', () => {
  const rows = [district(1, 2,2,2), district(2, 8,2,6), district(3, 10,0,2), district(4, 50,50,5)];
  for (const zone of [mkad(box(0,0,10)), ckad(box(0,0,10))]) {
    const { outside, rings } = deliveryRings(rows, [zone]);
    assert.deepEqual(rings.map(r => r.id), [zone.id]);
    assert.deepEqual(rings[0].box, [0,0,10,10]);
    assert.deepEqual(outside.map(d => d.id), [2,3,4]);
    const [cut, touching, remote] = outside;
    assert.equal(remote, rows[3]);
    assert.equal(touching, rows[2]);
    assert.equal(cut.clipped, true);
    assert.deepEqual(cut.box, [10,2,14,8]);
    assert.equal(area(cut.polygons), 24);
    assert.equal(cut.hits, rows[1].hits);
    assert.equal(cut.region, rows[1].region);
  }
});

test('Вложенные МКАД и ЦКАД разделены, исходные координаты и свойства не меняются', () => {
  const rows = [district(1, -1,-1,12), district(2, 1,1,1), district(3, 5,5,1)];
  const inner = box(3,3,4);
  const zones = [mkad([...inner, inner[0]]), ckad(box(0,0,10).reverse())];
  const before = structuredClone({ rows, zones });
  const { outside, rings } = deliveryRings(rows, zones);
  assert.deepEqual({ rows, zones }, before);
  assert.deepEqual(rings.map(r => r.id), ['mk-ckad', 'mk-mkad']);
  assert.equal(rings[0].polygons[0].length, 2);
  assert.equal(area(rings[0].polygons), 84);
  assert.equal(area(rings[1].polygons), 16);
  assert.equal(outside.length, 1);
  assert.equal(area(outside[0].polygons), 44);
  assert.equal(outside[0].polygons[0].length, 2);
  assert.deepEqual(outside[0].box, rows[0].box);
});

test('Отверстия в районах, разделение на части и удаление покрытого острова MultiPolygon', () => {
  const island = district('остров', 0,0,3);
  island.polygons.push([box(10,10,3)]);
  island.box = [0,0,13,13];
  const lake = district('озеро', 0,0,12);
  lake.polygons[0].push(box(1,1,8));
  const result = deliveryRings([island, lake], [ckad(box(1,1,8))]);
  assert.equal(result.outside[1], lake);
  const [cut] = deliveryRings([island], [mkad(box(0,0,4))]).outside;
  assert.deepEqual(cut.box, [10,10,13,13]);
  assert.equal(cut.polygons.length, 1);
  const [split] = deliveryRings([district('полоса', 0,0,12)], [ckad(box(4,-2,4,16))]).outside;
  assert.equal(split.polygons.length, 2);
  assert.equal(area(split.polygons), 96);
});

test('Пересекающиеся контуры черновика не дают двойной площади', () => {
  const zones = [ckad(box(0,0,6)), mkad(box(4,0,6))];
  const rows = [district(1, 0,0,10,6), district(2, -1,-1,12,8)];
  const { outside, rings } = deliveryRings(rows, zones);
  assert.deepEqual(outside.map(row => row.id), [2]);
  assert.equal(area(outside[0].polygons), 36);
  assert.deepEqual(rings[0].box, [0,0,4,6]);
  assert.deepEqual(rings.map(r => area(r.polygons)), [24,36]);
});

test('Повторная отрисовка обновляет свойства, учитывает перенос границы и новый район', () => {
  const row = district('A', 0,0,8);
  const zones = [mkad(box(0,0,4))];
  const [first] = deliveryRings([row], zones).outside;
  const [newInfo] = deliveryRings([{ ...row, name: 'Новое имя', hits: [] }], zones).outside;
  assert.equal(first.polygons, newInfo.polygons);
  assert.equal(newInfo.name, 'Новое имя');
  assert.deepEqual(newInfo.hits, []);
  assert.equal(area(newInfo.polygons), 48);
  for (const point of zones[0].polygon) point[0] += 6;
  const [changed] = deliveryRings([row], zones).outside;
  assert.equal(area(changed.polygons), 56);
  assert.equal(deliveryRings([district('A', 7,1,1)], zones).outside.length, 0);
});

test('Локальный UMD 0.15.7 совпадает с файлом из npm и загружается в браузерном порядке', () => {
  const context = {};
  context.window = context;
  for (const file of ['deliveryOverlap', 'vendor/polygon-clipping.umd.min', 'deliveryRings']) {
    const code = readFileSync(require.resolve('../public/' + file), 'utf8');
    if (file.startsWith('vendor/')) assert.equal(createHash('sha256').update(code).digest('hex'),
      '7f8619e84a86ce8dd400c9b50430e9c8cf8f26027b19eeb479f109f5c1a9d688');
    runInNewContext(code, context);
  }
  const { outside } = context.deliveryRings([district(1, 1,1,4)], [ckad(box(0,0,2))]);
  assert.equal(area(outside[0].polygons), 15);
});

test('Реальные контуры Москвы и полный набор районов из поставки', () => {
  const { regions } = require('../public/districts/index.json');
  const rows = Object.entries(regions).flatMap(([code, region]) =>
    require('../public/districts/' + code + '.json').map(d => unpack(d, region)));
  const load = name => JSON.parse(readFileSync(require.resolve('../public/' + name + '.geojson'), 'utf8'))
    .geometry.coordinates[0].slice(0, -1);
  const outer = load('ckad-a113-v381'), inner = load('mkad');
  const { outside, rings } = deliveryRings(rows, [ckad(outer), mkad(inner)]);
  assert.equal(rings.length, 2);
  assert.equal(rings[0].polygons[0].length, 2);
  assert.ok(Math.abs(area([[outer]]) - area(rings[0].polygons) - area(rings[1].polygons)) < 1e-8);
  assert.ok(outside.length > 0 && outside.length < rows.length);
  const clipped = outside.filter(row => row.clipped);
  assert.ok(clipped.length > 0);
  for (const row of clipped) {
    const after = area(row.polygons);
    const original = rows.find(item => item.id === row.id);
    assert.ok(after > 0 && after < area(original.polygons), row.name);
    assert.ok(row.box.every(Number.isFinite));
  }
});
