const SEARCH = require('../search');
const C = require('../catalog');
const S = require('../shopViews');
const FEED = require('../feed');
const images = require('../catalogImages');
const V = require('../views');
const { auth, wrap } = require('../http/access');
const { loadCatalog, earnFor, shopProducts } = require('../services/storefront');
const { toInt } = require('../input');
const { cartMap } = require('../services/cart');
const { page } = require('../http/pages');
const { pool } = require('../db');

module.exports = function register(app) {
  // Карточки отдаём порциями: ?p=N — показать первые N порций (ссылка «Показать ещё» работает и без JS),
  // ?part=1 — только N-я порция в JSON, её дописывает shop.js.
  const SHOP_PAGE = 36;
  // Текст поиска → ранги товаров из полнотекстового поиска; если база не ответила — простой поиск по словам.
  async function withRank(f) {
    if (!f.q) return f;
    try { const rank = await SEARCH.match(f.q); return rank ? { ...f, rank } : f; } catch (e) { console.error('search', e.message); return f; }
  }
  // Общая только выдача без фильтров. Смена массива каталога сбрасывает её автоматически.
  // Формы корзины, баллы, настройки фильтров и HTML всегда собираем заново.
  const popular = new WeakMap();
  async function runShop(all, f, withFacets = false) {
    const plain = f.sort === 'popular' && !f.q && !f.pmin && !f.pmax && !f.wmin && !f.wmax && !f.vml
      && !C.FILTER_KEYS.some(k => f[k]?.length);
    if (plain && popular.has(all)) return popular.get(all);
    const fr = await withRank(f);
    const { list, facets } = C.filterProducts(all, fr, { withFacets: plain || withFacets });
    const result = { cards: C.groupVariants(list, all), facets };
    if (plain) popular.set(all, result);
    return result;
  }
  const ARR_FILTERS = ['brand', 'category', 'pet', 'age', 'taste'];
  // Умный поиск: понимаем запрос, подставляем фильтры (их видно плашками и можно снять), остаток ищем по тексту.
  // Если с фильтрами ничего не нашлось — ищем просто по тексту (с исправленными опечатками).
  async function smartSearch(all, f) {
    const parsed = SEARCH.parseQuery(f.q, all);
    const pf = parsed.filters;
    const merged = { ...f, q: parsed.rest, sort: 'relevance' };
    for (const k of ARR_FILTERS) if (pf[k]) merged[k] = [...new Set([...(f[k] || []), ...pf[k]])];
    for (const k of ['wmin', 'wmax', 'vml', 'pmin', 'pmax']) if (pf[k]) merged[k] = pf[k];
    if (!parsed.rest) merged.sort = f.sort === 'relevance' ? 'popular' : f.sort;
    const same = !Object.keys(pf).length && parsed.rest === SEARCH.norm(f.q).trim().replace(/\s+/g, ' ');
    if (same) return null;
    if ((!parsed.rest && (pf.wmin || pf.wmax || pf.vml)) || (await runShop(all, merged)).cards.length) return { f: merged, fix: parsed.notes.length > 0 };
    if ((await runShop(all, f)).cards.length) return null; // как написано — находится, оставляем
    const plain = { ...f, q: parsed.corrected };
    if (plain.q && plain.q !== SEARCH.norm(f.q).trim() && (await runShop(all, plain)).cards.length) return { f: plain, fix: true };
    return null;
  }
  app.get('/app/shop', auth, wrap(async (req, res) => {
    const f = C.parseFilters(req.query);
    const { all, stops } = await loadCatalog();
    if (f.q && !req.query.qs && !req.query.part) {
      const s = await smartSearch(all, f);
      if (s) {
        const url = S.queryWithout(s.f);
        return res.redirect(url + (url.includes('?') ? '&' : '?') + new URLSearchParams({ qs: f.q, s: '1', ...(s.fix ? { fix: '1' } : {}) }));
      }
    }
    const { cards, facets } = await runShop(all, f, !req.query.part);
    if (req.query.s && !req.query.part) SEARCH.log(f.qs || f.q, cards.length, req.user.id); // журнал: только отправленные из строки поиска
    const pages = Math.max(1, Math.min(Math.ceil(cards.length / SHOP_PAGE) || 1, toInt(req.query.p) || 1));
    const shown = pages * SHOP_PAGE;
    const more = cards.length > shown ? { href: S.queryWithout({ ...f, p: pages + 1 }), left: cards.length - shown } : null;
    const [cart, earn, filterSettings] = await Promise.all([
      cartMap(req.user.id), earnFor(req.user), req.query.part ? null : FEED.getSetting('shop_filters'),
    ]);
    if (req.query.part) {
      // Открытым до обновления вкладкам нужен шаблон и для первой фасовки.
      const options = { legacyGallery: !['2','3'].includes(req.query.gallery), append: true, lazyCovers: req.query.gallery === '3' };
      return res.json({ html: String(S.cardsHtml(cards.slice(shown - SHOP_PAGE, shown), cart, earn, options)), more: more && String(S.moreButton(more)),
        url: S.queryWithout({ ...f, p: pages > 1 ? pages : undefined }) });
    }
    page(req, res, 'Магазин', S.shopPage({ list: cards.slice(0, shown), total: cards.length,
      more, facets, f, cart, earn,
      filters: C.filterConfig(filterSettings), stops }), { wide: true });
  }));

  // Сколько карточек покажет фильтр — для кнопки «Показать N товаров» в мобильных фильтрах.
  // Подсказки под строкой поиска: что поняли из запроса, бренды и типы, частые запросы, первые товары.
  app.get('/app/shop/suggest', auth, wrap(async (req, res) => {
    const q = String(req.query.q || '').slice(0, 100).trim();
    if (q.length < 2) return res.json({ items: [] });
    const all = await shopProducts();
    const base = C.parseFilters({ q });
    const smart = await smartSearch(all, base);
    const f = smart ? smart.f : base;
    const { cards } = await runShop(all, f);
    const parsed = SEARCH.parseQuery(q, all);
    const href = (o) => S.queryWithout(o);
    const items = [];
    // исправленный запрос
    if (parsed.notes.length && parsed.corrected && parsed.corrected !== SEARCH.norm(q).trim()) {
      items.push({ type: 'fix', label: parsed.corrected, href: '/app/shop?' + new URLSearchParams({ q: parsed.corrected, s: '1' }) });
    }
    // что поняли: «Сухой корм · KLATZ! · Для котят» — переход сразу с фильтрами
    if (smart) {
      const parts = [];
      for (const k of ['category', 'brand', 'pet', 'age', 'taste']) for (const v of f[k] || []) parts.push(C.FILTERS[k].name ? C.FILTERS[k].name(v) : v);
      if (f.wmin) parts.push(f.wmin === f.wmax ? C.fmtWeight(f.wmin) : `от ${C.fmtWeight(f.wmin)}`);
      if (f.wmax && f.wmax !== f.wmin) parts.push('до ' + C.fmtWeight(f.wmax));
      if (f.vml) parts.push(C.fmtVolume(f.vml));
      if (f.pmax) parts.push(`до ${f.pmax} ₽`);
      const onlyText = !parts.length;
      if (f.q) parts.push(`«${f.q}»`);
      if (parts.length && !(onlyText && items.length)) { // «корм» после «Возможно, вы искали: корм» — лишний повтор
        const u = href(f);
        items.push({ type: 'smart', label: parts.join(' · '), count: cards.length, href: u + (u.includes('?') ? '&' : '?') + new URLSearchParams({ qs: q, s: '1' }) });
      }
    }
    // бренды и типы товаров, которые начинаются с введённого
    const words = SEARCH.norm(q).split(/[^a-zа-я0-9]+/).filter(w => w.length >= 2);
    const last = words[words.length - 1] || '';
    const lex = SEARCH.lexicon(all);
    const seenBrand = new Set(f.brand || []);
    for (const [alias, brand] of lex.brands) {
      if (seenBrand.has(brand) || !last || !alias.split(' ').some(a => a.startsWith(last))) continue;
      seenBrand.add(brand);
      if (seenBrand.size > 4) break;
      items.push({ type: 'brand', label: brand, hint: 'бренд', count: all.filter(p => p.brand === brand).length, href: href({ ...C.parseFilters({}), brand: [brand] }) });
    }
    for (const [k, label] of Object.entries(C.CATEGORIES)) {
      if ((f.category || []).includes(k) || !last || !SEARCH.norm(label).split(' ').some(w => w.startsWith(last))) continue;
      const n = all.filter(p => p.facets.category === k).length;
      if (n) items.push({ type: 'category', label, hint: 'тип товара', count: n, href: href({ ...C.parseFilters({}), category: [k] }) });
    }
    // вкус и возраст: «инд» → «С индейкой»
    if (last.length >= 3) {
      for (const [k, hint] of [['taste', 'вкус'], ['age', 'возраст']]) {
        for (const v of lex.values[k]) {
          if ((f[k] || []).includes(v) || !SEARCH.norm(v).split(' ').some(w => w.length >= 3 && w.startsWith(last))) continue;
          const n = all.filter(p => C.FILTERS[k].of(p.facets).includes(v)).length;
          if (n && items.filter(i => i.type === k).length < 3) items.push({ type: k, label: v, hint, count: n, href: href({ ...C.parseFilters({}), [k]: [v] }) });
        }
      }
    }
    // частые запросы покупателей, которые начинаются так же и что-то находят
    const pop = (await pool.query(`SELECT lower(q) AS q, count(*)::int AS n FROM search_log
    WHERE found > 0 AND lower(q) LIKE $1 AND lower(q) <> $2 AND created_at > now() - interval '90 days'
    GROUP BY 1 ORDER BY n DESC LIMIT 8`, [SEARCH.norm(q).replace(/[\\%_]/g, (c) => '\\' + c) + '%', SEARCH.norm(q)])).rows;
    for (const r of pop) {
      if (SEARCH.parseQuery(r.q, all).notes.length) continue; // с опечаткой или не в той раскладке — не подсказываем
      if (items.filter(i => i.type === 'query').length >= 3) break;
      items.push({ type: 'query', label: r.q, href: '/app/shop?' + new URLSearchParams({ q: r.q, s: '1' }) });
    }
    // товары
    const products = cards.slice(0, 6).map(p => ({ type: 'product', label: `${p.brand} ${p.name}`, pack: p.variants ? p.variants.map(v => v.pack).filter(Boolean).join(' / ') : p.pack,
      price: p.variants ? Math.min(...p.variants.map(v => v.price)) : p.price, from: !!p.variants, image: images.url(p.image, 160) || '', out: p.in_stock === false, href: `/app/product/${p.id}` }));
    const allHref = smart ? items.find(i => i.type === 'smart')?.href : '/app/shop?' + new URLSearchParams({ q, s: '1' });
    res.json({ items, products, total: cards.length, allHref });
  }));

  app.get('/app/shop/count', auth, wrap(async (req, res) => {
    const all = await shopProducts();
    const n = (await runShop(all, C.parseFilters(req.query))).cards.length;
    res.json({ n, label: `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'товар' : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? 'товара' : 'товаров'}` });
  }));

  app.get('/app/product/:id', auth, wrap(async (req, res) => {
    const { all, byId } = await loadCatalog();
    // сам товар — свежий из базы (цена и остаток точные), продажи и прочее — из кэша каталога
    const row = (await pool.query('SELECT * FROM products WHERE id=$1 AND active AND price>0', [toInt(req.params.id)])).rows[0];
    const p = row && { sold: 0, ...byId.get(row.id), ...row };
    if (p) p.facets = C.facetsOf(p);
    if (!p) return res.status(404).send(String(V.layout({ title: 'Товар не найден', user: req.user,
      body: S.withSearch(S.notFound()), path: '/app/shop' })));
    const fp = p.facets;
    const variants = p.variant_group ? all.filter(x => x.variant_group === p.variant_group).sort(C.byPack) : [];
    const related = all.filter(x => x.id !== p.id && x.in_stock && x.facets.pet === fp.pet && (!p.variant_group || x.variant_group !== p.variant_group))
      .sort((a, b) => (b.facets.category === fp.category) - (a.facets.category === fp.category) || b.sold - a.sold)
      .slice(0, 4);
    page(req, res, `${p.brand} ${p.name}`, S.productPage({ p, facets: fp, related: C.groupVariants(related, all).slice(0, 4), variants, cart: await cartMap(req.user.id), earn: await earnFor(req.user) }), { wide: true });
  }));
};
