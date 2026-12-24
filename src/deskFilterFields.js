const { escapeLiteral } = require('pg');
const { stores } = require('./cities');
const warehouseLabel = require('./warehouseLabel');
const { METHODS, PAYMENTS } = require('./checkout');
const { deliveryStages } = require('./orderStatus');

const paymentStates = {
  paid:'Оплачен', pending:'Ожидает оплаты', review:'Проверить оплату', expired:'Не оплачен',
  reversed:'Платёж отменён', refunded:'Оплата возвращена', partial:'Частичный возврат',
};
const options = {
  wh: Object.fromEntries(stores.map(key=>[key,warehouseLabel(key)])),
  method: METHODS,
  delivery: {
    planned:'Запланирована', ...deliveryStages, delivered:'Доставлен', undated:'Дата не назначена',
    pickup:'Самовывоз', received:'Получен', cancelled:'Отменён',
  },
  pay: Object.fromEntries(Object.entries(PAYMENTS).map(([key,[label]])=>[key,label])),
  check: {unknown:'Оплата не проверена', ...paymentStates},
};

// SQL строится только по справочникам приложения. Значения фильтров передаются отдельно.
const method = "(o.details->>'method')";
const pay = "(o.details->>'payment')";
const fee = "(o.details->>'delivery_price')";
const date = "(o.details->>'date')";
const storeCases = stores.flatMap(key=>[...new Set([key,warehouseLabel(key)])].map(name=>
  `WHEN ${escapeLiteral(name)} THEN ${escapeLiteral(key)}`));

// orders.total уже numeric(14,2), баллы целые. Неизвестный тариф не входит в итог
// списка, но при проверке оплаты курьерского заказа требует ручной сверки.
const amount = `(o.total - o.points_used + CASE
    WHEN ${fee} IS NULL THEN 0
    WHEN ${fee} ~ '^[0-9]{1,12}([.][0-9]{1,2})?$' THEN ${fee}::numeric END)`;
const fields = {
  // Порядок как в orderRouting.warehouse. В маршруте хранится название, в заказе — ключ.
  wh: `(CASE coalesce(nullif(o.details->>'orderWarehouse',''),
      CASE WHEN ${method}='pickup' THEN o.details->>'point' ELSE o.details#>>'{delivery,warehouse}' END)
    ${storeCases.join('\n    ')} END)`,
  route: `(CASE WHEN ${method}='courier'
    THEN coalesce(nullif(o.details#>>'{delivery,route}',''),'__none') END)`,
  method,
  delivery: `(CASE
    WHEN o.status='cancelled' THEN 'cancelled'
    WHEN ${method}='pickup' THEN CASE WHEN o.status='delivered' THEN 'received' ELSE 'pickup' END
    WHEN o.status='delivered' THEN 'delivered'
    WHEN o.delivery_status IN (${Object.keys(deliveryStages).map(escapeLiteral).join(',')}) THEN o.delivery_status
    WHEN nullif(${date},'') IS NOT NULL THEN 'planned'
    ELSE 'undated' END)`,
  pay,
  check: `(CASE
    WHEN pc.order_id IS NULL THEN 'unknown'
    WHEN ${pay}='online' AND coalesce(o.details->'payment_review','null'::jsonb) IN ('null','false','0','""')
      AND (${method} IS DISTINCT FROM 'courier' OR ${fee} IS NOT NULL)
      AND pc.edit_revision=o.edit_revision AND pc.amount_kopecks=100*${amount}
      AND pc.state IN (${Object.keys(paymentStates).map(escapeLiteral).join(',')})
    THEN pc.state ELSE 'review' END)`,
  amount,
  day: `(CASE WHEN ${date} ~ '^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$' THEN ${date} END)`,
  created: "to_char(o.created_at AT TIME ZONE 'Europe/Moscow','YYYY-MM-DD')",
};

module.exports = { fields, options };
