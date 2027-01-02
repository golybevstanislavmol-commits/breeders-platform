import { publicHost, production } from './publicHost.mts';
import { createRequire } from 'node:module';
import { regionalPlan } from '../src/delivery/config.js';
import { choices } from '../src/services/v2/shipHints.js';
import geo from '../src/delivery/geo.js';
import { building, foldAddress as fold, roadOnly, trimAddress as trim, type Suggestion } from './addressRules.mts';

const require = createRequire(import.meta.url);
const hintKey = (city: string, street: string) => fold(city + '|' + street).replace(/[, ]+/g, ' ');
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
  // A buyer can select a city outside the delivery zones at registration.
  // Recognise the same public labels here without changing the zone list.
  const registered: string[] = require('./applicationCities.cts');
  for (const city of registered) cities.set(fold(city), city);
  directory = { cities, areas };
  return directory;
}

// A raw one-line query can start with the region and/or locality. Only
// accept an exact directory entry or an isolated prefix while typing.
function matchPlace(raw: string, names: ReadonlyMap<string, string>) {
  // Homonyms in the registration directory include the region after a comma.
  let match: { name: string; rest: string } | undefined;
  for (const end of raw.matchAll(/[ ,]|$/g)) {
    const name = names.get(fold(raw.slice(0, end.index)));
    if (name) match = { name, rest: trim(raw.slice(end.index)) };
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
  // A federal city can also be the region for a different locality.
  if (area?.rest && cities.has(fold(area.name))) return { city: area.name, street: area.rest };
  return null;
}

function fields(body: Input) {
  const { city = '', street = '' } = body;
  if (typeof city !== 'string' || typeof street !== 'string' || city.length > 120 || street.length > 300 ||
    /[\x00-\x1f\x7f]/.test(city + street)) return null;
  return { city, street };
}

export function address(body: Input): SafeAddress | null {
  const input = fields(body);
  if (!input) return null;
  const { city, street } = input;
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

// A profile can contain a shorthand or an old locality label. Never send it
// or infer its city from the warehouse. Only search the separate street field,
// keeping unrecognised multi-word names and free-form text out of the lookup.
function streetOnly(body: Input) {
  const input = fields(body);
  if (!input || !input.street) return null;
  const city = input.city.trim();
  if (city && !/^[а-яё-]+$/iu.test(city)) {
    const { cities, areas } = places();
    if (!city.split(',').some(part => matchPlace(part.trim(), cities) || matchPlace(part.trim(), areas))) return null;
  }
  return roadOnly(geo.toHouse(input.street));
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
    const exact = fold(safe.city);
    const prefix = places().cities.has(exact) ? exact : fold(safe.city.split(', ').at(-1)!);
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
    // A recognised street is searchable before the house number is known.
    // Without a city only the provider can supply the missing locality.
    const road = !safe && streetOnly(body);
    const hint = safe || (road ? { city: '', ...road } : null);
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
        merged.set(hintKey(city, street), { city, street, source: 'Яндекс Геосаджест', hasHouse: row.hasHouse === true });
      }
      for (const item of result.choices) {
        const id = hintKey(item.city, item.street);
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
