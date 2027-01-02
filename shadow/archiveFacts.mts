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
function destination(address: string, notes: string[], lines: string[]) {
  if (!address && !lines.some(s => addressLabel.test(s))) return;
  const fields = [address, ...notes];
  if (address.length > 500 || /[\r\n]/u.test(address) ||
    fields.some(s => recipient.test(s)) || new Set(fields.flatMap(s => [...numbers(s)])).size > 1) return;
  const [note = '', delivery = '', extra = ''] = notes;
  let found = archiveAddress({ address, note, delivery, extra });
  // Never turn disagreement between the direct and commented addresses into
  // a match by dropping the apartment or the second address.
  if (!found && address && !archiveAddress({ address })) {
    const trimmed = prefix(address);
    if (trimmed) found = archiveAddress({ address: trimmed, note, delivery, extra });
  }
  if (!found) return;
  const city = cleanArchiveText(found.city), street = cleanArchiveText(found.street);
  if (city && street) return { city, street };
}

function day(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)?$/u.test(raw)) return;
  const value = raw.slice(0, 10);
  if (value > '0001-01-01' && validDay(value)) return value;
}

function payment(value: string) {
  switch (value.toLowerCase().replaceAll('ё', 'е').replace(/\s*\/\s*/g, '/').replace(/ при получении$/u, '')) {
    case 'qr/наличные': case 'qr или наличные': case 'наличные/qr': return 'QR или наличные';
    case 'qr': return 'QR';
    case 'наличными': case 'наличные': case 'наличная': return 'Наличными';
    case 'картой': case 'платежная карта': return 'Картой';
    case 'сбп': return 'СБП';
    case 'по ссылке': return 'По ссылке';
    case 'по счету': case 'по счету для ип/юрлица': return 'По счёту';
    case 'безналичная': return 'Безналичная';
  }
}

// A signed line in the order template can supply a missing value. Never copy
// its text, or use a line inside the free-form customer/courier comment.
function signed(lines: string[], label: RegExp, convert: (s: string) => string | undefined) {
  const values = new Set<string>();
  for (const line of lines) {
    if (!label.test(line)) continue;
    const value = convert(line.replace(label, '').trim());
    if (!value) return;
    values.add(value);
  }
  if (values.size === 1) return [...values][0];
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
  const lines = notes.flatMap(s => s.split(/^\s*(?:Комментарий|Для\s+курьера)\s*:/imu, 1)[0]!.split(/[\r\n]+/u)
    .map(line => line.trim().replace(/\s+/g, ' ')));
  if (form == null || form === '') {
    const label = signed(lines, /^(?:оплата|способ оплаты|форма оплаты)\s*:/iu, payment);
    if (label) details.paymentLabel = label;
  }
  const due = signed(lines, /^дата (?:доставки|получения)\s*:/iu, s =>
    day(s.replace(/^(\d\d)\.(\d\d)\.(\d{4})$/u, '$3-$2-$1')));
  if (due && (!ordered || due >= ordered)) details.date = due;
  if (details.method !== 'pickup' && method !== 'Самовывоз' && required !== false)
    Object.assign(result, destination(address, notes, lines));
  return result;
}
