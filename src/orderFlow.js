const { award, onOrderDelivered } = require('./points');
const utOrders = require('./onec/exchangeAdmin');
const { Stop } = require('./onec/exchange');

// Вызывается внутри транзакции после SELECT заказа FOR UPDATE.
// Допустимые для роли переходы проверяет вызывающий обработчик.
async function change(db, o, { status, total, actor, managerNote = o.manager_note }) {
  const link = (await db.query('SELECT state FROM ut_orders WHERE order_id=$1 FOR UPDATE', [o.id])).rows[0];
  if (link) {
    const allowed = o.status === 'shipped' ? ['shipped', 'delivered'] : ['confirmed', 'shipped', 'delivered', 'cancelled'];
    if (!utOrders.enabled() || link.state !== 'synced' || total !== o.total || !allowed.includes(status)) {
      return { error: 'Проверьте обмен с 1С. Состав и сумму меняйте через раздел обмена.' };
    }
    if (status === 'cancelled') {
      if (o.status !== 'confirmed') return { error: 'Отмена после отгрузки требует проверки' };
      try {
        await utOrders.cancel(db, o, actor);
        return { queued: 'Отмена в очереди. Баллы вернутся после подтверждения из 1С.' };
      } catch (e) {
        if (!(e instanceof Stop)) throw e;
        return { error: e.message };
      }
    }
  }
  const { rows: [updated] } = await db.query(
    'UPDATE orders SET status=$2, total=$3, manager_note=$4, updated_at=now() WHERE id=$1 RETURNING *',
    [o.id, status, total, managerNote]);
  if (!link && o.status === 'new' && status === 'confirmed') await utOrders.automatic(db, updated, actor);
  if (status === 'delivered') await onOrderDelivered(db, updated);
  if (status === 'cancelled' && o.points_used) {
    await award(db, { userId: o.user_id, amount: o.points_used, reason: 'refund', refType: 'order', refId: o.id, comment: `Заказ №${o.id}` });
  }
  return {};
}

module.exports = { change };
