// Классификация товаров и фильтры магазина. Работает по названию и характеристикам,
// поэтому подойдёт и для товаров из будущей XML-выгрузки.

const PETS = { dog: 'Собаки', cat: 'Кошки' };
const CATEGORIES = {
  dry: 'Сухой корм', wet: 'Влажный корм', treats: 'Лакомства', litter: 'Наполнители', supplements: 'Витамины и добавки', other: 'Другое',
};

const feature = (p, name) => {
  const f = (p.features || []).find(([n]) => n === name);
  return f ? f[1] : null;
};

function petOf(p) {
  const n = (p.name || '').toLowerCase();
  if (/кош|кот/.test(n)) return 'cat';
  if (/соб|щен/.test(n)) return 'dog';
  return null;
}

function categoryOf(p) {
  const s = `${feature(p, 'Тип корма') || ''} ${feature(p, 'Тип товара') || ''} ${p.name || ''}`.toLowerCase();
  if (/лакомств/.test(s)) return 'treats';
  if (/влажн|консерв|пауч/.test(s)) return 'wet';
  if (/сух/.test(s)) return 'dry';
  return 'other';
}

// Возраст: из характеристики (там может быть несколько значений через запятую), а если её нет — из названия.
function agesOf(p) {
  const f = feature(p, 'Возраст');
  if (f) return [...new Set(f.split(',').map(s => s.trim()).filter(Boolean).map(s => s[0].toUpperCase() + s.slice(1)))];
  const n = (p.name || '').toLowerCase();
  if (/щен|котят|беремен|кормящ/.test(n)) return ['Для щенков и котят'];
  if (/взросл/.test(n)) return ['Для взрослых'];
  return ['Для всех возрастов'];
}

function tastesOf(p) {
  const f = feature(p, 'Вкус');
  if (!f) return [];
  return f.split(',').map(s => s.trim()).filter(Boolean)
    .map(s => (/^с /i.test(s) ? s : 'с ' + s)).map(s => 'С' + s.slice(1).toLowerCase());
}

// Полный набор полей для фильтрации одного товара.
function facetsOf(p) {
  return { pet: p.pet || petOf(p), category: p.category || categoryOf(p), brand: p.brand || null,
    ages: agesOf(p), tastes: tastesOf(p), pack: p.pack || null };
}

// Все фильтры магазина. Порядок, вид и видимость настраиваются в админке (FILTER_DEFAULTS — как без настроек).
const FILTERS = {
  category: { label: 'Тип товара', of: x => [x.category], name: v => CATEGORIES[v] || v, fixed: Object.keys(CATEGORIES) },
  brand: { label: 'Бренд', of: x => [x.brand] },
  pet: { label: 'Для кого', of: x => [x.pet], name: v => PETS[v] || v, fixed: Object.keys(PETS) },
  age: { label: 'Возраст', of: x => x.ages },
  taste: { label: 'Вкус', of: x => x.tastes },
  pack: { label: 'Фасовка', of: x => [x.pack], size: true },
};
const FILTER_KEYS = Object.keys(FILTERS);
const FILTER_DEFAULTS = [
  { key: 'category', enabled: true, view: 'list', order: 'auto', limit: 0, hideEmpty: false },
  { key: 'brand', enabled: true, view: 'list', order: 'auto', limit: 6, hideEmpty: true },
  { key: 'pet', enabled: true, view: 'list', order: 'auto', limit: 0, hideEmpty: false },
  { key: 'age', enabled: true, view: 'list', order: 'auto', limit: 6, hideEmpty: true },
  { key: 'taste', enabled: true, view: 'list', order: 'count', limit: 6, hideEmpty: true },
  { key: 'pack', enabled: true, view: 'slider', order: 'size', limit: 12, hideEmpty: true },
];
const VALUE_ORDERS = { auto: 'Автоматически', alpha: 'По алфавиту', count: 'Больше товаров — выше', size: 'По весу/объёму', manual: 'Свой порядок' };

// Настройки из админки поверх значений по умолчанию; новые фильтры добавляются в конец.
function filterConfig(saved) {
  let list = [];
  try { list = Array.isArray(saved) ? saved : JSON.parse(saved || '[]'); } catch { list = []; }
  const out = [];
  for (const c of list) {
    if (!FILTERS[c.key] || out.some(o => o.key === c.key)) continue;
    const d = FILTER_DEFAULTS.find(x => x.key === c.key);
    out.push({ ...d, ...c, manual: Array.isArray(c.manual) ? c.manual.map(String) : [] });
  }
  for (const d of FILTER_DEFAULTS) if (!out.some(o => o.key === d.key)) out.push({ ...d, manual: [] });
  return out;
}

// Порядок значений внутри фильтра.
const filterCollator = new Intl.Collator('ru', { numeric: true });
function orderValues(key, values, counts, cfg, def = FILTERS[key]) {
  const alpha = (a, b) => filterCollator.compare(def.name ? def.name(a) : a, def.name ? def.name(b) : b);
  const size = (a, b) => sortSize(a) - sortSize(b) || alpha(a, b);
  const count = (a, b) => (counts.get(b) || 0) - (counts.get(a) || 0) || alpha(a, b);
  const mode = cfg.order === 'auto' ? (def.fixed ? 'fixed' : def.size ? 'size' : 'alpha') : cfg.order;
  const v = [...values];
  if (mode === 'fixed') return [...def.fixed.filter(x => v.includes(x)), ...v.filter(x => !def.fixed.includes(x)).sort(alpha)];
  if (mode === 'manual') {
    const pos = new Map(cfg.manual.map((x, i) => [x, i]));
    return v.sort((a, b) => (pos.has(a) ? pos.get(a) : 1e6) - (pos.has(b) ? pos.get(b) : 1e6) || alpha(a, b));
  }
  return v.sort({ size, count, alpha }[mode] || alpha);
}

const SORTS = { relevance: 'Подходящие', popular: 'Популярные', cheap: 'Дешевле', expensive: 'Дороже', name: 'По названию' };

// Фильтрация и подсчёт вариантов. f: { q, sort, <ключ фильтра>: [значения] }.
function filterProducts(all, f, { withFacets = true } = {}) {
  const items = all.map(p => (p.facets ? p : { ...p, facets: facetsOf(p) })); // в кэше магазина facets уже посчитаны
  // f.rank — результат умного поиска (id → насколько подходит); без него — простой поиск по вхождению слов.
  const q = f.rank ? '' : (f.q || '').toLowerCase().trim();
  const words = q ? q.split(/\s+/) : [];
  const defs = f.filterDefs || FILTERS;
  const keys = Object.keys(defs);
  const active = keys.filter(k => f[k]?.length);
  // Одинаковая фасовка встречается у десятков товаров и участвует в счётчиках каждого фильтра.
  const weightMatch = new Map(), volumeMatch = new Map();
  const match = (p, skip) => {
    const x = p.facets;
    if (f.rank && !f.rank.has(p.id)) return false;
    if ((f.pmin && p.price < f.pmin) || (f.pmax && p.price > f.pmax)) return false;
    if (words.length) {
      const hay = `${p.brand} ${p.name} ${p.pack || ''} ${p.sku || ''} ${p.barcode || ''} ${x.tastes.join(' ')}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    if (f.vml) {
      if (!volumeMatch.has(p.pack)) volumeMatch.set(p.pack, packMeasures(p.pack).volume.includes(f.vml));
      if (!volumeMatch.get(p.pack)) return false;
    }
    if (skip !== 'pack' && (f.wmin || f.wmax)) {
      if (!weightMatch.has(p.pack)) weightMatch.set(p.pack, inWeight(p.pack, f.wmin, f.wmax));
      if (!weightMatch.get(p.pack)) return false;
    }
    for (const k of active) {
      if (k === skip) continue;
      if (!defs[k].of(x,p).some(v => f[k].includes(v))) return false;
    }
    return true;
  };
  // Счётчики для каждого фильтра считаем с учётом остальных выбранных фильтров.
  const facets = {};
  if (withFacets) for (const k of keys) {
    const m = new Map();
    // The club displays a card per variant group. Count each group once
    // per value, but still match all active constraints on the same SKU.
    const groups = new Map();
    for (const p of items) {
      const values = defs[k].of(p.facets,p);
      const matches = match(p,k);
      for (const v of values) {
        if (!v) continue;
        if (!m.has(v)) m.set(v,0);
        if (!matches) continue;
        if (f.filterDefs && p.variant_group) {
          if (!groups.has(v)) groups.set(v,new Set());
          if (groups.get(v).has(p.variant_group)) continue;
          groups.get(v).add(p.variant_group);
        }
        m.set(v,m.get(v)+1);
      }
    }
    facets[k] = m;
  }
  const list = items.filter(p => match(p));
  const by = {
    relevance: (a, b) => (f.rank ? (f.rank.get(b.id) || 0) - (f.rank.get(a.id) || 0) : 0) || (b.sold || 0) - (a.sold || 0) || a.id - b.id,
    popular: (a, b) => (b.sold || 0) - (a.sold || 0) || a.sort - b.sort || a.id - b.id,
    cheap: (a, b) => a.price - b.price,
    expensive: (a, b) => b.price - a.price,
    name: (a, b) => a.name.localeCompare(b.name, 'ru'),
  };
  const sorter = by[f.sort] || by.popular;
  list.sort((a, b) => (b.in_stock === false ? 0 : 1) - (a.in_stock === false ? 0 : 1) || sorter(a, b)); // нет в наличии — в конце
  return { list, facets };
}

function parseFilters(query) {
  const arr = (v) => (Array.isArray(v) ? v : v ? [v] : []).map(String).filter(Boolean).slice(0, 30);
  const q = String(query.q || '').slice(0, 100).trim();
  // «Подходящие» — только когда есть текст поиска; это и порядок по умолчанию для поиска
  const sort = SORTS[query.sort] && (query.sort !== 'relevance' || q) ? query.sort : (q ? 'relevance' : 'popular');
  const f = { q, qs: String(query.qs || '').slice(0, 100), fix: query.fix === '1', sort };
  for (const k of FILTER_KEYS) f[k] = arr(query[k]);
  const g = (v) => { const n = Math.round(Number(v)); return n > 0 && n < 1e7 ? n : 0; };
  const measure = v => Number(v) > 0 && Number(v) < 1e7 ? roundSize(Number(v)) : 0;
  f.wmin = measure(query.wmin); f.wmax = measure(query.wmax);
  f.vml = measure(query.vml);
  f.pmin = g(query.pmin); f.pmax = g(query.pmax);
  return f;
}

// Вес и объём храним раздельно, в граммах и миллилитрах.
const roundSize = n => Math.round(n * 1000) / 1000;
function fmtWeight(g) {
  return String(g < 1000 ? g : g / 1000).replace('.', ',') + (g < 1000 ? ' г' : ' кг');
}
function fmtVolume(ml) {
  return String(ml < 1000 ? ml : ml / 1000).replace('.', ',') + (ml < 1000 ? ' мл' : ' л');
}

function packMeasures(pack) {
  let s = String(pack || '').trim().toLowerCase().replace(/(\d),(\d)/g, '$1.$2').replace(/[х×]/g, 'x');
  const result = { weight: [], volume: [] };
  // Разбираем только явную фасовку. Цифры внутри дозировки «1 табл/10-25 кг»
  // и диапазоны веса питомца не описывают массу содержимого.
  const wrapper = s.match(/^\d+\s*(?:упаковка|уп\.?|пипетка)\s*\(([^()]+)\)$/);
  if (wrapper) s = wrapper[1];
  const prefix = s.match(/^(\d+)\s*(?:(?:шт|пипетк[аи]|пип|флак)\.?\s*)?(?:x|по)\s*/);
  if (prefix) s = s.slice(prefix[0].length);
  const primary = s.match(/^(\d+(?:\.\d+)?)\s*(кг|гр?|мл|л)(?=$|x\s*\d|[^\p{L}\d/])/u);
  if (!primary) return result;
  const tail = s.slice(primary[0].length).trim();
  if (/^[-–—/]/.test(tail)) return result;
  const suffix = tail.match(/^x\s*(\d+)(?:\s*\+\s*(\d+))?(?![\d.,])/);
  const count = prefix ? Number(prefix[1]) : suffix ? Number(suffix[1]) + Number(suffix[2] || 0) : 1;
  function add([, number, unit]) {
    const key = unit === 'л' || unit === 'мл' ? 'volume' : 'weight';
    const size = roundSize(Number(number) * (unit === 'кг' || unit === 'л' ? 1000 : 1));
    if (size > 0 && Number.isFinite(size * count) && count > 0 && !result[key].length) result[key] = [size, roundSize(size * count)];
  }
  add(primary);
  // Наполнители с двумя единицами, например «10 л (8,7 кг)».
  const secondary = tail.match(/^\(\s*(\d+(?:\.\d+)?)\s*(кг|гр?|мл|л)\s*\)$/);
  if (secondary) add(secondary);
  return result;
}

function weightStops(items) {
  return [...new Set(items.flatMap(p => packMeasures(p.pack).weight))].sort((a, b) => a - b);
}
const unitSize = pack => packMeasures(pack).weight[0] ?? Infinity;
const packSize = pack => packMeasures(pack).weight[1] ?? Infinity;
function sortSize(pack) {
  const { weight, volume } = packMeasures(pack);
  return weight[1] ?? volume[1] ?? Number(String(pack).match(/^(\d+)\s*шт/i)?.[1] ?? Infinity);
}
// Набор попадает в диапазон и по весу одной штуки, и по весу всей упаковки.
function inWeight(pack, min, max) {
  return packMeasures(pack).weight.some(w => (!min || w >= min) && (!max || w <= max));
}
const byPack = (a, b) => sortSize(a.pack) - sortSize(b.pack) || a.price - b.price || a.id - b.id;

// Варианты одного товара (разные фасовки) — одна карточка. list — уже отфильтрованный и отсортированный
// список, all — все активные товары. Карточка встаёт на место первого подошедшего варианта и
// открывается на нём; в переключателе — все фасовки группы.
function groupVariants(list, all) {
  const members = new Map();
  for (const p of all) if (p.variant_group) {
    if (!members.has(p.variant_group)) members.set(p.variant_group, []);
    members.get(p.variant_group).push(p);
  }
  const seen = new Set(), out = [];
  for (const p of list) {
    const g = p.variant_group && members.get(p.variant_group);
    if (!g || g.length < 2) { out.push(p); continue; }
    if (seen.has(p.variant_group)) continue;
    seen.add(p.variant_group);
    const variants = [...g].sort(byPack);
    out.push({ ...p, variants, in_stock: variants.some(v => v.in_stock !== false) });
  }
  return out;
}

// Подсказки для объединения: тот же бренд и то же название, но разная фасовка.
function suggestGroups(products) {
  const m = new Map();
  for (const p of products) {
    const k = `${p.brand}\u0000${String(p.name).toLowerCase().replace(/\s+/g, ' ').trim()}`;
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(p);
  }
  return [...m.values()].filter(g => g.length > 1 && !(g[0].variant_group && g.every(p => p.variant_group === g[0].variant_group)))
    .map(g => g.sort(byPack));
}

module.exports = {
  PETS, CATEGORIES, SORTS, petOf, categoryOf, facetsOf, filterProducts, parseFilters, feature, packSize, byPack, groupVariants, suggestGroups,
  FILTERS, FILTER_KEYS, FILTER_DEFAULTS, VALUE_ORDERS, filterConfig, orderValues, fmtWeight, fmtVolume, weightStops, unitSize, inWeight,
};
