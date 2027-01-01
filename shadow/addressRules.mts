// One grammar for the full-address field, suggested addresses and history import.
// Keep the original spelling for delivery and submission. Display only shortens
// the two labels in the form.
type Details = { flat: string; entrance: string; floor: string; intercom: string };
export type DeliveryAddress = Details & { city: string; street: string };
export type Suggestion = { city: string; street?: string; hasHouse?: boolean };
type Completion = { prefix: string; tail: string };

const streetType = /(?:^|\s)(?:ул(?:ица)?|пр-кт|просп(?:ект)?|пр-т|переулок|пер|пр-д|проезд|бульвар|б-р|набережная|наб|шоссе|ш|линия|площадь|пл|аллея|тупик)\.?(?:\s|$)/iu;
const territory = /^(?:тер(?:ритория)?\.?\s+)?(?:ТСН|СНТ|ДНТ|ДНП|ГСК|КП|микрорайон|мкр)\.?\s+/iu;
const house = /^(?:(?:дом|д)\.?\s*|№\s*)?\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?|лит(?:ера)?)\.?\s*(?:\d+[а-яёa-z]?|[а-яёa-z]))*$/iu;
const district = /(?:область|край|район|округ|обл\.)$/iu;
const settlement = /^(?:г|город|деревня|дер|д|пос[её]лок|пос|п|село|с|хутор|ст-ца)\.?\s+/iu;
const details: [keyof Details, RegExp][] = [
  ['flat', /^(?:кв(?:артира)?|офис|оф)\.?\s*№?\s*(\d[\wа-яё/-]*)$/iu],
  ['entrance', /^(?:подъезд|под)\.?\s*№?\s*(\d+[а-яё]?)$/iu],
  ['floor', /^(?:этаж|эт)\.?\s*(-?\d+)$/iu],
  ['intercom', /^домофон\s*[:№]?\s*(.+)$/iu]
];

function partsOf(raw: string) {
  const parts = raw.trim().replace(/\s+/g, ' ')
    .split(/\s*[,;]\s*|(?<=\d[а-яёa-z]?)\s*(?=(?:кв(?:артира)?|оф(?:ис)?|под(?:ъезд)?|эт(?:аж)?|домофон)[.\s:№\d])/iu)
    .filter(Boolean);
  if (/^\d{6}$/.test(parts[0] ?? '')) parts.shift();
  if (parts[0]?.toLowerCase() === 'россия') parts.shift();
  const result: Details = { flat: '', entrance: '', floor: '', intercom: '' };
  const base: string[] = [], suffix: string[] = [];
  for (const part of parts) {
    const field = details.find(([, pattern]) => pattern.test(part));
    if (!field) {
      base.push(part);
      continue;
    }
    const [key, pattern] = field;
    if (result[key]) return null;
    result[key] = pattern.exec(part)![1]!;
    suffix.push(part);
  }
  return { base, result, suffix };
}

export function parse(raw: string): DeliveryAddress | null {
  const parts = partsOf(raw);
  if (!parts || parts.base.length < 2) return null;
  const { base, result } = parts;
  let index = base.findIndex((part, i) => i > 0 && (streetType.test(part) || house.test(part)));
  if (index < 0) index = base.length - 1;
  if (index > 1 && !district.test(base[index - 2]!)) {
    // A territory or an unmarked street in “Москва, Тверская, 5” belongs to
    // the street field. Keep an explicit locality with its region instead.
    const previous = base[index - 1]!;
    if (territory.test(previous) || (house.test(base[index]!) && !settlement.test(previous))) index--;
  }
  const city = base.slice(0, index).join(', '), line = base.slice(index);
  const street = line.join(', ');
  if (!city || !street || streetType.test(base[0]!) || house.test(base[0]!) ||
      !line.some(s => house.test(s) || /(?:^|\s)(?:д(?:ом)?\.?\s*)?\d+[а-яёa-z]?(?:[к/-]\d+)?$/iu.test(s))) return null;
  return { city, street, ...result };
}

export function selectedAddress(raw: string, { city, street = '', hasHouse }: Suggestion): DeliveryAddress | Completion | null {
  const parts = partsOf(raw);
  if (!parts) return null;
  if (hasHouse ?? street.split(',').some(s => house.test(s.trim()))) return { city, street, ...parts.result };
  const prefix = [city, street].filter(Boolean).join(', ') + ', ';
  return { prefix, tail: parts.suffix.length ? ', ' + parts.suffix.join(', ') : '' };
}

// A number copied from a stored address can include a comma before the
// building or letter, even though the one-line parser splits on commas.
const houseLabel = /^(?:(?:дом|д)\.?\s*|№\s*)?(\d+[а-яёa-z]?(?:[/-]\d+[а-яёa-z]?)?(?:,?\s*(?:к(?:орп(?:ус)?)?|стр(?:оение)?|лит(?:ера)?)\.?\s*(?:\d+[а-яёa-z]?|[а-яёa-z])){0,3})$/i;
const administrative = /(?:^|[\s,])(?:обл(?:асть)?|край|респ(?:ублика)?|район|р-н|округ|г\.?\s?о|м\.?\s?о|ао)\.?(?:[\s,]|$)/i;
const locality = /^(?:город|г|деревня|дер|д|пос[её]лок|пгт|пос|п|село|с|станица|ст-ца|хутор|х)\.?\s+[а-яё]/i;
export function display(city: string, street: string) {
  let place = city, context = '';
  const comma = city.lastIndexOf(',');
  if (comma > 0) {
    const prefix = city.slice(0, comma).trim(), leaf = city.slice(comma + 1).trim();
    if (leaf && (locality.test(leaf) || administrative.test(prefix))) {
      place = leaf;
      context = prefix.replace(/(^|,\s*)г\s+(?!о\.?\s)/gi, '$1г. ');
    }
  }
  place = place.replace(/^(?:г|город)\.?\s+(?!о\.?\s)(?=[а-яё])/i, '')
    .replace(/^(?:д|дер)\.?\s+(?=[а-яё])/i, 'деревня ')
    .replace(/^с\.?\s+(?=[а-яё])/i, 'село ')
    .replace(/^(?:п|пос)\.?\s+(?=[а-яё])/i, 'посёлок ');
  const number = houseLabel.exec(street)?.[1];
  return { place, context, line: number || street, houseOnly: !!number };
}
