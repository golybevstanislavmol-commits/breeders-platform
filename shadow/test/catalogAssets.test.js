'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempDisposableSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const sharp = require('sharp');
const { key } = require('../catalogPhotos.mts');
const { create } = require('../catalogImageCache.mts');

test('Генератор шоубоксов учитывает только однозначные совпадения в обоих XML', t => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'll-boxes-'));
  t.after(() => dir.remove());
  function feed(name, values) {
    const file = join(dir.path, name + '.xml');
    const offers = values.map(([id, sku, pack, weight]) =>
      `<offer id="${id}"><vendor>Brand</vendor><vendorCode>${sku}</vendorCode>` +
      `<name>Товар - ${pack}</name><weight>${weight}</weight></offer>`).join('');
    writeFileSync(file, '<yml_catalog><shop><offers>' + offers + '</offers></shop></yml_catalog>');
    return file;
  }

  const single = feed('ll', [
    [10, 'A', '75 г', 0.075], [11, 'A', '75 г', 2.1],
    [12, 'B', '75 г', 0.075], [13, 'C', '75 г', 0.075], [14, 'C', '75 г', 0.075],
    [2, 'D', '0,1 кг', 0.1]
  ]);
  const groups = [[20, 'A', '75 г × 28 шт', 2.1], [21, 'C', '75 г х 30 шт', 2.25], [22, 'D', '100 x 6 шт.', 0.6]];
  const first = feed('first', [...groups, [23, 'B', '75 г × 28 шт', 2.1]]);
  const second = feed('second', [...groups, [23, 'B', '75 г × 30 шт', 2.25]]);
  const output = execFileSync(process.execPath, [require.resolve('../catalogBoxes.mts'), single, first, second], {
    encoding: 'utf8'
  });
  const generated = join(dir.path, 'catalogBoxData.cts');
  writeFileSync(generated, output);
  const rows = require(generated);
  assert.deepEqual(rows, [['2', 'D', 'Brand', 100, 6, '22'], ['10', 'A', 'Brand', 75, 28, '20']]);
});

test('Одно фото для двух размеров скачивается один раз, после ошибки запрос повторяется через минуту', async t => {
  const src = 'https://cdn.kotmatros.ru/wa-data/public/shop/products/1/2/images/3/3.970.jpg';
  const snapshot = { readOnly: true, products: [{ cover: src }] };
  const input = await sharp({ create: { width: 800, height: 200, channels: 3, background: 'white' } }).png().toBuffer();
  let calls = 0, now = 0;
  const cache = create({ clock: () => now, request: async () =>
    ++calls === 1 ? new Response(null, { status: 503 }) : new Response(input)
  });
  t.after(() => cache.close());
  const read = width => cache.get(snapshot, key(src), width);
  assert.deepEqual(await read(500), { redirect: src });
  now = 59999;
  assert.deepEqual(await read(500), { redirect: src });
  assert.equal(calls, 1);
  now = 60000;
  const [one, two] = await Promise.all([read(500), read(800)]);
  assert.equal(calls, 2);
  assert.equal((await sharp(one.bytes).metadata()).width, 500);
  assert.equal((await sharp(two.bytes).metadata()).width, 800);
  assert.equal((await read(500)).hit, true);
  assert.equal((await read(800)).hit, true);
  assert.equal(calls, 2);
});
