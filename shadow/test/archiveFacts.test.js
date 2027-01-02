const test = require('node:test');
const assert = require('node:assert/strict');
const { archiveFacts } = require('../archiveFacts.mts');

const address = 'Тула, ул. Садовая, д. 5';
const where = { city: 'Тула', street: 'ул. Садовая, д. 5' };
const empty = { city: '', street: '', details: {} };

test('В архив выводится только подтверждённый дом, способ получения и данные об оплате', () => {
  const data = { Date: '2025-01-01T19:00:00', ДатаОтгрузки: '2025-01-02T00:00:00',
    АдресДоставки: address + ', кв. 6, подъезд 1, этаж 4, домофон 9999',
    Комментарий: 'Покупатель: +7 900 000-00-01\nОплата: наличные\nСлужебная запись',
    СпособДоставки: 'ДоКлиента', ТребуетсяДоставка: true, ФормаОплаты: 'Безналичная' };
  assert.deepEqual(archiveFacts(data), { ...where, shipDate: '2025-01-02',
    details: { method: 'courier', paymentLabel: 'Безналичная' } });
  assert.deepEqual(archiveFacts({ ...data, СпособДоставки: 'Самовывоз', ТребуетсяДоставка: false }),
    { ...empty, shipDate: '2025-01-02', details: { method: 'pickup', paymentLabel: 'Безналичная' } });
  assert.deepEqual(archiveFacts({ АдресДоставки: address + ', вход с торца, код 9999, пароль двери 1234, https://example.invalid' }),
    { ...where, details: {} });
});

test('Вместо адреса допустима только отдельная подписанная строка без конфликта', () => {
  const marked = 'Позвонить заранее\r\nАдрес доставки: ' + address + ', кв. 6\nДомофон: 555';
  for (const key of ['Комментарий', 'ДополнительнаяИнформацияПоДоставке', 'ДополнительнаяИнформация']) {
    assert.deepEqual(archiveFacts({ [key]: marked }), { ...where, details: {} });
    assert.deepEqual(archiveFacts({ [key]: address }), empty);
    assert.deepEqual(archiveFacts({ [key]: 'Для курьера:\n' + marked }), empty);
    assert.deepEqual(archiveFacts({ [key]: marked, АдресДоставки: 'Тула, ул. Другая, д. 5' }), empty);
  }
  assert.deepEqual(archiveFacts({ Комментарий: marked, АдресДоставки: address + ', кв. 23' }), empty);
  assert.deepEqual(archiveFacts({ Комментарий: marked, ДополнительнаяИнформация: marked }), { ...where, details: {} });
});

test('Архив скрывает спорный адрес, сведения получателей и свободное содержимое', () => {
  for (const note of ['Получатель: 8 900 000 00 10', 'Покупатель: +79000000010, телефон: 89000000012',
    'Контакт при доставке: +79000000010', 'для связи: сосед', 'Заберёт брат', 'СДЭК', 'Самовывоз',
    'Адрес: по согласованию', 'Москва, ул. Садовая, 16', 'х'.repeat(4097), { value: address }]) {
    assert.deepEqual(archiveFacts({ АдресДоставки: address, Комментарий: note }), empty);
  }
  for (const line of [address + ', получатель: другой', address + ', Москва, ул. Ленина, д. 8',
    'Клиент Иванов Иван, ул. Мира, 51', 'Тула, пароль двери 4, дом 5', 'Тула, ул. Садовая',
    'Тула, <script>, дом 5', address + '\nКонтакт доставки: 89000000000']) {
    assert.deepEqual(archiveFacts({ АдресДоставки: line }), empty);
  }
});

test('Оплата берётся из справочника или явно подписанной строки. Статус оплаты не подставляется', () => {
  for (const [value, label] of [['Наличная', 'Наличная'], ['Безналичная', 'Безналичная'],
    ['ПлатежнаяКарта', 'Платежная карта'], ['СистемаБыстрыхПлатежей', 'СБП']]) {
    assert.deepEqual(archiveFacts({ ФормаОплаты: value }).details, { paymentLabel: label });
  }
  for (const [value, label] of [['QR/наличные', 'QR или наличные'], ['QR или наличные при получении', 'QR или наличные'],
    ['Картой при получении', 'Картой'], ['Наличными', 'Наличными'], ['по ссылке', 'По ссылке'],
    ['по счёту для ИП / юрлица', 'По счёту'], ['СБП', 'СБП'], ['QR', 'QR']]) {
    assert.deepEqual(archiveFacts({ ФормаОплаты: '', Комментарий: 'Служебное\r\nОплата: ' + value + '\nДля курьера: текст' }).details,
      { paymentLabel: label });
  }
  for (const note of ['QR', 'Оплата: по договорённости', 'Оплата: QR\nОплата: наличными', 'Оплата: QR\nОплата: свой вариант',
    'Оплата: QR, номер карты 1234', 'Комментарий: просьба\nОплата: QR', 'Оплата: оплачено', 'Оплата: __proto__']) {
    assert.deepEqual(archiveFacts({ Комментарий: note, ФормаОплаты: null }), empty);
  }
  assert.deepEqual(archiveFacts({ ФормаОплаты: 'constructor', СпособДоставки: 'служебный текст' }), empty);
});

test('Даты отгрузки, заказа и получения различаются, неполные даты не подставляются', () => {
  const data = { Date: '2025-01-01T16:12:00', ДатаОтгрузки: '2025-01-02T00:00:00' };
  assert.deepEqual(archiveFacts(data), { ...empty, shipDate: '2025-01-02' });
  assert.deepEqual(archiveFacts({ ...data, ДополнительнаяИнформацияПоДоставке: 'Дата доставки: 03.01.2025' }),
    { ...empty, shipDate: '2025-01-02', details: { date: '2025-01-03' } });
  for (const value of ['0001-01-01T00:00:00', '2025-02-29', '2025-02-01T00:00:00 служебный текст', '2024-12-31']) {
    assert.deepEqual(archiveFacts({ Date: data.Date, ДатаОтгрузки: value, Комментарий: 'Дата получения: ' + value }), empty);
  }
  assert.deepEqual(archiveFacts({ Комментарий: 'Дата доставки: 03.01.2025\nДата получения: 04.01.2025' }), empty);
});
