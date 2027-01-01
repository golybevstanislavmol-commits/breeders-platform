'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { create } = require('../catalogSearchIndex.mts');
const findBrands = require('../catalogBrandSearch.mts');
const categoryIcon = require('../catalogCategoryIcon.mts');

test('Точное совпадение в подборе не вытесняет частичный код из доступного клиенту каталога', () => {
  const rows = [
    { id: 1, name: 'Вариант без цены', sku: '543210' },
    { id: 2, name: 'Шампунь', barcode: '5432100000' },
    { id: 3, name: 'Шампунь', external_id: '001543210' }
  ];
  const index = create(rows);
  const customer = rows.slice(1);
  assert.deepEqual([...index.rank(rows, '543210')], [[1, 1]]);
  assert.equal(index.exact(customer, '543210'), null);
  assert.deepEqual([...index.rank(customer, '543210')], [[2, 2], [3, 0.5]]);
  assert.equal(index.rank(customer, '543210 мыло'), null);
  assert.deepEqual([...index.rank(rows, '543210')], [[1, 1]]);
});

test('Фильтр и поиск отдают приоритет точному написанию бренда и учитывают состав текущего каталога', () => {
  const rows = [
    { id: 1, name: 'Корм', brand: 'BOWL WOW' },
    { id: 2, name: 'Корм', brand: 'Боул вау' },
    { id: 3, name: 'Корм', brand: 'Лапа' }
  ];
  const terms = rows.map(row => ({ label: row.brand, value: row.id }));
  const { parse } = create(rows);
  const term = 'боул вау';
  assert.deepEqual(parse(term, rows).filters.brand, ['Боул вау']);
  assert.deepEqual(findBrands(terms, term), [terms[1], terms[0]]);
  assert.deepEqual(parse(term, rows.slice(0, 1)).filters.brand, ['BOWL WOW']);
  assert.equal(parse(term, rows.slice(2)).filters.brand, undefined);
  assert.deepEqual(findBrands(terms.slice(2), term), []);
  assert.deepEqual(parse(term, rows).filters.brand, ['Боул вау']);
  assert.equal(require.cache[require.resolve('../../src/db')], undefined);
});

test('Иконка категории выбирается по точному названию XML, новая категория получает общую иконку', () => {
  assert.equal(categoryIcon('Корма'), 'cooking-pot');
  assert.equal(categoryIcon('Корма для птиц'), 'layout-grid');
  assert.equal(categoryIcon('constructor'), 'layout-grid');
});
