const test = require('node:test');
const assert = require('node:assert/strict');
const { orderAddress, uniqueAddresses } = require('../scripts/archive-addresses');

test('Разбор явной строки из комментария, без телефона, кода и постороннего текста', () => {
  const note='Клиент, +7 900 000 00 01\nАдрес доставки: 100000, г. Тула, ул. Садовая, д. 5, кв. 6, подъезд 2, этаж 3, код 50\nЗвонить утром';
  assert.deepEqual(orderAddress({note,delivery:note}),
    {city:'г. Тула',street:'ул. Садовая, д. 5',flat:'6',entrance:'2',floor:'3'});
  assert.deepEqual(orderAddress({address:'Тула ул.Садовая 5к2, кв. 6, 2 подъезд, 3 этаж'}),
    {city:'Тула',street:'ул. Садовая, 5к2',flat:'6',entrance:'2',floor:'3'});
  assert.deepEqual(orderAddress({address:'Москва, Центральная улица, д 2, стр 3, кв 8 под 2 этаж 3'}),
    {city:'Москва',street:'Центральная улица, д 2, стр 3',flat:'8',entrance:'2',floor:'3'});
  assert.deepEqual(orderAddress({address:'Город, 2-я Новая ул, двлд 11'}),
    null);
  assert.deepEqual(orderAddress({address:'Тула, 2-я Новая ул, двлд 11'}),
    {city:'Тула',street:'2-я Новая ул, двлд 11',flat:'',entrance:'',floor:''});
});

test('Для деревни допустим адрес без улицы, если указан дом', () => {
  const city='Московская область, г. Домодедово, деревня Примерная';
  assert.deepEqual(orderAddress({address:city+', д. 22'}),
    {city,street:'д. 22',flat:'',entrance:'',floor:''});
  assert.equal(orderAddress({address:city}),null);
  assert.equal(orderAddress({address:'область, Центральный район, ул. Мира, д. 4'}),null);
  assert.equal(orderAddress({address:'ул. Новая 5'}),null);
});

test('Противоречия и служебные сведения требуют ручной проверки', () => {
  const address='Тула, ул. Садовая, д. 8';
  for (const note of ['Самовывоз', 'ТК СДЭК','Получатель другой','Не себе', 'Адрес: Тула ул. Садовая д. 9',
    'Адрес доставки: по согласованию','Тула ул. Садовая д. 9']) {
    assert.equal(orderAddress({address,note}),null,note);
  }
  for (const suffix of [', склад 2',', тел 89990000011',', заказ 448','\nпередать клиенту',' +7(900)000-00-01',', д. 4']) {
    assert.equal(orderAddress({address:address+suffix}),null,suffix);
  }
  assert.equal(orderAddress({note:'Заказ 123\n8 900 000 00 01\n10 мешков'}),null);
});

test('Повторы по клиенту, улице, дому и квартире оставляют последний источник', () => {
  const a={cid:4,oid:50,address:'г. Тула ул. Лесная д. 2 кв. 5'};
  const b={...a,oid:49,address:'Тула, Лесная улица, 2, кв 5'};
  const result=uniqueAddresses([a,b,{...b,cid:5,oid:48},{...a,oid:47,address:'Тула, ул. Лесная д 2 кв. 6'}]);
  assert.deepEqual(result.map(r=>r.source_order_id),[50,48,47]);
  assert.equal(uniqueAddresses(['12','1/2','1-2','1 к 2'].map((number,oid)=>({
    cid:4,oid,address:'Тула, Лесная улица, д. '+number
  }))).length,4);
});
