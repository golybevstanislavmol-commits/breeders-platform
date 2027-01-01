import names from '../src/services/clientLabels.js';
import { labels, patterns } from '../src/onec/commentStats.js';
import { shortText } from './applicationRules.mts';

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
function distinct(values: readonly string[]) {
  const found = new Map<string, string>();
  for (const value of values) {
    const key = names.searchKey(value).replaceAll(' ', '');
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
export const limit = 150;

// Explicitly entered names do not go through the free-text order parser.
// Accept the original semicolon-separated API as well as the extra rows.
export function enteredNames(form: Record<string, unknown>, first: 'name' | 'kennel') {
  const extra = Object.keys(form).filter(k => k.startsWith('kennelExtra'));
  if (extra.some(k => !extraTitle.test(k))) return '';
  const rows = [first, ...extra.sort((a, b) => Number(a.slice(11)) - Number(b.slice(11)))];
  const titles: string[] = [];
  for (const field of rows) {
    const value = form[field];
    if (typeof value !== 'string' || value.length > limit || /[<>\p{Cc}\p{Cf}]/u.test(value)) return '';
    for (const part of value.split(';')) {
      const raw = part.trim().replace(/ +/g, ' ');
      if (!raw) continue;
      const title = first === 'kennel' ? shortText(raw) : raw;
      if (!title || title.length > 80) return '';
      titles.push(title);
    }
  }
  const result = distinct(titles).join('; ');
  return result.length <= limit ? result : '';
}

export function historicalNames(values: readonly string[]) {
  return distinct(values.filter(isField).flatMap(value => names.kennels(value)).map(kennelName).filter(Boolean));
}
