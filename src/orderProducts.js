const { html } = require('./html');
const { productUrl } = require('./shopViews');

const sku = item => String(item.sku || '').trim();

// На сайте сверяем также артикул, чтобы не открыть заменённую карточку.
// Архивные номера 1С не являются идентификаторами товаров магазина.
function match(item,p) {
  return p?.active && p.price>0 && (!sku(item) || sku(item)===sku(p)) ? p : null;
}

// Одна выборка для видимой страницы. Не добавляем ссылки в снимки заказов.
async function resolve(db,site,archive) {
  const ids = site.map(i=>i.product_id).filter(Number.isInteger);
  const codes = [...new Set(archive.map(sku).filter(Boolean))];
  const links = new Map();
  if (!ids.length && !codes.length) return links;
  const {rows} = await db.query(`SELECT id,sku,active,price FROM products
    WHERE active AND price>0 AND (id=ANY($1::int[]) OR trim(sku)=ANY($2::text[]))`,[ids,codes]);
  const byId = new Map(), bySku = new Map();
  for (const p of rows) {
    byId.set(p.id,p);
    const key=sku(p);
    if (key) bySku.set(key,bySku.has(key) ? null : p);
  }
  for (const item of site) links.set(item,byId.get(item.product_id));
  for (const item of archive) links.set(item,bySku.get(sku(item)));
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

module.exports={resolve,title};
