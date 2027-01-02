import { validDay } from '../src/delivery/runs.js';
import { numbers, phoneMatches } from '../src/onec/retail.js';
import { onecForms, validOnecForm } from '../src/paymentMethods.js';
import { parse } from './addressRules.mts';
import { archiveAddress } from './archiveAddress.mts';
import { mergeAddresses, type BookAddress } from './addressMerge.mts';
import { createRequire } from 'node:module';

const cityList: import('./applicationCities.cts').Module = createRequire(import.meta.url)('./applicationCities.cts');
const placeKey = (s: string) => s.toLowerCase().replaceAll('ё', 'е');
const cities = new Set(cityList.map(s => placeKey(s.split(',')[0]!)));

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
  // Do not discard units before comparing two mentions of a house.
  const parsed = parse(address);
  if (!parsed) return '';
  const parts = parsed.street.split(/\s*,\s*/);
  const house = parts.findIndex(p => /^(?:д(?:ом)?\.?\s*|№\s*)?\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?)\.?\s*\d+[а-яёa-z]?)*$/iu.test(p));
  if (house <= 0 || house === parts.length - 1) return '';
  const tail = parts.slice(house + 1).join(', ');
  if (alsoAddress.test(tail) || /(?:^|[ ,])(?:корп|стр|кв(?:артира)?|подъезд|этаж)(?:\.|\s)|(?:^|, )\d/iu.test(tail)) return '';
  return [parsed.city, ...parts.slice(0, house + 1), parsed.flat && 'кв. ' + parsed.flat,
    parsed.entrance && 'подъезд ' + parsed.entrance, parsed.floor && 'этаж ' + parsed.floor].filter(Boolean).join(', ');
}

const recipient = /получател|получит(?:\s|:)|для связи|контакт(?:ное лицо)? (?:при доставке|для доставки|доставки)|другому лицу|не себе|забер[еёу]|оставить у сосед|передать (?:мужу|жене|маме|сосед)/iu;
const addressLabel = /^(?:адрес(?: для доставки| доставки заказа| доставки| поставки)?|доставить по адресу|курьером)(?:\s*[:=·–—-]\s*|\s+)/iu;
const alsoAddress = /адрес|(?:^|[ ,;])(?:ул(?:ица)?|д(?:ом)?|деревня|мкр|снт|пер(?:еулок)?|шоссе|проспект|проезд|пр-кт|пр-т|наб(?:ережная)?|бульвар)(?:\.|\s|,|$)/iu;
// A parenthesised landmark is not part of the destination. Only discard
// a short place name, never numbers, address labels or a second street.
function withoutLandmark(value: string) {
  return value.replace(/[ \t]*\((?:рядом(?: с)?|около|возле) [а-яё-]{2,40}(?: [а-яё-]{2,40}){0,2}\)(?=\s*,)/giu, '');
}

// The address book limits the city field to 80 characters. Abbreviate only
// explicit administrative terms in a structured address. For compound town
// names, let its single-token validation inspect the two parts together.
function compact(address: string) {
  return address.replace(/^([а-яё-]+ (?:обл\.?|область|край)) (?=[а-яё-]+ (?:р-н|район)|(?:г\.?|город|ст-ца|станица|деревня|поселок|село) )/iu, '$1, ')
    .replace(/(^|, )([а-яё-]+ (?:р-н|район)) (?=(?:г\.?|город|ст-ца|станица|хутор|д\.?|дер\.?|деревня|пос[её]лок|село|п\.?|с\.?) )/giu, '$1$2, ')
    .replace(/^Московская область,\s*/iu, 'МО, ')
    .replace(/^Ленинградская область,\s*/iu, 'ЛО, ')
    .replace(/^(?:Респ\.?|Республика)\s+([а-яё-]+)\s*\(\1\),/iu, 'Республика $1,')
    .replace(/^(МО|ЛО|[а-яё-]+ (?:обл\.?|область|край|район)) (?=(?:г[. ]|город |пос\.|д\.|деревня |ст-ца |с\.)|[а-яё-]+,)/iu, '$1, ')
    .replace(/ городской округ,/giu, ' г.о.,')
    .replace(/(^|, )(?:городской округ|г\.о\.?) ([а-яё-]+),/giu, '$1$2 г.о.,')
    .replace(/(^|, )(?:муниципальный округ|м\.о\.?) ([а-яё-]+),/giu, '$1$2 м.о.,')
    .replace(/(^|, )([а-яё-]+) муниципальный округ,/giu, '$1$2 м.о.,')
    .replace(/(^|, )тер(?:ритория)?\.? (снт )/giu, '$1$2')
    .replace(/(^|, )(?:рп|р\.п\.|рабочий пос[её]лок) (?=[а-яё-]+,)/giu, '$1пос. ')
    .replace(/(^|, )(г|дер|пос|с|ул|д|пер|пр-т)\.(?=[\p{L}\d])/giu, '$1$2. ')
    .replace(/([а-яё])\s+(?=д(?:ом)?\.?\s*\d)/giu, '$1, ')
    .replace(/(^|, )((?:город|г)\.? )?([а-яё-]+ [а-яё-]+)(?=,)/giu,
      (all: string, separator: string, type: string, name: string) => cities.has(placeKey(name))
        ? separator + (type || '') + name.replace(' ', '-') : all);
}

// A locality may include an explicitly marked neighbourhood before the
// actual street. Validate the rest with the same address-book grammar.
function withDistrict(value: string, note: string) {
  // Keep "ст." verbatim (station or stanitsa). Require a separate
  // explicit street, a complete house and a single named locality.
  const station = /(^|, |(?:район|р-н) )(ст\.\s*)([а-яё-]{2,32})(?=[, ]+(?:ул(?:ица)?|пер(?:еулок)?|проезд|пр-т|шоссе|проспект)[. ])/iu;
  const locality = value.match(station);
  if (locality) {
    const from = locality[1]!.trim() && locality[1]!.trim() !== ',' ? locality[1]!.trim() + ', ' : locality[1]!;
    const base = archiveAddress({ address: value.replace(station, from + '$3'), note });
    const name = locality[3]!;
    if (base && base.city.split(', ').at(-1) === name)
      return { ...base, city: base.city.slice(0, -name.length) + 'ст. ' + name };
  }
  const tsn = /(^|, )((?:тер\. )?тсн )([а-яё-]{2,32})(-\d{1,3})?(?=, )/iu;
  const community = value.match(tsn);
  if (community) {
    const base = archiveAddress({ address: value.replace(tsn, '$1снт $3'), note });
    if (base?.city.split(', ').at(-1) === 'снт ' + community[3])
      return { ...base, city: base.city.slice(0, -('снт ' + community[3]).length) + community[0].slice(community[1]!.length) };
  }
  const society = /(^|, )(снт [а-яё-]{2,32})(-\d{1,3})(?=, )/iu;
  const named = value.match(society);
  if (named) {
    const base = archiveAddress({ address: value.replace(society, '$1$2'), note });
    if (base?.city.endsWith(named[2]!)) return { ...base, city: base.city + named[3] };
  }
  const district = /, ((?:мкр(?:-н)?\.?|микрорайон|квартал|поселение|жилой комплекс|жк) (?:[а-яё-]{2,32}|\d{1,3})), (?=(?:ул(?:ица)?|пер(?:еулок)?|проезд|пр-т|шоссе|проспект|деревня|пос[её]лок|п|д|с)[. ]+[а-яё])/iu;
  const match = value.match(district);
  if (!match || /парол|код|этаж|подъезд|вход|домофон|контакт|логин|звон/iu.test(match[1]!)) return;
  const base = archiveAddress({ address: value.replace(district, ', '), note });
  if (base) {
    const before = value.slice(0, match.index);
    if (base.city !== before && !base.city.startsWith(before + ', ')) return;
    return { ...base, city: before + ', ' + match[1] + base.city.slice(before.length) };
  }
}

// Some dispatch templates append a telephone, gate instructions, or the
// delivery window without a comma. Keep the whole preceding house/unit
// for comparison. Any further reference to another location still vetoes it.
function withoutInstructions(value: string) {
  const marker = /(?<=\d[а-яё]?)[ ,.;(]+(?=(?:тел(?:ефон)?|вход|въезд|шлагбаум|ворота|домофон|код|позвонить|звонить|звонок|по будням|по выходным|время доставки|доставка с|до \d\d[:.]|после \d\d[:.])(?:[ .:№#\d]|$))/iu;
  const start = value.search(marker);
  if (start < 0 || alsoAddress.test(value.slice(start)) || /[,;] *\d|кв(?:артира)?[ .№]*\d|к(?:орп(?:ус)?)?[ .№]*\d|стр(?:оение)?[ .№]*\d/iu.test(value.slice(start))) return '';
  return value.slice(0, start);
}

function readDestination(raw: string, note = '') {
  if (!raw || raw.length > 500 || /[\r\n]/u.test(raw)) return;
  const address = withoutLandmark(raw).replace(addressLabel, '')
    .replace(/^(?:Россия[ ,]+)?\d{6}[ ,]+(?:Россия[ ,]+)?/iu, '').replace(/^Россия[ ,]+/iu, '')
    .replace(/[ \t]+/gu, ' ').replace(/\s*,\s*/gu, ', ').trim();
  const short = compact(address);
  let found = archiveAddress({ address, note }) || (short === address ? null : archiveAddress({ address: short, note }));
  if (!found) {
    const shorter = withoutInstructions(short) || prefix(short);
    found = (shorter && archiveAddress({ address: shorter, note })) || withDistrict(short, note) ||
      (shorter && withDistrict(shorter, note)) || null;
  }
  if (!found) return;
  const original = parse(address)?.city;
  if (original && compact(original + ',') === found.city + ',') found.city = original;
  // Unlabelled place names must be actual towns, not a recipient's name
  // before the street. Small settlements require a locality marker.
  const town = found.city.split(', ').at(-1)!.replace(/^(?:МО|ЛО|[а-яё-]+ (?:область|край|район)) /iu, '')
    .replace(/^(?:г\.? |город |г\.)/iu, '');
  if (/^[а-яё-]+(?: [а-яё-]+)?$/iu.test(town) &&
      !/^(?:СПб|МСК|(?:город|г|д|дер|деревня|с|село|п|пос|пос[её]лок|станица|ст-ца|пгт|снт|х|хутор|микрорайон|мкр|жк|квартал|поселение) .+)$/iu.test(town) &&
      !cities.has(placeKey(town))) return;
  // A lone name or instruction between commas isn't evidence of a street.
  const road = found.street.split(',')[0]!;
  if (found.street.includes(',') && !alsoAddress.test(road) &&
    !/(?:^| )(?:пр|просп|пр-д|пл|б-р|ш|аллея|тракт|тупик|микрорайон|квартал|линия)(?:[. ]|$)|(?:ая|яя|ный|ной|ское|ное|кий)$|^(?:Мира|Ленина|Пушкина|Победы|Гагарина|Кирова|Жукова|Калинина|Горького|8 Марта|9 Мая)$/iu.test(road)) return;
  return found;
}

// Only compare mentions from this one document. The address book already
// knows street type aliases, suffix ordering and conflicting unit numbers.
function comparisonParts(row: BookAddress) {
  const city = row.city.replace(/^Московская (?:обл\.?|область),/iu, 'МО,')
    .replace(/^Ленинградская (?:обл\.?|область),/iu, 'ЛО,')
    .replace(/^(?:г\.?\s*)?СПб$/iu, 'Санкт-Петербург')
    .replace(/ городской округ,/giu, ' г.о.,');
  return { ...row, city };
}

function destination(address: string, notes: string[], lines: string[]) {
  if (!address && !lines.some(s => addressLabel.test(s))) return;
  const fields = [address, ...notes];
  if (fields.some(s => recipient.test(s)) || new Set(fields.flatMap(s => [...numbers(s)])).size > 1) return;
  const candidates: BookAddress[] = [];
  let firstLine = '';
  const rest: string[] = [];
  const directLine = address.split(/[\r\n]/u, 1)[0]!.trim();
  for (const line of new Set(fields.flatMap(s => s.split(/[\r\n]+/u).map(v => v.trim())).filter(Boolean))) {
    const direct = line === directLine;
    const mandatory = direct || addressLabel.test(line) || (alsoAddress.test(line) && /\d/u.test(line));
    const possible = /,\s*[а-яё -]+,\s*\d+[\sа-яё.,/-]*$/iu.test(line);
    if (!mandatory && !possible) { rest.push(line); continue; }
    const found = readDestination(line);
    if (!found) {
      if (mandatory) return;
      rest.push(line);
      continue;
    }
    firstLine ||= line;
    candidates.push(found);
  }
  const found = candidates[0];
  if (!found || (candidates.length > 1 && mergeAddresses([], candidates.map(comparisonParts)).length !== 1)) return;
  // Let the existing import veto a third-party delivery, change of address,
  // or incomplete additional destination in the remaining instructions.
  if (rest.length && !readDestination(firstLine, rest.join('\n'))) return;
  const city = cleanArchiveText(found.city), street = cleanArchiveText(found.street);
  if (city && street) return { city, street };
}

function day(raw: unknown) {
  if (typeof raw !== 'string' || !/^\d{4}-\d\d-\d\d(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?)?$/u.test(raw)) return;
  const value = raw.slice(0, 10);
  if (value > '0001-01-01' && validDay(value)) return value;
}

function payment(value: string) {
  const normalized = value.toLowerCase().replaceAll('ё', 'е').replace(/\s*\/\s*| (?:или|либо) /g, '/')
    .replace(/^(?:при получении|при доставке|по факту доставки)[ :–—-]+/u, '')
    .replace(/ (?:при получении(?: заказа)?|при доставке|курьеру|в день доставки|по факту(?: доставки)?)$/u, '')
    .replace(/[ –—-]+оплата$/u, '')
    .replace(/(?:^|(?<=[ /]))(?:нал\.?|наличные|наличными|наличная|наличка|налом)(?=$|[ /])/gu, 'наличные')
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
  if (/^наличные,? возможно,? понадобится сдача$/u.test(key)) return 'Наличными';
  switch (key) {
    case 'qr/наличные': case 'наличные/qr': return 'QR или наличные';
    case 'сбп/наличные': case 'наличные/сбп': return 'СБП или наличные';
    case 'qr': case 'оплачен qr': return 'QR';
    case 'наличные': case 'за наличные': case 'за наличный расчет': return 'Наличными';
    case 'картой': case 'платежная карта': return 'Картой';
    case 'сбп': return 'СБП';
    case 'по ссылке': return 'По ссылке';
    case 'по счету': case 'по счету для ип/юрлица': return 'По счёту';
    case 'безналичная': case 'безнал': case 'безналичные': return 'Безналичная';
  }
}

// Legacy courierInfo adds this exact instruction for invoice/link orders.
// It is not an instruction to collect money or proof of payment.
const paymentWarning = 'Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
const paymentToken = /наличн|(?:^| )нал(?:[. /]|$)|qr|к(?:у|ь?ю)[ -]?ар|сбп|оплат|картой|по ссылке|по сч[её]ту/iu;
const linkLine = /^ссылка$/iu;

// An isolated dispatch shorthand is weaker than a labelled payment field.
// Veto it if another line could be providing a URL, a promotion, a different
// payment instruction or a cancellation, including in the customer's note.
function unsafeLink(s: string) {
  if (linkLine.test(s.trim()) || /^(?:оплата:?\s+)?по ссылке[.!]?$/iu.test(s.trim())) return false;
  const url = /https?:|www\.|@|:\/\/|[\p{L}\d-]\.(?:[a-z]{2,}|рф|рус)(?!\p{L})/iu;
  const unrelated = /реклам|акци[яию]|скидк|промокод|каталог|карт[аыеу]|маршрут|координат|геолокац|сайт|фото|видео|товар|отзыв|документ|рассылк|канал|подпис|чат|групп|блог|профил|приглашен|анкет/iu;
  const conflict = /перевод|сдач|ссылк|отмен|замен|отказ|вместо|нельзя|\?|(?:^|[^\p{L}])(?:не|нет|без|если|либо|или)(?:$|[^\p{L}])/iu;
  return url.test(s) || unrelated.test(s) || conflict.test(s) || paymentToken.test(s);
}

// Recognise a complete payment field or a standalone instruction. A mention
// of cash in a sentence or an unknown second method isn't proof.
function paymentLine(line: string) {
  if (line === paymentWarning) return;
  if (linkLine.test(line)) return 'По ссылке';
  const field = line.replace(/^наша машина[.,;: ]+/iu, '').replace(/[.!;]+$/u, '').trim();
  const label = /^(?:оплата|способ оплаты|форма оплаты)(?:\s*[:=–—-]\s*|\s+)/iu;
  if (paymentToken.test(field) &&
    /(?:^|[^\p{L}])(?:не|без|нет|если)(?:$|[^\p{L}])|отмен|замен|вместо|отказ|нельзя|запре|\?/iu.test(field)) return null;
  return payment(field.replace(label, '')) ?? (label.test(field) || /^(?:налич|нал[ /]|qr|к(?:у|ь?ю)[ -]?ар|сбп|безнал)/iu.test(field) ? null : undefined);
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

// A carrier terminal is neither our pickup point nor the buyer's home.
// Check the entire document for this veto, including ignored free text.
const terminal = /(?:^|[^\p{L}])(?:пвз|т\.?к|пэк|[сc]д[эе]к|cdek|dpd|боксберри|boxberry|деловые линии|почт[аыой]+ россии|пункт[а-я]* (?:выдачи|самовывоза)|транспортн[а-я]+ компани[а-я]+)(?:$|[^\p{L}])/iu;
type TermRules = {
  payment: 'form' | 'comment' | 'linkLine' | 'none';
  delivery: 'pickup' | 'courier' | 'courier25' | 'legacyCourier' | 'commentPickup' | 'commentCourier' | 'carrier' | 'unknown' | 'none';
};

// Dispatch lines must be instructions, not incidental mentions of a vehicle
// or the date. Only an exact time may follow "после".
function courierLine(line: string) {
  const field = line.replace(/[.!]+$/u, '').trim();
  if (/^(?:наша машина|доставка (?:нашей машиной|курьером)|курьерская доставка)$/iu.test(field)) return true;
  if (/^(?:наша машина|доставка) после (?:[01]?\d|2[0-3])(?:[.:][0-5]\d)?(?: ?(?:ч\.?|часов))?$/iu.test(field)) return true;
  return /^наша машина[.,;: ]+/iu.test(field) && !!paymentLine(field);
}

function pickupLine(line: string) {
  return /^(?:(?:способ доставки|получение|доставка) *[:–—-] *)?само[ -]?вывоз(?: со склада| склад краснодар| на сегодня)?$/iu
    .test(line.replace(/[.!]+$/u, '').trim());
}

const dispatchConflict = /отмен|вместо|отказ|забер[еёу]|не достав|не наша машина|не само[ -]?вывоз|без достав|не привоз|(?:если|возможн[ао]?|может|или|либо) (?:наша машина|достав|курьер|само[ -]?вывоз)|(?:машин|достав|курьер|само[ -]?вывоз).*\?/iu;

function inspect(r: Document, rules: TermRules): Facts {
  const details: Details = {};
  const result: Facts = { city: '', street: '', details };
  const method = r.СпособДоставки, flag = r.СпособДоставки25, required = r.ТребуетсяДоставка;
  const raw = [r.АдресДоставки, r.Комментарий, r.ДополнительнаяИнформацияПоДоставке, r.ДополнительнаяИнформация];
  const external = [method, flag].some(s => typeof s === 'string' && /перевозчик/iu.test(s)) ||
    raw.some(v => typeof v === 'string' && v.length <= 4096 && terminal.test(v));
  const unknown = method === 'other' || flag === 'other';
  if (external) rules.delivery = 'carrier';
  else if (unknown) rules.delivery = 'unknown';
  else if ((method === 'Самовывоз' && (!flag || flag === 'Самовывоз') || !method && flag === 'Самовывоз') &&
    (required == null || required === false)) {
    rules.delivery = 'pickup';
    details.method = 'pickup';
  } else if ((method === 'ДоКлиента' && flag !== 'Самовывоз' || !method && flag === 'НашимиСилами') &&
    (required == null || required === true)) {
    rules.delivery = method ? 'courier' : 'courier25';
    details.method = 'courier';
  }
  const ordered = day(r.Date), shipped = day(r.ДатаОтгрузки);
  if (shipped && (!ordered || shipped >= ordered)) result.shipDate = shipped;
  const form = r.ФормаОплаты;
  if (form && validOnecForm(form)) {
    rules.payment = 'form';
    details.paymentLabel = onecForms[form as keyof typeof onecForms];
  }

  if (raw.some(v => v != null && (typeof v !== 'string' || v.length > 4096))) return result;
  const [address = '', ...notes] = raw.map(v => typeof v === 'string' ? v.trim() : '');
  // The V1 delivery template (retailDelivery.courierInfo) repeats the
  // address. Treat it as a second labelled candidate, not as instructions.
  notes[1] = notes[1]!.replace(/^Курьером · /u, 'Адрес доставки: ');
  const lines = notes.flatMap(s => s.split(/^\s*(?:Комментарий|Для\s+курьера)\s*:/imu, 1)[0]!.split(/[\r\n]+/u)
    .map(line => line.trim().replace(/\s+/g, ' ')));
  if (!details.paymentLabel) {
    const label = unique(lines, paymentLine);
    const link = lines.some(s => linkLine.test(s));
    if (label && (!link || ![address, ...notes].some(s => s.split(/[\r\n]/u).some(unsafeLink))) &&
        (!lines.includes(paymentWarning) || label === 'По ссылке' || label === 'По счёту')) {
      rules.payment = link ? 'linkLine' : 'comment';
      details.paymentLabel = label;
    }
  }
  const due = unique(lines, receiptLine);
  if (due && (!ordered || due >= ordered)) details.date = due;
  if (external || unknown) return result;
  const pickup = [address, ...notes].some(s => /само[\s-]*вывоз/iu.test(s));
  const courier = notes.some(s => /наша машина|курьером|курьерская доставка|доставка после/iu.test(s));
  const conflict = notes.some(s => dispatchConflict.test(s));
  if (!details.method && !flag && !conflict) {
    // Older documents can carry the newer delivery flag's default false.
    // A legacy courier method must be corroborated by a dispatch instruction.
    if (!pickup && address && lines.some(courierLine) &&
        (method === 'ДоКлиента' && required === false || !method && (required === true || required == null))) {
      rules.delivery = method ? 'legacyCourier' : 'commentCourier';
      details.method = 'courier';
    } else if (!method && !courier && (required === false || required == null && !address) && lines.some(pickupLine)) {
      rules.delivery = 'commentPickup';
      details.method = 'pickup';
    }
  }
  // The legacy flag can also be false on a delivery without a dispatch line.
  // In that case require another occurrence on a line of its own or a
  // labelled address. destination() checks the direct field against all
  // candidates. This evidence alone cannot establish the method.
  const repeated = method === 'ДоКлиента' && required === false && !flag && !conflict && address &&
    lines.some(line => /^адрес (?:доставки|поставки)\s*[:=-]\s*\S/iu.test(line) || line === address);
  if (!pickup && method !== 'Самовывоз' && flag !== 'Самовывоз' && (required !== false || details.method === 'courier' || repeated))
    Object.assign(result, destination(address, notes, lines));
  return result;
}

export function archiveFacts(r: Document): Facts {
  return inspect(r, { payment: 'none', delivery: 'none' });
}

// Diagnostics expose only fixed rule identifiers, never document text.
export function archiveTermRules(r: Document): TermRules {
  const rules: TermRules = { payment: 'none', delivery: 'none' };
  inspect(r, rules);
  return rules;
}
