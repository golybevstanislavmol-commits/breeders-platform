// Сетевые запросы только к двум фиксированным адресам, без логирования ключей и адресов.
const DADATA = 'https://suggestions.dadata.ru/suggestions/api/4_1/rs/suggest/address';
const YANDEX = 'https://geocode-maps.yandex.ru/1.x/';
const clean = v => typeof v === 'string' ? v.replace(/[\s\x00-\x1f]+/g, ' ').trim() : '';
const join = (...parts) => parts.filter(Boolean).join(', ');
const words = (...parts) => parts.filter(Boolean).join(' ');
const key = s => clean(s).toLowerCase().replaceAll('ё', 'е').replace(/[.,\s]+/g, ' ').trim();
const fields = { region: '', area: '', settlement: '', regionId: '', areaId: '', cityId: '', settlementId: '' };
const unknown = { lon: null, lat: null, exact: false };

function status(env = process.env) {
  return {
    dadata: !!clean(env.DADATA_TOKEN),
    yandex: env.YANDEX_GEOCODER_ENABLED === '1' && !!clean(env.YANDEX_GEOCODER_KEY),
  };
}

// Только город и улица с домом. Отдельные поля квартиры и контактов не читаем.
// В свободной строке отсекаем распространённые обозначения квартиры и подъезда.
const privateSuffix = /(?:^|[\s,;]|(?<=\d))(?:кв(?:артира)?|оф(?:ис)?|подъезд|под-д|этаж|эт|домофон|код|помещение|тел(?:ефон)?|комната)(?=[.\s:№\d]|$)|[;#]|\+?[78](?:[ ()-]*\d){10}|[\w.+-]+@/iu;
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
    let at = parts.findIndex(p => streetPattern.test(p));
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
  const city = typed('city') || (/^(Москва|Санкт-Петербург|Севастополь)$/i.test(region) ? region : '');
  const street = join(typed('street'), part('house'), part('block'), part('building'));
  return address('dadata', region, area, city, typed('settlement'), street, {
    regionId: clean(d.region_fias_id), areaId: clean(d.area_fias_id) || (!typed('area') ? clean(municipality?.fias_id) : ''),
    cityId: clean(d.city_fias_id), settlementId: clean(d.settlement_fias_id),
  }, coordinates(d.geo_lon, d.geo_lat, clean(d.house) && ['0',0].includes(d.qc_geo)));
}

function fromYandex(member) {
  const obj = member?.GeoObject;
  const meta = obj?.metaDataProperty?.GeocoderMetaData;
  const parts = meta?.Address?.Components;
  if (!Array.isArray(parts) || (meta.Address.country_code && meta.Address.country_code !== 'RU')) return null;
  const names = kind => parts.filter(x => x?.kind === kind).map(x => clean(x.name)).filter(Boolean);
  const region = regionName(names('province').find(p => regionPattern.test(p) || /^(Москва|Санкт-Петербург|Севастополь)$/i.test(p)) || '');
  const area = names('area').find(p => districtPattern.test(p)) || '';
  const cities = names('locality'), house = names('house')[0];
  const [lon,lat,extra] = clean(obj.Point?.pos).split(' ');
  return address('yandex', region, area, cities[0], cities[1] || '', join(names('street')[0], house), {},
    coordinates(lon, lat, !extra && house && meta.kind === 'house' && meta.precision === 'exact'));
}

async function call(request, url, init) {
  const r = await request(url, { ...init, signal: AbortSignal.timeout(2400), redirect: 'error' });
  if (!r.ok || r.redirected) return null;
  return r.json();
}

async function suggest(query, options = {}) {
  const { env = process.env, request = fetch } = options;
  const q = toHouse(query);
  if (q.length < 3 || q.length > 300 || !status(env).dadata) return [];
  try {
    const body = await call(request, DADATA, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: 'Token ' + clean(env.DADATA_TOKEN) },
      body: JSON.stringify({ query: q, count: 5, locations: [{ country_iso_code: 'RU' }], to_bound: { value: 'house' } }),
    });
    return Array.isArray(body?.suggestions) ? body.suggestions.slice(0,5).map(fromDadata).filter(Boolean) : [];
  } catch { return []; }
}

async function geocode(query, { env = process.env, request = fetch }) {
  if (!status(env).yandex) return [];
  try {
    const params = new URLSearchParams({ apikey: clean(env.YANDEX_GEOCODER_KEY), geocode: query, format: 'json', lang: 'ru_RU', results: '5' });
    const body = await call(request, YANDEX + '?' + params, { method: 'GET' });
    const items = body?.response?.GeoObjectCollection?.featureMember;
    return Array.isArray(items) ? items.slice(0,5).map(fromYandex).filter(Boolean) : [];
  } catch { return []; }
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
  if (!wanted.slice(0,-1).every(p => [...actual, result.area].some(q =>
    districtKey(regionName(p)) === districtKey(regionName(q))))) return false;
  if (!input.street || !result.street) return !input.street && !result.street;
  const a = streetKey(input.street), b = streetKey(result.street);
  return a.name === b.name && (!a.type || !b.type || a.type === b.type);
}

async function resolve(input, options = {}) {
  const fallback = manual(input);
  if (!fallback.city || regionPattern.test(split(fallback.city).at(-1))) return fallback;
  const found = (await suggest(fallback.label, options)).filter(r => matches(fallback, r));
  if (found.length > 1) return fallback;
  const candidate = found[0];
  if (!fallback.street) return candidate ? { ...candidate, ...unknown } : fallback;
  if (candidate?.exact) return candidate;
  const hits = (await geocode(candidate?.label || fallback.label, options))
    .filter(r => matches(candidate || fallback, r));
  if (hits.length !== 1 || !hits[0].exact) return candidate || fallback;
  const result = hits[0];
  if (!candidate) return result;
  if (candidate.area && result.area && districtKey(candidate.area) !== districtKey(result.area)) return candidate;
  return { ...candidate, source: 'yandex', lon: result.lon, lat: result.lat, exact: true };
}

module.exports = { status, suggest, resolve, toHouse };
