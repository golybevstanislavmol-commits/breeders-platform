import S from '../src/search.js';
import { brandAliases } from './catalogSearchIndex.mts';

type BrandForms = {
  text: string;
  raw: string;
  digits: string;
  alternatives: ReadonlySet<string>;
};
const compact = (s: string) => s.replace(/[^\p{L}\p{N}]/gu, '');
const numbers = (s: string) => (s.match(/\p{N}+/gu) || []).join(' ');
const cache = new Map<string, BrandForms>();

// Use the same spelling aliases as the product search, including its
// supplier-specific readings. Isolate each brand so two spellings can
// never overwrite one another. The cache contains no counts or products.
function forms(label: string): BrandForms {
  const cached = cache.get(label);
  if (cached) return cached;
  const catalog = [{ brand: label, name: '' }];
  const text = S.norm(label).trim();
  const alternatives = new Set([compact(text), compact(S.en2ru(text))]);
  for (const alias of brandAliases(catalog).keys()) alternatives.add(compact(alias));
  alternatives.delete('');
  const entry = { text, raw: compact(text), digits: numbers(text), alternatives };
  if (cache.size >= 512) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(label, entry);
  return entry;
}

function priority(label: string, term: string, needle: string, queries: ReadonlySet<string>, digits: string) {
  const { text, raw, alternatives, digits: inBrand } = forms(label);
  if (text === term) return 0;
  // Keep numeric identifiers literal even when the letters need correction.
  if (digits && digits !== inBrand) return Infinity;
  if (needle && raw === needle) return 1;
  if (needle && raw.startsWith(needle)) return 2;
  if (needle ? raw.includes(needle) : text.includes(term)) return 3;
  if (term.length < 2) return Infinity;
  let score = Infinity;
  for (const query of queries) {
    for (const alias of alternatives) {
      if (alias === query) return 4;
      if (alias.includes(query)) score = Math.min(score, alias.startsWith(query) ? 5 : 6);
    }
    if (score <= 6 || query.length < 3 || !/[\p{L}]/u.test(query)) continue;
    if (query.length === 3) {
      // For a four-letter brand with one missing letter, apply the common
      // four-character threshold to the complete spelling.
      const short = { freq: [], brands: new Set([query]) };
      for (const alias of alternatives) if (alias.length === 4 && S.closest(short, alias)) score = 7;
      continue;
    }
    // closest() already accounts for missing, extra, swapped and replaced
    // letters. Include prefixes for typos before the user finishes typing.
    if (S.closest({ freq: [], brands: alternatives }, query)) score = 7;
    else if (score > 7) {
      const prefixes = new Set<string>();
      for (const alias of alternatives) if (alias.length >= query.length) {
        prefixes.add(alias.slice(0, query.length - 1));
        prefixes.add(alias.slice(0, query.length));
        prefixes.add(alias.slice(0, query.length + 1));
      }
      if (S.closest({ freq: [], brands: prefixes }, query)) score = 8;
    }
  }
  return score;
}

export function findBrands<T extends { label: string }>(values: readonly T[], term?: string): readonly T[] {
  const input = S.norm(term).trim();
  if (!input) return values;
  const needle = compact(input);
  // Transform both the query and each catalogue label using the existing
  // keyboard mapping. This works in either direction without a second map.
  const queries = new Set([needle, compact(S.en2ru(input))]);
  queries.delete('');
  const digits = numbers(input);
  return values.map(item => ({ item, score: priority(item.label, input, needle, queries, digits) }))
    .filter(match => Number.isFinite(match.score))
    .sort((a, b) => a.score - b.score)
    .map(match => match.item);
}

export { findBrands as 'module.exports' };
