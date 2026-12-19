const FEED = require('../feed');
const SEARCH = require('../search');
const C = require('../catalog');
const { pool } = require('../db');
const { loyalty, RULES } = require('../points');

const SOLD_SQL = `SELECT (i->>'product_id')::int AS id, sum((i->>'qty')::int)::int AS n
  FROM orders o, jsonb_array_elements(o.items) i WHERE o.status <> 'cancelled' GROUP BY 1`;

// Каталог магазина держим в памяти: тысячи товаров не читаем из базы на каждый запрос.
// Сбрасываем после выгрузки и правок в админке; продажи (сортировка «популярные») обновляются раз в минуту.
const CATALOG_TTL = 60 * 1000;
let catalog = null, catalogLoading = null, catalogGen = 0;
function invalidateCatalog() { catalog = null; catalogLoading = null; catalogGen++; }
FEED.onChange(invalidateCatalog);
FEED.onChange(() => SEARCH.reindex().catch(e => console.error('search index', e.message)));
async function loadCatalog() {
  if (catalog && Date.now() - catalog.at < CATALOG_TTL) return catalog;
  if (catalogLoading) return catalogLoading;
  const gen = catalogGen;
  const loading = (async () => {
    const [products, sold] = await Promise.all([
      // Описания, остатки по складам и поисковый индекс не храним в общем кэше.
      // Карточка конкретного товара и корзина получают полные актуальные данные отдельно.
      pool.query(`SELECT id, brand, name, pack, price, sort, sku, barcode, image, images,
          in_stock, pet, category, features, variant_group
        FROM products WHERE active AND price>0 ORDER BY sort, id`),
      pool.query(SOLD_SQL),
    ]);
    const n = new Map(sold.rows.map(r => [r.id, r.n]));
    const all = products.rows.map(p => {
      const { features, ...card } = p;
      return { ...card, sold: n.get(p.id) || 0, facets: C.facetsOf(p) };
    });
    const fresh = { at: Date.now(), all, byId: new Map(all.map(p => [p.id, p])), stops: C.weightStops(all) };
    if (gen === catalogGen) catalog = fresh;
    return fresh;
  })();
  catalogLoading = loading;
  try { return await loading; } finally { if (catalogLoading === loading) catalogLoading = null; }
}
async function shopProducts() { return (await loadCatalog()).all; }

// Процент баллов, который вернётся с покупки: по уровню, а до первого доставленного заказа — не меньше приветственного.
async function earnFor(user) {
  const { tier, stats } = await loyalty(pool, user);
  const first = stats.orders === 0;
  return { pct: first ? Math.max(RULES.firstOrderPercent, tier.order_pct) : tier.order_pct, tier: tier.name, first };
}

module.exports = { loadCatalog, invalidateCatalog, shopProducts, earnFor };
