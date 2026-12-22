const test = require('node:test');
const assert = require('node:assert/strict');
const { suggest, resolve, status, toHouse } = require('../src/delivery/geo');
const { compare } = require('../src/delivery/compare');
const { needsFias } = require('../src/delivery/engine');
const { mapKey } = require('../src/delivery/mapKey');
const { adminView } = require('../src/delivery/adminView');

const dadata = { DADATA_TOKEN: 'test-token' };
const yandex = { YANDEX_GEOCODER_ENABLED: '1', YANDEX_GEOCODER_KEY: 'test-key' };
const geosuggest = { YANDEX_SUGGEST_KEY: 'suggest-key' };
const all = { ...yandex, ...geosuggest, ...dadata };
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
  assert.deepEqual(status(opts.env), { dadata: false, yandex: false, suggestYandex: false });
  assert.deepEqual(status({ ...dadata, YANDEX_GEOCODER_ENABLED: '1' }), { dadata: true, yandex: false, suggestYandex: false });
  assert.deepEqual(status(all), { dadata: true, yandex: true, suggestYandex: true });
  assert.deepEqual(status(geosuggest), { dadata: false, yandex: false, suggestYandex: true });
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

test('Проверка через DaData читает до пяти адресов и не передаёт подъезд, квартиру и комментарий', async () => {
  const opts = mock(dadata, suggestion(...Array.from({ length: 10 }, (_, n) => ({ house: String(n + 1) }))));
  const rows = [];
  opts.onSuggestions = items => rows.push(...items);
  const result = await resolve({ city: 'Коломна', street: 'ул Садовая, д 5, кв. 75, подъезд 2, домофон 123' }, opts);
  assert.equal(rows.length, 5);
  assert.equal(opts.calls.length, 1);
  assert.doesNotMatch(JSON.stringify(rows), /private|test-token|подъезд|домофон/);
  const { target, init } = opts.calls[0];
  assert.equal(target.href, 'https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address');
  assert.equal(init.redirect, 'error');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Token test-token');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(JSON.parse(init.body).query, 'Коломна, ул Садовая, д 5');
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
  const opts = mock(dadata, suggestion(village, moscow, { city_with_type: 'а'.repeat(100) }));
  const rows = [];
  const v = await resolve({ ...input, city: 'с Пески' }, { ...opts, onSuggestions: items => rows.push(...items) });
  assert.equal(rows.length, 2);
  const m = await resolve({ ...input, city: 'Москва' }, mock(dadata, suggestion(moscow)));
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

function result(...pairs) {
  return { title: { text: 'private' }, address: { formatted_address: 'private',
    component: pairs.map(([kind, name]) => ({ kind: [kind], name })) } };
}

test('Геосаджест возвращает до пяти подсказок, отделяет секреты и не запрашивает координаты', async () => {
  const row = result(['COUNTRY','Россия'], ['PROVINCE','Московская область'], ['AREA','муниципальный округ Истра'],
    ['LOCALITY','деревня Падиково'], ['STREET','Конная улица'], ['HOUSE','2'], ['APARTMENT','private']);
  const opts = mock(all, { results: Array(8).fill(row) });
  const rows = await suggest('Падиково, Конная 2кв. 45, тел. 123', opts);
  assert.equal(rows.length, 5);
  assert.equal(rows[0].city, 'Московская область, муниципальный округ Истра, деревня Падиково');
  assert.equal(rows[0].street, 'Конная улица, 2');
  assert.equal(rows[0].hasHouse, true);
  assert.equal(toHouse('Падиково, Конная 2, под. 4, домофон 12'), 'Падиково, Конная 2');
  assert.equal(toHouse('Москва, Лесная 15Акв. 9'), 'Москва, Лесная 15А');
  assert.equal(rows[0].source, 'yandex');
  noPoint(rows[0]);
  assert.doesNotMatch(JSON.stringify(rows), /private|suggest-key|45/);
  assert.equal(opts.calls.length, 1);
  const { target, init } = opts.calls[0];
  assert.equal(target.origin + target.pathname, 'https://suggest-maps.yandex.ru/v1/suggest');
  assert.equal(init.redirect, 'error');
  assert.equal(init.method, 'GET');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(Object.fromEntries(target.searchParams), {
    apikey: 'suggest-key', text: 'Падиково, Конная 2', lang: 'ru', countries: 'ru',
    types: 'geo', print_address: '1', results: '5',
  });
  assert.doesNotMatch(JSON.stringify(init), /test-token|test-key/);
  const parsed = await resolve({ street: rows[0].label }, mock({}));
  assert.equal(parsed.area, rows[0].area);
  assert.equal(parsed.street, rows[0].street);
  assert.equal(parsed.city, rows[0].city);
});

test('Для московского адреса достаточно отдельного ключа подсказок, координаты нужны только для проверки', async () => {
  const opts = mock(geosuggest, { results: [
    result(['PROVINCE','Москва'], ['LOCALITY','Москва'], ['STREET','Тверская улица']),
    result(['COUNTRY','Беларусь'], ['LOCALITY','Минск']),
    null, result(['PROVINCE','Московская область']),
  ] });
  const [a, extra] = await suggest('Москва, Тверск', opts);
  assert.equal(extra, undefined);
  assert.equal(a.city, 'Москва');
  assert.equal(a.street, 'Тверская улица');
  assert.equal(a.hasHouse, false);
  assert.equal((await resolve(a, opts)).source, 'manual');
  assert.equal(opts.calls.length, 1);
});

test('Яндекс сохраняет округ и дом 22 без улицы в деревне Ляхово', async () => {
  const parts = [['PROVINCE', 'Московская область'], ['AREA', 'городской округ Домодедово'],
    ['LOCALITY', 'деревня Ляхово'], ['HOUSE', '22']];
  const house = feature();
  house.GeoObject.metaDataProperty.GeocoderMetaData.Address.Components = parts.map(([kind, name]) =>
    ({ kind: kind.toLowerCase(), name }));
  const opts = mock(all, { results: [result(...parts)] }, geocoded(house));
  const [row] = await suggest('Ляхово 22', opts);
  assert.equal(row.city, 'Московская область, городской округ Домодедово, деревня Ляхово');
  assert.equal(row.street, '22');
  assert.equal(row.hasHouse, true);
  assert.equal(row.source, 'yandex');
  noPoint(row);
  const checked = await resolve({ city: row.city, street: row.street }, opts);
  assert.equal(checked.source, 'yandex');
  assert.equal(checked.exact, true);
  assert.equal(checked.label, row.label);
  assert.deepEqual(opts.calls.map(c => c.target.hostname), ['suggest-maps.yandex.ru', 'geocode-maps.yandex.ru']);
});

test('Метро, организации и неполные данные о доме не превращаются в подсказку «Москва»', async () => {
  const moscow = result(['LOCALITY','Москва']);
  const opts = mock(geosuggest, { results: [
    { ...moscow, tags:['metro'] }, { ...moscow, tags:['business'] },
    { ...moscow, tags:['street'] }, { ...moscow, tags:['house'] },
    result(['LOCALITY','Москва'], ['METRO_STATION','Тверская']),
  ] });
  assert.deepEqual(await suggest('Москва, Тверская', opts), []);
});

test('Без ключа Геосаджеста набор адреса не вызывает другие API', async () => {
  const opts = mock({ ...yandex, ...dadata }, suggestion({}));
  assert.deepEqual(await suggest('Коломна, Садовая 5', opts), []);
  assert.equal(opts.calls.length, 0);
});

test('При недоступности или пустом ответе Геосаджеста ввод остаётся ручным без обращения к DaData', async () => {
  for (const bad of [new Error(), new Response('Error', { status: 403 }), new Response('invalid'), {}, { results: [] }, { results: [{}] }]) {
    const opts = mock(all, bad, suggestion({}));
    assert.deepEqual(await suggest('Коломна, Садовая 5', opts), []);
    assert.deepEqual(opts.calls.map(c => c.target.hostname), ['suggest-maps.yandex.ru']);
  }
});

test('Точный дом берём из Геокодера, без запроса к остальным API', async () => {
  const opts = mock(all, geocoded(feature()));
  const a = await resolve({ ...input, street: input.street + ', кв 987' }, opts);
  assert.equal(a.source, 'yandex');
  assert.equal(a.lon, 38.78);
  assert.equal(a.lat, 55.1);
  assert.equal(a.exact, true);
  assert.equal(opts.calls.length, 1);
  const { target, init } = opts.calls[0];
  assert.equal(target.origin + target.pathname, 'https://geocode-maps.yandex.ru/v1/');
  assert.equal(init.redirect, 'error');
  assert.equal(target.searchParams.get('geocode'), 'г. Коломна, ул. Садовая д. 5');
  assert.equal(target.searchParams.get('apikey'), 'test-key');
  assert.doesNotMatch(JSON.stringify(a), /test-key|987/);
  assert.equal((await resolve(input, mock(yandex, geocoded(feature())))).source, 'yandex');
});

test('Падиково сохраняет округ Истра, для указанного района нельзя подставить другой', async () => {
  const village = feature('exact', 'Конная улица', '2');
  village.GeoObject.metaDataProperty.GeocoderMetaData.Address.Components.splice(2, 1,
    { kind:'area', name:'муниципальный округ Истра' }, { kind:'locality', name:'деревня Падиково' });
  const opts = mock(all, geocoded(village));
  const ok = await resolve({ street: 'Московская область, д Падиково, Конная улица, 2' }, opts);
  assert.equal(ok.exact, true);
  assert.equal(ok.area, 'муниципальный округ Истра');
  assert.equal(opts.calls.length, 1);
  const villageData = { city_with_type:'', area_with_type:'г Истра', settlement_with_type:'деревня Падиково',
    street_with_type:'ул Конная', house:'2', settlement_fias_id:'village-id' };
  const both = await resolve({ street:ok.label }, {
    ...mock(all, geocoded(village), suggestion(villageData)), needFias:true,
  });
  assert.equal(both.settlementId, 'village-id');
  assert.equal(both.area, ok.area);
  assert.equal(both.source, 'yandex');
  const outside = await resolve({ street:ok.label }, {
    ...mock(all, geocoded(village), suggestion({ ...villageData, area_with_type:'г Коломна' })), needFias:true,
  });
  assert.equal(outside.settlementId, '');
  const wrong = await resolve({ street: 'Московская область, городской округ Коломна, д Падиково, Конная улица, 2' },
    mock(yandex, geocoded(village)));
  noPoint(wrong);
  assert.equal(wrong.source, 'manual');
});

test('Геокодер не выбирает произвольную точку и при сбое или неточности переходит на DaData', async () => {
  for (const data of [
    new Error(), new Response('Error', { status: 403 }), geocoded(feature('near')), geocoded(feature('exact', 'Другая улица')),
    geocoded(feature('exact', 'Садовая улица', '6')), geocoded(feature('exact', 'Садовая улица', '5', 'Иная область')),
    geocoded(feature('exact', 'Садовая улица', '5', 'Московская область', '38 91')),
  ]) {
    const opts = mock(all, data, suggestion({}));
    const b = await resolve({ ...input, city: 'Московская область, г Коломна' }, opts);
    assert.equal(b.source, 'dadata');
    assert.equal(b.exact, true);
    assert.equal(b.lon, 38.77);
  }
  const opts = mock(all, geocoded(feature(), feature()), suggestion({}));
  noPoint(await resolve(input, opts));
  assert.equal(opts.calls.length, 1);
  noPoint(await resolve(input, mock(yandex, geocoded(feature('near')))));
});

test('При запросе ФИАС дополняем только тот же дом, не меняя точку Яндекса', async () => {
  const opts = { ...mock(all, geocoded(feature()), suggestion({ qc_geo: 1 })), needFias:true };
  const a = await resolve(input, opts);
  assert.equal(a.areaId, 'area-id');
  assert.equal(a.source, 'yandex');
  assert.equal(a.lon, 38.78);
  assert.equal(opts.calls.length, 2);
  const conflict = await resolve(input, {
    ...mock(all, geocoded(feature()), suggestion({ region_with_type:'Иная область' })), needFias:true,
  });
  assert.equal(conflict.source, 'manual');
  noPoint(conflict);
  const differentStreet = await resolve({ ...input, street: 'Садовая 5' }, {
    ...mock(all, geocoded(feature()), suggestion({ street_with_type:'Садовая пер' })), needFias:true,
  });
  assert.equal(differentStreet.areaId, '');
  noPoint(differentStreet);
  const single = await resolve(input, { ...mock(yandex, geocoded(feature())), needFias:true });
  assert.equal(single.source, 'yandex');
});

test('После отказа Геосаджеста не повторяем запрос на каждую букву, Геокодер доступен', async () => {
  const opts = mock(all, new Response('denied', { status:403 }), geocoded(feature()));
  const log = [];
  opts.onStatus = (...args) => log.push(args);
  assert.deepEqual(await suggest('Колом', opts), []);
  assert.deepEqual(await suggest('Коломн', opts), []);
  assert.equal((await resolve(input, opts)).source, 'yandex');
  assert.deepEqual(opts.calls.map(c => c.target.hostname), ['suggest-maps.yandex.ru', 'geocode-maps.yandex.ru']);
  assert.deepEqual(log, [['suggestYandex',403],['suggestYandex',-1,403],['yandex',200]]);
});

test('Для сравнения три отдельных запроса. При отказе Яндекса маршрут DaData не дублируется', async () => {
  const opts = mock({ ...all, PUBLIC_URL:'https://shop.example/path?secret=1' },
    new Response('forbidden', {status:403}), new Response('invalid', {status:403}), suggestion({}), suggestion({}));
  const config = { zones:[{ id:'zone', name:'Коломна', warehouse:'Москва', days:[2], active:true, include:['Коломна'] }] };
  const q = 'г. Коломна, ул. Садовая д. 5, кв. 65';
  const c = await compare(q, config, 1000, opts);
  assert.deepEqual(c.codes, { yandex:403, suggestYandex:403, dadata:200 });
  assert.equal(c.dadata.quote.zoneId, 'zone');
  assert.equal(c.dadata.suggestions.length, 1);
  assert.equal(c.yandex.address, null);
  assert.equal(c.yandex.quote, null);
  assert.deepEqual(c.yandex.suggestions, []);
  assert.equal(opts.calls.length, 3);
  for (const { target, init } of opts.calls) {
    assert.equal(init.headers.Referer, target.hostname.endsWith('.yandex.ru') ? 'https://shop.example/' : undefined);
    assert.doesNotMatch(decodeURIComponent(target.search) + (init.body || ''), /кв\.|65/);
  }
  assert.doesNotMatch(JSON.stringify(c), /private|test-key|test-token|suggest-key|кв\./);
  const repeat = await compare(q, config, 1000, opts);
  assert.equal(opts.calls.length, 4);
  assert.deepEqual(repeat.previous, { suggestYandex:403, yandex:403 });
});

test('Сравнение сохраняет независимые результаты Яндекса и DaData', async () => {
  const opts = mock(all, { results:[result(['LOCALITY','Коломна'],['STREET','Садовая улица'])] },
    geocoded(feature()), suggestion({}));
  const c = await compare('г. Коломна, ул. Садовая д. 5', { zones:[] }, 200, opts);
  assert.equal(c.dadata.address.lon,38.77);
  assert.equal(c.yandex.address.lon,38.78);
  assert.equal(c.yandex.address.source,'yandex');
  assert.equal(c.dadata.address.source,'dadata');
  assert.deepEqual(c.yandex.suggestions,['Коломна, Садовая улица']);
  assert.equal(c.dadata.suggestions.length,1);
});

test('Для правил ФИАС учитываются активные зоны, включая исключения с регионом', () => {
  const id = 'a53bc238-127f-4ca9-a9ac-92474884b5f7';
  assert.equal(needsFias({ zones:[{active:false, include:[id]}, {active:true, include:['Истра']}] }), false);
  assert.ok(needsFias({ zones:[{active:true, exclude:['Московская область / ФИАС: ' + id]}] }));
  assert.ok(needsFias({ zones:[{active:true, include:[id]}] }));
});

test('В админку уходит исключительно отдельный ключ карты', () => {
  for (const value of ['test-key','suggest-key','test-token','"<script>','']) {
    assert.equal(mapKey({ ...all, YANDEX_MAPS_KEY:value }), '');
  }
  const key = mapKey({ ...all, YANDEX_MAPS_KEY:' browser-key ' });
  const page = String(adminView({ status:status(all), mapKey:key, config:{}, revision:'r', token:'form' }));
  assert.match(page, /id="delivery-yandex-map" data-key="browser-key"/);
  assert.match(page, /Сравнить Яндекс и DaData/);
  assert.doesNotMatch(page, /test-token|suggest-key|test-key|api-maps.yandex.ru/);
});

test('Диагностика получает только коды ответа и готовые варианты DaData в одном запросе', async () => {
  const opts = mock(all, new Error('test-key'), suggestion({}, { house:'6' }));
  const log = [], rows = [];
  const address = await resolve(input, { ...opts, onStatus: (...args) => log.push(args),
    onSuggestions: suggestions => rows.push(...suggestions) });
  assert.equal(opts.calls.length, 2);
  assert.equal(address.exact, true);
  assert.deepEqual(log, [['yandex',0],['dadata',200]]);
  assert.deepEqual(rows.map(x => x.street), ['ул Садовая, д 5','ул Садовая, д 6']);
  assert.doesNotMatch(JSON.stringify(rows), /private|test-key|test-token/);
  const region = mock(dadata, suggestion({}));
  const result = await resolve({ street:'Московская область' }, { ...region, onSuggestions: suggestions => rows.push(...suggestions) });
  assert.equal(result.source, 'manual');
  assert.equal(rows.length, 3);
  assert.equal(region.calls.length, 1);
});

test('Сбои сервиса и некорректный ответ не раскрывают секрет и не мешают ручному вводу', async () => {
  for (const data of [new Error('secret'), new Response('Error', { status: 500 }), new Response('invalid'), {}, { suggestions: [null] }]) {
    const a = await resolve(input, mock(dadata, data));
    assert.equal(a.source, 'manual');
    assert.equal(a.label, 'г. Коломна, ул. Садовая д. 5');
    noPoint(a);
  }
  const b = await resolve(input, mock(all, new Error('test-key'), new Error('test-token')));
  assert.equal(b.source, 'manual');
  noPoint(b);
});
