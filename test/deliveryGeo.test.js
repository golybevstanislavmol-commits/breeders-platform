const test = require('node:test');
const assert = require('node:assert/strict');
const { suggest, resolve, status, toHouse } = require('../src/delivery/geo');

const dadata = { DADATA_TOKEN: 'test-token' };
const yandex = { YANDEX_GEOCODER_ENABLED: '1', YANDEX_GEOCODER_KEY: 'test-key' };
const input = { city: 'г. Коломна', street: 'ул. Садовая д. 5' };
const exact = {
  country_iso_code: 'RU', region_with_type: 'Московская обл', region_fias_id: 'region-id',
  area_with_type: 'Коломенский г.о.', area_fias_id: 'area-id', city_with_type: 'г Коломна', city_fias_id: 'city-id',
  street_with_type: 'ул Садовая', house_type: 'д', house: '5', qc_geo: '0',
  geo_lon: '38.77', geo_lat: '55.09', flat: 'private', entrance: 'private',
};
const item = data => ({ data: { ...exact, ...data }, value: 'Содержит private', unrestricted_value: 'private' });
const suggestion = (...items) => ({ suggestions: items.map(item) });
const feature = (precision = 'exact', street = 'Садовая улица', house = '5', region = 'Московская область', pos = '38.78 55.10') => ({
  GeoObject: { Point: { pos }, metaDataProperty: { GeocoderMetaData: {
    precision, kind: 'house', Address: { country_code: 'RU', Components: [
      { kind: 'province', name: 'Центральный федеральный округ' }, { kind: 'province', name: region },
      { kind: 'locality', name: 'Коломна' }, { kind: 'street', name: street }, { kind: 'house', name: house },
    ] },
  } } },
});
const geocoded = (...featureMember) => ({ response: { GeoObjectCollection: { featureMember } } });
function mock(env, ...responses) {
  const calls = [];
  const request = async (target, init) => {
    calls.push({ target: new URL(target), init });
    const data = responses.shift();
    if (data instanceof Error) throw data;
    return data instanceof Response ? data : Response.json(data || {});
  };
  return { env, request, calls };
}
function noPoint(a) {
  assert.equal(a.exact, false);
  assert.equal(a.lon, null);
  assert.equal(a.lat, null);
}

test('Геокодер требует отдельного разрешения, без ключей все данные остаются локально', async () => {
  const opts = mock({ YANDEX_GEOCODER_KEY: 'disabled', DADATA_TOKEN: '   ' });
  assert.deepEqual(status(opts.env), { dadata: false, yandex: false });
  assert.deepEqual(status({ ...dadata, YANDEX_GEOCODER_ENABLED: '1' }), { dadata: true, yandex: false });
  assert.deepEqual(status({ ...dadata, ...yandex }), { dadata: true, yandex: true });
  assert.deepEqual(await suggest('Коломна', opts), []);
  const a = await resolve({ ...input, region: 'Придуманная область', exact: true, lon: 39, lat: 55 }, opts);
  assert.equal(a.source, 'manual');
  assert.equal(a.city, input.city);
  assert.equal(a.street, input.street);
  assert.equal(a.region, '');
  noPoint(a);
  assert.equal(opts.calls.length, 0);
});

test('Одна строка из формы администратора разбирается без догадок о регионе', async () => {
  const opts = mock({});
  const a = await resolve({ street: 'Московская область, г. Коломна, ул. Садовая, д. 5' }, opts);
  assert.equal(a.city, 'Московская область, г. Коломна');
  assert.equal(a.region, 'Московская область');
  assert.equal(a.street, 'ул. Садовая, д. 5');
  const b = await resolve({ city: 'г. Рязань, ул. Ленина д. 2' }, opts);
  assert.equal(b.city, 'г. Рязань');
  assert.equal(b.region, '');
  assert.equal(b.street, 'ул. Ленина д. 2');
  const c = await resolve({ street: 'Московская обл., Коломенский г.о., с. Пески, Ленина 3' }, opts);
  assert.equal(c.area, 'Коломенский г.о.');
  assert.equal(c.settlement, 'с. Пески');
  for (const address of [a, b, c, await resolve({ street: 'Московская область' }, opts)]) noPoint(address);
});

test('Для проверки города улица необязательна, центр района или города не заменяет точный адрес', async () => {
  const opts = mock({});
  for (const city of ['Рязань', 'Московская область, г. Коломна', 'г Москва']) {
    const r = await resolve({ street: city }, opts);
    assert.equal(r.city, city);
    assert.equal(r.street, '');
    noPoint(r);
  }
  const city = await resolve({ city: 'Коломна' }, mock(dadata, suggestion({ street_with_type: null, house: null })));
  assert.equal(city.cityId, 'city-id');
  noPoint(city);
  const region = await resolve({ street: 'Московская область' }, mock(dadata, suggestion({})));
  assert.equal(region.source, 'manual');
  assert.equal(region.cityId, '');
  noPoint(region);
  assert.equal(toHouse('ул. Ленина д. 2, офис 1'), 'ул. Ленина д. 2');
});

test('Подсказки ограничены пятью адресами, не передают подъезд, квартиру и комментарий', async () => {
  const opts = mock(dadata, suggestion(...Array.from({ length: 10 }, (_, n) => ({ house: String(n + 1) }))));
  const rows = await suggest('Коломна, ул Садовая, д 5, кв. 75, подъезд 2, домофон 123', opts);
  assert.equal(rows.length, 5);
  assert.doesNotMatch(JSON.stringify(rows), /private|test-token|подъезд|домофон/);
  const { target, init } = opts.calls[0];
  assert.equal(target.href, 'https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address');
  assert.equal(init.redirect, 'error');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Token test-token');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(JSON.parse(init.body).query, 'Коломна, ул Садовая, д 5');
  const result = await resolve(input, mock({ ...dadata, ...yandex }, suggestion({})));
  assert.deepEqual(result, {
    source: 'dadata', label: 'Московская область, г Коломна, ул Садовая, д 5',
    city: 'Московская область, г Коломна', street: 'ул Садовая, д 5', settlement: '',
    region: 'Московская область', area: 'Коломенский г.о.', regionId: 'region-id', areaId: 'area-id',
    cityId: 'city-id', settlementId: '', exact: true, lon: 38.77, lat: 55.09,
  });
});

test('ФИАС муниципального района, посёлки и федеральные города', async () => {
  const village = { area_with_type: null, area_fias_id: null, city_with_type: null, city_fias_id: null,
    settlement_with_type: 'с Пески', settlement_fias_id: 'settlement-id',
    divisions: { municipal: { area: { name_with_type: 'Коломенский г.о.', fias_id: 'district-id' } } } };
  const moscow = { region_with_type: 'г Москва', city_with_type: 'г Москва', area_with_type: null };
  const [v, m] = await suggest('Садовая', mock(dadata, suggestion(village, moscow, { city_with_type: 'а'.repeat(100) })));
  assert.equal(v.city, 'Московская область, Коломенский г.о., с Пески');
  assert.equal(v.areaId, 'district-id');
  assert.equal(v.settlementId, 'settlement-id');
  assert.equal(m.city, 'г Москва');
  assert.equal(m.region, 'Москва');
});

test('Чужие, неполные и неоднозначные адреса не получают чужой регион и координаты', async () => {
  for (const data of [
    suggestion({ city_with_type: 'г Рязань' }), suggestion({ street_with_type: 'пер Садовая' }),
    suggestion({ house: '6' }), suggestion({ country_iso_code: 'BY' }), suggestion({ block_type: 'к', block: '1' }),
    suggestion({}, { region_with_type: 'Ленинградская обл' }),
  ]) {
    const a = await resolve(input, mock(dadata, data));
    assert.equal(a.source, 'manual');
    assert.equal(a.region, '');
    noPoint(a);
  }
  for (const wrong of [{ qc_geo: null }, { qc_geo: 1 }, { geo_lon: '0' }, { geo_lat: '91' }, { geo_lon: 'NaN' }]) {
    noPoint(await resolve(input, mock(dadata, suggestion(wrong))));
  }
  const building = await resolve({ city: 'Коломна', street: 'Садовая, 5к2' },
    mock(dadata, suggestion({ block_type: 'корп', block: '2' })));
  assert.equal(building.exact, true);
});

test('Яндекс уточняет точку только для того же дома и с разрешением, сохраняя ФИАС', async () => {
  const opts = mock({ ...dadata, ...yandex }, suggestion({ qc_geo: 1 }), geocoded(feature()));
  const a = await resolve({ ...input, street: input.street + ', кв 987' }, opts);
  assert.equal(a.source, 'yandex');
  assert.equal(a.areaId, 'area-id');
  assert.equal(a.lon, 38.78);
  assert.equal(a.lat, 55.1);
  assert.equal(a.exact, true);
  assert.equal(opts.calls.length, 2);
  const { target, init } = opts.calls[1];
  assert.equal(target.origin, 'https://geocode-maps.yandex.ru');
  assert.equal(init.redirect, 'error');
  assert.equal(target.searchParams.get('geocode'), 'Московская область, г Коломна, ул Садовая, д 5');
  assert.doesNotMatch(JSON.stringify(a), /test-key|987/);
  for (const data of [
    geocoded(feature('near')), geocoded(feature(), feature()), geocoded(feature('exact', 'Другая улица')),
    geocoded(feature('exact', 'Садовая улица', '6')), geocoded(feature('exact', 'Садовая улица', '5', 'Иная область')),
  ]) {
    const b = await resolve(input, mock({ ...dadata, ...yandex }, suggestion({ qc_geo: 1 }), data));
    noPoint(b);
    assert.equal(b.source, 'dadata');
  }
});

test('Сбои сервиса и некорректный ответ не раскрывают секрет и не мешают ручному вводу', async () => {
  for (const data of [new Error('secret'), new Response('Error', { status: 500 }), new Response('invalid'), {}, { suggestions: [null] }]) {
    const a = await resolve(input, mock(dadata, data));
    assert.equal(a.source, 'manual');
    assert.equal(a.label, 'г. Коломна, ул. Садовая д. 5');
    noPoint(a);
  }
  const b = await resolve(input, mock({ ...dadata, ...yandex }, new Error('test-token'), geocoded(feature())));
  assert.equal(b.source, 'yandex');
  assert.equal(b.exact, true);
});
