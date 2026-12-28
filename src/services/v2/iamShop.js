const C = require('../../catalog');
const { searchCatalog, cardsFor } = require('../productSearch');
const { balance } = require('../../points');
const { totalFor } = require('../../money');

// Только для фикстур из тестового каталога. У владельца нет запасной оптовой цены.
async function seedOwnerPrices(db) {
  const demo = require('../../../data/test-catalog.json');
  await db.query(`INSERT INTO iam_owner_prices(product_id,price)
    SELECT p.id,d.price FROM unnest($1::text[],$2::numeric[]) d(external_id,price)
    JOIN products p USING (external_id) ON CONFLICT DO NOTHING`,
  [demo.map(p => p.external_id), demo.map((_, index) => 3100 + index * 25)]);
}

function canBrowse(iam) {
  return ['breeder', 'owner'].includes(iam?.kind) && ['pending','clarify','approved'].includes(iam.status);
}

function positiveInt(v) {
  return typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v) && Number(v) <= 2147483647 ? Number(v) : null;
}

// Одна и та же проекция для поиска, карточки и пересчёта корзины.
// В режиме ожидания даже внутренние фильтры не получают цену.
function projection(iam) {
  if (iam.status !== 'approved') return { field: '', join: '' };
  if (iam.kind === 'breeder') return { field: ', CASE WHEN p.price > 0 THEN p.price END AS price', join: '' };
  return { field: ', o.price', join: 'LEFT JOIN iam_owner_prices o ON o.product_id=p.id' };
}
const fields = 'p.id,p.name,p.brand,p.pack,p.sku,p.in_stock,p.active';

async function catalog(db, iam) {
  const { field, join } = projection(iam);
  const { rows } = await db.query(`SELECT ${fields},p.sort,p.barcode,p.pet,p.category,p.variant_group,p.features ${field}
    FROM products p ${join} WHERE p.active ORDER BY p.sort,p.id`);
  return rows.map(p => ({ ...p, facets: C.facetsOf(p) }));
}

async function recommendation(db, { user, iam, query }, all) {
  if (iam.kind !== 'owner' || iam.status !== 'approved') return null;
  const id = positiveInt(query.recommended);
  const product = id && all.find(p => p.id === id);
  if (!product) return null;
  const link = await db.query(`SELECT FROM iam_invitations i
    JOIN iam_pets p ON p.invitation_id=i.id AND p.owner_id=i.accepted_by AND p.breeder_id=i.breeder_id
    JOIN iam_memberships m ON m.user_id=i.breeder_id AND m.kind='breeder' AND m.status='approved'
    WHERE i.accepted_by=$1 AND i.product_id=$2 AND i.revoked_at IS NULL
      AND NOT EXISTS (SELECT FROM iam_attribution_cases c WHERE c.pet_id=p.id AND c.resolved_at IS NULL)
    LIMIT 1`, [user.id, id]);
  return link.rowCount ? product : null;
}

async function search(all, iam, query, recommended) {
  const f = C.parseFilters(query);
  const approved = iam.status === 'approved';
  if (!Object.hasOwn(C.SORTS, f.sort) || (!approved && ['cheap','expensive'].includes(f.sort))) {
    f.sort = f.q ? 'relevance' : 'popular';
  }
  if (!approved) f.pmin = f.pmax = 0;
  // Разбор свободного текста в старом поиске тоже умеет задавать границы цен.
  const result = await searchCatalog(all, f, { interpret: approved, withFacets: true });
  const { pmin, pmax } = result.f;
  let list = pmin || pmax ? result.list.filter(p => p.price != null) : result.list;
  if (recommended && !f.q && f.sort === 'popular' && !f.wmin && !f.wmax && !f.vml &&
      !pmin && !pmax && !C.FILTER_KEYS.some(key => f[key].length)) {
    // Первой фасовкой карточки станет именно та, которую указал заводчик.
    list = [recommended, ...list.filter(p => p.id !== recommended.id)];
  }
  return { f, cards: cardsFor(list, all), facets: result.facets || C.filterProducts(all, result.f).facets };
}

async function basket(db, userId, iam) {
  const { field, join } = projection(iam);
  const { rows } = await db.query(`SELECT ${fields},c.qty,c.selected ${field}
    FROM iam_cart_items c JOIN products p ON p.id=c.product_id ${join}
    WHERE c.user_id=$1 AND c.kind=$2 ORDER BY c.added_at,c.product_id`, [userId,iam.kind]);
  const selected = rows.filter(row => row.selected);
  const priced = iam.status === 'approved' && selected.length && selected.every(p => p.active && p.price > 0);
  // Старые проводки привязаны к заводчику. У владельца до запуска LED проводок нет.
  const points = iam.status === 'approved' && iam.kind === 'breeder' ? await balance(db, userId) : 0;
  return { rows, selected, points, total: priced ? totalFor(selected) : null,
    count: rows.reduce((sum,p) => sum + p.qty, 0) };
}

async function changeCart(tx, { user, iam }, body, select) {
  if (!canBrowse(iam) || body.kind !== iam.kind) return { status: 403 };
  if (!iam.context || body.context !== iam.context) return { status: 409 };
  const pid = positiveInt(body.product_id);
  const qty = body.qty === '0' ? 0 : positiveInt(body.qty);
  const set = body.set === '1';
  if (!pid || (select ? !['0','1'].includes(body.on) :
    qty === null || qty > 999 || (!set && !qty) || (body.set != null && !set))) return { status: 422 };

  const uid = user.id;
  const current = await tx.query('SELECT id FROM users WHERE id=$1 AND access_epoch=$2 FOR UPDATE', [uid,user.access_epoch]);
  if (!current.rowCount) return { status: 403 };
  const { rows: [m] } = await tx.query(`SELECT m.kind,m.status,m.revision,a.epoch FROM iam_active a
    JOIN iam_memberships m USING(user_id,kind) WHERE a.user_id=$1 FOR UPDATE OF a,m`, [uid]);
  if (!canBrowse(m) || m.kind !== iam.kind) return { status: 403 };
  if (m.epoch !== positiveInt(body.epoch) || m.revision !== positiveInt(body.revision) ||
      m.revision !== iam.revision || m.epoch !== iam.epoch || m.status !== iam.status) return { status: 409 };

  const key = [uid,m.kind,pid];
  const where = 'WHERE user_id=$1 AND kind=$2 AND product_id=$3';
  if (select) {
    const result = await tx.query(`UPDATE iam_cart_items SET selected=$4 ${where}`, [...key,body.on === '1']);
    if (!result.rowCount) return { status: 404 };
  } else if (qty === 0) {
    await tx.query(`DELETE FROM iam_cart_items ${where}`, key);
  } else {
    const { field, join } = projection(m);
    const { rows: [p] } = await tx.query(`SELECT p.id ${field} FROM products p ${join}
      WHERE p.id=$1 AND p.active FOR SHARE OF p`, [pid]);
    if (!p) return { status: 404 };
    if (m.status === 'approved' && !p.price) return { status: 422 };
    const changed = await tx.query(`INSERT INTO iam_cart_items AS c(user_id,kind,product_id,qty)
      VALUES ($1,$2,$3,$4) ON CONFLICT(user_id,kind,product_id) DO UPDATE
      SET qty=CASE WHEN $5 THEN EXCLUDED.qty ELSE c.qty+EXCLUDED.qty END,
          selected=CASE WHEN $5 THEN c.selected ELSE true END
      WHERE $5 OR c.qty + EXCLUDED.qty <= 999`, [...key,qty,set]);
    if (!changed.rowCount) return { status: 422 };
  }
  const cart = await basket(tx, uid, m);
  return { status: 200, qty: cart.rows.find(p => p.id === pid)?.qty || 0, count: cart.count };
}

module.exports = { canBrowse, positiveInt, catalog, recommendation, search, basket, changeCart, seedOwnerPrices };
