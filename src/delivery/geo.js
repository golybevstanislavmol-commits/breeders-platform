// Только заранее заданные адреса сервисов. Ключи и запросы не журналируем.
const endpoints = {
  dadata: 'https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address',
  yandex: 'https://geocode-maps.yandex.ru/v1/',
  suggestYandex: 'https://suggest-maps.yandex.ru/v1/suggest',
};
const clean = v => typeof v === 'string' ? v.replace(/[\s\x00-\x1f]+/g, ' ').trim() : '';
const join = (...parts) => parts.filter(Boolean).join(', ');
const words = (...parts) => parts.filter(Boolean).join(' ');
const key = s => clean(s).toLowerCase().replaceAll('ё', 'е').replace(/[.,\s]+/g, ' ').trim();
const fields = { region: '', area: '', settlement: '', regionId: '', areaId: '', cityId: '', settlementId: '' };
const unknown = { lon: null, lat: null, exact: false };
const federal = /^(Москва|Санкт-Петербург|Севастополь)$/i;

function status(env = process.env) {
  return {
    dadata: !!clean(env.DADATA_TOKEN),
    suggestYandex: !!clean(env.YANDEX_SUGGEST_KEY),
    yandex: env.YANDEX_GEOCODER_ENABLED === '1' && !!clean(env.YANDEX_GEOCODER_KEY),
  };
}

// Только город и улица с домом. Отдельные поля квартиры и контактов не читаем.
// В свободной строке отсекаем распространённые обозначения квартиры и подъезда.
const privateSuffix = /(?:^|[\s,;]|(?<=\d[а-яёa-z]?))(?:кв(?:артира)?|оф(?:ис)?|подъезд|под-д|под(?=\.|\s*№?\s*\d)|этаж|эт|домофон|код|помещение|тел(?:ефон)?|комната)(?=[.\s:№\d]|$)|[;#]|\+?[78](?:[ ()-]*\d){10}|[\w.+-]+@/iu;
function toHouse(value) {
  const raw = typeof value === 'string' ? value.slice(0, 500) : '';
  return clean(raw).split(privateSuffix, 1)[0].replace(/[ ,]+$/, '');
}

const regionPattern = /^(?:обл(?:асть)?\.?|респ(?:ублика)?\.?|край|ао)\s|\s(?:обл(?:асть)?\.?|край|респ(?:ублика)?\.?|автономный округ|ао|автономная область)$/i;
const districtPattern = /^(?:район|р-н|г\.?\s?о\.?|м\.?\s?о\.?|городской округ|муниципальный (?:округ|район))\s|\s(?:р-н|район|округ|г\.?\s?о\.?|м\.?\s?о\.?)$/i;
const localityPattern = /^(?:г|город|д|деревня|с|село|п|пос[её]лок|пос|пгт|ст-ца|х)\.?\s+[а-яё]/i;
const streetPattern = /^(?:улица|ул|проспект|пр-т|пр-кт|пер|переулок|бульвар|шоссе|ш|пл|наб|микрорайон|мкр|проезд|д\.?\s*\d|дом|\d+)(?:[.\s]|$)/i;
function regionName(name) {
  return clean(name).replace(/^обл(?:асть)?\.?\s+(.+)$/i, '$1 область').replace(/\sобл\.?$/i, ' область')
    .replace(/^край\s+(.+)$/i, '$1 край').replace(/^респ\.?\s+/i, 'Республика ')
    .replace(/^г(?:ород)?\.?\s+(Москва|Санкт-Петербург|Севастополь)$/i, '$1');
}
const split = s => s.split(',').map(s => s.trim()).filter(Boolean);

function manual(input) {
  let city = toHouse(input?.city), street = toHouse(input?.street);
  if (!city || !street) {
    // Полный адрес из строки проверки в админке. Не угадываем регион по названию города.
    const parts = split((city || street).replace(/([а-яё])\s+(?=(?:ул|улица|проспект|пер|переулок|пр-кт)[.\s])/i, '$1, '));
    // У Яндекса тип улицы часто стоит после названия («Садовая улица»).
    let at = parts.findIndex(p => streetPattern.test(p) || /\s(?:улица|площадь|проспект|переулок|бульвар|шоссе|набережная|проезд)$/i.test(p));
    if (at > 0) {
      // «Рязань, Ленина, д. 2» без слова «улица».
      if (at >= 2 && /^(?:дом|д\.?\s*\d|\d)/i.test(parts[at]) && !localityPattern.test(parts[at-1])
          && !regionPattern.test(parts[at-2]) && !districtPattern.test(parts[at-2])) at--;
      city = join(...parts.slice(0, at));
      street = join(...parts.slice(at));
    } else if (at < 0 && parts.length > 1 && !localityPattern.test(parts.at(-1)) && /\d/.test(parts.at(-1))) {
      city = join(...parts.slice(0, -1));
      street = parts.at(-1);
    } else if (at < 0 && parts.length && parts.every(p => localityPattern.test(p) || regionPattern.test(p)
        || districtPattern.test(p) || !/\d/.test(p))) {
      city = join(...parts);
      street = '';
    }
  }
  city = city.slice(0, 80);
  street = street.slice(0, 200);
  const parts = split(city);
  const region = regionName(parts.find(p => regionPattern.test(p)) || '');
  const area = parts.find(p => districtPattern.test(p) && !regionPattern.test(p)) || '';
  const settlement = parts.find(p => localityPattern.test(p) && !/^г(?:ород)?[. ]/i.test(p)) || '';
  return { ...fields, ...unknown, label: join(city, street), city, street, region, area, settlement, source: 'manual' };
}

function coordinates(lon, lat, precise) {
  if (!precise || ![lon,lat].every(v => typeof v === 'number' || /^-?\d+(?:\.\d+)?$/.test(clean(v)))) return unknown;
  lon = Number(lon);
  lat = Number(lat);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || Math.abs(lon) > 180 || Math.abs(lat) > 90 || !lon || !lat) return unknown;
  return { lon, lat, exact: true };
}

const localityKey = s => key(s).replace(/^(?:г|город|пос|поселок|с|село|д|деревня|п|пгт|ст-ца|станица|х|хутор) /, '');
const localityTypes = { г:'г', город:'г', с:'с', село:'с', д:'д', деревня:'д', п:'п', пос:'п', поселок:'п',
  пгт:'пгт', 'ст-ца':'ст-ца', станица:'ст-ца', х:'х', хутор:'х' };
const localityType = s => localityTypes[key(s).split(' ')[0]] || '';
const districtKey = s => key(s).replace(/городской округ/g, 'г о').replace(/муниципальный округ/g, 'м о')
  .replace(/муниципальный район|район/g, 'р-н');
// В поле района DaData может прислать «г Истра» для «муниципальный округ Истра».
// Сопоставляем только административную часть. Сам населённый пункт проверяется отдельно.
function sameDistrict(a, b) {
  const x = districtKey(a), y = districtKey(b);
  if (x === y) return true;
  const municipal = /^(?:м о|г о) (.+)$/;
  const town = /^(?:город|г) (.+)$/;
  const name = municipal.exec(x)?.[1] || municipal.exec(y)?.[1];
  return !!name && (town.exec(x)?.[1] === name || town.exec(y)?.[1] === name);
}
function address(source, region, area, city, settlement, street, ids, point) {
  if (!city && !settlement) return null;
  const components = [region, settlement && area, city, settlement].filter(Boolean);
  const parts = components.filter((v, i) => !components.slice(i+1).some(x => localityKey(v) === localityKey(x)));
  let place = join(...parts);
  if (place.length > 80 && settlement && city) place = join(region, city, settlement);
  if (place.length > 80 || street.length > 200) return null; // Не обрезаем название или номер дома.
  return { ...fields, ...ids, source, region, area, city: place, settlement, street, label: join(place, street), ...point };
}

function fromDadata(item) {
  const d = item?.data;
  if (!d || d.country_iso_code && d.country_iso_code !== 'RU') return null;
  const typed = n => clean(d[n + '_with_type']) || (clean(d[n]) ? words(clean(d[n + '_type']), clean(d[n])) : '');
  const part = n => d[n] ? words(clean(d[n + '_type']), clean(d[n])) : '';
  const municipality = d.divisions?.municipal?.area;
  const area = typed('area') || clean(municipality?.name_with_type) || words(clean(municipality?.type), clean(municipality?.name));
  const region = regionName(typed('region'));
  const city = typed('city') || (federal.test(region) ? region : '');
  const street = join(typed('street'), part('house'), part('block'), part('building'));
  return address('dadata', region, area, city, typed('settlement'), street, {
    regionId: clean(d.region_fias_id), areaId: clean(d.area_fias_id) || (!typed('area') ? clean(municipality?.fias_id) : ''),
    cityId: clean(d.city_fias_id), settlementId: clean(d.settlement_fias_id),
  }, coordinates(d.geo_lon, d.geo_lat, clean(d.house) && ['0',0].includes(d.qc_geo)));
}

// У Геосаджеста kind — список типов, у Геокодера — один тип.
// Используем структурированные части адреса. В title могут встретиться организации и метро.
function yandexAddress(parts, object) {
  if (!Array.isArray(parts)) return null;
  const names = kind => parts.filter(x => [x?.kind].flat().some(k => key(k) === kind))
    .map(x => clean(x.name)).filter(Boolean);
  if (names('country').some(v => !/^(Россия|Российская Федерация|РФ)$/i.test(v))) return null;
  const cities = names('locality'), streets = names('street'), houses = names('house');
  if (cities.length > 2 || streets.length > 1 || houses.length > 1) return null;
  const province = [...names('province'), ...names('region')].find(p => regionPattern.test(p) || federal.test(p));
  const region = regionName(province || (federal.test(cities[0]) ? cities[0] : ''));
  const area = [...names('area'), ...names('district')].find(p => districtPattern.test(p)) || '';
  let city = cities[0] || (federal.test(region) ? region : '');
  let settlement = cities[1] || names('district').find(p => localityPattern.test(p)) || '';
  if (!settlement && localityType(city) && localityType(city) !== 'г') {
    settlement = city;
    city = '';
  }
  const meta = object?.metaDataProperty?.GeocoderMetaData;
  const [lon,lat,extra] = clean(object?.Point?.pos).split(' ');
  return address('yandex', region, area, city, settlement, join(streets[0], houses[0]), object ? {} : { hasHouse: !!houses[0] },
    coordinates(lon, lat, !extra && houses[0] && meta?.kind === 'house' && meta.precision === 'exact'));
}

function fromYandex(member) {
  const obj = member?.GeoObject;
  const data = obj?.metaDataProperty?.GeocoderMetaData?.Address;
  if (data?.country_code && data.country_code !== 'RU') return null;
  return yandexAddress(data?.Components, obj);
}

function fromGeosuggest(item) {
  const parts = item?.address?.component;
  if (!Array.isArray(parts)) return null;
  const tags = Array.isArray(item.tags) ? item.tags.map(key) : [];
  // Станция метро или организация тоже содержит город. Не подменяем ими адрес.
  if (tags.length && !tags.some(t => ['house','street','locality','province'].includes(t))) return null;
  const kinds = parts.flatMap(part => part?.kind).map(key);
  if (kinds.some(k => ['station','metro_station','railway_station','airport','hydro','vegetation'].includes(k))) return null;
  if (['house','street'].some(t => tags.includes(t) && !kinds.includes(t))) return null;
  return yandexAddress(parts);
}

// На время отказа пропускаем запросы к этому API. У каждого API свой таймер,
// в памяти только имя сервиса и срок следующей попытки, без ключей и адресов.
const pauses = new WeakMap();
function originHeaders(site) {
  if (!site) return {};
  try {
    const url = new URL(site);
    if (url.protocol === 'https:' && !url.username && !url.password) return { Referer: url.origin + '/' };
  } catch { /* Нет корректного публичного домена. */ }
  return {};
}

async function call({ request = fetch, onStatus, env = process.env }, service, init, params) {
  if (!pauses.has(request)) pauses.set(request, new Map());
  const until = pauses.get(request);
  const previous = until.get(service);
  if (previous?.until > Date.now()) {
    onStatus?.(service, -1, previous.code);
    return null;
  }
  const endpoint = endpoints[service];
  let code = 0, body = null;
  try {
    const url = params ? endpoint + '?' + new URLSearchParams(params) : endpoint;
    // При привязке ключа к домену посылаем Яндексу только корневой адрес сайта.
    if (service !== 'dadata') init.headers = originHeaders(env.PUBLIC_URL);
    const r = await request(url, { ...init, signal: AbortSignal.timeout(2400), redirect: 'error' });
    if (r.ok && !r.redirected) body = await r.json();
    code = r.status;
  } catch { /* Не печатаем URL с ключом. */ }
  const pause = [401,402,403,429].includes(code) ? 60000 : code === 0 || code >= 500 ? 15000 : 0;
  if (pause) until.set(service, { until: Date.now() + pause, code });
  else until.delete(service);
  onStatus?.(service, code);
  return body;
}

async function fromDadataQuery(query, options) {
  const { env = process.env } = options;
  if (!status(env).dadata) return [];
  const body = await call(options, 'dadata', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Token ' + clean(env.DADATA_TOKEN) },
    body: JSON.stringify({ query, count: 5, locations: [{ country_iso_code: 'RU' }], to_bound: { value: 'house' } }),
  });
  const items = Array.isArray(body?.suggestions) ? body.suggestions.slice(0,5).map(fromDadata).filter(Boolean) : [];
  options.onSuggestions?.(items);
  return items;
}

async function suggest(query, options = {}) {
  const { env = process.env } = options;
  const q = toHouse(query);
  // Для подсказок вызываем только Геосаджест. DaData доступна
  // для проверки адреса в resolve и явного сравнения в админке.
  if (q.length < 3 || q.length > 300 || !status(env).suggestYandex) return [];
  const body = await call(options, 'suggestYandex', { method: 'GET' }, {
    apikey: clean(env.YANDEX_SUGGEST_KEY), text: q, lang: 'ru', countries: 'ru',
    types: 'geo', print_address: '1', results: '5',
  });
  return Array.isArray(body?.results) ? body.results.slice(0,5).map(fromGeosuggest).filter(Boolean) : [];
}

async function geocode(query, options) {
  const { env = process.env } = options;
  if (!status(env).yandex) return [];
  const body = await call(options, 'yandex', { method: 'GET' }, {
    apikey: clean(env.YANDEX_GEOCODER_KEY), geocode: query, format: 'json', lang: 'ru_RU', results: '5',
  });
  const items = body?.response?.GeoObjectCollection?.featureMember;
  return Array.isArray(items) ? items.slice(0,5).map(fromYandex).filter(Boolean) : [];
}

// Сравнение достаточно строгое, чтобы «дом 2» не стал «2 корпус 1»,
// а улица с тем же названием не превратилась в проспект.
function streetKey(value) {
  const types = { улица:'ул', переулок:'пер', проспект:'пр-кт', 'пр-т':'пр-кт', бульвар:'б-р', шоссе:'ш', площадь:'пл', набережная:'наб', микрорайон:'мкр', проезд:'пр-д' };
  const tokens = key(value).replace(/(\d)(к|стр)(?=\d)/g, '$1 $2').replace(/(^| )(д|к|стр)(?=\d)/g, '$1$2 ')
    .replace(/(^| )(?:д|дом|№) (?=\d)/g, '$1').replace(/(^| )(?:корпус|корп)(?= )/g, '$1к')
    .replace(/(^| )строение(?= )/g, '$1стр').split(' ');
  const kind = tokens.findIndex(x => Object.hasOwn(types, x) || Object.values(types).includes(x));
  const name = kind === -1 ? '' : tokens.splice(kind,1)[0];
  return { name: tokens.join(' '), type: types[name] || name };
}
function matches(input, result) {
  const wanted = split(input.city), actual = split(result.city);
  const leaf = localityKey(wanted.at(-1));
  if (!leaf || leaf !== localityKey(actual.at(-1))) return false;
  const from = localityType(wanted.at(-1)), to = localityType(actual.at(-1));
  if (from && to && from !== to) return false;
  if (!wanted.slice(0,-1).every(p => actual.some(q =>
    districtKey(regionName(p)) === districtKey(regionName(q))) || sameDistrict(p, result.area))) return false;
  if (!input.street || !result.street) return !input.street && !result.street;
  const a = streetKey(input.street), b = streetKey(result.street);
  return a.name === b.name && (!a.type || !b.type || a.type === b.type);
}

async function resolve(input, options = {}) {
  const fallback = manual(input);
  // В админке сравниваем ровно ту строку, которую набрали для подсказок.
  const query = input?.city ? fallback.label : toHouse(input?.street);
  if (query.length < 3 || query.length > 300) return fallback;
  if (!fallback.city || regionPattern.test(split(fallback.city).at(-1))) {
    if (options.onSuggestions) await fromDadataQuery(query, options);
    return fallback;
  }

  // Геосаджест отвечает только за выбор в форме. Дом независимо проверяем
  // Геокодером по введённым полям, не доверяя координатам из браузера.
  const hits = (await geocode(query, options)).filter(r => matches(fallback, r));
  if (hits.length > 1) return fallback;
  const primary = hits[0];
  const complete = primary?.region && (!primary.settlement || primary.area) && (!fallback.street || primary.exact);
  if (complete && !options.needFias) return primary;

  const found = (await fromDadataQuery(query, options)).filter(r => matches(fallback, r));
  if (found.length > 1) return fallback;
  const backup = found[0];
  if (!backup) return primary || fallback;
  if (!primary) return backup;

  // Не присоединяем ФИАС одноимённого дома в другом субъекте или районе.
  if (!matches(primary, backup) ||
      (primary.region && backup.region && key(primary.region) !== key(backup.region)) ||
      (primary.area && backup.area && !sameDistrict(primary.area, backup.area))) return fallback;
  if (!primary.exact) return backup;
  if (!primary.region) return backup.exact ? backup : primary;
  return { ...backup, source: 'yandex', area: primary.area || backup.area, lon: primary.lon, lat: primary.lat, exact: true };
}

module.exports = { status, suggest, resolve, toHouse };
