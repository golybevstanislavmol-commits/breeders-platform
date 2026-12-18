const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const deliveryParts = require('../public/deliveryParts');
const clipping = require('../public/vendor/polygon-clipping.umd.min');

const box = (x, y, w, h = w) => [[x,y], [x+w,y], [x+w,y+h], [x,y+h]];
const district = (id = '1', x = 0) => ({
  id, name:'Район ' + id, region:'Московская область', warehouse:'Москва',
  clipped:true, box:[x,0,x+10,10], polygons:[[box(x,0,10)]],
});
const split = (polygon, parent = '1', id = 'part-a') => ({ id, parent, name:'Участок ' + id, polygon });

function assertPartition(original, rows) {
  for (const [i, row] of rows.entries()) {
    for (const other of rows.slice(i + 1)) {
      assert.deepEqual(clipping.intersection(row.polygons, other.polygons), []);
    }
    for (const polygon of row.polygons) for (const ring of polygon) {
      assert.ok(ring.length >= 4);
      assert.deepEqual(ring[0], ring.at(-1));
    }
  }
  assert.deepEqual(clipping.xor(original.polygons, clipping.union(...rows.map(r => r.polygons))), []);
}

test('Контур обрезается по району, сохраняет его свойства и не меняет соседей или входные данные', () => {
  const rows = [district(), district('2',10)];
  const splits = [split(box(6,-2,8,14))];
  const before = structuredClone({ rows, splits });
  assert.deepEqual(deliveryParts(rows), rows);
  const [rest, neighbor, part] = deliveryParts(rows, splits);
  assert.deepEqual({ rows, splits }, before);
  assert.equal(neighbor, rows[1]);
  assert.deepEqual([rest.id, rest.name, rest.box], ['1', 'Район 1', [0,0,6,10]]);
  assert.deepEqual([part.id, part.name, part.box], ['part-a', 'Участок part-a', [6,0,10,10]]);
  for (const row of [rest, part]) {
    assert.equal(row.baseId, '1');
    assert.equal(row.region, rows[0].region);
    assert.equal(row.warehouse, rows[0].warehouse);
    assert.equal(row.clipped, true);
  }
  assertPartition(rows[0], [rest, part]);
});

test('Повторное деление остатка и новой части сохраняет исходный район и общий охват', () => {
  const row = district();
  const a = split(box(5,0,5,10));
  const b = split(box(2,0,6,10),'1','part-b');
  const c = split(box(4,4,8,8),'part-a','part-c');
  const result = deliveryParts([row],[a,b,c]);
  assert.deepEqual(result.map(r => [r.id, r.box]), [
    ['1',[0,0,2,10]], ['part-a',[5,0,10,4]], ['part-b',[2,0,5,10]], ['part-c',[5,4,10,10]],
  ]);
  assert.ok(result.every(r => r.baseId === '1'));
  assertPartition(row,result);
  const parent = deliveryParts([row],[a])[1];
  assert.deepEqual(deliveryParts([parent],[c]), [result[1], result[3]]);
});

test('При выделении островов сохраняются отверстия и отдельные полигоны', () => {
  const row = district();
  row.polygons[0].push(box(2,2,2));
  row.polygons.push([box(12,0,2)]);
  row.box[2] = 14;
  const [rest, part] = deliveryParts([row],[split(box(1,-1,14,9).reverse())]);
  assert.equal(part.polygons.length, 2);
  assert.equal(part.polygons[0].length, 2);
  assert.deepEqual(part.box, [1,0,14,8]);
  assertPartition(row,[rest,part]);
  assert.throws(() => deliveryParts([row],[split(box(2,2,1))]), /нет площади/);
});

test('Внутренний контур оставляет отверстие, поперечная полоса даёт несколько остатков', () => {
  const row = district();
  const [outside, inner] = deliveryParts([row],[split(box(2,2,5))]);
  assert.equal(outside.polygons[0].length, 2);
  assertPartition(row,[outside,inner]);
  const [rest, strip] = deliveryParts([row],[split(box(4,-1,2,12))]);
  assert.equal(rest.polygons.length, 2);
  assertPartition(row,[rest,strip]);
});

test('Отказ при касании, пустом остатке, ошибках ссылок и повторных кодах', () => {
  const row = district(), a = split(box(1,1,1));
  const before = structuredClone(row);
  for (const polygon of [box(10,0,2), box(10,10,2), box(13,0,1)]) {
    assert.throws(() => deliveryParts([row],[split(polygon)]), /нет площади/);
  }
  assert.throws(() => deliveryParts([row],[split(box(-1,-1,12))]), /всю территорию/);
  assert.throws(() => deliveryParts([row],[split([[1,1],[2,2]])]), /три точки/);
  assert.throws(() => deliveryParts([row],[split(box(0,0,1),'part-b'),a]), /Не найдена/);
  assert.throws(() => deliveryParts([row],[a,a]), /уникальный код/);
  assert.throws(() => deliveryParts([row],[{ ...a, id:'1' }]), /уникальный код/);
  assert.throws(() => deliveryParts([row],[{ ...a, name:' ' }]), /название/);
  assert.throws(() => deliveryParts([row],[a, { ...a, id:'part-b' }]), /нет площади/);
  assert.deepEqual(row,before);
});

test('Один контур выделяет целые и частичные районы, игнорируя касания и соседей', () => {
  const rows = [district(), district('2',10), district('3',20), district('4',30), district('5',42)];
  const polygon = box(5,-1,20,12), before = structuredClone({ rows, polygon });
  const { whole, partial } = deliveryParts.preview(rows, polygon);
  assert.deepEqual(whole, [rows[1]]);
  assert.deepEqual(partial.map(p => p.row), [rows[0], rows[2]]);
  for (const { row, polygons } of partial) {
    const [, part] = deliveryParts([row],[split(polygon, row.id)]);
    assert.deepEqual(polygons, part.polygons);
  }
  assert.deepEqual(deliveryParts.preview(rows,box(0,0,10)), { whole:[rows[0]], partial:[] });
  assert.deepEqual({ rows, polygon }, before);
});

test('Предпросмотр пропускает отверстия и не обращается к геометрии за рамкой', () => {
  const row = district();
  row.polygons[0].push(box(2,2,6));
  const remote = { box:[10,0,20,10], get polygons() { throw Error('Загружен удалённый район'); } };
  assert.deepEqual(deliveryParts.preview([row,remote],box(3,3,2)), { whole:[], partial:[] });
  assert.throws(() => deliveryParts.preview([row],[]), /три точки/);
});

test('Одинаковые контуры в браузере и Node.js', () => {
  const browser = {};
  browser.window = browser;
  for (const file of ['vendor/polygon-clipping.umd.min','deliveryParts']) {
    runInNewContext(readFileSync(require.resolve('../public/' + file), 'utf8'), browser);
  }
  const rows = [district()], splits = [split([[1,2],[5,11],[11,4]])];
  assert.deepEqual(structuredClone(browser.deliveryParts(rows,splits)), deliveryParts(rows,splits));
  assert.deepEqual(structuredClone(browser.deliveryParts.preview(rows,splits[0].polygon)),
    deliveryParts.preview(rows,splits[0].polygon));
});
