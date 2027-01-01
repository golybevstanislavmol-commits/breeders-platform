import legacy from '../scripts/archive-addresses.js';
import { patterns } from '../src/onec/commentStats.js';
import type { BookAddress } from './addressMerge.mts';
import { read } from './shopAddresses.mts';

type ArchiveText = Partial<Record<'address' | 'note' | 'delivery' | 'extra', string | null>>;

// A free-form leading name must not become part of the city. Permit region
// and district prefixes, explicit settlements and common two-word town names.
const locality = /^(?:г(?:ород)?|дер(?:евня)?|д|с(?:ело)?|п(?:ос(?:[её]лок)?)?|пгт|снт|ст-ца|станица|х(?:утор)?)\.?(?:\s+|(?<=\.))(?=[а-яё])/iu;
const region = /(?:^| )(?:обл(?:асть)?|край|район|р-н|округ|г\.о|м\.о|мо|ло)\.?$|^республика [а-яё-]+$/iu;
const place = /^(?:(?:нижн|верхн|велик|нов|стар|больш|мал|красн|горяч|южн)[а-яё]+ )?[а-яё-]{2,}$/iu;
const unsafe = /(?:^|[ ,])(?:фио|имя|фамилия|водитель|пароль|пропуск|привезти|отдать|доступ|логин|вахта|оператор|забрать|заезд|деньги|наличные|время|сумма|срочно|завтра|сегодня)(?:[ .,]|$)/iu;
function safeLocation({ city, street }: BookAddress) {
  const parts = city.split(', ');
  const town = parts.pop()!.replace(locality, '');
  if (!place.test(town) || parts.some(p => !region.test(p) && !locality.test(p))) return false;
  const text = city + ', ' + street;
  const road = street.split(',')[0]!.replace(/(?:^| )(?:ул(?:ица)?|проспект|переулок|бульвар|проезд|шоссе)\.?(?= |$)/giu, '').trim();
  return !unsafe.test(text) && !patterns.patronymic.test(text) &&
    !patterns.probableName.test(city + ', ' + road) && !patterns.probableName.test(road.split(' ').reverse().join(' '));
}

// Never infer a door code from a bare «код», phone, password or instructions.
// Accept only a complete, explicitly labelled field, including a separate line.
const code = /(?:^|[,;]\s*|(?<=\d)\s+)(?:код\s+)?домофон(?:а)?[.:№= -]+([#*кв]?\d{1,6}[#*кв]?)(?=\s*(?:[,;]|\.?$))/giu;
const marked = /^адрес(?: доставки)?\s*[:=-]/iu;
const streetAndHouse = /(?:^|[ ,])(?:ул(?:ица)?|проспект|пр-т|пер(?:еулок)?|шоссе|проезд)(?:[. ,]|$).*\d/iu;

// The caller verifies buyer, order status and ownership. Only extracted fields
// leave this function. Do not copy the original comment into the address book.
export function archiveAddress({ address, note, delivery, extra }: ArchiveText): BookAddress | null {
  const fields = [address, note, delivery, extra];
  if (fields.some(s => s != null && (typeof s !== 'string' || s.length > 4096))) return null;
  const codes = new Set<string>();
  let uncertain = false;
  function line(raw: string, comment = false): string {
    let extracted = false;
    const clean = raw.trim().replace(code, (_match, value: string) => {
      extracted = true;
      codes.add(value);
      return '';
    }).trim();
    if (/домофон/iu.test(clean)) uncertain = true;
    if (comment && clean && !marked.test(clean)) {
      // Explicitly mark streets with a bare house number. A code alongside
      // another address must also take part in the conflict check.
      if (streetAndHouse.test(clean) || (extracted && legacy.orderAddress({ address: clean }))) return 'Адрес: ' + clean;
      if (extracted) uncertain = true;
    }
    return clean;
  }
  const direct = line(address ?? '');
  const notes = [note, delivery, extra].join('\n').split(/[\r\n]+/).map(raw => line(raw, true));
  // Reuse the one-off import's checks for pickup, third-party delivery,
  // contradictory address lines, missing house and malformed apartment data.
  const found = legacy.orderAddress({ address: direct, note: notes.join('\n') });
  if (!found) return null;
  const intercom = !uncertain && codes.size === 1 ? [...codes][0]! : '';
  const result = read({ ...found, intercom });
  if (!result || !safeLocation(result)) return null;
  // Legacy deduplication compares city, street and flat. Reject conflicts
  // in the remaining fields before carrying a door code into the book.
  const candidates = new Set(notes.filter(s => marked.test(s)));
  if (direct || candidates.size > 1) {
    for (const s of candidates) {
      const candidate = legacy.orderAddress({ note: s });
      if (!candidate) return null;
      for (const k of ['entrance', 'floor'] as const) {
        if (result[k] && candidate[k] && result[k] !== candidate[k]) return null;
        result[k] ||= candidate[k];
      }
    }
  }
  return result;
}
