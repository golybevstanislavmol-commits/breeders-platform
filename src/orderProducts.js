const { html } = require('./html');
const { productUrl } = require('./shopViews');

const {ref,variant} = require('./onec/identity');
const sku = item => String(item.sku || '').trim();

// На сайте сверяем также артикул, чтобы не открыть заменённую карточку.
// Архивные номера 1С не являются идентификаторами товаров магазина.
function match(item,p) {
  return p?.active && p.price>0 && (item.ref ? ref(item.ref)===p.onec_ref : !sku(item) || sku(item)===sku(p)) ? p : null;
}

// Старый архив не хранил ключ упаковки. Только единственная подходящая
// фасовка с тем же коэффициентом годится для автоматического повтора.
function archived(item, rows) {
  const key = ref(item.ref);
  if (!key) return null;
  const found = rows.filter(p => p.onec_ref===key &&
    variant(p.onec_variant)===variant(item.variantRef) &&
    (!item.packRef || ref(item.packRef)===p.onec_pack) &&
    (item.pack>0 ? p.onec_units*item.pack===+item.qty : p.onec_units===1));
  return found.length===1 && found[0].active && found[0].price>0 ? found[0] : null;
}
async function resolve(db,site,archive) {
  const ids = site.map(i=>i.product_id).filter(Number.isInteger);
  const refs = [...new Set(archive.map(l=>ref(l.ref)).filter(Boolean))];
  const links = new Map();
  if (!ids.length && !refs.length) return links;
  const {rows} = await db.query(`SELECT id,sku,active,price,onec_ref,onec_pack,onec_variant,onec_units FROM products
    WHERE id=ANY($1::int[]) OR onec_ref=ANY($2::uuid[])`,[ids,refs]);
  const byId = new Map(rows.map(p=>[p.id,p]));
  for (const item of site) links.set(item,byId.get(item.product_id));
  for (const item of archive) links.set(item,archived(item,rows));
  return links;
}

function title(item,row) {
  if (!item) return '';
  const label=item.name||item.sku||'Товар';
  const p=match(item,row);
  if (!p && !sku(item)) return label;
  const href=p ? productUrl(p) : '/app/shop?'+new URLSearchParams({q:sku(item)});
  const hint=p ? 'Открыть товар в новой вкладке' : 'Найти по артикулу в каталоге';
  return html`<a class="ds-product" href="${href}" target="_blank" rel="noopener" title="${hint}">${label}<span aria-hidden="true"> ↗</span></a>`;
}

module.exports={resolve,title,archived};
