import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const cities: import('./applicationCities.cts').Module = require('./applicationCities.cts');
const breeds: import('./applicationBreeds.cts').Module = require('./applicationBreeds.cts');
import names from '../src/services/clientLabels.js';
import { labels, patterns } from '../src/onec/commentStats.js';
import { breeds as parseBreeds, key as breedKey, shortText, type KennelBreeds } from './applicationRules.mts';

// Staff and applications share the existing list format. Each form row
// holds one title (80), the complete list fits in the order's field (150).
const marker = /(?<![\p{L}\p{N}_@-])(?:питомник[ау]?|kennel|cattery)(?![\p{L}\p{N}_])\s*[:=–—-]?\s*/giu;
const quoted = /^([«"“„])([^«»"“”„\r\n]{2,80})([»"“”])(?![\p{L}\p{N}_])/u;
const pairs = new Set(['«»', '""', '“”', '„“', '„”']);
const missing = /^(?:нет|нету|не .+|без названия|неизвестно|отсутствует|none|null)$/iu;
const generic = /^(?:кошек|кошки|собаки?|щенков|котят|без|для|на|в|у|по|за|закрыт|открыт|закрылся|открылся|переехал)(?: |$)/iu;
const unrelated = /(?:^|[ .-])(?:адрес|склад|менеджер|водитель|курьер|получател[ья]|не себе|другому лицу)(?=[ .:-]|$)/iu;
const privateWords = /(?:^|[ .-])(?:город|дом|домофон|код|подъезд|этаж|тел(?:ефон)?|моб|почта|контакт\p{L}*|клиент\p{L}*|владел\p{L}*|заказ\p{L}*|покупатель|фио|фамилия|имя|пароль|родословная|оплат\p{L}*|предоплат\p{L}*|наличн\p{L}*|оставить|передать|(?:по)?звон\p{L}*|после|привезти|www|email|phone|contact|password)(?=[ .-]|$)/iu;
const excluded = [missing, generic, unrelated, privateWords, patterns.kennel, patterns.breeder,
  patterns.logistics, patterns.role, patterns.fioLabel, patterns.city, patterns.address, patterns.messenger];

function personal(value: string) {
  const title = value.toLowerCase().replace(/(?:^|[ -])\p{L}/gu, part => part.toUpperCase());
  return patterns.patronymic.test(title) || patterns.probableName.test(title) ||
    patterns.probableName.test(title.split(' ').reverse().join(' '));
}

function isField(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 150 && !/[\p{Cc}\p{Cf}]/u.test(value);
}

export function kennelName(value: unknown): string {
  if (!isField(value)) return '';
  let text = value.normalize('NFC').replace(/\s+/gu, ' ').trim();
  const first = text.matchAll(marker).next().value;
  if (first?.index === 0) text = text.slice(first[0].length);
  const match = quoted.exec(text);
  if (match && match[0] === text && pairs.has(match[1]! + match[3]!)) text = match[2]!;
  const title = shortText(text);
  if (!title || /[.,]/u.test(title) || excluded.some(p => p.test(title)) || personal(title)) return '';
  return title;
}

// Keep different names, including shared prefixes. Prefer the spaced
// spelling and ё for names which differ only in typography.
const nameKey = (value: string) => names.searchKey(value).replaceAll(' ', '');
function distinct(values: readonly string[]) {
  const found = new Map<string, string>();
  for (const value of values) {
    const key = nameKey(value);
    const prior = found.get(key);
    if (!prior || value.length > prior.length ||
        (value.length === prior.length && /ё/iu.test(value) && !/ё/iu.test(prior))) found.set(key, value);
  }
  return [...found.values()];
}

export function commentKennels(value: unknown): string[] {
  if (typeof value !== 'string' || value.length > 4096) return [];
  const found: string[] = [];
  for (const raw of value.split(/[\r\n]+/)) {
    const line = raw.trim();
    for (const tag of line.matchAll(marker)) {
      const prefix = line.slice(0, tag.index);
      if (labels.service.test(prefix) || labels.recipient.test(prefix) || unrelated.test(prefix)) continue;
      const rest = line.slice(tag.index + tag[0].length);
      const field = quoted.exec(rest);
      // Inline titles require paired quotes. Otherwise the full line must be
      // the labelled field, as in the original clientLabels migration.
      if (!field && (prefix || (!/[:=–—-]/u.test(tag[0]) && !/^\p{Lu}/u.test(rest)))) continue;
      const title = kennelName(field?.[0] ?? rest);
      if (title && title.length <= 70) found.push(title);
    }
  }
  return distinct(found);
}

export const extraTitle = /^kennelExtra(?:[1-9]|[12]\d|3[0-7])$/;
export const extraBreeds = /^kennelBreeds(?:[1-9]|[12]\d|3[0-7])$/;
export const limit = 150;

// Explicitly entered names do not go through the free-text order parser.
// Accept the original semicolon-separated API as well as the extra rows.
type Form = Record<string, unknown>;
type First = 'name' | 'kennel';

function inputRows(form: Form, first: First) {
  const extra = Object.keys(form).filter(k => k.startsWith('kennelExtra'));
  if (extra.some(k => !extraTitle.test(k))) return;
  const rows = [];
  for (const field of [first, ...extra.sort((a, b) => Number(a.slice(11)) - Number(b.slice(11)))]) {
    const value = form[field];
    if (typeof value !== 'string' || value.length > limit || /[<>\p{Cc}\p{Cf}]/u.test(value)) return;
    const titles: string[] = [];
    for (const part of value.split(';')) {
      const raw = part.trim().replace(/ +/g, ' ');
      if (!raw) continue;
      const title = first === 'kennel' ? shortText(raw) : raw;
      if (!title || title.length > 80) return;
      titles.push(title);
    }
    rows.push({ suffix: field.slice(11), titles: distinct(titles) });
  }
  const titles = distinct(rows.flatMap(row => row.titles));
  const name = titles.join('; ');
  if (name && name.length <= limit) return { name, titles, rows };
}

export function enteredNames(form: Form, first: First) {
  return inputRows(form, first)?.name ?? '';
}

function remainder(value: string, rows: KennelBreeds[]) {
  const used = new Set(rows.flatMap(row => row.breeds.split(', ').map(breedKey)));
  return value.split(', ').filter(breed => !used.has(breedKey(breed))).join(', ');
}

// The legacy list has no ownership information. It can only be inferred for
// one title. Once a mapping exists, never infer ownership from array position.
export function savedBreeds(name = '', value = '', saved?: KennelBreeds[] | null) {
  const titles = distinct(name.split(';').map(n => n.trim()).filter(Boolean));
  const all = parseBreeds(value);
  const byName = new Map((saved ?? []).map(row => [nameKey(row.name), row.breeds]));
  const kennelBreeds = titles.map(title => ({
    name: title, breeds: !saved && titles.length === 1 ? all : byName.get(nameKey(title)) ?? ''
  }));
  return { kennelBreeds, unassignedBreeds: all ? remainder(all, kennelBreeds) : value };
}

// Couple each field with its own title before merging duplicate names.
// A previously opened single-list form can still submit several titles.
export function enteredKennels(form: Form, first: First, unassigned = '') {
  const input = inputRows(form, first);
  if (!input) return;
  const extra = Object.keys(form).filter(k => k.startsWith('kennelBreeds'));
  if (extra.some(k => !extraBreeds.test(k) || !Object.hasOwn(form, 'kennelExtra' + k.slice(12)))) return;
  const main = first === 'name' ? 'breed' : 'breeds';
  const lists = new Map<string, string>();
  const pending: string[] = [];
  for (const { suffix, titles } of input.rows) {
    const raw = form[suffix ? 'kennelBreeds' + suffix : main] ?? '';
    if (typeof raw !== 'string') return;
    if (!raw.trim()) continue;
    const value = parseBreeds(raw);
    if (!value || !titles.length) return;
    if (titles.length > 1 || (!extra.length && input.titles.length > 1)) {
      pending.push(value);
      continue;
    }
    const key = nameKey(titles[0]!);
    const joined = parseBreeds([lists.get(key), value].filter(Boolean).join(', '));
    if (!joined) return;
    lists.set(key, joined);
  }
  const kennelBreeds = input.titles.map(name => ({ name, breeds: lists.get(nameKey(name)) ?? '' }));
  // Old free-text notes may contain punctuation unsupported by the picker.
  // Preserve them separately so they cannot block editing the whole profile.
  const remaining = remainder([parseBreeds(unassigned), ...pending].filter(Boolean).join(', '), kennelBreeds);
  const combined = [...lists.values(), remaining].filter(Boolean).join(', ');
  const breed = parseBreeds(combined);
  if (combined && !breed) return;
  return { name: input.name, breed, kennelBreeds, unassignedBreeds: remaining };
}

export function historicalNames(values: readonly string[]) {
  return distinct(values.filter(isField).flatMap(value => names.kennels(value)).map(kennelName).filter(Boolean));
}

// These candidates are for a one-time manual review. Never use this wider
// grammar for automatic order attribution or in place of commentKennels.
const reviewLabel = /(?<![\p{L}\p{N}_@-])(?:(?:название|наименование)\s+)?(?:питомник(?:а|у|и|ов)?|kennels?|cattery|catteries)(?![\p{L}\p{N}_])\s*[:=·–—-]?\s*/giu;
const animalPrefix = /^(?:кошек|собак|щенков|котят)(?:\s+и\s+(?:кошек|собак))?(?!\p{L})\s*[:=·–—-]?\s*/iu;
const edge = /^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu;

export function titleKey(value: string): string {
  let title: string = names.searchKey(value.normalize('NFC')).replace(edge, '');
  const tag = title.matchAll(reviewLabel).next().value;
  if (tag?.index === 0) title = title.slice(tag[0].length).replace(animalPrefix, '');
  // Early imports sometimes retained a species and the opening quote.
  else if (/^(?:кошек|собак|щенков|котят)\s+[«"“„]/iu.test(title)) title = title.replace(animalPrefix, '');
  // Decompose accents only on Latin letters. Russian й must stay distinct from и.
  return title.replace(/(?:^|[^\p{L}\p{N}])(?:kennels?|cattery|catteries|питомник)$/u, '')
    .replace(/\p{Script=Latin}/gu, ch => ch.normalize('NFD')).replace(/[^\p{L}\p{N}]/gu, '');
}

const breedOrCity = new Set([...breeds.cat.flat(), ...breeds.dog.flat(), ...cities].map(titleKey));
const staffOrAddress = /(?<!\p{L})(?:получател\p{L}*|водител\p{L}*|менеджер\p{L}*|экспедитор\p{L}*|курьер\p{L}*|адрес\p{L}*|склад\p{L}*|достав\p{L}*|привезти|отвезти|передать|для связи|не себе|другому лицу)(?!\p{L})/iu;
const operation = /(?<!\p{L})(?:оплач|плат|рубл|скидк|подар|забир|забр|товар|получ|отправ|привез|перевод|попрос|уточн|напомн|перезвон|звон|регистрац|зарегистрирован|закры|пород)/iu;
const genericWord = /(?<!\p{L})(?:сч[её]т|карта|пункт|позже|узнать|выше|ниже|см|пока|вчера|сегодня|завтра|магазин|офис|вход|ворота|нет|не|ркф|фци|fci|wcf|tica|собаки|щенки|котята|кошки)(?!\p{L})/iu;
const locationWord = /(?<!\p{L})(?:россия|пос[её]лок|деревня|область|район|город|ул|г|улица|переулок|проспект|шоссе|дер|проезд|квартира|кв|корпус)(?!\p{L})/iu;
const breedOnly = /^(?:(?:welsh )?corgi(?: pembroke| cardigan)?|(?:вельш[ -])?корги|шпиц(?:ы|ев)?|биглей|лабрадоров|(?:немецких )?овчарок|м[еэ]йн[ -]?кунов|терьеров|йорков|пуделей|британцев|шотландцев|бенгалов)$/iu;
const firstNames = new Set(`анна аня алина алла антон вера лариса валерия галина зоя яна ева любовь алёна алена
мария маша иван александра александр сергей алексей ольга елена юлия светлана наталия наталья татьяна дарья
марина ирина екатерина анастасия виктория валентина максим дмитрий оксана андрей михаил илья кристина
людмила ксения евгения пётр петр анатолий инна юрий вадим егор игорь денис надежда
anna marina olga peter olivia john michael ivan elena mary alex julia jane maria natasha`.split(/\s+/u));

// Compare against the original label before concealing contact details.
// This path can only recognise an existing value, never propose a new one.
export function mentionsTitle(note: string, key: string) {
  if (key.length < 3) return false;
  for (const tag of note.matchAll(reviewLabel)) {
    const text = note.slice(tag.index + tag[0].length, tag.index + tag[0].length + 150).replace(animalPrefix, '');
    const words = text.match(/[\p{L}\p{N}]+/gu) || [];
    let value = '';
    for (const word of words) {
      value += titleKey(word);
      if (value === key) return true;
      if (!key.startsWith(value)) break;
    }
  }
  return false;
}

// A separate given name and surname can trail an unquoted name. Strip
// them from the excerpt. Only a second clean order can confirm this split.
export function omitContact(text: string) {
  const suffix = /\s+(\p{Lu}\p{Ll}+)\s+\p{Lu}[\p{Ll}-]+\s*$/u.exec(text);
  return suffix && firstNames.has(suffix[1]!.toLowerCase()) ? text.slice(0, suffix.index) : text;
}

function reviewCandidate(raw: string) {
  const title = shortText(raw.normalize('NFC').replace(/\s+/gu, ' ').trim().replace(/[‐—−]/gu, '-'));
  if (!title || /[.,]/u.test(title) || [...excluded, operation, genericWord, locationWord, breedOnly].some(p => p.test(title)) ||
      breedOrCity.has(titleKey(title)) || title.toLowerCase().split(/[ -]/u).some(word =>
        firstNames.has(word) || /(?:ович|евич|овна|евна|ична)$/u.test(word))) return '';
  // The general name heuristic treats even "Невская Жемчужина" as a
  // surname and first name. Exempt adjectives only in this review path.
  if (!title.includes(' ') && /(?:ская|ский|цкий|цкая)$/iu.test(title)) return '';
  const checked = title.replace(/(?<!\p{L})\p{L}+(?:ский|ская|цкий|цкая)(?!\p{L})/giu, ' ');
  return personal(checked) ? '' : title;
}

function reviewQuote(rest: string) {
  const pair = quoted.exec(rest);
  if (pair && pairs.has(pair[1]! + pair[3]!)) return pair;
  return /^(?:'(.{2,80}?)'|‘(.{2,80}?)’)(?![\p{L}\p{N}_])/u.exec(rest);
}

// End an unquoted value only at a field boundary. A comma by itself
// is ambiguous (e.g. a person's name), so never use it to split a list.
const nextField = /(?:\s*[,|·;]\s*|\s+)(?=(?:(?:тел(?:ефон)?|моб|контакт|город|г|адрес|оплата|порода|клиент|заказчик|доставка|владелец|фио)(?!\p{L})|(?:\+?7|8)[ (.-]*9(?:[ ().-]*\d){9}(?!\d)))/iu;

export function reviewTitles(note: string): string[] {
  if (typeof note !== 'string' || note.length > 4096 || /не себе|другому лицу/iu.test(note)) return [];
  const found = new Map<string, string>();
  function add(raw: string) {
    const title = reviewCandidate(raw);
    const key = title && titleKey(title);
    if (key && !found.has(key)) found.set(key, title);
  }
  let previous = '';
  for (const raw of note.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const continuation = staffOrAddress.test(previous) && /[:=–—-]$/u.test(previous);
    previous = line;
    if (continuation) continue;
    for (const tag of line.matchAll(reviewLabel)) {
      const prefix = line.slice(0, tag.index);
      if (staffOrAddress.test(prefix) || labels.service.test(prefix) || labels.recipient.test(prefix)) continue;
      let rest = line.slice(tag.index + tag[0].length);
      const animals = animalPrefix.exec(rest);
      if (animals) {
        rest = rest.slice(animals[0].length);
        // The animal or breed by itself is not a title.
        const qualifier = rest.match(/^(?:породы\s+)?[\p{L} -]{2,50}\s+(?=[«"“„'‘])/iu);
        if (qualifier && breedOrCity.has(titleKey(qualifier[0].replace(/^породы\s+/iu, ''))))
          rest = rest.slice(qualifier[0].length);
        if (!reviewQuote(rest) && !/[:=·–—-]/u.test(animals[0])) continue;
      }
      let field = reviewQuote(rest);
      if (field) {
        while (field) {
          add(field[0].slice(1, -1));
          rest = rest.slice(field[0].length);
          const separator = /^\s*(?:[,;/&]|и(?!\p{L})|and(?!\p{L}))\s*/iu.exec(rest);
          field = separator ? reviewQuote(rest.slice(separator[0].length)) : null;
          if (separator) rest = rest.slice(separator[0].length);
        }
      } else if (!prefix || /[,;·|]\s*$/u.test(prefix) || /[:=·–—-]/u.test(tag[0])) {
        const text = rest.split(nextField, 1)[0]!.replace(/\s*\+\s*вн(?:\.\s*потреб)?\.?\s*$/iu, '').replace(/[.;,]+\s*$/u, '');
        const parts = text.split(';');
        if (parts.length > 1 && !parts.every(part => /^\s*\p{Lu}/u.test(part))) continue;
        for (const part of parts) add(part);
      }
    }
  }
  return [...found.values()];
}
