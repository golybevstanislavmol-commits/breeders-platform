const test = require('node:test');
const assert = require('node:assert/strict');
const { load, normalize } = require('../src/delivery/config');
const { quote } = require('../src/delivery/engine');
const { get, position } = require('../src/delivery/districts');

const friday = new Date('2026-03-06T10:59:59.999Z'); // 13:59:59,999 МСК
const cutoff = new Date('2026-03-06T11:00:00Z');
const point = (lon, lat, region = 'Московская область') => ({ lon, lat, region, exact: true });
const moscow = { ...point(37.604, 55.765, 'Москва'), city: 'Москва' };
const sloboda = { ...point(37.079, 55.814), settlement: 'с. Павловская Слобода' };
const istra = { ...point(36.86, 55.915), city: 'Истра' };

async function defaults() {
  const { config } = await load({ async query() { return { rows: [] }; } });
  return config;
}

// Оба округа привязаны к тестовому рейсу с максимальным приоритетом.
// ЦКАД делит Истринский округ на две части.
async function draft(changes = {}) {
  const { zones } = await defaults();
  const rings = zones.filter(z => ['mk-mkad', 'mk-ckad'].includes(z.id))
    .map(z => ({ ...z, price: z.id === 'mk-mkad' ? 100.25 : 400.50, ...changes[z.id] }));
  const regional = {
    id: 'regional', name: 'Районный рейс', warehouse: 'Москва', days: [3], price: 950,
    active: true, priority: 10000, districts: ['1257786', '184072', '173406'],
    include: ['Москва', 'Московская область / Истра', 'Московская область / Павловская Слобода'],
  };
  return normalize({ zones: [regional, ...rings] });
}

function manual(q) {
  assert.equal(q.matched, false);
  assert.equal(q.zoneId, '');
  assert.equal(q.price, null);
  assert.deepEqual(q.dates, []);
  assert.ok(q.reason);
}

test('В новом черновике обе московские зоны доступны для проверки до включения доставки покупателям', async () => {
  const config = await defaults();
  assert.equal(config.enabled, false);
  for (const [id, priority, address] of [['mk-mkad', 200, moscow], ['mk-ckad', 100, sloboda]]) {
    const zone = config.zones.find(z => z.id === id);
    assert.ok(zone?.active, id);
    assert.equal(zone.priority, priority);
    assert.equal(zone.warehouse, 'Москва');
    assert.equal(zone.cutoff, '14:00');
    assert.deepEqual(zone.days, [1, 2, 3, 4, 5, 6, 7]);
    const early = quote(config, address, 2000, friday);
    assert.equal(early.zoneId, id);
    assert.deepEqual(early.dates, ['2026-03-07', '2026-03-08', '2026-03-09']);
    assert.deepEqual(quote(config, address, 2000, cutoff).dates,
      ['2026-03-08', '2026-03-09', '2026-03-10']);
  }
  // Зеленоград входит в Москву, но находится снаружи МКАД.
  assert.equal(quote(config, point(37.214, 55.994, 'Москва'), 0, friday).zoneId, 'mk-ckad');
});

test('МКАД и ЦКАД определяют тариф до сравнения приоритетов. За ЦКАД работает районный рейс', async () => {
  const config = await draft();
  assert.equal(position(get('1257786'), moscow.lon, moscow.lat), 'inside');
  for (const place of [sloboda, istra]) assert.equal(position(get('184072'), place.lon, place.lat), 'inside');
  for (const zones of [config.zones, [...config.zones].reverse()]) {
    for (const [address, id, price, date] of [
      [moscow, 'mk-mkad', 100.25, '2026-03-07'],
      [sloboda, 'mk-ckad', 400.50, '2026-03-07'],
      [istra, 'regional', 950, '2026-03-11'],
    ]) {
      const q = quote({ ...config, zones }, address, 2000, friday);
      assert.equal(q.zoneId, id);
      assert.equal(q.price, price);
      assert.equal(q.dates[0], date);
    }
  }
});

test('Для каждого кольца отдельно применяются отсечка, выходные и пороги стоимости', async () => {
  const config = await draft({
    'mk-mkad': { cutoff: '15:00', min: 1000, freeFrom: 2000, priority: -100 },
    'mk-ckad': { closed: ['2026-03-08'], min: 2000.01, freeFrom: 3000, priority: 500 },
  });
  const inner = quote(config, moscow, 2000, cutoff);
  assert.equal(inner.price, 0);
  assert.equal(inner.belowMinimum, false);
  assert.equal(inner.dates[0], '2026-03-07');
  const outer = quote(config, sloboda, 2000, cutoff);
  assert.equal(outer.price, 400.50);
  assert.equal(outer.belowMinimum, true);
  assert.equal(outer.dates[0], '2026-03-09');
});

test('Выключенную территорию и адреса-исключения не перехватывает соседнее кольцо или район', async () => {
  for (const [id, excluded, rule, other, otherId] of [
    ['mk-mkad', moscow, 'Москва', sloboda, 'mk-ckad'],
    ['mk-ckad', sloboda, 'Московская область / Павловская Слобода', moscow, 'mk-mkad'],
  ]) {
    for (const change of [{ active: false }, { exclude: [rule] }]) {
      const config = await draft({ [id]: change });
      manual(quote(config, excluded, 2000, friday));
      assert.equal(quote(config, other, 2000, friday).zoneId, otherId);
      assert.equal(quote(config, istra, 2000, friday).zoneId, 'regional');
    }
  }
});

test('Без точных координат московский адрес требует согласования, рейс в соседнюю область доступен', async () => {
  const config = await draft();
  for (const address of [
    { city: 'Москва' }, { region: 'Москва', city: 'Москва' }, { ...moscow, exact: false },
    { ...sloboda, lon: null }, { ...istra, exact: false },
  ]) manual(quote(config, address, 2000, friday));
  const result = quote(await defaults(), { city: 'Ржев', region: 'Тверская область' }, 2000, friday);
  assert.equal(result.zoneId, 'mk-3-2');
});

test('На контуре требуется согласование, граница района внутри ЦКАД не отменяет ежедневную доставку', async () => {
  const config = await draft();
  for (const id of ['mk-mkad', 'mk-ckad']) {
    const { polygon } = config.zones.find(z => z.id === id);
    const [[x, y], [u, v]] = polygon;
    const region = id === 'mk-mkad' ? 'Москва' : 'Московская область';
    manual(quote(config, point(x, y, region), 2000, friday));
    manual(quote(config, point((x + u) / 2, (y + v) / 2, region), 2000, friday));
  }
  const boundary = point(37.45249, 55.98283);
  assert.equal(position(get('173406'), boundary.lon, boundary.lat), 'boundary');
  assert.equal(quote(config, boundary, 2000, friday).zoneId, 'mk-ckad');
  // Западный участок МКАД, примерно в 200 м от дороги.
  assert.equal(quote(config, point(37.372, 55.75, 'Москва'), 2000, friday).zoneId, 'mk-mkad');
  assert.equal(quote(config, point(37.366, 55.75), 2000, friday).zoneId, 'mk-ckad');
  // Западный участок ЦКАД в Истринском округе, примерно в 450 м от дороги.
  assert.equal(quote(config, point(36.920, 55.85), 2000, friday).zoneId, 'regional');
  assert.equal(quote(config, point(36.934, 55.85), 2000, friday).zoneId, 'mk-ckad');
});
