// The feed supplies literal names and values. Only short opaque IDs are
// stored in preferences or sent in filter URLs.
import { createHash } from 'node:crypto';
import C from '../src/catalog.js';
import { features } from './catalogView.mts';
import type { SearchRow } from './catalogSearchIndex.mts';

type Pair = readonly [name: string, value: string];
type Item = SearchRow & {
  variant_group?: number | null;
  features: readonly Pair[];
  xmlCatalog?: { path: string[]; features: Pair[]; vendor?: string } | null;
};
type Product = Pick<Item, 'id' | 'category' | 'brand'>;
type Link = { label: string; params: URLSearchParams };
type Metadata = { kind?: 'dept' | 'section' | 'param' | 'vendor' | undefined; level?: number | undefined };
type Preference = { key: string; enabled?: boolean; detail?: boolean; highlight?: boolean };
type Layout = {
  key: string;
  enabled: boolean;
  view: 'list' | 'chips' | 'slider';
  order: keyof typeof C.VALUE_ORDERS;
  limit: number;
  hideEmpty: boolean;
  manual?: string[];
};
type Group = Metadata & Layout & {
  label: string; canDetail: boolean; detail: boolean; highlight: boolean; canFilter: boolean;
  count: number; valuesCount: number; example: string;
};
type Standard = ReturnType<typeof C.facetsOf>;
type Dynamic = {
  byId: Map<number, string[]>;
  tokens: Map<string, [string]>;
  names: Map<string, string>;
};
type Definition = {
  label: string;
  of: (base: Standard | null, p: Product) => (string | undefined | null)[];
  name?: (value: string) => string | undefined;
  allowed?: (code: string, includeManual?: boolean) => boolean;
};
type Trait = Pick<Required<Definition>, 'label' | 'allowed'> & {
  of: (base: Standard | null, p: Product) => string[];
  name: (code: string) => string;
};
type Defs = Record<string, Definition>;
type Filters = { brand?: string[]; qs?: string; filterDefs?: Defs; [key: string]: unknown };
type Counts = Record<string, Map<string, number>>;
const selected = (filters: Filters, key: string): readonly string[] => {
  const values = filters[key];
  return Array.isArray(values) ? values : [];
};

const builtins: Readonly<Record<string, Definition>> = C.FILTERS;
const categoryNames: Readonly<Record<string, string>> = C.CATEGORIES;

const clean = (s: string) => s.normalize('NFC').trim().replace(/\s+/gu, ' ');
const normalized = (s: string) => clean(s).toLowerCase().replaceAll('ё', 'е');
const token = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const builtin = new Map(C.FILTER_KEYS.map(key => [normalized(builtins[key]!.label), key]));
export function featureKey(label: string) {
  const name = normalized(label);
  return builtin.get(name) || 'fx_' + token(name);
}

// Legacy search still interprets typed phrases using the old search index.
// Neither its inferred attributes nor these sanitised rows define XML filters.
export function publicFeatures(p: Parameters<typeof features>[0]): Pair[] {
  return features(p).filter((pair): pair is Pair => typeof pair[0] === 'string' && typeof pair[1] === 'string')
    .map(([name, value]) => {
      const key = builtin.get(normalized(name));
      return [key ? builtins[key]!.label : clean(name), clean(value)];
    });
}

function stats(label: string, meta?: Metadata) {
  return { label, products: new Set<string>(), values: new Map<string, string>(), canDetail: false, ...meta };
}
// Only the old database stores lists inside a single comma-separated field.
const split = (value: string) => value.split(/;|(?<!\d),|,(?!\d)/u).map(v => v.trim()).filter(Boolean);

export function create(docs: readonly Item[], pricedCount: number, config: Layout[]) {
  const xml = docs.some(p => Object.hasOwn(p, 'xmlCatalog'));
  const details = new Map<number, Pair[]>();
  const standard = new Map<number, Standard>();
  const labels = new Map<string, string>();
  const dynamic = new Map<string, Dynamic>();
  const info = new Map(xml ? [] : C.FILTER_KEYS.map(key => [key, stats(builtins[key]!.label)]));
  const levels: string[] = [], aliases = new Map<string, string>();
  function register(key: string, label: string, meta?: Metadata) {
    info.set(key, stats(label, meta));
    dynamic.set(key, { byId: new Map(), tokens: new Map(), names: new Map() });
  }
  if (xml) {
    // The depth comes entirely from the supplier's category tree.
    let depth = 0;
    for (const p of docs) depth = Math.max(depth, p.xmlCatalog?.path?.length || 0);
    for (let level = 0; level < depth; level++) {
      const label = level === 0 ? 'Категория' : level === 1 ? 'Подкатегория' : 'Подкатегория · ' + (level + 1);
      const key = featureKey(label);
      register(key, label, { kind: level ? 'section' : 'dept', level });
      levels.push(key);
    }
    if (levels[0]) aliases.set('category', levels[0]);
  }
  function named(label: string, published: boolean, kind?: 'param' | 'vendor') {
    const previous = labels.get(label);
    if (previous) return previous;
    const old = featureKey(label);
    // XML names that collide with legacy search keys, category headings,
    // or a differently spelt parameter must remain separate literal fields.
    const key = xml && (builtin.has(normalized(label)) || info.has(old))
      ? 'fx_' + token('param\0' + label) : old;
    if (!published) return key;
    labels.set(label, key);
    if (!info.has(key)) register(key, label, xml ? { kind } : undefined);
    if (xml && old !== key && !aliases.has(old) && !info.has(old)) aliases.set(old, key);
    return key;
  }
  function collect(p: Item, priced: boolean) {
    // All XML rows have passed the pack allow-list. Legacy database-only
    // attributes of a manual pack still belong to the picker, not the feed.
    const published = xml || priced;
    const id = (p.variant_group ?? 0) > 0 ? 'g' + p.variant_group : 'p' + p.id;
    const base = C.facetsOf(p);
    standard.set(p.id, base);
    function add(key: string, raw: string, detail: boolean) {
      const field = info.get(key);
      if (!field) return;
      if (published && detail) field.canDetail = true;
      const facet = dynamic.get(key);
      if (!facet) return;
      if (published) field.products.add(id);
      const parts = xml || raw.length > 240 ? [raw] : split(raw);
      let options = facet.byId.get(p.id);
      for (const value of parts) {
        const identity = xml ? value : normalized(value);
        let single = facet.tokens.get(identity);
        if (!single) {
          const code = token(key + '\0' + identity);
          single = [code];
          facet.tokens.set(identity, single);
          facet.names.set(code, value);
        }
        const [code] = single;
        if (priced) field.values.set(code, facet.names.get(code)!);
        if (!options) options = single;
        else if (!options.includes(code)) options = options.concat(code);
      }
      if (options) facet.byId.set(p.id, options);
    }
    if (xml) {
      const source = p.xmlCatalog, pairs = source?.features || [];
      if (published) details.set(p.id, pairs);
      if (!source) return;
      for (const [level, value] of (source.path || []).entries()) add(levels[level]!, value, false);
      for (const [name, value] of pairs) {
        const key = named(name, published, 'param');
        if (published) info.get(key)!.kind = 'param';
        add(key, value, true);
      }
      if (source.vendor && !pairs.some(([name]) => name === 'Бренд')) {
        add(named('Бренд', published, 'vendor'), source.vendor, false);
      }
      return;
    }
    if (published) {
      for (const [key, def] of Object.entries(builtins)) {
        const field = info.get(key)!;
        for (const value of def.of(base, p)) if (value) {
          field.products.add(id);
          field.values.set(value, def.name?.(value) || value);
        }
      }
    }
    for (const [name, value] of p.features) add(named(name, published), value, true);
  }
  docs.forEach((p, i) => collect(p, i < pricedCount));

  const defaults = (xml ? [] : config).concat([...dynamic.keys()].map((key): Layout => ({
    key, enabled: xml, view: xml ? 'chips' : 'list', order: 'alpha', limit: xml && levels.includes(key) ? 0 : 6, hideEmpty: true
  })));
  const base = new Map<string, Group>(), traits = new Map<string, Trait>();
  for (const cfg of defaults) {
    const { key } = cfg;
    const { label, kind, level, canDetail, products, values } = info.get(key)!;
    const facet = dynamic.get(key);
    const choices = xml && facet ? facet.names : values;
    const canFilter = !facet || choices.size > 0;
    const example = Array.from((values.size ? values : choices).values()).slice(0, 3).join(', ').slice(0, 100);
    base.set(key, {
      ...cfg, label, canDetail, detail: canDetail, highlight: false,
      canFilter, count: products.size, valuesCount: choices.size, example, ...(xml && { kind, level })
    });
    if (facet && canFilter) {
      const { byId, names } = facet;
      traits.set(key, {
        label, of: (_, p) => byId.get(p.id) || [], name: code => names.get(code)!,
        allowed: (code, includeManual) => includeManual ? names.has(code) : values.has(code)
      });
    }
  }
  let ordered: Group[], defs: Defs;
  function configure(rows: readonly Preference[]) {
    const remaining = new Map(base);
    ordered = [];
    defs = { ...C.FILTERS };
    const recorded = new Set(rows.map(r => r?.key));
    for (const row of rows) {
      const replacement = aliases.get(row?.key);
      const key = replacement && !recorded.has(replacement) ? replacement : row?.key;
      const cfg = remaining.get(key);
      if (!cfg) continue;
      remaining.delete(key);
      const enabled = cfg.canFilter && (typeof row.enabled === 'boolean' ? row.enabled : cfg.enabled);
      const detail = cfg.canDetail && row.detail !== false;
      ordered.push({ ...cfg, enabled, detail, highlight: row.highlight === true && (enabled || detail) });
    }
    ordered.push(...remaining.values());
    for (const group of ordered) {
      const trait = traits.get(group.key);
      if (group.enabled && trait) defs[group.key] = trait;
    }
  }
  function visibleGroups(f: Filters) {
    return ordered.filter(group => {
      if (!group.enabled) return false;
      if (!xml || f.filterDefs || group.kind !== 'section') return true;
      return levels.slice(0, group.level).every(key => !defs[key] || selected(f, key).length);
    });
  }
  function departmentOptions(subset: readonly Product[], applied: Filters & { filterDefs: Defs }, facets: Counts) {
    if (!xml) return;
    // Switching tree nodes resets descendant selections and parameters.
    // Count each available sibling using only its ancestors and search text.
    const active = Object.keys(defs).filter(key => selected(applied, key).length);
    for (const [level, key] of levels.entries()) {
      if (!defs[key]) continue;
      const retained = active.filter(k => !traits.has(k) || levels.slice(0, level + 1).includes(k));
      if (retained.length < active.length) {
        const filterDefs = Object.fromEntries([...retained, key].map(k => [k, applied.filterDefs[k]]));
        // The shared JS matcher creates one Map per requested definition.
        const counts = C.filterProducts(subset, { ...applied, filterDefs }).facets as Counts;
        facets[key] = counts[key]!;
      }
      if (!selected(applied, key).length) break;
    }
  }
  const brandKey = xml ? labels.get('Бренд') : undefined, brandField = brandKey ? traits.get(brandKey) : undefined;
  function productNavigation(p: Product) {
    const categories: Link[] = [], path = new URLSearchParams();
    const result: { categories: Link[]; brand: Link | null } = { categories, brand: null };
    if (!xml) {
      if (ordered.some(g => g.key === 'category' && g.enabled) && p.category && Object.hasOwn(C.CATEGORIES, p.category)) {
        categories.push({ label: categoryNames[p.category]!, params: new URLSearchParams({ category: p.category }) });
      }
      if (p.brand) result.brand = { label: p.brand, params: new URLSearchParams({ brand: p.brand }) };
      return result;
    }
    if (!details.has(p.id)) return result;
    // A repeated child name is only meaningful under its complete parent
    // path. Never skip a hidden parent and link to a different branch.
    for (const key of levels) {
      const def = defs[key] && traits.get(key);
      if (!def) break;
      const value = def.of(null, p)[0];
      if (!value) break;
      path.set(key, value);
      categories.push({ label: def.name(value), params: new URLSearchParams(path) });
    }
    const code = brandField?.of(null, p)[0];
    if (code && brandField && brandKey) {
      const label = brandField.name(code);
      if (label) result.brand = { label, params: new URLSearchParams(defs[brandKey] ? { [brandKey]: code } : { brand: label }) };
    }
    return result;
  }
  // The smart parser returns names, whereas an XML checkbox posts a
  // literal feed code. Canonicalise once, before counting and rendering,
  // so removing the checked option cannot leave a hidden brand constraint.
  function brandCodes(f: Filters, includeManual?: boolean) {
    if (!brandField || !brandKey || !f.brand?.length) return null;
    const { tokens } = dynamic.get(brandKey)!;
    const codes: string[] = [];
    for (const label of f.brand) {
      const code = tokens.get(label)?.[0];
      if (code === undefined || !brandField.allowed(code, includeManual)) return null;
      codes.push(code);
    }
    return codes;
  }
  function storefrontFilters(f: Filters, includeManual?: boolean) {
    if (!brandKey || !defs[brandKey]) return f;
    const codes = brandCodes(f, includeManual);
    if (!codes) return f;
    return { ...f, brand: [], [brandKey]: [...new Set([...selected(f, brandKey), ...codes])] };
  }
  function searchDefs(f: Filters, includeManual?: boolean): Defs {
    // A hidden brand filter still allows a direct brand link via the old
    // brand query key. Match the XML label, never the possibly stale DB one.
    if (!brandField || f.qs || !brandCodes(f, includeManual)) return defs;
    return { ...defs, brand: { ...C.FILTERS.brand, of: (_, p) => brandField.of(_, p).map(brandField.name) } };
  }
  configure([]);
  function settings() {
    return ordered.map(({ key, label, enabled, highlight, detail, canDetail, canFilter, count, valuesCount, example, kind, level }) =>
      ({ key, label, enabled, highlight, detail, canDetail, canFilter, count, valuesCount, example, ...(xml && { kind, level }) }));
  }
  function parse(params: URLSearchParams, f: Filters, desk: boolean, includeManual?: boolean) {
    // Also preserve product links shared before the filter was hidden.
    if (!desk && brandField && brandKey && !defs[brandKey]) {
      const saved = params.getAll(brandKey).filter(code => brandField.allowed(code, includeManual));
      if (saved.length) f.brand = [...new Set(saved)].slice(0, 30).map(brandField.name);
    }
    for (const [key, def] of Object.entries(defs)) {
      const { allowed } = def;
      if (!allowed) continue;
      const max = !desk && levels.includes(key) ? 1 : 30;
      f[key] = [...new Set(params.getAll(key).filter(v => allowed(v, desk || includeManual)))].slice(0, max);
    }
    if (!desk) for (const [level, key] of levels.entries()) {
      if (f[key] && levels.slice(0, level).some(k => defs[k] && !selected(f, k).length)) f[key] = [];
    }
    return f;
  }
  return {
    settings, configure, parse, standard, details, labels, visibleGroups, departmentOptions, productNavigation, storefrontFilters, searchDefs, xml,
    get defs() { return defs }, get filters() { return ordered }
  };
}
