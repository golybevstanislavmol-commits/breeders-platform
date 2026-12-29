const C = require('../../catalog');
const { searchCatalog, cardsFor } = require('../productSearch');
const { balance } = require('../../points');
const { totalFor } = require('../../money');
const manual = require('./ordManual');

// Только для фикстур из тестового каталога. У владельца нет запасной оптовой цены.
async function seedOwnerPrices(db) {
  const {samples} = require('./skuDemo');
  await db.query(`INSERT INTO iam_owner_prices(product_id,price)
    SELECT p.id,d.price FROM unnest($1::text[],$2::numeric[]) d(external_id,price)
    JOIN products p USING (external_id) ON CONFLICT DO NOTHING`,
  [samples.map(p => p.external_id), samples.map(p => p.owner_price)]);
}

function canBrowse(iam) {
  return ['breeder', 'owner'].includes(iam?.kind) && ['pending','clarify','approved'].includes(iam.status);
}

function positiveInt(v) {
  return typeof v === 'string' && /^[1-9]\d{0,9}$/.test(v) && Number(v) <= 2147483647 ? Number(v) : null;
}

// A real 1C item never falls back to either demo price. Matching the dimensions
// again here also closes a stale price if the packaging link changes.
const {zero,ref}=require('../../onec/identity');
const {band}=require('./sku');
const {stockSql,stockJoin}=require('./skuStock');
function projection(iam) {
  const common=`CROSS JOIN sku_config cfg LEFT JOIN sku_content meta ON meta.product_id=p.id`;
  if (iam.status !== 'approved') return { field: '', join: common };
  const breeder=iam.kind==='breeder';
  const type=breeder?'cfg.breeder':'cfg.owner';
  const demo=breeder?'00000000-0000-4000-8000-000000000001':'00000000-0000-4000-8000-000000000002';
  return {
    field:`, CASE WHEN p.onec_issue IS NOT NULL THEN NULL
      WHEN p.onec_ref IS NULL AND cfg.price_version=0 AND ${type}='${demo}'
        THEN ${breeder?'CASE WHEN p.price>0 THEN p.price END':'o.price'}
      ELSE prices.cents*0.01 END AS price`,
    join:`${common} ${breeder?'':'LEFT JOIN iam_owner_prices o ON o.product_id=p.id'}
      LEFT JOIN sku_prices prices ON prices.product_id=p.id AND prices.price_type=${type}
      AND prices.item=p.onec_ref AND prices.pack=p.onec_pack
      AND prices.variant=coalesce(p.onec_variant,'${zero}') AND prices.coefficient=p.onec_units
      AND prices.version=cfg.price_version`
  };
}

const sale=`p.active AND p.onec_issue IS NULL AND NOT coalesce(meta.hidden,false)
  AND coalesce(meta.state,'active')='active'`;
const fields=`p.id,p.name,p.brand,p.category,p.pack,p.sku,p.weight,p.image,p.images,
  meta.line_id,coalesce(meta.similar_ids,'{}') AS "similar", (${sale}) AS active,
  cfg.low,cfg.high,place.city AS "stockCity",stock.item,stock.variant,stock.units AS onec_units,
  (${stockSql})::integer AS availability`;

function locationArgs(uid,kind,location={}) {
  const {city,pickupWarehouse,routeWarehouse}=location;
  const key=pickupWarehouse ?? routeWarehouse;
  return [uid,kind,city ?? null,ref(key),key!=null];
}
function inventory(offset) {
  const [uid,kind,city,wh,forced]=[1,2,3,4,5].map(i=>'$'+(i+offset));
  return `LEFT JOIN users u ON u.id=${uid}
    LEFT JOIN iam_applications app ON app.user_id=u.id AND app.kind=${kind}
    CROSS JOIN LATERAL (SELECT coalesce(${city}::text,app.details->>'city',u.city) AS city) place
    LEFT JOIN sku_inventory stock ON ${stockJoin} AND stock.warehouse=
      CASE WHEN ${forced}::boolean THEN ${wh}::uuid ELSE
        ship_point_warehouse(NULL,place.city,cfg.cities) END`;
}
// Numeric inventory is only one possible source of stock disclosure. Strip
// warehouse and price notes from feed text before search, previews or the cart.
function tradeNote(text){
  return /₽/.test(text)||/\d/.test(text)&&
    /остат(?:ок|к)|остал(?:ось|ся|ись)|склад|в наличии|в продаже|доступно|резерв|запас|\bstock\b|\bavailable\b|руб(?:лей|ля)?(?!\p{L})|\brub\b|цена|цены|стоимость|скидка/iu.test(text);
}
function customerText(p){
  if(tradeNote(p.name)){
    // Keep the title when the warehouse note is a separate suffix.
    const title=p.name.split(/\s*(?:\(|\[|[|·]|\s[—–-]\s)/,1)[0].trim();
    p.name=title&&!tradeNote(title)?title:'Товар';
  }
  if(p.description)p.description=p.description.split(/\r?\n/).filter(line=>!tradeNote(line)).join('\n');
  if(p.features)p.features=p.features.filter(([name,value])=>!tradeNote(name+' '+value));
  return p;
}
function visible(rows){
  const totals=new Map();
  // Multiple packaging choices draw from the same stock. Do not cap quantities.
  for(const r of rows){
    if(!r.item || !r.active || !r.selected || (Object.hasOwn(r,'price') && !r.price)) continue;
    const k=r.item+'/'+r.variant;
    totals.set(k,(totals.get(k)||0)+r.qty*r.onec_units);
  }
  return rows.map(({low,high,availability,item,variant,onec_units,...p})=>{
    const units=availability==null||!onec_units ? null : Math.floor(availability/onec_units);
    const shortage=!!(p.active && p.selected && (!Object.hasOwn(p,'price') || p.price>0) && units!=null && totals.get(item+'/'+variant)>availability);
    return {...customerText(p),in_stock:units>0,stockLabel:band(units,low,high),shortage};
  });
}

async function catalog(db,iam,location,{desk=false}={}){
  const {field,join}=projection(iam);
  const eligible=desk&&iam.status==='approved'&&`(${manual.linked} AND ${manual.missing(iam.kind)})`;
  const {rows:data}=await db.query(`SELECT ${fields},p.sort,p.description,p.barcode,p.pet,p.variant_group,p.features ${field}
      ${eligible?', '+eligible+' AS "manualPrice"':''}
    FROM products p ${join} ${inventory(0)} WHERE ${sale} ${eligible?'OR '+eligible:''} ORDER BY p.sort,p.id`,
    locationArgs(iam.user_id,iam.kind,location));
  const rows=eligible?data.filter(p=>p.price>0||p.manualPrice):data;
  const ids=new Set(rows.map(p=>p.id));
  return visible(rows).map(p=>({...p,similar:p.similar.filter(id=>ids.has(id)),facets:C.facetsOf(p)}));
}

async function recommendation(db, { user, iam, query }, all) {
  if (iam.kind !== 'owner' || iam.status !== 'approved') return {};
  const id = positiveInt(query.recommended);
  if (!id) return {};
  // Never use a URL or an unavailable SKU as evidence of a recommendation.
  // Read only the group key from the accepted invitation, with current rights.
  const {rows:[link]} = await db.query(`SELECT original.variant_group FROM iam_invitations i
    JOIN iam_pets p ON p.invitation_id=i.id AND p.owner_id=i.accepted_by AND p.breeder_id=i.breeder_id
    JOIN products original ON original.id=i.product_id
    JOIN users breeder ON breeder.id=i.breeder_id AND breeder.home_closed_at IS NULL
    JOIN iam_memberships m ON m.user_id=i.breeder_id AND m.kind='breeder' AND m.status='approved'
    WHERE i.accepted_by=$1 AND i.product_id=$2 AND i.revoked_at IS NULL AND p.archived IS NULL
      AND NOT EXISTS (SELECT FROM iam_attribution_cases c WHERE c.pet_id=p.id AND c.resolved_at IS NULL)
    LIMIT 1`, [user.id, id]);
  // Unknown, foreign and revoked links have the same generic fallback.
  if (!link) return {alternatives:[]};
  const recommended = all.find(p => p.id === id && p.active && p.price>0);
  if (recommended) return {recommended};
  const alternatives = link.variant_group ? all.filter(p => p.id!==id && p.active && p.price>0 &&
    p.variant_group===link.variant_group).sort(C.byPack) : [];
  return {alternatives};
}

async function search(all, iam, query, recommended, withFacets = true) {
  const approved = iam.status === 'approved';
  const f = require('./catalogFilters').parse(query,approved);
  if (!Object.hasOwn(C.SORTS, f.sort) || (!approved && ['cheap','expensive'].includes(f.sort))) {
    f.sort = f.q ? 'relevance' : 'popular';
  }
  if (!approved) f.pmin = f.pmax = 0;
  // Верхняя граница сама по себе не исключает null при численном сравнении.
  const priced = p => p.price > 0;
  const source = f.pmin || f.pmax ? all.filter(priced) : all;
  const result = await searchCatalog(source, f, { interpret: approved && !f.qs, withFacets });
  const { pmin, pmax } = result.f;
  let list = result.list;
  if (result.smart) {
    result.f.qs = f.q;
    result.f.fix = !!result.fix;
    // Разбор текста тоже может задать бюджет. Для него считаем товары и
    // варианты фильтров на одной выборке, исключая позиции без цены.
    if (withFacets) {
      const candidates = (pmin || pmax) && source === all ? all.filter(priced) : source;
      const matched = await searchCatalog(candidates, result.f, { interpret:false, withFacets });
      list = matched.list;
      result.facets = matched.facets;
    } else if (pmin || pmax) list = list.filter(priced);
  }
  // «Уточнить цену» не означает бесплатный товар. Сохраняем порядок остальных позиций.
  if (['cheap','expensive'].includes(result.f.sort)) {
    list = list.slice().sort((a,b) => Number(priced(b)) - Number(priced(a)));
  }
  if (recommended && !f.q && f.sort === 'popular' && !f.wmin && !f.wmax && !f.vml &&
      !pmin && !pmax && !Object.keys(f.filterDefs).some(key => f[key].length)) {
    // Первой фасовкой карточки станет именно та, которую указал заводчик.
    list = [recommended, ...list.filter(p => p.id !== recommended.id)];
  }
  return { f:result.f, cards: cardsFor(list, all), facets: result.facets,
    hints: {f:result.f,smart:result.smart,parsed:result.parsed} };
}

async function basket(db,userId,iam,location,override,desk) {
  // The order editor uses its own quantities. It must not mutate the buyer's
  // actual basket, and all packages still draw on the same warehouse stock.
  const source=override ? `(SELECT $1::int AS user_id,$2::text AS kind,id AS product_id,qty,coalesce(selected,true) AS selected,
    rank AS added_at FROM jsonb_to_recordset($8::jsonb) AS parts(id int,qty int,rank int,selected boolean))` : 'iam_cart_items';
  const {field,join}=projection(iam);
  const extra=desk&&override&&iam.status==='approved'?`, (${manual.linked}
    ${desk.prices?'AND '+manual.missing(iam.kind):''}) AS eligible,
    concat(p.onec_ref,'/',p.onec_variant,'/',p.onec_pack,'/',p.onec_units) AS "packKey"`:'';
  const {rows:data}=await db.query(`SELECT ${fields},c.qty,c.selected ${field}
    ${extra}
    FROM ${source} c JOIN products p ON p.id=c.product_id ${join} ${inventory(2)}
    WHERE c.user_id=$1 AND c.kind=$2 ORDER BY c.added_at,c.product_id`,
    [userId,iam.kind,...locationArgs(userId,iam.kind,location),...(override?[JSON.stringify(override.map(({id,qty,selected},rank)=>({id,qty,selected,rank})))]:[])]);
  // The stock calculation must include manually priced packs and all gifts.
  if(extra)manual.apply(data,desk);
  const rows=visible(data);
  const selected=rows.filter(p=>p.active && p.selected && (iam.status!=='approved' || p.price>0));
  const priced=iam.status==='approved' && selected.length;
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
    await tx.query('SELECT id FROM sku_config FOR SHARE');
    const { field, join } = projection(m);
    const { rows: [p] } = await tx.query(`SELECT p.id ${field} FROM products p ${join}
      WHERE p.id=$1 AND ${sale} FOR SHARE OF p`, [pid]);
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

module.exports = { projection, sale, canBrowse, positiveInt, catalog, recommendation, search, basket, changeCart, seedOwnerPrices, customerText };
