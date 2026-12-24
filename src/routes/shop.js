const SEARCH = require('../search');
const { searchCatalog, cardsFor, suggestions } = require('../services/productSearch');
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
const { isStaff } = require('../department');
const offers = require('../productOffers');

// У рабочего логина нет личной корзины или уровня лояльности.
const shopper = user => user.staff_login ? [null,null] : [cartMap(user.id),earnFor(user)];

// Карточки и их фасовки общие для всех пользователей. Остатки запрашиваем
// только для показанной части каталога и не записываем в общий кэш.
async function stockForCards(user, cards) {
  if (!isStaff(user) || !cards.length) return null;
  const ids = cards.flatMap(p => p.variants ? p.variants.map(v => v.id) : [p.id]);
  const { rows } = await pool.query(
    'SELECT id, sku, pack, store_stock FROM products WHERE id=ANY($1::int[]) AND active AND price>0', [ids]);
  return new Map(rows.map(p => [p.id, p]));
}

module.exports = function register(app) {
  // Карточки отдаём порциями: ?p=N — показать первые N порций (ссылка «Показать ещё» работает и без JS),
  // ?part=1 — только N-я порция в JSON, её дописывает shop.js.
  const SHOP_PAGE = 36;
  const smartLink = (result, q) => {
    const url = S.queryWithout(result.f);
    return url + (url.includes('?') ? '&' : '?') + new URLSearchParams({ qs:q, s:'1', ...(result.fix ? { fix:'1' } : {}) });
  };
  app.get('/app/shop', auth, wrap(async (req, res) => {
    const f = C.parseFilters(req.query);
    const { all, stops } = await loadCatalog();
    const result = await searchCatalog(all, f, {
      interpret: !req.query.qs && !req.query.part, withFacets: !req.query.part,
    });
    if (result.smart) return res.redirect(smartLink(result, f.q));
    const { facets } = result;
    const cards = cardsFor(result.list, all);
    if (req.query.s && !req.query.part && !isStaff(req.user)) SEARCH.log(f.qs || f.q, cards.length, req.user.id);
    const pages = Math.max(1, Math.min(Math.ceil(cards.length / SHOP_PAGE) || 1, toInt(req.query.p) || 1));
    const shown = pages * SHOP_PAGE;
    const more = cards.length > shown ? { href: S.queryWithout({ ...f, p: pages + 1 }), left: cards.length - shown } : null;
    const list = cards.slice(req.query.part ? shown - SHOP_PAGE : 0, shown);
    const [cart, earn, filterSettings, stockById] = await Promise.all([
      ...shopper(req.user), req.query.part ? null : FEED.getSetting('shop_filters'), stockForCards(req.user, list),
    ]);
    if (req.query.part) {
      // Открытым до обновления вкладкам нужен шаблон и для первой фасовки.
      const options = { stockById, legacyGallery: !['2','3'].includes(req.query.gallery), append: true, lazyCovers: req.query.gallery === '3' };
      return res.json({ html: String(S.cardsHtml(list, cart, earn, options)), more: more && String(S.moreButton(more)),
        url: S.queryWithout({ ...f, p: pages > 1 ? pages : undefined }) });
    }
    page(req, res, 'Магазин', S.shopPage({ list, stockById, total: cards.length,
      more, facets, f, cart, earn,
      filters: C.filterConfig(filterSettings), stops }), { wide: true });
  }));

  // Подсказки под строкой поиска: что поняли из запроса, бренды и типы, частые запросы, первые товары.
  app.get('/app/shop/suggest', auth, wrap(async (req, res) => {
    const base = C.parseFilters({ q: req.query.q });
    const { q } = base;
    if (q.length < 2) return res.json({ items: [], products: [], total: 0 });
    const all = await shopProducts();
    const result = await searchCatalog(all, base);
    const cards = cardsFor(result.list, all);
    const queryLink = text => '/app/shop?' + new URLSearchParams({ q:text, s:'1' });
    const allHref = result.smart ? smartLink(result, q) : queryLink(q);
    const items = suggestions(all, q, result).map(({ filter, ...item }) => {
      if (filter) return { ...item, href: S.queryWithout({ [filter.key]: [filter.value] }) };
      if (item.type === 'smart') return { ...item, count: cards.length, href: allHref };
      return { ...item, href: queryLink(item.label) };
    });
    // частые запросы покупателей, которые начинаются так же и что-то находят
    const pop = (await pool.query(`SELECT lower(q) AS q, count(*)::int AS n FROM search_log
    WHERE found > 0 AND lower(q) LIKE $1 AND lower(q) <> $2 AND created_at > now() - interval '90 days'
    GROUP BY 1 ORDER BY n DESC LIMIT 8`, [SEARCH.norm(q).replace(/[\\%_]/g, (c) => '\\' + c) + '%', SEARCH.norm(q)])).rows;
    for (const r of pop) {
      if (SEARCH.parseQuery(r.q, all).notes.length) continue; // с опечаткой или не в той раскладке — не подсказываем
      if (items.filter(i => i.type === 'query').length >= 3) break;
      items.push({ type: 'query', label: r.q, href: queryLink(r.q) });
    }
    // товары
    const products = cards.slice(0, 6).map(p => ({ type: 'product', label: `${p.brand} ${p.name}`, pack: p.variants ? p.variants.map(v => v.pack).filter(Boolean).join(' / ') : p.pack,
      price: p.variants ? Math.min(...p.variants.map(v => v.price)) : p.price, from: !!p.variants, image: images.url(p.image, 160) || '', out: p.in_stock === false, href: `/app/product/${p.id}` }));
    res.json({ items, products, total: cards.length, allHref });
  }));

  app.get('/app/shop/count', auth, wrap(async (req, res) => {
    const all = await shopProducts();
    const { list } = await searchCatalog(all, C.parseFilters(req.query), { interpret: false });
    const n = cardsFor(list, all).length;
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
    const cards = C.groupVariants(related, all).slice(0, 4);
    const [cart, earn, stockById, active] = await Promise.all([...shopper(req.user), stockForCards(req.user, cards),
      req.user.staff_login ? [] : offers.active(pool, { channel: 'shop', userId: req.user.id })]);
    const rules = active.filter(rule => offers.applies(rule, p));
    page(req, res, `${p.brand} ${p.name}`, S.productPage({ p, facets: fp, related: cards, stockById, variants, cart, earn, rules }), { wide: true });
  }));
};
