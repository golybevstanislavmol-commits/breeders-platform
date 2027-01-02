import { randomUUID } from 'node:crypto';
import labels from '../src/services/clientLabels.js';
import { display, type DeliveryAddress } from './addressRules.mts';
import type { SavedAddress } from './shopAddresses.mts';

export type BookAddress = DeliveryAddress & { label: string; note: string; id?: string };

// Matching is local to one verified buyer. These keys never replace the
// customer's spelling, house number or door code in the address book.
function fold(value: string): string {
  return labels.searchKey(value.normalize('NFC').replace(/[‐‑–—]/gu, '-')
    .replace(/[.,;:№"«»()]+/gu, ' ').replace(/\s*([/-])\s*/gu, '$1'));
}

const streets = new Map([
  ['ул', 'ул'], ['улица', 'ул'], ['переулок', 'пер'], ['пер', 'пер'],
  ['проспект', 'пр-т'], ['просп', 'пр-т'], ['пр-т', 'пр-т'], ['пр-кт', 'пр-т'],
  ['проезд', 'пр-д'], ['пр-д', 'пр-д'], ['бульвар', 'б-р'], ['б-р', 'б-р'],
  ['шоссе', 'ш'], ['ш', 'ш'], ['площадь', 'пл'], ['пл', 'пл'],
  ['набережная', 'наб'], ['наб', 'наб'], ['микрорайон', 'мкр'], ['мкр', 'мкр']
]);

function location(city: string, street: string) {
  const { place, context } = display(city.trim().replace(/\.(?=\p{L})/gu, '. '), '');
  const region = fold(context).replace(/(^| )область(?= |$)/gu, '$1обл')
    .replace(/(^| )район(?= |$)/gu, '$1р-н').replace(/(^| )республика(?= |$)/gu, '$1респ');
  const parts = fold(street).replace(/(^| )кор *(?=\d)/gu, '$1к ').replace(/(\d) ([а-яa-z])$/u, '$1$2').split(' ');
  let house = '';
  // Reuse the checkout parser's house grammar. In particular, keep 12, 12/1,
  // 12-1, 12к1 and 12стр1 distinct, including in streets named «8 Марта».
  for (let i = 0; i < parts.length; i++) {
    if (!/^(?:\d|д(?:ом)?(?:\d|$))/u.test(parts[i]!)) continue;
    const number = display('', parts.slice(i).join(' '));
    if (!number.houseOnly) continue;
    house = number.line.replaceAll(' ', '').replace(/корп(?:ус)?/gu, 'к')
      .replaceAll('строение', 'стр').replaceAll('литера', 'лит');
    parts.length = i;
    break;
  }
  let type = '';
  if (parts.length > 1) {
    const first = streets.get(parts[0]!);
    const last = streets.get(parts[parts.length - 1]!);
    if (first) { type = first; parts.shift(); }
    else if (last) { type = last; parts.pop(); }
  }
  return { building: JSON.stringify([fold(place), parts.join(' '), house]), region, type };
}

const detailKeys = ['flat', 'entrance', 'floor', 'intercom'] as const;
const identity = ['region', 'type', 'flat', 'entrance', 'floor'] as const;
type Row = {
  address: BookAddress;
  index: number;
  sources: number[];
  saved: boolean;
  completeness: number;
  key: Record<typeof identity[number], string>;
};

function append<K>(groups: Map<K, Row[]>, key: K, row: Row) {
  const group = groups.get(key);
  if (group) group.push(row);
  else groups.set(key, [row]);
}

function identityOf(rows: Row[]) {
  const key = { ...rows[0]!.key };
  for (const row of rows) {
    for (const k of identity) key[k] ||= row.key[k];
  }
  return key;
}

function compatible(a: Row['key'], b: Row['key']): boolean {
  return identity.every(k => !a[k] || !b[k] || a[k] === b[k]);
}

// A partial row cannot bridge two confirmed locations. Split explicit
// alternatives first, then evaluate the missing keys against ALL destinations.
function anchors(rows: Row[], deferred: Row[]): Row[][] {
  for (const k of identity) {
    const groups = new Map<string, Row[]>();
    for (const row of rows) append(groups, row.key[k], row);
    const missing = groups.get('') ?? [];
    groups.delete('');
    if (groups.size < 2) continue;
    for (const row of missing) deferred.push(row);
    return Array.from(groups.values()).flatMap(group => anchors(group, deferred));
  }
  return [rows];
}

function destinations(rows: Row[]): Row[][] {
  let pending: Row[] = [];
  const targets = anchors(rows, pending);
  while (pending.length) {
    const keys = targets.map(identityOf);
    const additions = new Map<Row[], Row[]>();
    const separate: Row[] = [];
    const ambiguous: Row[] = [];
    for (const row of pending) {
      const matches = targets.filter((_, i) => compatible(row.key, keys[i]!));
      if (!matches.length) separate.push(row);
      else if (matches.length === 1) append(additions, matches[0]!, row);
      else ambiguous.push(row);
    }
    // A known floor can supply an entrance that resolves a previously
    // ambiguous record. Stop when no further details can be assigned.
    if (ambiguous.length === pending.length) {
      const retained = ambiguous.filter(row => row.saved && (row.address.label || row.address.note ||
        detailKeys.some(key => row.address[key])));
      return retained.length ? targets.concat(destinations(retained)) : targets;
    }
    // A newly discovered destination can also match a partial row. Include
    // it before assigning that row to what looked like the only candidate.
    if (separate.length) {
      pending = ambiguous.concat(Array.from(additions.values()).flat());
      for (const group of anchors(separate, pending)) targets.push(group);
      continue;
    }
    for (const [target, candidates] of additions) {
      // Conflicting partial records must not override each other in input order.
      const conflicts = identity.filter(key => new Set(candidates.map(row => row.key[key]).filter(Boolean)).size > 1);
      for (const row of candidates) {
        if (conflicts.some(key => row.key[key])) separate.push(row);
        else target.push(row);
      }
    }
    if (separate.length) {
      for (const group of anchors(separate, ambiguous)) targets.push(group);
    }
    pending = ambiguous;
  }
  return targets;
}

function combine(rows: Row[]) {
  const index = rows.reduce((first, row) => Math.min(first, row.index), Infinity);
  rows.sort((a, b) => {
    if (a.saved !== b.saved) return a.saved ? -1 : 1;
    if (a.saved) return a.index - b.index;
    return b.completeness - a.completeness || a.index - b.index;
  });
  const first = rows[0]!;
  const address = { ...first.address };
  // Keep the original, more precise geography when another order supplied
  // the flat. Preserve a saved address's spelling and primary identity.
  if (!first.saved) {
    if (!first.key.region) address.city = rows.find(row => row.key.region)?.address.city ?? address.city;
  }
  for (const row of rows) {
    for (const k of [...detailKeys, 'label', 'note'] as const) {
      if (!address[k].trim() && row.address[k].trim()) address[k] = row.address[k];
    }
  }
  return { index, address, saved: first.saved, sources: rows.flatMap(row => row.sources),
    key: identityOf(rows), completeness: detailKeys.filter(k => address[k].trim()).length };
}

// Partial rows can identify a destination only after they have been combined.
// A second pass runs only while the number of distinct destinations shrinks.
function resolveBuilding(rows: Row[]): Row[] {
  let result = destinations(rows).map(combine);
  while (result.length > 1 && result.length < rows.length) {
    rows = result;
    result = destinations(rows).map(combine);
  }
  return result;
}

function mergedRows(saved: readonly BookAddress[], historical: readonly BookAddress[]) {
  const buildings = new Map<string, Row[]>();
  [...saved, ...historical].forEach((address, index) => {
    const { building, region, type } = location(address.city, address.street);
    const key = {
      region, type,
      flat: fold(address.flat).replace(/^кв(?:артира)? *(?=\d)/u, ''),
      entrance: fold(address.entrance).replace(/^под(?:ъезд)? *(?=\d)/u, ''),
      floor: fold(address.floor).replace(/^эт(?:аж)? *(?=-?\d)/u, '')
    };
    const completeness = detailKeys.filter(k => address[k].trim()).length;
    append(buildings, building, { address, index, sources: [index], saved: index < saved.length, completeness, key });
  });
  return Array.from(buildings.values()).flatMap(resolveBuilding).sort((a, b) => a.index - b.index);
}

export function mergeAddresses(saved: readonly BookAddress[], historical: readonly BookAddress[]): BookAddress[] {
  return mergedRows(saved, historical).map(result => result.address);
}

// Desk orders arrive newest first. Never coalesce two existing IDs or copy
// order comments into a customer's personal address book.
export function mergeDeskAddresses(current: readonly SavedAddress[], incoming: readonly BookAddress[]) {
  const addresses = current.slice();
  let enriched = 0, named = 0;
  for (const { sources, address, index } of mergedRows(current, incoming)) {
    const previous = current[index];
    if (sources.filter(i => i < current.length).length > 1) continue;
    const orders = sources.filter(i => i >= current.length).sort((a, b) => a - b)
      .map(i => incoming[i - current.length]!);
    if (!orders.length) continue;
    // The most complete spelling may come from an older order. Prefer the
    // newest nonempty name and code when the customer has left them blank.
    const next: SavedAddress = { ...address, id: previous?.id ?? randomUUID(), note: previous?.note ?? '' };
    for (const key of ['label', 'intercom'] as const) {
      if (!previous?.[key]?.trim()) next[key] = orders.find(row => row[key]?.trim())?.[key] ?? '';
    }
    if (!previous?.label?.trim() && next.label) named++;
    if (!previous) addresses.push(next);
    else if (previous.label !== next.label || detailKeys.some(key => previous[key] !== next[key])) {
      addresses[index] = next;
      enriched++;
    }
  }
  return { addresses, added: addresses.length - current.length, enriched, named };
}
