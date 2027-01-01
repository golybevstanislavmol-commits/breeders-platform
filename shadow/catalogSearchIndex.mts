// A read-only search index per published catalog. The customer's query never
// leaves this process. V1's match(), synonyms(), log() and reindex() use its
// writable pool and must not be invoked from Shadow.
import S from '../src/search.js';
import C from '../src/catalog.js';

type CatalogItem = {
  name: string;
  brand?: string | null;
  pet?: string | null;
  category?: string | null;
  features?: readonly (readonly [string, string])[] | null;
};
export type SearchRow = CatalogItem & {
  id: number;
  sku?: string | null;
  barcode?: string | null;
  external_id?: number | string | null;
  pack?: string | null;
  description?: string | null;
  search_doc?: string | null;
};
type ParsedQuery = {
  filters: Partial<Record<'brand' | 'category' | 'pet' | 'age' | 'taste', string[]> &
    Record<'wmin' | 'wmax' | 'pmin' | 'pmax' | 'vml', number>>;
  rest: string;
  notes: [string, string][];
  corrected: string;
};
type Scope = readonly Pick<SearchRow, 'id'>[];
type Scores = ReadonlyMap<number, number>;
type Layers = [string, string, string];
type SearchDocument = { layers: Layers; codes: string[]; literal: string };
type Phrase = { w: string; prefix: string }[];

const categoryNames: Readonly<Record<string, string>> = C.CATEGORIES;
const petNames: Readonly<Record<string, string>> = C.PETS;
const stop = new Set('для с со и в во на по от из к у о а the for with and'.split(' '));
const words = (text: unknown): string[] => S.norm(text).match(/[а-яa-z0-9]+/g) || [];
const code = (text: unknown): string => S.norm(text).trim();
const thesaurus = (value?: string | null) => String(value ?? S.DEFAULT_SYNONYMS).slice(0, 20000).split(/\r?\n/).slice(0, 500)
  .map(line => line.split(/[,;=]/).map(s => words(s).filter(w => !stop.has(w)).join(' ')).filter(Boolean))
  .filter(row => row.length > 1);

// PostgreSQL already stemmed the document using its Russian dictionary.
// Reduce the query word in the region following the first vowel. Retain
// the original spelling for names, unfinished words, and literal codes.
function root(w: string) {
  if (w.length < 4 || !/^[а-я]+$/.test(w)) return w;
  const i = w.search(/[аеиоуыэюя]/) + 1;
  if (!i) return w;
  let r = w.slice(i);
  const perfect = r.replace(/(?:ив|ыв|(?<=[ая])в)(?:ши|шись)?$/, '');
  if (perfect !== r) r = perfect;
  else {
    r = r.replace(/с[яь]$/, '');
    const adjective = r.replace(/(?:ими|ыми|его|ого|ему|ому|ее|ие|ые|ое|ей|ий|ый|ой|ем|им|ым|ом|их|ых|ую|юю|ая|яя|ою|ею)$/, '');
    if (adjective !== r) r = adjective.replace(/(?:ивш|ывш|ующ|(?<=[ая])(?:ем|нн|вш|ющ|щ))$/, '');
    else {
      const verb = r.replace(/(?:ила|ыла|ена|ейте|уйте|ите|или|ыли|ей|уй|ил|ыл|им|ым|ен|ило|ыло|ено|ят|ует|уют|ит|ыт|ены|ить|ыть|ишь|ую|ю|(?<=[ая])(?:ла|на|ете|йте|ли|й|л|ем|н|ло|но|ет|ны|ть|ешь|нно))$/, '');
      r = verb !== r ? verb : r.replace(/(?:иями|ями|ами|ией|иям|ием|иях|ев|ов|ие|ье|еи|ии|ей|ой|ий|ям|ем|ам|ом|ах|ях|ию|ью|ия|ья|[аяыиеоуьюй])$/, '');
    }
  }
  const stem = w.slice(0, i) + r.replace(/и$/, '').replace(/(?:ейше?|ь)$/, '').replace(/нн$/, 'н');
  return stem.length >= 3 ? stem : w;
}

// Keep the weight classes of products.search_doc, without retaining document
// positions or building one JS object for every occurrence in the catalog.
function vector(doc: SearchRow['search_doc']): Layers | null {
  if (typeof doc !== 'string' || !doc) return null;
  const layers: [string[], string[], string[]] = [[], [], []];
  for (const [, word, positions] of doc.matchAll(/'([^']+)'(?::([0-9A-D,]+))?/g)) {
    if (!word) continue;
    const level = positions?.includes('A') ? 0 : positions?.includes('B') ? 1 : 2;
    layers[level].push(word);
  }
  const text = (layer: string[]) => ' ' + S.norm(layer.join(' '));
  return [text(layers[0]), text(layers[1]), text(layers[2])];
}
function document(p: SearchRow): SearchDocument {
  const x = C.facetsOf(p), brand = words(p.brand).join(' ');
  const title = words([p.brand, S.lat2cyr(brand), brand.replaceAll(' ', ''), p.name].join(' '));
  const details = words([categoryNames[x.category], petNames[x.pet], x.ages.join(' '), x.tastes.join(' '), p.pack, p.sku].join(' '));
  const layers = vector(p.search_doc);
  const codes = [code(p.sku), code(p.barcode), code(p.external_id)].filter(Boolean);
  const literal = ' ' + [...title, ...details, ...codes].join(' ');
  if (layers) return { layers, codes, literal };
  const low = words([...(p.features || []).map(pair => pair[1]), String(p.description || '').slice(0, 3000)].join(' '));
  const text = (layer: string[]) => ' ' + layer.map(root).join(' ');
  return { layers: [text(title), text(details), text(low)], codes, literal };
}

function alternatives(word: string, groups: string[][]): Phrase[] {
  const forms = new Set([word]);
  for (const group of groups) if (group.some(s => s === word || s.length >= 4 && !s.includes(' ') && root(s) === root(word)))
    for (const phrase of group) forms.add(phrase);
  return [...forms].map(phrase => phrase.split(' ').map(w => ({ w, prefix: ' ' + root(w) })));
}
function score(doc: SearchDocument, options: Phrase[]) {
  let best = 0;
  for (const phrase of options) {
    let n = 0;
    for (const { w, prefix } of phrase) {
      const [a, b, c] = doc.layers;
      const weight = a.includes(prefix) ? 1 : b.includes(prefix) ? 0.4 : c.includes(prefix) ? 0.2 :
        doc.literal.includes(' ' + w) ? 0.3 : doc.literal.includes(w) ? 0.08 : 0;
      if (!weight) { n = 0; break; }
      n += weight;
    }
    best = Math.max(best, n / phrase.length);
  }
  return best;
}

// Use the same dictionary for the product search and the brand filter.
// Bind aliases only to brands present in this catalog, respecting literal names.
export function brandAliases(all: readonly CatalogItem[]): ReadonlyMap<string, string> {
  const brands: Map<string, string> = S.lexicon(all).brands;
  // The literal transliterator spells BOWL WOW as «бовл вов».
  const bowl = brands.get('bowl wow') || brands.get('bowlwow');
  if (bowl) for (const alias of ['боул вау', 'боулвау']) {
    if (!brands.has(alias)) brands.set(alias, bowl);
  }
  return brands;
}

export function create(rows: readonly SearchRow[], settings: { synonyms?: string | null } = {}) {
  const docs = new Map<number, SearchDocument>();
  const codes = new Map<string, Map<number, number>>();
  const groups = thesaurus(settings.synonyms);
  const ready = new WeakSet<readonly CatalogItem[]>();
  function parse(q: string, all: readonly CatalogItem[]): ParsedQuery {
    if (!ready.has(all)) {
      // Admin-defined synonyms are internal match alternatives only. Adding
      // them to the typo dictionary would expose their text in suggestions.
      brandAliases(all);
      ready.add(all);
    }
    return S.parseQuery(q, all);
  }
  for (const p of rows) {
    docs.set(p.id, document(p));
    for (const key of [code(p.sku), code(p.barcode)]) {
      if (!key) continue;
      const ids = codes.get(key);
      if (ids) ids.set(p.id, 1);
      else codes.set(key, new Map([[p.id, 1]]));
    }
  }
  function exact(all: Scope, q: string): Scores | null {
    const ids = codes.get(code(q));
    // The same index serves two scopes. A hidden unpriced package must
    // never mask a visible match when a shop customer types a code.
    return ids && all.some(p => ids.has(p.id)) ? ids : null;
  }
  function rank(all: Scope, q: string): Scores | null {
    const direct = exact(all, q);
    if (direct) return direct;
    const terms = [...new Set(words(q).filter(w => !stop.has(w)))];
    if (!terms.length) return null;
    const numeric = terms.filter(w => /^\d{4,}$/.test(w));
    const plain = terms.filter(w => !numeric.includes(w)), phrase = plain.join(' ');
    const text = plain.length > 1 && groups.some(group => group.includes(phrase)) ?
      [alternatives(phrase, groups)] : plain.map(w => alternatives(w, groups));
    const result = new Map<number, number>();
    for (const p of all) {
      const doc = docs.get(p.id);
      if (!doc) continue;
      let points = 0;
      for (const n of numeric) {
        if (doc.codes.some(c => c.startsWith(n))) points += 2;
        else if (doc.codes.some(c => c.includes(n))) points += .5;
        else { points = -1; break; }
      }
      if (points < 0) continue;
      for (const options of text) {
        const weight = score(doc, options);
        if (!weight) { points = 0; break; }
        points += weight;
      }
      if (points > 0) result.set(p.id, points);
    }
    return result.size ? result : null;
  }
  return { exact, rank, parse };
}
