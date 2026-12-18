const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const overlap = require('../public/deliveryOverlap');

const box = (x, y, w, h = w) => [[x,y], [x+w,y], [x+w,y+h], [x,y+h]];
const closed = ring => [...ring, ring[0]];
const square = box(0, 0, 10);

test('Открытые и замкнутые кольца, совпадение контура, вложение с обеих сторон', () => {
  const district = [[closed(square)]];
  assert.equal(overlap(district, square), 'full');
  assert.equal(overlap(district, closed(square).reverse()), 'full');
  assert.equal(overlap([[square]], box(-1, -1, 12)), 'full');
  assert.equal(overlap(district, box(2, 2, 1)), 'partial');
  assert.equal(overlap(district, box(-1, 2, 4)), 'partial');
  assert.equal(overlap(district, box(20, 20, 10)), 'none');
});

test('Касание вершиной, общей стороной и наклонной границей не даёт общей площади', () => {
  assert.equal(overlap([[square]], box(10, 10, 5)), 'none');
  assert.equal(overlap([[square]], box(10, 2, 5)), 'none');
  assert.equal(overlap([[square]], box(3, -5, 5)), 'none');
  const triangle = [[0,0],[4,0],[0,4]];
  assert.equal(overlap([[triangle]], [[4,4],[4,0],[2,2],[0,4]]), 'none');
  assert.equal(overlap([[triangle]], [[0,0],[4,0],[2,2],[0,4]]), 'full');
  assert.equal(overlap([[triangle]], [[1,3],[2,4],[0,4]]), 'none');
  assert.equal(overlap([[triangle]], [[1,3 - 1e-8],[2,4],[0,4]]), 'partial');
});

test('Пересечение внутри полосы без вершин внутри другого полигона', () => {
  const diagonal = [[0,0],[1,0],[11,10],[10,10]];
  const crossing = [[2,0],[3,0],[-7,10],[-8,10]];
  assert.equal(overlap([[diagonal]], crossing), 'partial');
  assert.equal(overlap([[crossing]], diagonal), 'partial');
  assert.equal(overlap([[box(4, 0, 2, 10)]], box(0, 4, 10, 2)), 'partial');
});

test('Округление десятичных координат не превращает касание в пересечение', () => {
  const triangle = [[37.5,55.4],[38.3,55.2],[37.8,56.7]];
  // 37.9,55.3 — середина нижнего ребра.
  const touching = [[37.9,55.3],[37.7,55.8],[38.1,55.8]];
  assert.equal(overlap([[touching]], triangle), 'full');
  touching[0][1] -= 0.0000001;
  assert.equal(overlap([[touching]], triangle), 'partial');
});

test('Вогнутая граница, все вершины района внутри, но часть территории снаружи', () => {
  const u = [[0,0],[10,0],[10,10],[6,10],[6,4],[4,4],[4,10],[0,10]];
  assert.equal(overlap([[box(1,1,8)]], u), 'partial');
  assert.equal(overlap([[box(4,4,2,6)]], u), 'none');
  assert.equal(overlap([[box(1,5,3)]], u), 'full');
  assert.equal(overlap([[u]], u), 'full');
});

test('Отверстия исключаются из площади независимо от ориентации колец', () => {
  const hole = box(3, 3, 4);
  const district = [[square, closed(hole), box(8, 8, 1).reverse()]];
  assert.equal(overlap(district, hole), 'none');
  assert.equal(overlap(district, box(4, 4, 1)), 'none');
  assert.equal(overlap(district, box(6, 6, 2)), 'partial');
  assert.equal(overlap(district, square), 'full');
  assert.equal(overlap([...district, [box(4, 4, 1)]], hole), 'partial');
});

test('Учитываются все части MultiPolygon, в том числе разделённые по широте', () => {
  const district = [[box(2, 2, 2)], [box(2, 12, 2)]];
  assert.equal(overlap(district, square), 'partial');
  assert.equal(overlap(district.slice().reverse(), square), 'partial');
  assert.equal(overlap(district, box(0, 0, 15)), 'full');
  assert.equal(overlap(district, box(0, 4, 10, 8)), 'none');
});

test('Кэш учитывает перемещение точки на месте и изменение числа вершин', () => {
  const route = box(0, 0, 10);
  const district = [[square]];
  assert.equal(overlap(district, route), 'full');
  route[2][0] -= 1;
  assert.equal(overlap(district, route), 'partial');
  route[2] = [10,10];
  route.push(route[0]);
  assert.equal(overlap(district, route), 'full');
});

test('Незавершённые и пустые контуры не создают покрытие', () => {
  for (const route of [null, [], [[1,1],[2,2]], [[1,1],[2,2],[3,3]], [[0,0], [1,1], [1,NaN]]]) {
    assert.equal(overlap([[square]], route), 'none');
  }
  for (const empty of [null, [], [[]], [[[]]]]) assert.equal(overlap(empty, square), 'none');
});

test('Браузерный скрипт без CommonJS и реальный контур ЦКАД', () => {
  const window = {};
  runInNewContext(readFileSync(require.resolve('../public/deliveryOverlap'), 'utf8'), { window });
  const ckad = JSON.parse(readFileSync(require.resolve('../public/ckad-a113-v381.geojson'), 'utf8')).geometry.coordinates[0];
  const check = window.deliveryOverlap;
  assert.equal(check([[box(37.61, 55.75, 0.01)]], ckad), 'full');
  assert.equal(check([[box(30.31, 59.9, 0.01)]], ckad), 'none');
  assert.equal(check([[box(36, 54, 4)]], ckad), 'partial');
  assert.equal(check([[ckad]], ckad), 'full');
});
