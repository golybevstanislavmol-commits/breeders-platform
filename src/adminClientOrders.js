const { html } = require('./html');
const utPayment = require('./utPaymentView');
const { badge, ORDER_STATUS } = require('./views');
const { orderStatus } = require('./orderStatus');
const { amount, unknownFee, search } = require('./deskView');

// Заказ принадлежит учётной записи или гостю, привязанному к контакту.
// Телефон может также встречаться у получателя или в другом кабинете.
async function clientOrders(db, subject) {
  const owner = subject.startsWith('c')
    ? 'u.desk_contact_id=$1'
    : 'u.id=$1 AND u.desk_contact_id IS NULL';
  const { rows } = await db.query(`SELECT o.id,o.status,o.warehouse_status,o.total,o.points_used,o.created_by,
      to_char(o.created_at AT TIME ZONE 'Europe/Moscow','DD.MM.YYYY, HH24:MI') AS stamp,
      jsonb_build_object('method',o.details->'method','delivery_price',o.details->'delivery_price') AS details,
      ut.job->>'number' AS number,${utPayment.shopField}
    FROM users u JOIN orders o ON o.user_id=u.id
    LEFT JOIN ut_orders ut ON ut.order_id=o.id
    WHERE ${owner} AND NOT u.is_admin AND u.role='breeder'
    ORDER BY o.id DESC LIMIT 5`, [subject.slice(1)]);
  const query = search({ view:'all', subject });
  return html`<section class="panel archive" aria-label="Заказы клиента">
    <div class="page-head"><h2>Заказы клиента</h2>
      <a href="/admin/desk${query}">Вся история →</a></div>
    ${!rows.length && html`<p class="muted">На сайте пока нет заказов.</p>`}
    ${rows.map(o=>html`<a class="ar-entry" href="/admin/desk/${o.id}${query}">
      <span><strong>№ ${o.id}</strong>${o.number && html` · 1С № ${o.number}`}
        <small>${o.created_by?'Менеджер':'Сайт'} · ${o.stamp} МСК</small>
        ${utPayment.render(o)}</span>
      <span><b>${amount(o)}</b>${unknownFee(o) && html`<small>Без доставки</small>`}
        <small>${badge(orderStatus(o),ORDER_STATUS)}</small></span>
    </a>`)}
  </section>`;
}

module.exports = { clientOrders };
