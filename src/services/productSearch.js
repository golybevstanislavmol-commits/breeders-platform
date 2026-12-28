// Одинаковый разбор запроса и порядок позиций для витрины и подбора в заказ.
// Витрина объединяет результаты в карточки уже после поиска. При подборе
// нужны только совпавшие фасовки, без остальных товаров той же группы.
const C = require('../catalog');
const SEARCH = require('../search');

const popular = new WeakMap();
const filters = ['category', 'brand', 'pet', 'age', 'taste'];
const bounds = ['wmin', 'wmax', 'vml', 'pmin', 'pmax'];
const hasBounds = f => bounds.some(k => f[k]);

// Дефисы, пробелы и даже «кг» могут быть частью артикула. Прямое
// совпадение проверяем до разбора и до завершения индексации новых товаров.
const codes = new WeakMap();
function byCode(all, q) {
  if (!codes.has(all)) {
    const index = new Map();
    for (const p of all) for (const code of [p.sku, p.barcode]) {
      const key = SEARCH.norm(code).trim();
      if (!key) continue;
      if (!index.has(key)) index.set(key, new Map());
      index.get(key).set(p.id, 1);
    }
    codes.set(all, index);
  }
  return codes.get(all).get(SEARCH.norm(q));
}

async function select(all, f, withFacets) {
  const plain = f.sort === 'popular' && !f.q && !hasBounds(f) && !Object.keys(f.filterDefs || C.FILTERS).some(k => f[k]?.length);
  if (plain && popular.has(all)) return popular.get(all);
  let rank = f.q && byCode(all, f.q);
  if (f.q && !rank) {
    try { rank = await SEARCH.match(f.q); }
    catch (e) { console.error('search', e.message); } // Остаётся поиск по словам в каталоге.
  }
  // Если индекс ещё пуст, остаются название, фрагмент артикула или штрихкода.
  const result = C.filterProducts(all, rank?.size ? { ...f, rank } : f, { withFacets: plain || withFacets });
  if (plain) popular.set(all, result);
  return result;
}

// Запрос из строки поиска разбирается один раз. Фильтры из готовой ссылки
// (qs), подгрузка и счётчик уже содержат результат разбора.
async function searchCatalog(all, f, { interpret = true, withFacets = false } = {}) {
  const run = async (request, smart = false) => ({
    ...await select(all, request, withFacets && !smart), f: request, smart,
  });
  if (!f.q || !interpret || byCode(all, f.q)) return run(f);

  const q = SEARCH.norm(f.q);
  const parsed = SEARCH.parseQuery(f.q, all);
  const pf = parsed.filters;
  const merged = { ...f, q: parsed.rest, sort: 'relevance' };
  for (const k of filters) if (pf[k]) merged[k] = [...new Set([...(f[k] || []), ...pf[k]])];
  for (const k of bounds) if (pf[k]) merged[k] = pf[k];
  if (!parsed.rest) merged.sort = f.sort === 'relevance' ? 'popular' : f.sort;
  const same = !Object.keys(pf).length && parsed.rest === q.replace(/\s+/g, ' ');
  if (!same) {
    const result = await run(merged, true);
    // В запасном текстовом запросе уже нет чисел с единицами измерения.
    // Нельзя потерять запрошенную фасовку или бюджет при пустой выдаче.
    if (result.list.length || hasBounds(pf)) {
      return { ...result, parsed, fix: parsed.notes.length > 0 };
    }
  }
  const original = await run(f);
  if (!same && !original.list.length && parsed.corrected && parsed.corrected !== q) {
    const corrected = await run({ ...f, q: parsed.corrected }, true);
    if (corrected.list.length) return { ...corrected, parsed, fix: true };
  }
  return { ...original, parsed };
}

// Кэш группировки живёт столько же, сколько отфильтрованный список каталога.
const groups = new WeakMap();
function cardsFor(list, all) {
  if (!groups.has(list)) groups.set(list, C.groupVariants(list, all));
  return groups.get(list);
}

function interpretation(f) {
  const parts = [];
  for (const key of filters) {
    for (const v of f[key] || []) parts.push(C.FILTERS[key].name?.(v) || v);
  }
  if (f.wmin) parts.push(f.wmin === f.wmax ? C.fmtWeight(f.wmin) : 'от ' + C.fmtWeight(f.wmin));
  if (f.wmax && f.wmax !== f.wmin) parts.push('до ' + C.fmtWeight(f.wmax));
  if (f.vml) parts.push(C.fmtVolume(f.vml));
  if (f.pmin) parts.push('от ' + f.pmin + ' ₽');
  if (f.pmax) parts.push('до ' + f.pmax + ' ₽');
  if (f.q) parts.push('«' + f.q + '»');
  return parts.join(' · ');
}

// Подсказка передаёт значение фильтра отдельно от подписи, например dry и «Сухой корм».
// История запросов посетителей остаётся в обработчике витрины.
function suggestions(all, q, { f, smart, parsed }) {
  if (!parsed) return [];
  const items = [];
  if (parsed.notes.length && !hasBounds(parsed.filters) && parsed.corrected && parsed.corrected !== SEARCH.norm(q)) {
    items.push({ type: 'fix', label: parsed.corrected });
  }
  if (smart) {
    const label = interpretation(f);
    if (label && (!items.length || label !== '«' + f.q + '»')) items.push({ type: 'smart', label });
  }
  const last = SEARCH.norm(q).split(/[^a-zа-я0-9]+/).filter(w => w.length >= 2).pop();
  if (!last) return items;
  const lex = SEARCH.lexicon(all);
  const add = (key, value, hint) => {
    const def = C.FILTERS[key];
    const count = all.filter(p => def.of(p.facets).includes(value)).length;
    if (count) items.push({ type: key, label: def.name?.(value) || value, hint, count, filter: { key, value } });
  };
  const seenBrand = new Set(f.brand);
  for (const [alias, brand] of lex.brands) {
    if (seenBrand.has(brand) || !alias.split(' ').some(a => a.startsWith(last))) continue;
    if (seenBrand.size >= 4) break;
    seenBrand.add(brand);
    add('brand', brand, 'бренд');
  }
  for (const [k, label] of Object.entries(C.CATEGORIES)) {
    if (!f.category.includes(k) && SEARCH.norm(label).split(' ').some(w => w.startsWith(last))) add('category', k, 'тип товара');
  }
  if (last.length >= 3) {
    for (const [k, hint] of [['taste', 'вкус'], ['age', 'возраст']]) {
      for (const v of lex.values[k]) {
        if (f[k].includes(v) || !SEARCH.norm(v).split(' ').some(w => w.length >= 3 && w.startsWith(last))) continue;
        add(k, v, hint);
        if (items.filter(i => i.type === k).length >= 3) break;
      }
    }
  }
  return items;
}

module.exports = { searchCatalog, cardsFor, suggestions };
