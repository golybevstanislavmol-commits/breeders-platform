const { rub } = require('./html');

async function summary(db, now = new Date()) {
  const { fields } = require('./deskFilterFields');
  // Два независимых среза в одном запросе. События старых заказов тоже важны,
  // но число правок не должно умножать сумму оформленных за день заказов.
  const { rows: [s] } = await db.query(`WITH period AS (
    SELECT date_trunc('day', $1::timestamptz, 'Europe/Moscow') AS since, $1::timestamptz AS until
  ), placed AS (
    SELECT o.created_by IS NULL AS site, ${fields.amount} AS amount
    FROM orders o, period
    WHERE o.created_at BETWEEN since AND until AND o.status <> 'cancelled'
  ), totals AS (
    SELECT count(*) FILTER (WHERE site) AS site_n, sum(amount) FILTER (WHERE site) AS site_sum,
      count(*) FILTER (WHERE NOT site) AS staff_n, sum(amount) FILTER (WHERE NOT site) AS staff_sum,
      count(*) AS n, sum(amount) AS total
    FROM placed
  ), activity AS (
    SELECT count(DISTINCT order_id) FILTER (WHERE status <> 'cancelled') AS edited,
      count(DISTINCT order_id) FILTER (WHERE status = 'cancelled' AND from_status <> status) AS cancelled
    FROM order_events, period
    WHERE created BETWEEN since AND until AND from_status IS NOT NULL
      AND (from_status IS DISTINCT FROM status OR jsonb_array_length(changes) > 0)
  )
  SELECT to_char(until AT TIME ZONE 'Europe/Moscow', 'DD.MM.YYYY, HH24:MI') AS stamp, totals.*, activity.*
  FROM period, totals, activity`, [now]);

  return [
    `Заказы за ${s.stamp} МСК`,
    'Оформлено без отменённых',
    `С сайта — ${s.site_n} · ${rub(s.site_sum)}`,
    `Менеджерами — ${s.staff_n} · ${rub(s.staff_sum)}`,
    `Итого — ${s.n} · ${rub(s.total)}`,
    'Суммы с доставкой за вычетом баллов.',
    '',
    'За день, включая прежние заказы',
    `Изменено — ${s.edited} · Отменено — ${s.cancelled}`,
  ].join('\n');
}

module.exports = { summary };
