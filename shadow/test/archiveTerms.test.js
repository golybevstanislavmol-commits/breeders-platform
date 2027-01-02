const test = require('node:test');
const assert = require('node:assert/strict');
const { archiveFacts, archiveTermRules } = require('../archiveFacts.mts');

const address = 'Тула, ул. Садовая, д. 5';
const home = { АдресДоставки: address, СпособДоставки: 'ДоКлиента', ТребуетсяДоставка: true };
const noDestination = { city: '', street: '', details: {} };

test('Пункт транспортной компании не считается самовывозом магазина или домашним адресом', () => {
  for (const note of ['ТК: доставка', 'Самовывоз с ПВЗ', 'Пункт выдачи', 'СДЭК', 'Деловые линии',
    'транспортной компанией', 'через ПЭК', 'CDEK', 'Почта России', 'Boxberry']) {
    const data = { ...home, Комментарий: 'Наша машина\n' + note };
    assert.deepEqual(archiveFacts(data), noDestination);
    assert.deepEqual(archiveTermRules(data), { delivery: 'carrier', payment: 'none' });
    assert.deepEqual(archiveFacts({ ...data, СпособДоставки: 'Самовывоз', ТребуетсяДоставка: false }), noDestination);
  }
  for (const field of ['СпособДоставки', 'СпособДоставки25'])
    for (const value of ['ДоПеревозчика', 'СиламиПеревозчика', 'other'])
      assert.deepEqual(archiveFacts({ ...home, [field]: value, Комментарий: 'Наша машина' }), noDestination);
  assert.deepEqual(archiveFacts({ АдресДоставки: address + ', самовывоз' }), noDestination);
  assert.deepEqual(archiveFacts({ ...home, ДополнительнаяИнформация: 'Комментарий: ПВЗ',
    ФормаОплаты: 'Наличная', ДатаОтгрузки: '2026-10-20' }),
  { ...noDestination, details: { paymentLabel: 'Наличная' }, shipDate: '2026-10-20' });
});

test('Способ из 1С сохраняет приоритет, а диагностика не содержит открытых полей', () => {
  const row = { ...home, Комментарий: 'Оплата: наличные\nКомментарий: внутренние сведения', ФормаОплаты: 'ПлатежнаяКарта' };
  assert.deepEqual(archiveFacts(row).details, { method: 'courier', paymentLabel: 'Платежная карта' });
  assert.deepEqual(archiveTermRules(row), { payment: 'form', delivery: 'courier' });
  const pickup = { АдресДоставки: address, СпособДоставки25: 'Самовывоз', ТребуетсяДоставка: false };
  assert.deepEqual(archiveFacts(pickup), { ...noDestination, details: { method: 'pickup' } });
  assert.deepEqual(archiveFacts({ ...pickup, ТребуетсяДоставка: true }), noDestination);
});

test('Платёжные инструкции старых заказов определяют только способ, без статуса и произвольного текста', () => {
  for (const [paymentLabel, entries] of [
    ['QR или наличные', ['КУАР/наличные по факту', 'куаркод/наличные по факту', 'QR/ наличные по факту', 'куар или наличные по факту доставки']],
    ['QR', ['Куар по факту доставки', 'Оплата по куар-коду при получении заказа.', 'QR оплата',
      'оплата по факту доставки -куар', 'Оплата -куар по факту доставки', 'Куар -оплата по факту доставки', 'Оплачен куар код', 'Оплата куаркод']],
    ['Наличными', ['за наличные', 'за наличные.', 'Наличные по факту доставки', 'Наличка', 'Оплата наличка',
      'За наличный расчёт', 'Наличные возможно понадобится сдача', 'Наличные, возможно, понадобится сдача!']]
  ]) {
    for (const value of entries) {
      const data = { Комментарий: value, ДополнительнаяИнформация: value };
      assert.deepEqual(archiveFacts(data), { ...noDestination, details: { paymentLabel } }, value);
      assert.deepEqual(archiveTermRules(data), { payment: 'comment', delivery: 'none' });
    }
  }
});

test('Не публикуем условную, противоречивую, отменённую или неподписанную оплату', () => {
  for (const note of ['Оплачен', 'Оплачен по договорённости', 'Если QR оплата', 'За наличные?', 'Не за наличные',
    'Не оплачен куар код', 'За наличные\nБез наличных', 'Куар по факту доставки\nQR отменили',
    'Куар/наличные по факту\nОплата: картой', 'QR оплата\nФорма оплаты: нет', 'QR оплата\nКуар или наличные?',
    'Оплата: не QR/наличные по факту', 'Для курьера:\nНаличные по факту доставки']) {
    assert.deepEqual(archiveFacts({ Комментарий: note }), noDestination, note);
  }
  const warning = '\nПеред выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
  assert.deepEqual(archiveFacts({ Комментарий: 'Оплата: По ссылке' + warning }).details, { paymentLabel: 'По ссылке' });
  assert.deepEqual(archiveFacts({ Комментарий: 'Наличные' + warning }).details, {});
});

test('Старое «До клиента» и отключенный флаг доставки сверяются с указанием отправки', () => {
  const legacy = { ...home, ТребуетсяДоставка: false };
  for (const line of ['Наша машина после 13 !!!!', 'Доставка после 17:00 !!!!!!', 'Доставка после 19.30 !!!!!!', 'Наша машина. Оплата по факту доставки -куар',
    'Наша машина\nQR или наличные при доставке', 'Наша машина после 9 ч.']) {
    const row = { ...legacy, Комментарий: line };
    assert.equal(archiveFacts(row).details.method, 'courier', line);
    assert.equal(archiveFacts(row).street, 'ул. Садовая, д. 5', line);
    assert.equal(archiveTermRules(row).delivery, 'legacyCourier');
  }
  for (const line of ['Доставка после согласования', 'Наша машина после 74 !!!', 'Отмена\nНаша машина',
    'Наша машина\nВместо этого самовывоз', 'Наша машина\nПВЗ ТК', 'Не наша машина', 'Доставка после 15?',
    'Наша машина\nДоставка отменена', 'Комментарий:\nНаша машина', 'Если наша машина', 'Наша машина или самовывоз']) {
    assert.deepEqual(archiveFacts({ ...legacy, Комментарий: line }), noDestination, line);
  }
  assert.deepEqual(archiveFacts({ ...legacy, СпособДоставки: 'other', Комментарий: 'Наша машина' }), noDestination);
});

test('Самовывоз по инструкции не переносит адрес склада и требует непротиворечивых данных', () => {
  const row = { ТребуетсяДоставка: false, АдресДоставки: address };
  for (const note of ['Самовывоз', 'Самовывоз со склада!', 'Способ доставки: самовывоз', 'Самовывоз склад Краснодар', 'Самовывоз на сегодня']) {
    const data = { ...row, Комментарий: note };
    assert.deepEqual(archiveFacts(data), { ...noDestination, details: { method: 'pickup' } });
    assert.deepEqual(archiveTermRules(data), { delivery: 'commentPickup', payment: 'none' });
  }
  for (const note of ['Самовывоз\nНаша машина', 'Самовывоз с ПВЗ', 'Не самовывоз', 'Самовывоз?',
    'Комментарий:\nСамовывоз', 'Самовывоз\nДоставка после 12', 'Самовывоз\nВместо самовывоза доставка']) {
    assert.deepEqual(archiveFacts({ ...row, Комментарий: note }), noDestination, note);
  }
  assert.deepEqual(archiveFacts({ ...row, Комментарий: 'Самовывоз', СпособДоставки: 'Самовывоз', ТребуетсяДоставка: true }), noDestination);
});

test('Отдельная строка «Ссылка» не является URL, рекламой, отменой или дополнительным способом', () => {
  const row = { Комментарий: 'Наша машина\r\n ССЫЛКА \r\n' };
  assert.deepEqual(archiveFacts(row).details, { paymentLabel: 'По ссылке' });
  assert.equal(archiveTermRules(row).payment, 'linkLine');
  assert.equal(archiveFacts({ ...row, ДополнительнаяИнформацияПоДоставке: 'Ссылка' }).details.paymentLabel, 'По ссылке');
  for (const note of ['Ссылка?', 'Ссылка:', 'ссылку', 'Ссылки', 'Ссылка на оплату', 'Ссылка на карту',
    'Ссылка\nhttps://example.invalid/page', 'Ссылка\nwww.example.ru', 'Ссылка\nРеклама', 'Ссылка\nПромокод',
    'Ссылка\nНаличные', 'Ссылка\nОплата: QR', 'Ссылка\nКУАР или карточка', 'Ссылка\nОплата отменена',
    'Ссылка\nКомментарий: нет', 'Отмена\nссылка', 'Для курьера:\nСсылка', 'Комментарий:\nСсылка']) {
    assert.equal(archiveFacts({ Комментарий: note }).details.paymentLabel, undefined, note);
  }
  assert.equal(archiveFacts({ ...row, ДополнительнаяИнформация: 't.me/example' }).details.paymentLabel, undefined);
  assert.equal(archiveFacts({ ...row, ФормаОплаты: 'Безналичная' }).details.paymentLabel, 'Безналичная');
});

test('Два совпадающих адреса «До клиента» без отметки об отправке дают только дом, без метода', () => {
  const row = { ...home, ТребуетсяДоставка: false, Комментарий: 'Адрес доставки: ' + address };
  for (const text of [row.Комментарий, 'Адрес поставки: ' + address, address]) {
    assert.deepEqual(archiveFacts({ ...row, Комментарий: text }), { city: 'Тула', street: 'ул. Садовая, д. 5', details: {} }, text);
  }
  assert.deepEqual(archiveFacts({ ...row, СпособДоставки: 'Самовывоз' }), { ...noDestination, details: { method: 'pickup' } });
  for (const change of [
    { Комментарий: 'Адрес доставки: Тула, ул. Садовая, д. 6' }, { Комментарий: 'Комментарий:\nАдрес доставки: ' + address },
    { АдресДоставки: '' }, { СпособДоставки: 'other' }, { Комментарий: 'Адрес поставки: Тула, ул. Садовая, д. 6' },
    { ДополнительнаяИнформация: 'Не доставлять' }, { ДополнительнаяИнформация: 'СДЭК' },
    { ДополнительнаяИнформация: 'Получатель: другое лицо' }, { ДополнительнаяИнформация: 'Самовывоз' }
  ]) assert.deepEqual(archiveFacts({ ...row, ...change }), noDestination);
});
