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

// Возраст: из характеристики, а если её нет — из названия.
function ageOf(p) {
  const n = (p.name || '').toLowerCase();
  if (/щен|котят|беремен|кормящ/.test(n)) return 'Для щенков и котят';
  const f = feature(p, 'Возраст');
  if (f) return f;
  if (/взросл/.test(n)) return 'Для взрослых';
  return 'Для всех возрастов';
}

function tastesOf(p) {
  const f = feature(p, 'Вкус');
  if (!f) return [];
  return f.split(',').map(s => s.trim()).filter(Boolean)
    .map(s => (/^с /i.test(s) ? s : 'с ' + s)).map(s => 'С' + s.slice(1).toLowerCase());
}

// Полный набор полей для фильтрации одного товара.
function facetsOf(p) {
  return { pet: p.pet || petOf(p), category: p.category || categoryOf(p), age: ageOf(p), tastes: tastesOf(p), pack: p.pack || null };
}

const SORTS = { popular: 'Сначала популярные', cheap: 'Сначала дешевле', expensive: 'Сначала дороже', name: 'По названию' };

// Фильтрация и подсчёт вариантов. f: { q, pet, category, age, taste, pack, sort } — массивы для множественного выбора.
function filterProducts(all, f) {
  const items = all.map(p => ({ ...p, facets: facetsOf(p) }));
  const q = (f.q || '').toLowerCase().trim();
  const words = q ? q.split(/\s+/) : [];
  const match = (p, skip) => {
    const x = p.facets;
    if (words.length) {
      const hay = `${p.brand} ${p.name} ${p.pack || ''} ${p.sku || ''} ${x.tastes.join(' ')}`.toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    if (skip !== 'pet' && f.pet.length && !f.pet.includes(x.pet)) return false;
    if (skip !== 'category' && f.category.length && !f.category.includes(x.category)) return false;
    if (skip !== 'age' && f.age.length && !f.age.includes(x.age)) return false;
    if (skip !== 'taste' && f.taste.length && !x.tastes.some(t => f.taste.includes(t))) return false;
    if (skip !== 'pack' && f.pack.length && !f.pack.includes(x.pack)) return false;
    return true;
  };
  // Счётчики для каждого фильтра считаем с учётом остальных выбранных фильтров.
  const count = (key, valuesOf) => {
    const m = new Map();
    for (const p of items) if (match(p, key)) for (const v of valuesOf(p)) if (v) m.set(v, (m.get(v) || 0) + 1);
    return m;
  };
  const facets = {
    pet: count('pet', p => [p.facets.pet]),
    category: count('category', p => [p.facets.category]),
    age: count('age', p => [p.facets.age]),
    taste: count('taste', p => p.facets.tastes),
    pack: count('pack', p => [p.facets.pack]),
  };
  // Варианты, которых нет совсем, тоже показываем (с нулём), чтобы список не прыгал.
  for (const [key, valuesOf] of [['pet', p => [p.facets.pet]], ['category', p => [p.facets.category]], ['age', p => [p.facets.age]], ['taste', p => p.facets.tastes], ['pack', p => [p.facets.pack]]]) {
    for (const p of items) for (const v of valuesOf(p)) if (v && !facets[key].has(v)) facets[key].set(v, 0);
  }
  const list = items.filter(p => match(p));
  const by = {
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
  return {
    q: String(query.q || '').slice(0, 100),
    pet: arr(query.pet), category: arr(query.category), age: arr(query.age), taste: arr(query.taste), pack: arr(query.pack),
    sort: SORTS[query.sort] ? query.sort : 'popular',
  };
}

// Числовой размер фасовки для порядка «от меньшей к большей»: «1,5 кг» → 1500, «12 × 400 г» → 4800, «20 л (8 кг)» → 20000.
function packSize(pack) {
  const s = String(pack || '').toLowerCase().replace(',', '.');
  const m = s.match(/([\d.]+)\s*(кг|г|л|мл|шт)/);
  if (!m) return Infinity;
  let n = parseFloat(m[1]) * ({ кг: 1000, л: 1000 }[m[2]] || 1);
  const times = s.match(/(\d+)\s*[x×х]\s*[\d.]+|[\d.]+\s*(?:г|мл)\s*[x×х]\s*(\d+)/);
  if (times) n *= Number(times[1] || times[2]) || 1;
  return n;
}
const byPack = (a, b) => packSize(a.pack) - packSize(b.pack) || a.price - b.price || a.id - b.id;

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

module.exports = { PETS, CATEGORIES, SORTS, petOf, categoryOf, facetsOf, filterProducts, parseFilters, feature, packSize, byPack, groupVariants, suggestGroups };
