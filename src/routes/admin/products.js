const A = require('../../adminViews');
const FEED = require('../../feed');
const images = require('../../catalogImages');
const SEARCH = require('../../search');
const C = require('../../catalog');
const { clean, toInt } = require('../../input');
const { admin, wrap } = require('../../http/access');
const { pool } = require('../../db');
const { adminPage, counts } = require('../../http/admin');
const { flash } = require('../../http/pages');
const { shopProducts, invalidateCatalog } = require('../../services/storefront');
const { inTx } = require('../../db/transaction');

module.exports = function register(app) {
  // Каталог в админке: поиск, отбор и страницы по 50 — товаров тысячи.
  const ADMIN_PRODUCTS_PAGE = 50;
  const PRODUCT_SHOW = {
    all: ['Все', 'true'],
    active: ['В магазине', 'active'],
    hidden: ['Скрытые', 'NOT active'],
    out: ['Нет в наличии', 'active AND NOT in_stock'],
    manual: ['Добавлены вручную', 'external_id IS NULL AND onec_ref IS NULL'],
    review: ['Проверить связь', 'onec_issue IS NOT NULL'],
  };
  const likeArg = (w) => '%' + w.replace(/[\\%_]/g, (c) => '\\' + c) + '%';
  function productsQuery(q) {
    const show = PRODUCT_SHOW[q.show] ? q.show : 'all';
    const text = clean(q.q, 100);
    const where = [PRODUCT_SHOW[show][1]], args = [];
    if (text) {
      for (const w of text.toLowerCase().split(/\s+/).slice(0, 6)) {
        args.push(likeArg(w));
        where.push(`lower(concat_ws(' ', brand, name, pack, sku, external_id, barcode, onec_ref, onec_pack)) LIKE $${args.length}`);
      }
    }
    return { show, text, where: where.join(' AND '), args };
  }
  app.get('/admin/products', admin, wrap(async (req, res) => {
    const { show, text, where, args } = productsQuery(req.query);
    const total = (await pool.query(`SELECT count(*)::int AS n FROM products WHERE ${where}`, args)).rows[0].n;
    const pages = Math.max(1, Math.ceil(total / ADMIN_PRODUCTS_PAGE));
    const pageNo = Math.min(pages, Math.max(1, toInt(req.query.page) || 1));
    const list = (await pool.query(`SELECT * FROM products WHERE ${where} ORDER BY sort, id LIMIT ${ADMIN_PRODUCTS_PAGE} OFFSET ${(pageNo - 1) * ADMIN_PRODUCTS_PAGE}`, args)).rows;
    const tally = (await pool.query(`SELECT ${Object.entries(PRODUCT_SHOW).map(([k, [, w]]) => `count(*) FILTER (WHERE ${w})::int AS ${k}`).join(', ')} FROM products`)).rows[0];
    adminPage(req, res, 'Каталог', A.products({ list, total, pageNo, pages, show, text, shows: PRODUCT_SHOW, tally,
      back: req.originalUrl, counts: await counts(), feed: { ...await FEED.feedStatus(), photos: images.status() } }));
  }));
  const backTo = (b) => (typeof b === 'string' && /^\/admin\/products(\?|$)/.test(b) ? b : '/admin/products');
  // --- Поиск: синонимы, журнал запросов, индекс ---
  app.get('/admin/products/search', admin, wrap(async (req, res) => {
    const days = 30;
    const [top, empty, st, syn] = await Promise.all([
      pool.query(`SELECT lower(q) AS q, count(*)::int AS n, round(avg(found))::int AS found, max(created_at) AS last
      FROM search_log WHERE created_at > now() - interval '${days} days' GROUP BY 1 ORDER BY n DESC, last DESC LIMIT 30`),
      pool.query(`SELECT lower(q) AS q, count(*)::int AS n, max(created_at) AS last
      FROM search_log WHERE found = 0 AND created_at > now() - interval '${days} days' GROUP BY 1 ORDER BY n DESC, last DESC LIMIT 50`),
      SEARCH.status(),
      SEARCH.synonyms(),
    ]);
    adminPage(req, res, 'Поиск', A.searchAdmin({ top: top.rows, empty: empty.rows, status: st, synonyms: syn.text, days, counts: await counts() }));
  }));
  app.post('/admin/products/search', admin, wrap(async (req, res) => {
    if (req.body.action === 'reindex') {
      const n = await SEARCH.reindex();
      flash(req, 'ok', `Поисковый индекс пересобран: ${n} товаров`);
    } else if (req.body.action === 'synonyms') {
      const text = String(req.body.synonyms || '').replace(/\r/g, '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 500).join('\n').slice(0, 20000);
      await FEED.setSetting('search_synonyms', text);
      flash(req, 'ok', 'Синонимы сохранены');
    }
    res.redirect('/admin/products/search');
  }));

  // --- Фильтры магазина: порядок, вид, сортировка значений ---
  app.get('/admin/products/filters', admin, wrap(async (req, res) => {
    const all = await shopProducts();
    const { facets } = C.filterProducts(all, C.parseFilters({}));
    adminPage(req, res, 'Фильтры', A.filters({ config: C.filterConfig(await FEED.getSetting('shop_filters')), facets, counts: await counts() }));
  }));
  app.post('/admin/products/filters', admin, wrap(async (req, res) => {
    if (req.body.action === 'reset') {
      await pool.query("DELETE FROM settings WHERE key='shop_filters'");
      flash(req, 'ok', 'Вернули настройки по умолчанию');
      return res.redirect('/admin/products/filters');
    }
    const b = req.body;
    const keys = [].concat(b.key || []).filter(k => C.FILTERS[k]);
    const config = keys.map(k => ({
      key: k,
      enabled: !!b['enabled_' + k],
      view: ['chips', 'slider'].includes(b['view_' + k]) && (b['view_' + k] !== 'slider' || C.FILTERS[k].size) ? b['view_' + k] : 'list',
      order: C.VALUE_ORDERS[b['order_' + k]] ? b['order_' + k] : 'auto',
      limit: Math.max(0, Math.min(100, toInt(b['limit_' + k]) || 0)),
      hideEmpty: !!b['hide_' + k],
      manual: String(b['manual_' + k] || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean).slice(0, 300),
    }));
    await FEED.setSetting('shop_filters', JSON.stringify(config));
    flash(req, 'ok', 'Фильтры сохранены');
    res.redirect('/admin/products/filters');
  }));
  // --- Фасовки: объединение одинаковых товаров разного веса в одну карточку ---
  app.get('/admin/products/variants', admin, wrap(async (req, res) => {
    const list = (await pool.query('SELECT id, brand, name, pack, price, sku, active, in_stock, variant_group FROM products ORDER BY brand, name, id')).rows;
    const groups = new Map();
    for (const p of list) if (p.variant_group) { if (!groups.has(p.variant_group)) groups.set(p.variant_group, []); groups.get(p.variant_group).push(p); }
    // Товаров тысячи: один поиск сужает все три списка, без поиска — первые 20 подсказок и групп.
    const q = clean(req.query.q, 100);
    const words = q ? q.toLowerCase().split(/\s+/) : [];
    const hit = (p) => words.every(w => `${p.brand} ${p.name} ${p.pack || ''} ${p.sku || ''}`.toLowerCase().includes(w));
    const allGroups = [...groups.values()].map(g => g.sort(C.byPack));
    const allSugg = C.suggestGroups(list.filter(p => p.active));
    const cut = (arr, n) => ({ items: arr.slice(0, n), more: Math.max(0, arr.length - n) });
    const sugg = cut(words.length ? allSugg.filter(g => g.some(hit)) : allSugg, 20);
    const grp = cut(words.length ? allGroups.filter(g => g.some(hit)) : allGroups, 20);
    const pick = cut(words.length ? list.filter(hit) : [], 100);
    adminPage(req, res, 'Фасовки', A.variants({ q, list: pick.items, more: pick.more,
      groups: grp.items, groupsMore: grp.more, groupsTotal: allGroups.length, groupedIds: new Set([...groups.keys()].flatMap(k => groups.get(k).map(p => p.id))),
      suggestions: sugg.items, suggMore: sugg.more, suggTotal: allSugg.length, counts: await counts() }));
  }));
  app.post('/admin/products/variants', admin, wrap(async (req, res) => {
    const ids = [...new Set([].concat(req.body.ids || []).map(toInt).filter(Boolean))];
    if (req.body.action === 'merge_all') {
      // все подсказки «похоже на один товар» разом
      const list = (await pool.query('SELECT id, brand, name, pack, price, active, variant_group FROM products WHERE active')).rows;
      const sugg = C.suggestGroups(list);
      await inTx(async (db) => {
        for (const g of sugg) {
          const gids = g.map(p => p.id);
          const { rows } = await db.query(`SELECT id FROM products WHERE id = ANY($1::int[])
          OR variant_group IN (SELECT variant_group FROM products WHERE id = ANY($1::int[]) AND variant_group IS NOT NULL)`, [gids]);
          const all = rows.map(r => r.id);
          await db.query('UPDATE products SET variant_group=$2 WHERE id = ANY($1::int[])', [all, Math.min(...all)]);
        }
      });
      flash(req, 'ok', `Объединено карточек: ${sugg.length}`);
    } else if (req.body.action === 'merge') {
      if (ids.length < 2) flash(req, 'error', 'Отметьте хотя бы два товара');
      else {
        // если кто-то уже в группах — сливаем эти группы целиком в одну
        await inTx(async (db) => {
          const { rows } = await db.query(`SELECT id FROM products WHERE id = ANY($1::int[])
          OR variant_group IN (SELECT variant_group FROM products WHERE id = ANY($1::int[]) AND variant_group IS NOT NULL)`, [ids]);
          const all = rows.map(r => r.id);
          await db.query('UPDATE products SET variant_group=$2 WHERE id = ANY($1::int[])', [all, Math.min(...all)]);
        });
        flash(req, 'ok', 'Товары объединены в одну карточку');
      }
    } else if (req.body.action === 'split') {
      const g = toInt(req.body.group);
      if (g) await pool.query('UPDATE products SET variant_group=NULL WHERE variant_group=$1', [g]);
      flash(req, 'ok', 'Группа разъединена — товары снова отдельными карточками');
    } else if (req.body.action === 'remove') {
      const id = ids[0];
      const r = (await pool.query('UPDATE products SET variant_group=NULL WHERE id=$1 RETURNING (SELECT variant_group FROM products WHERE id=$1) AS g', [id])).rows[0];
      // одна фасовка без пары — уже не группа
      if (r && r.g) await pool.query(`UPDATE products SET variant_group=NULL WHERE variant_group=$1 AND (SELECT count(*) FROM products WHERE variant_group=$1) < 2`, [r.g]);
      flash(req, 'ok', 'Товар убран из группы');
    }
    invalidateCatalog();
    res.redirect('/admin/products/variants');
  }));

  // Выгрузка каталога: сохранить ссылку и/или загрузить сейчас.
  app.post('/admin/products/feed', admin, wrap(async (req, res) => {
    const url = String(req.body.feed_url || '').trim().slice(0, 1000);
    if (url && !FEED.validUrl(url)) { flash(req, 'error', 'Ссылка должна начинаться с http:// или https://'); return res.redirect('/admin/products'); }
    const r = await FEED.importFeed({ url, save: true });
    if (r.disabled) { flash(req, 'ok', 'Выгрузка отключена: каталог больше не обновляется автоматически'); return res.redirect('/admin/products'); }
    if (r.ok) flash(req, 'ok', `Каталог обновлён: ${r.total} товаров в выгрузке, новых ${r.added}, обновлено ${r.updated}${r.hidden ? `, снято с наличия ${r.hidden}` : ''}`);
    else flash(req, 'error', `Не удалось загрузить выгрузку: ${r.error}`);
    res.redirect('/admin/products');
  }));
  function productFields(b) {
    return [clean(b.brand, 60), clean(b.name, 200), clean(b.pack, 60), require('../../money').money(b.price), toInt(b.sort) || 0, !!b.active, !!b.in_stock];
  }
  app.post('/admin/products', admin, wrap(async (req, res) => {
    const f = productFields(req.body);
    if (!f[0] || !f[1] || !f[3]) flash(req, 'error', 'Заполните бренд, название и цену');
    else await pool.query('INSERT INTO products (brand,name,pack,price,sort,active,in_stock) VALUES ($1,$2,$3,$4,$5,$6,$7)', f);
    invalidateCatalog();
    SEARCH.reindexMissing().catch(e => console.error('search index', e.message));
    res.redirect(backTo(req.body.back));
  }));
  app.post('/admin/products/:id', admin, wrap(async (req, res) => {
    const f = productFields(req.body);
    if (!f[0] || !f[1]) flash(req, 'error', 'Заполните бренд и название');
    else await pool.query('UPDATE products SET brand=$2,name=$3,pack=$4,price=CASE WHEN external_id IS NULL AND onec_ref IS NULL THEN $5 ELSE price END,sort=$6,active=$7,in_stock=CASE WHEN external_id IS NULL AND onec_ref IS NULL THEN $8 ELSE in_stock END WHERE id=$1 AND (external_id IS NOT NULL OR onec_ref IS NOT NULL OR $5>0)', [toInt(req.params.id), ...f]);
    invalidateCatalog();
    SEARCH.reindex([toInt(req.params.id)]).catch(e => console.error('search index', e.message));
    res.redirect(backTo(req.body.back));
  }));
};
