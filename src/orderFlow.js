const { award } = require('./points');
const { totalFor } = require('./money');
const utOrders = require('./onec/exchangeAdmin');
const { Stop } = require('./onec/exchange');
const warehouse = require('./onec/warehouse');
const {writeBlock} = require('./onec/shipmentBill');
const {orderStatus} = require('./orderStatus');
const {requiresPaymentReview} = require('./paymentMethods');

// Одни и те же переходы для списка администратора и рабочего места.
const transitions = {
  new: ['confirmed', 'cancelled'],
  confirmed: ['shipped', 'cancelled'],
  warehouse: [], to_ship: [], prepared: [], partial: [],
  shipped: [], // Факт выдачи со склада не подтверждает вручение.
};

// При смене способа оплаты сохраняем прежнюю отметку для проверки.
// У отмены отдельные правила, учитывающие взаиморасчёты с заказом.
const paymentEditBlock = 'Сначала согласуйте изменение оплаты с администратором.';
const reviewPayment = o => o.points_used > 0 || !!o.details?.payment_review || requiresPaymentReview(o.details?.payment);

function editBlock(o) {
  if (String(o.details?.version)==='2') return 'Измените заказ в разделе «Заказы отдела» через согласование V2.';
  if (o.delivery_status==='courier') return 'Заказ передан курьеру. Уточните статус доставки перед изменением.';
  if (o.warehouse_status) return warehouse.reason('locked');
  if (o.exchange && ['new','confirmed'].includes(o.status) && warehouse.reason(o.warehouse_state)) return warehouse.reason(o.warehouse_state);
  if (o.exchange && writeBlock(o.remote_shipment)) return writeBlock(o.remote_shipment);
  if (o.cancel_request_id) return 'Изменения доступны после решения администратора по запросу на отмену.';
  if (!['new','confirmed'].includes(o.status)) return 'Изменить заказ можно до отгрузки или отмены.';
  if (o.exchange) {
    if (['queued','working'].includes(o.exchange)) return o.pending_edit
      ? 'Изменения отправлены в 1С. Пока показана предыдущая версия заказа.'
      : 'Дождитесь завершения обмена с 1С.';
    if (o.exchange!=='synced' || !o.onec_auto || !o.retail_edit || !o.remote_ref || !o.remote_version ||
      o.warehouse_state!=='clear' || !require('./onec/intake').enabled() || !require('./onec/intake').retail())
      return 'Заказ связан с 1С. Для правки нужна успешная сверка документа и резерва.';
    if (o.details?.payment==='online') {
      const reason=require('./onec/onlineEdit').reason(o);
      if (reason) return reason;
    } else if (o.details?.payment_review || requiresPaymentReview(o.details?.payment))
      return paymentEditBlock;
  }
  if (!o.assignable) return 'Карточка клиента недоступна для изменения заказа.';
  if (!o.items.length || o.total!==totalFor(o.items)) return 'Сначала сверьте сумму заказа и состав товаров с администратором.';
  return '';
}

function nextStatuses(order) {
  if (String(order.details?.version)==='2') return [];
  if (order.cancel_request_id || (order.delivery_status==='courier' && orderStatus(order)!=='shipped')) return [];
  if (order.exchange && (order.exchange !== 'synced' || !utOrders.enabled() || (order.status === 'new' && !order.onec_auto))) return [];
  if (order.remote_shipment?.uncertain || (order.warehouse_status &&
      (!order.exchange || order.remote_shipment?.stage!==order.warehouse_status))) return [];
  const next = (transitions[orderStatus(order)] || []).filter(s=>s!=='shipped'||!order.dispatch);
  return order.exchange && (order.warehouse_state!=='clear' || writeBlock(order.remote_shipment))
    ? next.filter(s=>s!=='cancelled') : next;
}

// Вызывается внутри транзакции после SELECT заказа FOR UPDATE.
async function change(db, o, { status, total = o.total, actor, managerNote = o.manager_note, cancelReason, reviewed = false, adminList = false }) {
  if (String(o.details?.version)==='2') return {error:'Измените заказ в разделе «Заказы отдела» через согласование V2.'};
  const allowed = transitions[orderStatus(o)];
  if (o.delivery_status==='courier' && status!==o.status) {
    return {error:'Заказ передан курьеру. Сначала уточните статус доставки.'};
  }
  if (!allowed || (status !== o.status && !allowed.includes(status))) {
    return { error: 'Такой переход статуса недоступен. Обновите заказ.' };
  }
  if (total !== o.total) return { error: 'Сумму заказа нельзя менять отдельно от товаров.' };
  if ((o.cancel_request_id && status !== 'cancelled') ||
      (status === 'cancelled' && !reviewed && (o.cancel_request_id || await require('./cancelPayment').currentReason(db,o,adminList)))) {
    return { error: 'Администратору нужно проверить оплату и отмену в рабочем месте.' };
  }
  if (status === 'cancelled' && !cancelReason?.trim()) return { error: 'Укажите причину отмены.' };
  if (status === 'shipped' && o.status === 'confirmed' && o.details?.method === 'courier' && o.details.delivery_price == null) {
    return { error: 'Сначала согласуйте стоимость доставки в рабочем месте. Для бесплатной доставки укажите 0 ₽.' };
  }
  if (status !== o.status && status !== 'cancelled' &&
      (!Array.isArray(o.items) || !o.items.length || totalFor(o.items) !== o.total)) {
    return { error: 'Сумма заказа отличается от суммы товаров. Сверьте заказ до смены статуса.' };
  }
  const link = (await db.query(`SELECT state, job->'map'->>'retail'='true' AS retail,
    job->>'dispatch'='true' AS dispatch,job->'shipment' AS shipment
    FROM ut_orders WHERE order_id=$1 FOR UPDATE`, [o.id])).rows[0];
  if (status!==o.status && (link?.shipment?.uncertain || (status==='shipped' && link?.dispatch) ||
      (o.warehouse_status && (!link || link.shipment?.stage!==o.warehouse_status)))) {
    return { error:'Этап отгрузки задаёт склад. Проверьте последнюю сверку с 1С.' };
  }
  if (link) {
    if (!utOrders.enabled() || link.state !== 'synced' || (o.status === 'new' && !link.retail)) {
      return { error: 'Проверьте обмен с 1С вместе с администратором перед сменой статуса.' };
    }
    if (status === 'cancelled') {
      if (o.status !== 'confirmed' && !(link.retail && o.status==='new')) return { error: 'Отмена после отгрузки требует проверки' };
      try {
        await utOrders.cancel(db, o, actor, {verifyPayment:!reviewed,note:cancelReason});
        if (!reviewed) return { queued: 'Проверяем оплату и склад в 1С. При оплате или ошибке сверки платежа запрос получит администратор.' };
        return { queued: 'Отмена в очереди. Баллы вернутся после подтверждения из 1С.' };
      } catch (e) {
        if (!(e instanceof Stop)) throw e;
        return { error: e.message };
      }
    }
  }
  const { rows: [updated] } = await db.query(
    'UPDATE orders SET status=$2, manager_note=$3, updated_at=now() WHERE id=$1 RETURNING *',
    [o.id, status, managerNote]);
  if (!link && o.status === 'new' && status === 'confirmed') await utOrders.automatic(db, updated, actor);
  if (status === 'cancelled' && o.points_used) {
    await award(db, { userId: o.user_id, amount: o.points_used, reason: 'refund', refType: 'order', refId: o.id, comment: `Заказ №${o.id}` });
  }
  return {};
}

module.exports = { change, transitions, nextStatuses, reviewPayment, editBlock, paymentEditBlock };
