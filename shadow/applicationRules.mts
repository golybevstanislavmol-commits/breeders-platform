// One validation and matching implementation for registration, SMS
// confirmation, corrections and the picker. A city can contain a comma.
export const limit = 1000;
export const key = (value: string) => value.toLowerCase().replaceAll('ё', 'е').replace(/[\s.'’‑–-]+/g, '');
const compact = (value: string) => value.trim().replace(/ +/g, ' ');

export function shortText(value: unknown) {
  return typeof value === 'string' && value.length <= 80 && /^[\p{L}][\p{L} '’.,‑–-]+$/u.test(value.trim())
    ? compact(value) : '';
}

export function breeds(value: unknown) {
  if (typeof value !== 'string' || value.length > limit) return '';
  const names = new Map<string, string>();
  for (const part of value.split(/[,;]/)) {
    const name = compact(part);
    if (!name) continue;
    if (name.length > 80 || !/^\p{L}[\p{L} '’.()‑–-]+$/u.test(name)) return '';
    if (!names.has(key(name))) names.set(key(name), name);
  }
  const result = [...names.values()].join(', ');
  return result.length <= limit ? result : '';
}

export type KennelBreeds = { name: string; breeds: string };
export type Pet = 'cat' | 'dog';
export type Entry = string | [string, ...string[]];
export type Item = { name: string; type: Pet | undefined; keys: string[] };

export function index(entries: Entry[], type?: Pet): Item[] {
  return entries.map(entry => {
    const values = typeof entry === 'string' ? [entry] as const : entry;
    return { name: values[0], type, keys: values.map(key) };
  });
}

// A form shares one directory across all its kennels. Keep the original
// ranking of city suggestions and alphabetise breeds only once per directory.
const alphabetical = new WeakMap<Item[], Item[]>();
function ordered(entries: Item[]) {
  if (!entries[0]?.type) return entries;
  let result = alphabetical.get(entries);
  if (!result) {
    const alphabet = new Intl.Collator('ru');
    result = entries.slice().sort((a, b) => alphabet.compare(a.name, b.name));
    alphabetical.set(entries, result);
  }
  return result;
}

export function suggest(entries: Item[], query: string, type?: string, chosen: string[] = []) {
  const q = key(query);
  const skip = new Set(chosen.map(key));
  const buckets: Item[][] = [[], [], [], []];
  for (const item of ordered(entries)) {
    if (item.type && type && type !== 'both' && item.type !== type) continue;
    const { keys } = item;
    const primary = keys[0]!;
    if (skip.has(primary)) continue;
    const rank = !q || keys.includes(q) ? 0 : primary.startsWith(q) ? 1 :
      keys.some(k => k.startsWith(q)) ? 2 : keys.some(k => k.includes(q)) ? 3 : -1;
    if (rank >= 0) buckets[rank]!.push(item);
  }
  // Cities keep their curated shortlist. The breed directory is browsable
  // even when the applicant hasn't typed a search term.
  if (!entries[0]?.type) return buckets.flat().slice(0, 8);
  return buckets.flat();
}
