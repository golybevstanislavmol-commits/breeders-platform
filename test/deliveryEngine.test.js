const test = require('node:test');
const assert = require('node:assert/strict');
const { quote, quoteZone } = require('../src/delivery/engine');

const monday = new Date('2026-03-02T10:59:59.999Z'); // 13:59:59,999 МСК
const zone = {
  id: 'west', name: 'Запад', warehouse: 'Москва', active: true, priority: 1,
  days: [2, 4, 7], cutoff: '14:00', price: 250.50, min: 1499.99, freeFrom: 2999.90,
  include: ['Московская область / Истра'], exclude: [], polygon: [], closed: [], extra: [],
};
const istra = { region: 'Московская обл.', city: 'г. Истра' };
const polygon = [[36, 55], [38, 55], [38, 57], [36, 57]];
const ring = { ...zone, id: 'mk-ckad', name: 'ЦКАД', include: [], priority: -1, polygon };
const calc = (zones, address = istra, goods = 2000, now = monday) =>
  quote({ enabled: false, zones }, address, goods, now);
function manual(q) {
  assert.equal(q.matched, false);
  assert.equal(q.price, 0);
  assert.deepEqual(q.dates, []);
  assert.ok(q.reason);
}

test('Тестер отключённой доставки считает активную зону, пороги в копейках и воскресенье', () => {
  assert.deepEqual(calc([zone]), {
    matched: true, zoneId: 'west', warehouse: 'Москва', route: 'Запад',
    price: 250.50, min: 1499.99, freeFrom: 2999.90, belowMinimum: false,
    dates: ['2026-03-03', '2026-03-05', '2026-03-08'], reason: '',
  });
  assert.equal(calc([zone], istra, 1499.98).belowMinimum, true);
  assert.equal(calc([zone], istra, 1499.99).belowMinimum, false);
  assert.equal(calc([zone], istra, 2999.89).price, 250.50);
  assert.equal(calc([zone], istra, 2999.90).price, 0);
  assert.equal(calc([{ ...zone, price: null, freeFrom: null }], istra, 5000).price, 0);
  assert.equal(calc([{ ...zone, price: null }], istra, 2000).price, 0);
  assert.equal(calc([{ ...zone, price: null }], istra, 1000).belowMinimum, true);
  manual(calc([{ ...zone, active: false }]));
});

test('В момент отсечки по Москве завтра закрыто, рейс после него открыт', () => {
  const atCutoff = new Date('2026-03-02T11:00:00Z');
  assert.deepEqual(quoteZone(zone, 2000, atCutoff), calc([zone], istra, 2000, atCutoff));
  manual(quoteZone({ ...zone, active: false }, 2000, atCutoff));
  assert.deepEqual(calc([zone], istra, 2000, atCutoff).dates, ['2026-03-05', '2026-03-08', '2026-03-10']);
  assert.equal(calc([{ ...zone, cutoff: '14:01' }], istra, 2000, atCutoff).dates[0], '2026-03-03');
  const newYear = new Date('2026-12-31T21:00:00Z');
  assert.deepEqual(calc([{ ...zone, days: [5, 6] }], istra, 2000, newYear).dates,
    ['2027-01-02', '2027-01-08', '2027-01-09']);
});

test('Закрытые даты сильнее дополнительных, даты упорядочены, прошлые исключены', () => {
  const schedule = { ...zone, days: [2], closed: ['2026-03-03', '2026-03-04'],
    extra: ['2026-03-10', '2026-03-05', '2026-03-04', '2026-03-01', '2026-03-02'] };
  assert.deepEqual(calc([schedule]).dates, ['2026-03-05', '2026-03-10', '2026-03-17']);
  const late = new Date('2026-03-04T11:00:00Z');
  assert.deepEqual(calc([schedule], istra, 2000, late).dates, ['2026-03-10', '2026-03-17', '2026-03-24']);
});

test('Ручной адрес и поля подсказки дают один маршрут, район и поселение проверяются целиком', () => {
  assert.equal(calc([zone], { city: 'Московская область, г. Истра' }).zoneId, zone.id);
  assert.equal(calc([zone], { city: 'Московская обл / Истра', region: 'обл Московская' }).zoneId, zone.id);
  assert.equal(calc([zone], { city: 'Истра', region: 'Московская' }).zoneId, zone.id);
  const rural = { ...zone, include: ['Московская область / Истринский район', 'Московская область / Берёзки'] };
  for (const address of [
    { region: 'Московская область', area: 'Истринский р-н' },
    { region: 'Московская область', area: 'Истринский г.о.' },
    { region: 'Московская область', settlement: 'д. Березки' },
    { city: 'Московская область, Коломенский г.о., с Берёзки', region: 'Московская обл' },
  ]) assert.equal(calc([rural], address).zoneId, zone.id);
  for (const address of [
    {}, { city: 'Истра' }, { ...istra, city: 'Новая Истра' }, { ...istra, city: 'Истра-1' },
    { ...istra, region: 'Тверская область' }, { ...istra, city: 'Тверская область, г Истра' },
    { region: 'Московская область', street: 'Истра' },
  ]) manual(calc([zone], address));
  manual(calc([{ ...zone, include: ['Рязанская'] }], { city: 'г. Владимирская область, улица Рязанская' }));
});

test('Без региона подсказываем полный запрос только для точного совпадения населённого пункта', () => {
  const ryazan = { ...zone, include: ['Рязанская область / Рязань'] };
  const missing = calc([ryazan], { city: 'г. Рязань' });
  manual(missing);
  assert.match(missing.reason, /Укажите регион.+Рязанская область, Рязань/);
  assert.doesNotMatch(calc([ryazan], { city: 'Ря', street: 'Рязань' }).reason, /Рязанская область/);
  assert.doesNotMatch(calc([ryazan], { city: 'Липецкая область, Рязань' }).reason, /Рязанская область/);
  const two = { ...zone, include: ['Московская область / Горки', 'Тверская область / Горки'] };
  const choices = calc([two], { settlement: 'д. Горки' });
  manual(choices);
  assert.match(choices.reason, /Московская область/);
  assert.match(choices.reason, /Тверская область/);
  assert.equal(calc([two, { ...zone, id: 'local', include: ['Горки'] }], { city: 'Горки' }).zoneId, 'local');
  manual(calc([{ ...zone, include: ['Горки'], exclude: ['Тверская область / Горки'] }], { city: 'Горки' }));
});

test('Короткие названия, ФИАС, исключение и другие склады', () => {
  const spb = { ...zone, warehouse: 'Санкт-Петербург', include: ['Санкт-Петербург'] };
  assert.equal(calc([spb], { city: 'СПб' }).warehouse, 'Санкт-Петербург');
  assert.equal(calc([spb], { city: 'г. Санкт–Петербург' }).matched, true);
  const south = { ...zone, warehouse: 'Краснодар', include: ['Краснодарский край / Краснодар'] };
  assert.equal(calc([south], { city: 'Краснодарский край, г Краснодар' }).warehouse, 'Краснодар');
  const id = '40228f1e-d470-47bc-bc89-2ba29e3d7517';
  const byId = { ...zone, include: [id] };
  assert.equal(calc([byId], { settlementId: id.toUpperCase() }).matched, true);
  manual(calc([byId], { cityId: id.slice(1) }));
  manual(calc([byId], { city: id }));
  manual(calc([{ ...zone, exclude: [id] }], { ...istra, cityId: id }));
  manual(calc([{ ...zone, exclude: ['Истра'] }]));
});

test('При равном приоритете нужен менеджер, больший приоритет побеждает независимо от порядка', () => {
  const another = { ...zone, id: 'other' };
  manual(calc([zone, another]));
  const priority = { ...another, priority: 10 };
  assert.equal(calc([zone, priority]).zoneId, 'other');
  assert.equal(calc([priority, zone]).zoneId, 'other');
});

test('Точная геометрия выше текста, границы и равноценные пересечения направляются менеджеру', () => {
  const point = { exact: true, lon: 37, lat: 56 };
  assert.equal(calc([ring], point).zoneId, ring.id);
  assert.equal(calc([ring, zone], { ...istra, ...point }).zoneId, ring.id);
  assert.equal(calc([ring, zone], { ...istra, ...point, lon: 39 }).zoneId, zone.id);
  manual(calc([ring, zone], { ...istra, ...point, lon: 36 }));
  manual(calc([ring], { ...point, lon: 38, lat: 57 }));
  manual(calc([ring, { ...ring, id: 'another' }], point));
  manual(calc([ring], { ...point, lon: 56, lat: 37 }));
  const union = { ...ring, include: zone.include };
  assert.equal(calc([union], { ...istra, ...point, lon: 39 }).zoneId, ring.id);
  manual(calc([{ ...union, exclude: ['Истра'] }], { ...istra, ...point }));
});

test('Вогнутый полигон с повторной конечной точкой не заменяется прямоугольником', () => {
  const concave = { ...ring, polygon: [[36, 55], [38, 55], [38, 57], [37, 56], [36, 57], [36, 55]] };
  manual(calc([concave], { exact: true, lon: 37, lat: 56.5 }));
  assert.equal(calc([concave], { exact: true, lon: 36.2, lat: 56.5 }).zoneId, ring.id);
});

test('Приблизительные и пустые координаты не разделяют ЦКАД и область, соседний регион независим', () => {
  manual(calc([ring, zone], istra));
  manual(calc([ring, zone], { ...istra, exact: false, lon: 37, lat: 56 }));
  manual(calc([ring, zone], { ...istra, exact: true, lon: null, lat: null }));
  manual(calc([ring], { lon: 37, lat: 56 }));
  assert.equal(calc([ring, { ...zone, include: ['Тверская область / Ржев'] }],
    { city: 'Тверская область, Ржев' }).zoneId, zone.id);
  assert.equal(calc([{ ...ring, exclude: ['Истра'] }, zone]).zoneId, zone.id);
});
