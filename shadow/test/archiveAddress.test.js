const test = require('node:test');
const assert = require('node:assert/strict');
const { archiveAddress } = require('../archiveAddress.mts');

const base = { label: '', city: 'Тула', street: 'ул. Садовая, д. 5', flat: '', entrance: '', floor: '', intercom: '', note: '' };
const address = 'Тула, ул. Садовая, д. 5';

test('Из комментария извлекаются лишь поля доставки, без контактов и служебных заметок', () => {
  const note = 'Клиент Иванов Иван +7 900 000 00 00\r\nАдрес доставки: 100000, г. Тула, ул. Садовая, д. 5, кв. 6, подъезд 2, этаж 3, код 50\nЗвонить утром';
  const fields = { ...base, city: 'г. Тула', flat: '6', entrance: '2', floor: '3' };
  for (const source of ['note', 'delivery', 'extra']) {
    assert.deepEqual(archiveAddress({ [source]: note }), fields);
  }
  assert.deepEqual(archiveAddress({ note, delivery: note }), fields);
});

test('Сохранены форматы старого разбора адресов, включая корпус, поселение и обратный порядок этажа', () => {
  assert.deepEqual(archiveAddress({ address: 'Тула ул.Садовая 5к2, кв. 6, 2 подъезд, 3 этаж' }),
    { ...base, street: 'ул. Садовая, 5к2', flat: '6', entrance: '2', floor: '3' });
  const city = 'Московская область, г. Домодедово, деревня Примерная';
  assert.deepEqual(archiveAddress({ note: 'Адрес: ' + city + ', д. 22' }), { ...base, city, street: 'д. 22' });
  assert.deepEqual(archiveAddress({ note: 'Тула, ул. Садовая, 5' }), { ...base, street: 'ул. Садовая, 5' });
  assert.deepEqual(archiveAddress({ note: 'Москва, ул. 8 Марта, д. 7, корп. 2' }),
    { ...base, city: 'Москва', street: 'ул. 8 Марта, д. 7, корп. 2' });
});

test('Сохраняется только явно подписанный однозначный домофон', () => {
  const note = 'Адрес: ' + address + ', кв. 12, домофон: #45, подъезд 2';
  assert.deepEqual(archiveAddress({ note, delivery: note, extra: 'Код домофона #45' }),
    { ...base, flat: '12', intercom: '#45', entrance: '2' });
  assert.deepEqual(archiveAddress({ address, extra: 'Домофон: 0045*' }), { ...base, intercom: '0045*' });
  for (const extra of ['код 123', 'код ворот 99', 'домофон 123 или 456', 'домофон 89000000000',
    'домофон 45\nдомофон 34', 'домофон 34\nдомофон не работает', 'домофон 111 222 33 44',
    'склад, домофон 777', 'домофон Иванова', 'домофон: 45, позвонить']) {
    assert.deepEqual(archiveAddress({ address, extra }), base, extra);
  }
});

test('Самовывоз, чужие заказы и противоречивые адреса не попадают в книгу', () => {
  for (const note of ['Самовывоз', 'ТК СДЭК', 'Получатель другой', 'Не себе', 'Адрес изменён',
    'Адрес: Тула ул. Садовая д. 9', 'Адрес доставки: по согласованию', 'Тула ул. Садовая д. 9',
    'Тула, ул. Лесная, 4', 'Тула, ул. Садовая, д. 5, кв. 2', 'Москва, Вишневая, 8, домофон 99']) {
    assert.equal(archiveAddress({ address, note }), null, note);
  }
  for (const field of ['подъезд', 'этаж']) {
    assert.equal(archiveAddress({ note: address + ', ' + field + ' 1', delivery: address + ', ' + field + ' 2' }), null);
  }
});

test('Без адреса, дома, населённого пункта или при смешении с персональными данными возвращается null', () => {
  for (const note of ['Заказ 123\n8 900 000 00 01\n10 мешков', 'ул. Новая, д. 43', 'Адрес: Тула, ул. Новая',
    'Адрес: область, Центральный район, ул. Мира, д. 4', 'Иванов Иван, г. Тула, ул. Садовая, д. 5',
    'Тула, ул. Садовая Иван Петров, д. 5', 'Адрес: Москва, Иван Петров, 5', 'Адрес: ул. Садовая, д. 5',
    'Адрес: Тула, ул. Тестовая, д. 3, тел 89990000000', 'Адрес: Тула, ул. Тестовая, д. 3, склад 5',
    'Адрес: Тула, ул. Тестовая, д. 3\u0000', '<адрес>', 'a'.repeat(4097), null, {}, 123]) {
    assert.equal(archiveAddress({ note }), null);
  }
});
