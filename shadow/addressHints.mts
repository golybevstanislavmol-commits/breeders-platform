import { publicHost, production } from './publicHost.mts';
import { createRequire } from 'node:module';
import { regionalPlan } from '../src/delivery/config.js';
import { choices } from '../src/services/v2/shipHints.js';
import geo from '../src/delivery/geo.js';
import type { Suggestion } from './addressRules.mts';

const require = createRequire(import.meta.url);
type Directory = { cities: Map<string, string>; areas: Map<string, string> };
type Input = Record<string, unknown>;
type Place = { city: string; street: string; partial?: boolean; village?: boolean };
type SafeAddress = Suggestion & { street: string; localOnly: boolean };
type Hint = Required<Suggestion> & { source: string };
type Denial = 'referer' | 'ip' | 'quota' | 'key' | 'denied' | 'unknown';
type Result = {
  choices: Hint[]; matched: boolean; complete: boolean; message: string;
  offline?: boolean; providerStatus?: number | null; providerReason?: Denial;
};
type Options = { env?: NodeJS.ProcessEnv; request?: typeof fetch; clock?: () => number };
type Context = { interactive?: boolean; session?: object; diagnostics?: boolean };

// These are public place names, not locations collected from customer orders.
const include = ['Москва', 'Санкт-Петербург', 'Краснодар',
  ...regionalPlan().flatMap(r => r.cities.map(c => c.rule))];
const config = { enabled: false, zones: [{ active: true, include }] };
const fold = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
const trim = (s: string) => s.replace(/^[ ,]+|[ ,]+$/g, '');
let directory: Directory | undefined;
function places() {
  if (directory) return directory;
  const { regions }: { regions: Record<string, string> } = require('../public/districts/index.json');
  const cities = new Map<string, string>(), areas = new Map<string, string>();
  for (const [code, region] of Object.entries(regions)) {
    if (!include.includes(region)) areas.set(fold(region), region);
    const rows: { places?: string[] }[] = require('../public/districts/' + code + '.json');
    for (const row of rows) {
      for (const name of row.places || []) cities.set(fold(name), name);
    }
  }
  for (const rule of include) {
    const city = rule.split(' / ').at(-1)!;
    cities.set(fold(city), city);
  }
  // The route polygons cover only some regions. A city can still be
  // recognised outside those regions without promising delivery there.
  for (const city of ['Новосибирск', 'Екатеринбург', 'Казань', 'Красноярск', 'Челябинск', 'Уфа',
    'Самара', 'Омск', 'Пермь', 'Волгоград', 'Воронеж', 'Ростов-на-Дону', 'Севастополь']) {
    cities.set(fold(city), city);
  }
  directory = { cities, areas };
  return directory;
}

// A raw one-line query can start with the region and/or locality. Only
// accept an exact directory entry or an isolated prefix while typing.
function matchPlace(raw: string, names: ReadonlyMap<string, string>) {
  let match: { name: string; rest: string } | undefined;
  for (const end of raw.matchAll(/[ ,]|$/g)) {
    const name = names.get(fold(raw.slice(0, end.index)));
    if (name) match = { name, rest: trim(raw.slice(end.index)) };
    if (raw[end.index] === ',') break;
  }
  return match;
}
// The list of delivery zones is not an address directory. A village can
// have numbered houses without streets. Recognise a single toponym, never
// passing a free-form locality, district or customer note to the provider.
const settlement = /^(?:пос[её]лок|пос|пгт|деревня|дер|село|станица|ст-ца|хутор|п|д|с|х)(?:\.\s*|\s+)(?=[а-яё])/iu;
const village = /^[а-яё]{2,32}(?:[оеё]во|ино|ыно|ское|цкое|овка|евка|ёвка)(?=[ ,]|$)/iu;
const district = /^(?:городской округ|муниципальный округ|г\.?\s?о\.?|м\.?\s?о\.?)\s+/iu;
function settlementPart(text: string, names: ReadonlyMap<string,string>) {
  const type = settlement.exec(text)?.[0] || '';
  const rest = text.slice(type.length);
  const known = matchPlace(rest, names);
  if (known) return { name: type + known.name, rest: known.rest };
  const name = village.exec(rest)?.[0];
  if (!name) return;
  return { name: type + name[0]!.toUpperCase() + name.slice(1), rest: trim(rest.slice(name.length)) };
}
function locality(raw: string): Place | null {
  const { cities, areas } = places();
  const area = matchPlace(raw, areas);
  const region = area?.rest ? area.name + ', ' : '';
  const value = area?.rest || raw;
  const prefix = district.exec(value)?.[0] || '';
  const place = value.slice(prefix.length).replace(/^(?:город|г)(?:\.\s*|\s+)/iu, '');
  const city = settlementPart(place, cities);
  if (city) {
    const nested = settlement.test(city.rest) && settlementPart(city.rest, cities);
    if (nested) return { city: region + prefix + city.name + ', ' + nested.name, street: nested.rest, village: true };
    if (!prefix) return { city: region + city.name, street: city.rest, village: settlement.test(place) || village.test(place) };
  }
  if (/^[а-яё-]{2,36}(?: [а-яё-]{1,30})?$/iu.test(place)) {
    const prefix = fold(place);
    for (const name of cities.keys()) if (name.startsWith(prefix)) return { city: region + place, street: '', partial: true };
  }
  return null;
}

// Reconstruct a street and optional building. Never forward the unmatched
// tail, even if it has no apartment/phone marker. Unknown prose, initials,
// a recipient's name before the address and ambiguous numbers stay local.
const kind = '(?:ул(?:ица)?|пр-кт|просп(?:ект)?|пр-т|пер(?:еулок)?|пр-д|проезд|бульвар|б-р|набережная|наб|шоссе|ш|линия|площадь|пл|аллея|тупик|мкр|микрорайон)';
const before = new RegExp('^' + kind + '(?:\\.\\s*|\\s+)', 'iu');
const after = new RegExp('^' + kind + '\\.?(?=[ ,]|$)', 'iu');
const road = /^(?:(?:большая|большой|малый|малая|верхняя|нижняя|старый|новый|красная|красный|академика|маршала|генерала|имени|\d{1,3}-(?:й|я|е)|\d{1,3} лет) )?[а-яё]{2,36}(?:-[а-яё]{2,30})?(?=[ ,]|$)|^(?:8 марта|9 мая|1905 года)(?=[ ,]|$)/iu;
const building = /^(?:(?:дом|д|вл)\.?\s*|№\s*)?\d{1,4}(?!\d)(?:[а-яёa-z](?=$|[ ,./]|(?:к|стр)\d))?(?:\/\d{1,3}(?!\d))?(?:[, ]*(?:корпус|корп|к|строение|стр|литера|лит)\.?\s*\d{1,3}(?!\d)[а-яё]?(?=$|[ ,.]|(?:к|стр)\d)){0,2}/iu;
const common = ['Тверская', 'Пушкина', 'Мира', 'Ленина', 'Ленинградское', 'Ленинский', 'Гагарина',
  'Герцена', 'Советская', 'Московская', 'Невский', 'Победы', 'Садовая', 'Новослободская', 'Арбат',
  'Кутузовский', 'Красная', 'Новая', 'Лесная', 'Свободы', 'Строителей', 'Садовническая', 'Молодёжная',
  'Кирова', 'Жукова', 'Лермонтова', 'Гоголя', 'Маяковского', 'Чехова', 'Толстого', 'Чайковского',
  'Дыбенко', 'Чапаева', 'Есенина', 'Горького', 'Космонавтов', 'Энгельса', 'Калинина', 'Октября',
  '8 Марта', '9 Мая', '1905 года'].map(fold);
function roadOnly(value: string) {
  const type = before.exec(value)?.[0] || '';
  const name = road.exec(value.slice(type.length))?.[0];
  if (!name) return null;
  let rest = trim(value.slice(type.length + name.length));
  const suffix = after.exec(rest)?.[0] || '';
  rest = trim(rest.slice(suffix.length));
  if (type && suffix) return null;
  const house = building.exec(rest)?.[0] || '';
  if (rest && !house) return null;
  // Require street-like wording for unlabelled input. In particular, an
  // arbitrary single name in the street field is not a search query.
  const stem = fold(name);
  const recognizable = /(?:ая|яя|ый|ный|ский|ской|цкий|ное|кое|вое|овка|инка)$/iu.test(name) ||
    /^(?:\d{1,3} лет |академика |маршала |генерала |имени )/iu.test(name) ||
    common.some(word => word === stem || !house && word.startsWith(stem));
  if (/^(?:тел|имя|контакт|клиент|получател|коммент|позвон|достав|заказ|курьер|код|домофон|подъезд|квартир|офис|этаж|остав|встреч|вход|пароль|секрет)/iu.test(name)) return null;
  // Other syntactically valid roads can still be completed on this device.
  // Do not relax the external filter for a surname or an unfamiliar word.
  if (!recognizable && !type && !suffix && !house) return null;
  const street = type + name + (suffix ? ' ' + suffix : '') + (house ? (value.includes(',') ? ', ' : ' ') + house : '');
  return { street, hasHouse: !!house, localOnly: !recognizable };
}
export function address(body: Input): SafeAddress | null {
  const { city = '', street = '' } = body;
  if (typeof city !== 'string' || typeof street !== 'string' || city.length > 120 || street.length > 300 ||
    /[\x00-\x1f\x7f]/.test(city + street)) return null;
  const place = locality(geo.toHouse(city || street));
  if (!place || city && place.street) return null;
  const line = city ? geo.toHouse(street) : place.street;
  if (!line) return { city: place.city, street: '',
    localOnly: place.partial || (city ? !!street.trim() : !place.village) };
  const number = building.exec(line)?.[0];
  if (!place.partial && number && number.length === line.length) {
    // An unqualified place name can also be a first name (e.g. Анна).
    const localOnly = !city && !place.village && /^\d/u.test(number);
    return { city: place.city, street: number, localOnly, hasHouse: true };
  }
  const safe = !place.partial && roadOnly(line);
  return safe ? { city: place.city, ...safe } : null;
}

// Errors can contain an echoed request URL or credentials. Keep only one
// of these fixed categories. Avoid consuming an unbounded error document.
async function deniedReason(response: Response): Promise<Denial> {
  try {
    let text: string;
    if (response.body?.getReader) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      text = '';
      try {
        while (text.length < 4096) {
          const { done, value } = await reader.read();
          if (done) break;
          text += decoder.decode(value.subarray(0, 4096), { stream: true });
        }
      } finally { await reader.cancel() }
    } else if (response.text) text = await response.text();
    else text = JSON.stringify(await response.json());
    text = text.slice(0, 4096).toLowerCase();
    if (/referr?er|реферер|домен|domain (?:not|denied)/.test(text)) return 'referer';
    if (/\bip(?:v[46])?(?:\b|_)|ip[-_ ]?address|айпи/.test(text)) return 'ip';
    if (/quota|limit exceeded|too many requests|квот|лимит/.test(text)) return 'quota';
    if (/(?:invalid|bad|missing|unknown|expired)[_ -]*(?:api[_ -]*)?key|key (?:is )?(?:invalid|expired|not found|disabled|not valid)|неверн[а-яё]* ключ|недействител/.test(text)) return 'key';
    if (/denied|forbidden|not allowed|unauthorized|доступ|запрещ/.test(text)) return 'denied';
  } catch {/* A non-readable error has no diagnostic detail. */ }
  return 'unknown';
}

async function localHints(safe: SafeAddress | null): Promise<Result> {
  if (safe?.street) {
    // Do not parse an already split street again. For example, splitting
    // "Невский проспект 13" in isolation would treat Невский as a city.
    const { city, street, hasHouse = false } = safe;
    return {
      choices: [{ city, street, hasHouse, source: 'Введённый адрес' }], matched: false, complete: hasHouse,
      message: hasHouse ? 'Адрес и условия доставки согласует менеджер.' : 'Уточните улицу и номер дома.'
    };
  }
  const result: Result = await choices(safe || { city: '', street: '' }, [], config);
  for (const item of result.choices) {
    if (item.source === 'Зона доставки') item.source = 'Справочник городов';
    item.hasHouse = false;
  }
  if (safe) {
    const prefix = fold(safe.city.split(', ').at(-1)!);
    for (const [name, city] of places().cities) {
      if (result.choices.length >= 8) break;
      if (name.startsWith(prefix) && !result.choices.some(c => c.city === city)) {
        result.choices.push({ city, street: '', hasHouse: false, source: 'Справочник городов' });
      }
    }
  }
  return result;
}

export function createHints({ env = process.env, request = globalThis.fetch, clock = Date.now }: Options = {}) {
  const sessions = new WeakMap<object, number[]>();
  let recent: number[] = [], active = 0, denied: Denial = 'unknown';
  // geo.suggest keys its provider cooldown by the request function. Reuse
  // one function across both interactive and private diagnostic requests.
  const transport: typeof fetch = async (url, init) => {
    const response = await request(url, init);
    if (response.status === 403) denied = await deniedReason(response);
    return response;
  };
  function allow(session: object | undefined) {
    if (!session || typeof session !== 'object' || active >= 4) return false;
    const now = clock();
    recent = recent.filter(at => now - at < 60000);
    const times = (sessions.get(session) || []).filter(at => now - at < 60000);
    if (recent.length >= 120 || times.length >= 48 || times.filter(at => now - at < 1000).length >= 5) return false;
    recent.push(now);
    times.push(now);
    sessions.set(session, times);
    return true;
  }
  return async function suggest(body: Input, { interactive = false, session, diagnostics = false }: Context = {}) {
    const safe = address(body);
    const result = await localHints(safe);
    if (diagnostics) result.providerStatus = null;
    if (interactive !== true || env.SHADOW_MODE === 'training') return result;
    // A street and house typed without a city can be searched, but cannot
    // become a local delivery address until a locality has been selected.
    const raw = body.street;
    const road = !safe && (body.city === undefined || body.city === '') && typeof raw === 'string' &&
      raw.length <= 300 && !/[\x00-\x1f\x7f]/.test(raw) && roadOnly(geo.toHouse(raw));
    const hint = safe || (road && road.hasHouse ? { city: '', ...road } : null);
    if (!hint || hint.localOnly) return result;
    const key = env.SHADOW_YANDEX_SUGGEST_KEY?.trim(), domain = publicHost(env);
    const query = [hint.city, hint.street].filter(Boolean).join(', ');
    if (query.length < 3 || Object.keys(body).some(k => !['city', 'street', 'token'].includes(k))) return result;
    result.offline = true;
    if (!key || !domain || (!production(env) && !/^ll-shadow[-a-z0-9]*\.up\.railway\.app$/.test(domain)) || !allow(session)) return result;
    active++;
    try {
      // No customer data, session, browser headers or other API credentials
      // are passed to geo.suggest. It pins the endpoint and refuses redirects.
      const rows: Suggestion[] = await geo.suggest(query, {
        request: transport, env: { YANDEX_SUGGEST_KEY: key, PUBLIC_URL: 'https://' + domain },
        onStatus(_service: string, code: number, previous?: number) {
          result.offline = !(code >= 200 && code < 300);
          if (diagnostics && Number.isInteger(code)) {
            result.providerStatus = code;
            if (code === 403 || previous === 403) result.providerReason = denied;
          }
        }
      });
      const merged = new Map<string, Hint>();
      for (const row of rows) {
        const city = geo.toHouse(row.city), street = geo.toHouse(row.street);
        if (!city || (city + street).includes(key)) continue;
        merged.set(fold(city + '|' + street), { city, street, source: 'Яндекс Геосаджест', hasHouse: row.hasHouse === true });
      }
      for (const item of result.choices) {
        const id = fold(item.city + '|' + item.street);
        if (!merged.has(id)) merged.set(id, item);
      }
      result.choices = [...merged.values()].slice(0, 8);
    } catch {
      // A timeout, unavailable provider or malformed reply only removes hints.
      result.offline = true;
    } finally { active-- }
    return result;
  };
}
export const suggest = createHints();
