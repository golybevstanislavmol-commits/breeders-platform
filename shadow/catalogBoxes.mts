import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import catalog from '../src/catalog.js';

const require = createRequire(import.meta.url);
type Row = {
  linked?: boolean;
  active?: boolean;
  onec_units?: number | string | null;
  external_id?: number | string | null;
  sku?: string | null;
  brand?: string | null;
  pack?: string | null;
  xmlCatalog?: { vendor?: string | null } | null;
};
type FeedOffer = {
  external_id: string;
  sku: string | null;
  brand: string;
  pack: string | null;
  weight: number | null;
};
type Group = { offer: string; units: number };
type BoxRow = [id: string, sku: string, brand: string, grams: number, units: number, offer: string];
const byOffer = new Map<string, { sku: string; brand: string; grams: number; units: number }>();
const norm = (s: unknown) => typeof s === 'string' ? s.trim().normalize('NFC').toUpperCase() : '';
const grams = (pack: unknown): number | null =>
  typeof pack === 'string' && /^\d+(?:[.,]\d+)?\s*(?:кг|г)$/iu.test(pack.trim()) ? catalog.unitSize(pack) : null;

// readCatalog selects only active products for rows. An explicitly inactive
// product (excluded rows) or an already packaged 1C unit cannot be multiplied.
export function size(row: Row | null | undefined): number | null {
  if (row?.linked !== true || row.active === false || (row.onec_units !== 1 && row.onec_units !== '1')) return null;
  const id = row.external_id;
  if (typeof id !== 'string' && !Number.isSafeInteger(id)) return null;
  const item = byOffer.get(String(id));
  if (!item || norm(row.sku) !== item.sku || norm(row.brand) !== item.brand || grams(row.pack) !== item.grams) return null;
  // The XML may have refreshed since the previous database import.
  if (Object.hasOwn(row, 'xmlCatalog') && norm(row.xmlCatalog?.vendor) !== item.brand) return null;
  return item.units;
}

// Offline only. Both KotMatros exports must describe the same group for the
// same brand, SKU and single weight. Never infer a group from sales or stock.
function generate(files: string[]) {
  const [ll, first, second] = files;
  if (files.length !== 3 || ll === undefined || first === undefined || second === undefined)
    throw Error('Expected LigaLap XML and two KotMatros XML files');
  const { parseFeed }: { parseFeed(xml: string): FeedOffer[] } = require('../src/feed.js');
  const read = (file: string) => parseFeed(readFileSync(file, 'utf8'));
  const key = (p: FeedOffer, g: number) => JSON.stringify([norm(p.sku), norm(p.brand), g]);
  function unique<T>(map: Map<string, T | null>, k: string, value: T) {
    map.set(k, map.has(k) ? null : value);
  }
  function grouped(file: string) {
    const map = new Map<string, Group | null>();
    for (const p of read(file)) {
      const m = /^(\d+)\s*(г?)\s*[хx×]\s*(\d+)\s*шт\.?$/iu.exec(p.pack ?? '');
      if (!m || !p.sku) continue;
      const g = Number(m[1]), units = Number(m[3]);
      if (!Number.isSafeInteger(g) || g <= 0 || !Number.isSafeInteger(units) || units < 2) continue;
      // Three ZILLII labels omit "г". Require exact corroboration by weight.
      if (!m[2] && Math.round(Number(p.weight) * 1000) !== g * units) continue;
      unique(map, key(p, g), { offer: p.external_id, units });
    }
    return map;
  }
  const a = grouped(first), b = grouped(second), singles = new Map<string, BoxRow | null>();
  for (const p of read(ll)) {
    const g = grams(p.pack);
    if (!g || !p.sku || !/^\d+$/.test(p.external_id)) continue;
    const k = key(p, g), group = a.get(k), other = b.get(k);
    if (!group || group.offer !== other?.offer || group.units !== other.units) continue;
    // Some pairs have identical names, SKUs and pack labels. Discard the
    // full-weight group offer. If multiple single offers remain, skip all.
    if (Math.round(Number(p.weight) * 1000) === g * group.units) continue;
    unique<BoxRow>(singles, k, [p.external_id, p.sku, p.brand, g, group.units, group.offer]);
  }
  const rows = [...singles.values()].filter(row => row !== null)
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }));
  if (!rows.length) throw Error('No matching single offers');
  return "'use strict';\n// node shadow/catalogBoxes.mts LIGALAP.xml KM1.xml KM2.xml > shadow/catalogBoxData.cts\n" +
    "// LigaLap offer ID, SKU, brand, grams per item, pieces per group, KotMatros offer ID\n" +
    'const api: [string, string, string, number, number, string][] = [\n' + rows.map(r => '  ' + JSON.stringify(r)).join(',\n') + '\n];\nexport type Module = typeof api;\nmodule.exports = api;\n';
}

if (import.meta.main) {
  process.stdout.write(generate(process.argv.slice(2)));
} else {
  // Running the generator may redirect stdout to this file. Load only in the app.
  const rows: BoxRow[] = require('./catalogBoxData.cts');
  for (const [id, sku, brand, g, units] of rows) {
    if (byOffer.has(id) || !Number.isSafeInteger(units) || units < 2) throw Error('Invalid group size data');
    byOffer.set(id, { sku: norm(sku), brand: norm(brand), grams: g, units });
  }
}
