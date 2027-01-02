import { validDay } from '../src/delivery/runs.js';
import { numbers, phoneMatches } from '../src/onec/retail.js';
import { onecForms, validOnecForm } from '../src/paymentMethods.js';
import { parse } from './addressRules.mts';
import { archiveAddress } from './archiveAddress.mts';

type Document = Record<string, unknown>;
type Details = { paymentLabel?: string; method?: 'courier' | 'pickup'; date?: string };
type Facts = { city: string; street: string; details: Details; shipDate?: string };

export function cleanArchiveText(s: string | undefined) {
  if (!s || s.length > 200 || /[\p{Cc}<>@=:]|(?:\d[ ().-]*){9}|телефон|курьер|получатель|домофон|парол|доступ|код(?:\s|$)|подъезд|token|secret|password|www\./iu.test(s) ||
    !phoneMatches(s).next().done) return '';
  return s.trim().replace(/\s+/g, ' ');
}

// For a structured address followed by instructions, keep only the prefix
// through a complete house number. Validate that prefix again as an address.
function prefix(address: string) {
  const parsed = parse(address);
  if (!parsed) return '';
  const parts = parsed.street.split(/\s*,\s*/);
  const house = parts.findIndex(p => /^(?:д(?:ом)?\.?\s*|№\s*)?\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?)\.?\s*\d+[а-яёa-z]?)*$/iu.test(p));
  if (house <= 0 || house === parts.length - 1) return '';
  const tail = parts.slice(house + 1).join(', ');
  if (/адрес|улиц|(?:^|[ ,])(?:ул|д(?:ом)?|корп|стр|пер|шоссе|проспект)(?:\.|\s)|(?:^|, )\d/iu.test(tail)) return '';
  return [parsed.city, ...parts.slice(0, house + 1)].join(', ');
}

const recipient = /получател|получит(?:\s|:)|для связи|контакт(?:ное лицо)? (?:при доставке|для доставки|доставки)|другому лицу|не себе|забер[еёу]|само[\s-]*вывоз|пункт выдачи|пвз|сд[эе]к/iu;
const addressLabel = /^адрес(?: доставки)?\s*[:=-]/iu;
// A parenthesised landmark is not part of the destination. Only discard
// a short place name, never numbers, address labels or a second street.
function withoutLandmark(value: string) {
  return value.replace(/[ \t]*\((?:рядом(?: с)?|около|возле) [а-яё-]{2,40}(?: [а-яё-]{2,40}){0,2}\)(?=\s*,)/giu, '');
}

// The address book limits the city field to 80 characters. Abbreviate only
// explicit administrative terms in a structured address. For compound town
// names, let its single-token validation inspect the two parts together.
function compact(address: string) {
  return address.replace(/^Московская область,\s*/iu, 'МО, ')
    .replace(/^(МО|ЛО|[а-яё-]+ (?:обл\.?|область|край|район)) (?=(?:г\.|город |пос\.|д\.|деревня |ст-ца |с\.)|[а-яё-]+,)/iu, '$1, ')
    .replace(/ городской округ,/giu, ' г.о.,')
    .replace(/(^|, )(?:городской округ|г\.о\.?) ([а-яё-]+),/giu, '$1$2 г.о.,')
    .replace(/(^|, )(?:муниципальный округ|м\.о\.?) ([а-яё-]+),/giu, '$1$2 м.о.,')
    .replace(/(^|, )тер(?:ритория)?\.? (снт )/giu, '$1$2')
    .replace(/(^|, )((?:(?:город|г)\.?\s+)?[а-яё-]+) (посад|слобода|бор|поляна|городок)(?=,)/giu, '$1$2-$3');
}

function destination(address: string, notes: string[], lines: string[]) {
  if (!address && !lines.some(s => addressLabel.test(s))) return;
  const fields = [address, ...notes];
  if (address.length > 500 || /[\r\n]/u.test(address) ||
    fields.some(s => recipient.test(s)) || new Set(fields.flatMap(s => [...numbers(s)])).size > 1) return;
  address = withoutLandmark(address).replace(/^\d{6},\s*Россия,\s*/iu, '');
  const [note = '', delivery = '', extra = ''] = notes.map(withoutLandmark);
  let found = archiveAddress({ address, note, delivery, extra });
  // Never turn disagreement between the direct and commented addresses into
  // a match by dropping the apartment or the second address.
  if (!found && address && !archiveAddress({ address })) {
    const short = compact(address);
    // A repeated destination in a dispatch field has to be normalised
    // identically. Unrelated instructions and other addresses still veto it.
    const repeated = (text: string) => text.replaceAll(address, () => short);
    if (short !== address) found = archiveAddress({ address: short,
      note: repeated(note), delivery: repeated(delivery), extra: repeated(extra) });
    if (!found && (short === address || !archiveAddress({ address: short }))) {
      const trimmed = prefix(short);
      if (trimmed) found = archiveAddress({ address: trimmed, note, delivery, extra });
    }
  }
  if (!found) return;
  const original = address && parse(address)?.city;
  const city = cleanArchiveText(original && compact(original + ',') === found.city + ',' ? original : found.city);
  const street = cleanArchiveText(found.street);
  if (city && street) return { city, street };
}

function day(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)?$/u.test(raw)) return;
  const value = raw.slice(0, 10);
  if (value > '0001-01-01' && validDay(value)) return value;
}

function payment(value: string) {
  const normalized = value.toLowerCase().replaceAll('ё', 'е').replace(/\s*\/\s*| (?:или|либо) /g, '/')
    .replace(/^(?:при получении|при доставке) /u, '').replace(/ (?:при получении|при доставке|курьеру|в день доставки)$/u, '')
    .replace(/(?:^|(?<=[ /]))(?:нал\.?|наличные|наличными|наличная|налом)(?=$|[ /])/gu, 'наличные')
    .replace(/(?:^|(?<=[ /]))(?:по )?(?:qr|к(?:у|ь?ю)[ -]?ар)(?:[ -]?код(?:у|ом)?)?(?=$|[ /])/gu, 'qr');
  // Some legacy templates continue the explicit pair of payment methods
  // with a delivery instruction on the same line. Never publish that tail.
  const instruction = /^(qr\/наличные|наличные\/qr|сбп\/наличные|наличные\/сбп) (.{1,180})$/u.exec(normalized);
  let key = normalized;
  if (instruction && /(?:^|[ (])доставки(?:[ .,)]|$)/u.test(instruction[2]!)) {
    const tail = instruction[2]!;
    if (/[/?]|(?:^|[ (])(?:не|нет|без|или|если)(?: |$)|налич|безнал|qr|сбп|плат|карт|счет|перевод|ссылк|отмен|замен|вместо|отказ|нельзя|запре/u.test(tail)) return;
    key = instruction[1]!;
  }
  switch (key) {
    case 'qr/наличные': case 'наличные/qr': return 'QR или наличные';
    case 'сбп/наличные': case 'наличные/сбп': return 'СБП или наличные';
    case 'qr': return 'QR';
    case 'наличные': return 'Наличными';
    case 'картой': case 'платежная карта': return 'Картой';
    case 'сбп': return 'СБП';
    case 'по ссылке': return 'По ссылке';
    case 'по счету': case 'по счету для ип/юрлица': return 'По счёту';
    case 'безналичная': case 'безнал': case 'безналичные': return 'Безналичная';
  }
}

// Recognise a complete payment field or a standalone instruction. A mention
// of cash in a sentence or an unknown second method isn't proof.
function paymentLine(line: string) {
  const field = line.replace(/^наша машина[.,;: ]+/iu, '').replace(/[.!;]$/u, '');
  const label = /^(?:оплата|способ оплаты|форма оплаты)(?:\s*[:=–—-]\s*|\s+)/iu;
  if (/(?:^| )(?:не|без|нет)(?: |$)/iu.test(field) && /наличн|(?:^| )нал(?: |$)|qr|к(?:у|ь?ю)[ -]?ар|сбп|оплат/iu.test(field)) return null;
  return payment(field.replace(label, '')) ?? (label.test(field) ? null : undefined);
}

function receiptLine(line: string) {
  const label = /^дата (?:доставки|получения)\s*:\s*/iu;
  if (!label.test(line)) return;
  return day(line.replace(label, '').replace(/^(\d\d)\.(\d\d)\.(\d{4})$/u, '$3-$2-$1')) ?? null;
}

// Ignore unrelated lines. A malformed field (null) or conflicting entries
// make the fact unavailable, even when one line could be parsed.
function unique(lines: string[], convert: (s: string) => string | undefined | null) {
  let result: string | undefined;
  for (const line of lines) {
    const value = convert(line);
    if (value === undefined) continue;
    if (!value || (result && result !== value)) return;
    result = value;
  }
  return result;
}

export function archiveFacts(r: Document): Facts {
  const details: Details = {};
  const result: Facts = { city: '', street: '', details };
  const method = r.СпособДоставки, required = r.ТребуетсяДоставка;
  if (method === 'Самовывоз' && (required == null || required === false)) details.method = 'pickup';
  if ((method === 'ДоКлиента' || (!method && r.СпособДоставки25 === 'НашимиСилами')) &&
    (required == null || required === true)) details.method = 'courier';
  const ordered = day(r.Date), shipped = day(r.ДатаОтгрузки);
  if (shipped && (!ordered || shipped >= ordered)) result.shipDate = shipped;
  const form = r.ФормаОплаты;
  if (form && validOnecForm(form)) details.paymentLabel = onecForms[form as keyof typeof onecForms];

  const raw = [r.АдресДоставки, r.Комментарий, r.ДополнительнаяИнформацияПоДоставке, r.ДополнительнаяИнформация];
  if (raw.some(v => v != null && (typeof v !== 'string' || v.length > 4096))) return result;
  const [address = '', ...notes] = raw.map(v => typeof v === 'string' ? v.trim() : '');
  // The V1 delivery template (retailDelivery.courierInfo) repeats the
  // address. Treat it as a second labelled candidate, not as instructions.
  notes[1] = notes[1]!.replace(/^Курьером · /u, 'Адрес доставки: ');
  const lines = notes.flatMap(s => s.split(/^\s*(?:Комментарий|Для\s+курьера)\s*:/imu, 1)[0]!.split(/[\r\n]+/u)
    .map(line => line.trim().replace(/\s+/g, ' ')));
  if (!details.paymentLabel) {
    const label = unique(lines, paymentLine);
    if (label) details.paymentLabel = label;
  }
  const due = unique(lines, receiptLine);
  if (due && (!ordered || due >= ordered)) details.date = due;
  // Older documents can carry the newer delivery flag's default false.
  // Only reconcile it with an explicit legacy method AND the dispatch line.
  if (method === 'ДоКлиента' && required === false && !r.СпособДоставки25 && address &&
      lines.some(s => /^наша машина[.!]?$/iu.test(s)) &&
      !notes.some(s => /само[ -]*вывоз|пвз|сд[эе]к|транспортн[а-яё]+ компан|отмен|не достав|не наша машина|забер[еёу]|вместо/iu.test(s)))
    details.method = 'courier';
  if (method !== 'Самовывоз' && (required !== false || details.method === 'courier'))
    Object.assign(result, destination(address, notes, lines));
  return result;
}
