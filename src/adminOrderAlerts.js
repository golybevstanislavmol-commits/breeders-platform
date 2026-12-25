const { ORDER_STATUS } = require('./orderStatus');
const { rub } = require('./html');

const recipient = `u.is_admin AND NOT u.desk_guest AND u.role <> 'staff_disabled' AND u.tg_chat_id > 0`;
const shipmentWarning = 'Не удалось подтвердить отгрузку 3 раза подряд';

// В журнале бывают произвольные названия товаров, телефоны и комментарии.
// В сообщение попадают только известные категории и названия статусов.
const groups = {
  'Сумма товаров':'Сумма товаров', 'Списано баллов':'Баллы',
  'Способ получения':'Способ получения', 'Оплата':'Способ оплаты', 'Проверка оплаты':'Проверка оплаты',
  'Адрес доставки':'Адрес доставки', 'Для курьера':'Инструкции курьеру', 'Доставка':'Стоимость доставки',
  'Дата доставки':'Дата доставки', 'Интервал':'Интервал доставки', 'Склад заказа':'Склад заказа',
  'Подразделение':'Подразделение', 'Склад маршрута':'Маршрут', 'Маршрут':'Маршрут', 'Зона доставки':'Маршрут',
  'Покупатель':'Покупатель', 'Телефон покупателя':'Контакты', 'Связь':'Контакты',
  'Получатель':'Получатель', 'Телефон получателя':'Контакты',
  'Комментарий к заказу':'Комментарий', 'Комментарий менеджера':'Заметка менеджера',
  'Комментарий к заказу в 1С':'Комментарий', 'Дополнительная информация по доставке в 1С':'Инструкции курьеру',
  'Менеджер 1С':'Менеджер 1С', 'Счёт 1С':'Счёт 1С', 'Расходный ордер':'Расходный ордер',
  'Сверка сумм':'Сверка сумм',
};
function category({label}) {
  if (Object.hasOwn(groups, label)) return groups[label];
  if (/^Сери[ия] .*·/.test(label)) return 'Серии';
  if (/^(Пункт самовывоза|Город склада|Адрес склада|Часы выдачи|Условия выдачи)$/.test(label)) return 'Самовывоз';
  return 'Товары или цены';
}

// Один заказ может получить обновления состава, счёта и ордера в одной транзакции.
async function enqueue(db, id, {kind, actor, source, parts=[]}) {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  const { fields } = require('./deskFilterFields');
  await db.query(`INSERT INTO tg_admin_orders AS q
      (admin_id,chat_id,epoch,order_id,kind,origin,parts,amount)
    SELECT u.id,u.tg_chat_id,u.access_epoch,o.id,$2,
      CASE WHEN $3::text IS NOT NULL THEN $3
           WHEN a.is_admin THEN 'Администратор'
           WHEN a.id IS NOT NULL THEN 'Менеджер'
           ELSE 'Сайт' END,
      $5::text[],${fields.amount}
    FROM orders o CROSS JOIN users u LEFT JOIN users a ON a.id=$4
    WHERE o.id=$1 AND ${recipient}
    ON CONFLICT (admin_id,order_id,batch) DO UPDATE SET
      parts=q.parts || excluded.parts,amount=excluded.amount`, [id,kind,source,actor,parts]);
}

async function changed(db, id, {actor, source, from, status, changes, action}) {
  if (!from) return; // Первая запись об оформлении менеджером.
  const parts = [];
  if (from !== status && Object.hasOwn(ORDER_STATUS, from) && Object.hasOwn(ORDER_STATUS, status))
    parts.push(ORDER_STATUS[from] + ' → ' + ORDER_STATUS[status]);
  if (action === 'request_cancel') parts.push('Запрос на отмену');
  if (action === 'reject_cancel') parts.push('Запрос на отмену отклонён');
  if (action === 'conflict') parts.push('Принята версия 1С, проверьте черновик');
  if (action === 'invoice') parts.push('Счёт 1С');
  // Начало и окончание проверки остаются в истории. Предупреждение
  // ставится в очередь отдельно, когда накопится три сбоя подряд.
  if (changes?.length) parts.push(...new Set(changes
    .filter(c=>source!=='onec'||c.label!=='Проверка отгрузки').map(category)));
  // Смена версии до сверки и технические повторы не являются правкой.
  if (!parts.length) return;
  await enqueue(db, id, {kind:'change', actor, source:source==='onec'?'1С':null, parts});
}

function message(row) {
  const num = /^[А-ЯЁA-Z0-9]{1,8}-\d{1,10}$/i.test(row.num || '') ? ' · 1С № ' + row.num : '';
  const onlyWarning = row.parts?.length===1 && row.parts[0]===shipmentWarning;
  const title = row.kind === 'new' ? 'Новый заказ' : onlyWarning ? 'Заказ' : 'Изменён заказ';
  const lines = [title + ' № ' + row.order_id + num,
    row.origin + ' · ' + (row.amount == null ? 'Сумма уточняется' : rub(row.amount))];
  if (row.parts?.length) lines.push([...new Set(row.parts)].join(' · '));
  return lines.join('\n');
}

// Признак «Оплачен» допускается только для актуальной версии и суммы,
// по тем же условиям, что и в списке заказов.
async function payment(db, id) {
  if (!process.env.TELEGRAM_BOT_TOKEN) return;
  const { fields, options } = require('./deskFilterFields');
  const {rows:[row]} = await db.query(`SELECT ${fields.check} AS state FROM orders o
    JOIN order_payment_checks pc ON pc.order_id=o.id WHERE o.id=$1`, [id]);
  if (row) await enqueue(db, id, {kind:'change',source:'Банк',parts:[options.check[row.state]]});
}

module.exports = { recipient, enqueue, changed, message, payment, shipmentWarning };
