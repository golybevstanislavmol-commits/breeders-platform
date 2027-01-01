'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mergeAddresses } = require('../addressMerge.mts');

function address(fields = {}) {
  return Object.freeze({
    city: 'Москва', street: 'ул. Ленина, д. 12', flat: '', floor: '', entrance: '', intercom: '', label: '', note: '',
    ...fields
  });
}

test('Сохранённый адрес остаётся основным. Дополняются только незаполненные поля', () => {
  const home = address({
    id: 'home', label: 'Дом', note: 'У арки', city: 'г. Орёл', street: 'Ленина ул., д. 12, корп. 3',
    flat: '7А', intercom: '007#'
  });
  const work = address({ id: 'work', street: 'Мира, 11' });
  const history = [
    address({ city: 'Орёл', street: 'Новый переулок, 15' }),
    address({ city: 'ГОРОД ОРЕЛ', street: 'Ул. Ленина 12к3', flat: '7а', entrance: '2', intercom: '555' }),
    address({ city: 'г.Орел', street: ' Ленина улица, дом №12 корпус 3 ', flat: 'Кв. 7А', floor: '5',
      label: 'Старое название', note: 'Старая запись' })
  ];
  const result = mergeAddresses(Object.freeze([home, work]), Object.freeze(history));
  assert.deepEqual(result, [{ ...home, floor: '5', entrance: '2' }, work, history[0]]);
  assert.deepEqual(mergeAddresses(result, history), result);
});

test('Полная версия дополняется деталями из совместимых заказов, при равенстве приоритет у нового', () => {
  const best = address({ street: 'Ленина, 12', flat: '22', floor: '3', intercom: '003#' });
  const history = [
    address({ flat: '22', entrance: '1' }),
    address({ street: 'Садовая, 10' }),
    best,
    address({ street: 'Ленина улица, 12', flat: '22', entrance: '1', intercom: 'старый' })
  ];
  assert.deepEqual(mergeAddresses([], history), [{ ...best, entrance: '1' }, history[1]]);
});

test('Общая запись о доме не связывает квартиры и не раскрывает им один домофон', () => {
  const left = address({ flat: '1', entrance: '1' });
  const right = address({ flat: '2', entrance: '2' });
  const partial = address({ intercom: 'неоднозначно' });
  const hint = address({ entrance: '2', floor: '7', intercom: '002#' });
  const enriched = { ...right, floor: '7', intercom: '002#' };
  const prior = address({ id: 'empty' });
  assert.deepEqual(mergeAddresses([prior], [partial, left, right, hint]), [left, enriched]);
  assert.deepEqual(mergeAddresses([], [hint, right, left, partial, address()]), [enriched, left]);
  const named = { ...prior, label: 'Встреча у ворот', note: 'Позвонить' };
  assert.deepEqual(mergeAddresses([named], [left, right]), [named, left, right]);
});

test('Противоречащие подъезды и этажи остаются раздельными, неполная запись не меняет их коды', () => {
  const a = address({ flat: '5', entrance: '1', floor: '2' });
  const b = address({ flat: '5', entrance: '2', floor: '2' });
  const c = address({ flat: '5', entrance: '2', floor: '3' });
  const incomplete = address({ flat: '5', intercom: 'неоднозначно' });
  assert.deepEqual(mergeAddresses([], [a, b, incomplete, c]), [a, b, c]);
});

test('Различия в корпусе, строении, дроби, типе улицы и номере дома значимы', () => {
  const streets = [
    'Ленина, 12к1', 'Ленина, 12к2', 'Ленина, 12стр1', 'Ленина, 12/1', 'Ленина, 12-1',
    'Ленина, 121', 'ул. Ленина, 12', 'пр-т Ленина, 12', 'ул. 8 Марта, 12А', 'ул. 8 Марта, 12'
  ];
  const rows = streets.map(street => address({ street }));
  const copies = [
    'ул.Ленина, д.12, кор.1', 'Ленина улица дом 12 корпус 2', 'Ленина, 12, строение 1',
    'Ленина, д. 12 / 1', 'Ленина, 12 – 1', 'Ленина проспект, 12', '8 Марта улица, д.12 А'
  ];
  assert.deepEqual(mergeAddresses([], rows.concat(copies.map(street => address({ street })))), rows);
});

test('Регион и населённый пункт разделяют одноимённые адреса', () => {
  const a = address({ city: 'Московская область, г. Кировск', flat: '1' });
  const b = address({ city: 'Ленинградская обл., город Кировск', flat: '1' });
  const c = address({ city: 'Ленинградская обл., д. Кировск', flat: '1' });
  const withoutRegion = address({ city: 'Кировск', flat: '1', intercom: 'не переносить' });
  const full = address({ city: 'Ленинградская область, г. Кировск', intercom: 'К2' });
  assert.deepEqual(mergeAddresses([], [a, b, c, withoutRegion, full]), [a, { ...b, intercom: 'К2' }, c]);
});

test('Вся история обрабатывается без лимита, одинаковые записи не размножаются', () => {
  const all = Array.from({ length: 251 }, (_, i) => address({ flat: String(i + 1), intercom: String(i) }));
  assert.deepEqual(mergeAddresses([], [...all, ...all, ...all, address()]), all);
  assert.deepEqual(mergeAddresses([], []), []);
});

test('Подъезд уточняется только после однозначной привязки другой квартиры по этажу', () => {
  const first = address({ flat: '1', floor: '1' });
  const second = address({ flat: '2', floor: '2' });
  const history = [
    first, second, address({ entrance: '1', intercom: '001' }), address({ entrance: '2', floor: '2' })
  ];
  const result = mergeAddresses([], history);
  assert.deepEqual(result, [{ ...first, entrance: '1', intercom: '001' }, { ...second, entrance: '2' }]);
  assert.deepEqual(mergeAddresses(result, history), result);
});

test('Дополненная адресная запись не оставляет вторую копию с неизвестным этажом', () => {
  const history = [
    address({ flat: '2', entrance: '1', floor: '1' }),
    address({ flat: '1', entrance: '1', floor: '2' }),
    address({ flat: '1', floor: '1' }),
    address({ entrance: '2', floor: '1' }),
    address({ entrance: '2', floor: '2' }),
    address({ flat: '1', entrance: '2' })
  ];
  assert.deepEqual(mergeAddresses([], history), [
    history[0], history[1], address({ flat: '1', entrance: '2', floor: '1' }), history[4]
  ]);
});
