const { html, rub } = require('../html');
const { orderStatus, ORDER_STATUS } = require('../orderStatus');
const { cents } = require('../money');

function validDay(s) {
  return typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
}
const moscowDay = (offset = 0) => new Date(Date.now() + 10800000 + 86400000 * offset).toISOString().slice(0, 10);
const weight = g => (g / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 3 }) + ' кг';
const calendar = day => day.split('-').reverse().join('.');
const v2 = o => String(o.details?.version)==='2';
const productId = (o,line) => v2(o) ? line.id : line.product_id;
function goods(o) {
  if (!v2(o)) return cents(o.total);
  const d=o.details;
  if (Number.isSafeInteger(d.gross) && Number.isSafeInteger(d.discount)) return d.gross-d.discount;
  return cents(o.total)+cents(o.points_used||0)-(d.feeCents||0);
}
function groupOrders(rows, weights) {
  const groups = new Map();
  for (const o of rows) {
    const { warehouse, route, zoneId } = v2(o) ? o.details : o.details.delivery || {};
    const key = JSON.stringify([zoneId, warehouse, route]);
    if (!groups.has(key)) groups.set(key, { warehouse, route, orders: [], grams: 0, missing: 0, total: 0 });
    const batch = groups.get(key);
    batch.orders.push(o);
    batch.total += goods(o);
    for (const line of o.items) {
      const p = weights.get(productId(o,line));
      if (p?.weight > 0 && (!line.sku || line.sku === p.sku)) batch.grams += Math.round(p.weight * 1000) * line.qty;
      else batch.missing += line.qty;
    }
  }
  return [...groups.values()];
}

async function runs(db, requested) {
  const day = requested === 'pending' ? '' : validDay(requested) ? requested : moscowDay(1);
  // Срез по данным в заказе. Изменения настроек не переносят уже оформленные заказы.
  const deliveries = `FROM orders WHERE status IN ('new','confirmed','shipped') AND (details->>'method'='courier'
    OR (details->>'version'='2' AND details->>'method'='delivery'))`;
  const { rows: days } = await db.query(`SELECT coalesce(details->>'date','') AS day, count(*)::int AS n
    ${deliveries} GROUP BY 1 ORDER BY 1`);
  const { rows } = await db.query(`SELECT id,status,warehouse_status,total,points_used,details,address,items ${deliveries}
    AND coalesce(details->>'date','')=$1 ORDER BY coalesce(details->>'warehouse',details#>>'{delivery,warehouse}'),coalesce(details->>'route',details#>>'{delivery,route}'),id`,[day]);
  const ids = [...new Set(rows.flatMap(o=>o.items.map(i=>productId(o,i))).filter(Number.isInteger))];
  const weights = new Map((await db.query('SELECT id,sku,weight FROM products WHERE id=ANY($1::int[])',[ids])).rows.map(p=>[p.id,p]));
  const groups = groupOrders(rows, weights);
  const link = (d, label) => html`<a href="?day=${d || 'pending'}" class="btn small ${day===d?'run-selected':'ghost'}">
    ${label} · ${days.find(r=>r.day===d)?.n||0}</a>`;
  return html`<div class="page-head"><h1>Заказы по рейсам</h1><a href="/admin/delivery">К проверке адреса</a></div>
    <section class="panel">
      <form class="filters" method="get">
        <label>День доставки <input name="day" type="date" value="${day}" required></label>
        <button class="btn small">Показать</button>
      </form>
      <p class="filters">${link(moscowDay(),'Сегодня')} ${link(moscowDay(1),'Завтра')} ${link('','Без даты')}
        ${days.filter(r=> validDay(r.day) && r.day!==moscowDay() && r.day!==moscowDay(1)).map(r=>link(r.day,calendar(r.day)))}</p>
      <p>${day ? calendar(day) : 'Согласовать дату'} · Заказов в работе — ${rows.length}</p>
      <p class="muted">Указана стоимость товаров до списания баллов. Вес с упаковкой по текущему каталогу. Отменённые и полученные заказы исключены.</p>
    </section>
    ${groups.map(g=>html`<section class="panel" style="overflow-wrap:anywhere">
      <h2>${[g.warehouse,g.route].filter(Boolean).join(' · ')||'Без назначенного маршрута'}</h2>
      <p><b>Заказов — ${g.orders.length} · ${rub(g.total/100)}${(g.grams||!g.missing)&&html` · ${weight(g.grams)}`}</b>
        ${g.missing ? html`<span class="muted"> · без данных о весе — ${g.missing} шт.</span>` : ''}</p>
      ${g.orders.map(o=>html`<p style="border-top:1px solid var(--line);padding-top:12px">
        <a href="${v2(o)?'/manager/v2-orders/':'/admin/desk/'}${o.id}"><b>Заказ № ${o.id}</b></a> · ${ORDER_STATUS[orderStatus(o)]} · ${rub(goods(o)/100)}
        ${(v2(o)?o.details.feeCents:o.details.delivery_price)==null?' · согласовать стоимость доставки':''}
        <br>${o.address} ${v2(o)?o.details.interval:o.details.slot}</p>`)}
    </section>`)}`;
}

module.exports = { runs, validDay, moscowDay };
