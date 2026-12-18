const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../src/catalog');
const search = require('../src/search');
const { queryWithout } = require('../src/shopViews');

const tablet = '2 табл. (1 табл/10-25 кг)';
const products = [tablet, '10 шт', '500 мл', '500 г', '20 л (8 кг)', '10 кг', '25 кг']
  .map((pack, id) => ({ id, pack, brand: 'Тест', name: id ? 'Товар' : 'Мильбемакс' }));
const matching = filters => C.filterProducts(products, filters).list.map(p => p.pack);

test('Фасовка не подменяется дозировкой, количеством штук или объёмом', () => {
  for (const pack of [tablet, '10–25 кг', 'до 25 кг', '15 шт', '2 пипетки по 5 мл', '10 л', '1 табл/25 кг']) {
    assert.equal(C.inWeight(pack, 0, 25000), false, pack);
    assert.deepEqual(C.weightStops([{ pack }]), []);
  }
  assert.deepEqual(C.weightStops(products), [500, 8000, 10000, 25000]);
  assert.deepEqual(matching(C.parseFilters({wmin:'25000'})), ['25 кг']);
  assert.deepEqual(matching(C.parseFilters({q:'Мильбемакс'})), [tablet]);
});

test('Вес пачки и набора, дробные значения, два обозначения на упаковке', () => {
  for (const [pack, unit, total] of [
    ['12 × 400 г', 400, 4800], ['850гх6 шт', 850, 5100], ['7 кг х 2 шт', 7000, 14000],
    ['85 г х 5+1 шт', 85, 510], ['1 упаковка (30 г х 3 саше)', 30, 90],
    ['50 шт х 0,2 г', 0.2, 10], ['5 л (4,35 кг)', 4350, 4350], ['4,35 кг (5 л)', 4350, 4350]
  ]) {
    assert.equal(C.unitSize(pack), unit, pack);
    assert.equal(C.packSize(pack), total, pack);
    assert.ok(C.inWeight(pack, unit, unit));
    assert.ok(C.inWeight(pack, total, total));
  }
  assert.equal(C.fmtWeight(4350), '4,35 кг');
  assert.equal(C.fmtWeight(C.parseFilters({ wmin:'0.2' }).wmin), '0,2 г');
});

test('В поиске вес, объём и цена не смешиваются, единицы сохраняются в ссылках', () => {
  function filters(q) {
    const f = search.parseQuery(q, products).filters;
    const url = new URL(queryWithout({ ...C.parseFilters({}), ...f }), 'https://example.test');
    return C.parseFilters(Object.fromEntries(url.searchParams));
  }
  assert.deepEqual(matching(filters('500 мл')), ['500 мл']);
  assert.deepEqual(matching(filters('500 г')), ['500 г']);
  assert.deepEqual(matching(filters('20 л')), ['20 л (8 кг)']);
  assert.deepEqual(matching(filters('от 8 кг до 10 кг')), ['20 л (8 кг)', '10 кг']);
  assert.deepEqual(matching(filters('от 25 кг')), ['25 кг']);
  assert.equal(filters('до 5 кг').pmax, 0);
  assert.equal(filters('до 500 руб').pmax, 500);
});
