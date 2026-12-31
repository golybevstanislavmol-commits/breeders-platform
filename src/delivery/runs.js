const { html, rub } = require('../html');
const { orderStatus, ORDER_STATUS } = require('../orderStatus');
const { cents } = require('../money');

function validDay(s) {
  return typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) &&
    new Date(s).toISOString().slice(0, 10) === s;
}
const moscowDay = (offset = 0) => new Date(Date.now() + 10800000 + 86400000 * offset).toISOString().slice(0, 10);
const requestedDay = requested => requested === 'pending' ? '' : validDay(requested) ? requested : moscowDay(1);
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
function groupOrders(rows, weights, estimate) {
  const groups = new Map();
  for (const o of rows) {
    const { warehouse, route, zoneId } = v2(o) ? o.details : o.details.delivery || {};
    const key = JSON.stringify([zoneId, warehouse, route]);
    if (!groups.has(key)) groups.set(key, { warehouse, route, orders: [], grams: 0, estimated: 0, missing: 0, total: 0 });
    const batch = groups.get(key);
    batch.orders.push(o);
    batch.total += goods(o);
    for (const line of o.items) {
      const p = weights.get(productId(o,line));
      const match = p && (!line.sku || line.sku === p.sku) && (!line.pack || !p.pack || line.pack === p.pack);
      if (match && p.weight > 0) batch.grams += Math.round(p.weight * 1000) * line.qty;
      else {
        const grams = estimate?.(line.pack || (match && p.pack));
        if (grams > 0) {
          batch.grams += grams * line.qty;
          batch.estimated += grams * line.qty;
        } else batch.missing += line.qty;
      }
    }
  }
  return [...groups.values()];
}

async function runs(db, requested) {
  const day = requestedDay(requested);
  // Срез по данным в заказе. Изменения настроек не переносят уже оформленные заказы.
  const deliveries = `FROM orders WHERE status IN ('new','confirmed','shipped') AND (details->>'method'='courier'
    OR (details->>'version'='2' AND details->>'method'='delivery'))`;
  const { rows: days } = await db.query(`SELECT coalesce(details->>'date','') AS day, count(*)::int AS n
    ${deliveries} GROUP BY 1 ORDER BY 1`);
  const { rows } = await db.query(`SELECT id,status,warehouse_status,total,points_used,details,address,items ${deliveries}
    AND coalesce(details->>'date','')=$1 ORDER BY coalesce(details->>'warehouse',details#>>'{delivery,warehouse}'),coalesce(details->>'route',details#>>'{delivery,route}'),id`,[day]);
  const ids = [...new Set(rows.flatMap(o=>o.items.map(i=>productId(o,i))).filter(Number.isInteger))];
  const weights = new Map((await db.query('SELECT id,sku,weight FROM products WHERE id=ANY($1::int[])',[ids])).rows.map(p=>[p.id,p]));
  return renderRuns({day,days,groups:groupOrders(rows, weights)});
}

function renderRuns({day,days,groups}, options = {}) {
  const count = groups.reduce((sum, g) => sum + g.orders.length, 0);
  const title = options.title || html`<div class="page-head"><h1>Заказы по рейсам</h1><a href="/admin/delivery">К проверке адреса</a></div>`;
  const orderLink = options.orderLink || (o => html`<a href="${v2(o)?'/manager/v2-orders/':'/admin/desk/'}${o.id}"><b>Заказ № ${o.id}</b></a>`);
  const link = (d, label) => html`<a href="?day=${d || 'pending'}${options.filterQuery || ''}" class="btn small ${day===d?'run-selected':'ghost'}" ${day===d&&html`aria-current="date"`}>
    ${label} · ${days.find(r=>r.day===d)?.n||0}</a>`;
  return html`${title}
    <section class="panel">
      <form class="filters" method="get">
        <label>День доставки <input name="day" type="date" value="${day}" ${(!options.filters || !!day) && 'required'}></label>
        ${options.filters}
        <button class="btn small">Показать</button>
      </form>
      <p class="filters">${link(moscowDay(),'Сегодня')} ${link(moscowDay(1),'Завтра')} ${link('','Без даты')}
        ${days.filter(r=> validDay(r.day) && r.day!==moscowDay() && r.day!==moscowDay(1)).map(r=>link(r.day,calendar(r.day)))}</p>
      <p>${day ? calendar(day) : 'Согласовать дату'} · Заказов в работе — ${count}</p>
      <p class="muted">${options.goodsNote||'Указана стоимость товаров до списания баллов.'} ${options.weightNote || 'Вес с упаковкой по текущему каталогу.'} Отменённые и полученные заказы исключены.</p>
    </section>
    ${groups.map(g=>html`<section class="panel run-group" ${!options.noInlineStyle && html`style="overflow-wrap:anywhere"`}>
      <h2>${[g.warehouse,g.route || 'Без назначенного маршрута'].filter(Boolean).join(' · ')}</h2>
      <p><b>Заказов — ${g.orders.length} · ${rub(g.total/100)}${(g.grams||!g.missing)&&html` · ${g.estimated && g.estimated === g.grams ? '≈ ' : ''}${weight(g.grams)}`}</b>
        ${g.estimated > 0 && g.estimated < g.grams && html`<span class="muted"> · из них по фасовке ≈ ${weight(g.estimated)}</span>`}
        ${g.missing ? html`<span class="muted"> · без данных о весе — ${g.missing} шт.</span>` : ''}</p>
      ${g.orders.map(o=>html`<p class="run-order" ${!options.noInlineStyle && html`style="border-top:1px solid var(--line);padding-top:12px"`}>
        ${orderLink(o)} · ${ORDER_STATUS[orderStatus(o)]} · ${rub(goods(o)/100)}
        ${(v2(o)?o.details.feeCents:o.details.delivery_price)==null?' · согласовать стоимость доставки':''}
        ${o.details.requestedDate && ' · дата на согласовании'}
        ${(o.address || o.details.interval || o.details.slot) && html`<br>${o.address} ${v2(o)?o.details.interval:o.details.slot}`}</p>`)}
    </section>`)}`;
}

module.exports = { runs, validDay, moscowDay, requestedDay, productId, goods, groupOrders, renderRuns };
