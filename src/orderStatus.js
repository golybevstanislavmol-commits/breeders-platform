// Состояние склада не перезаписывает согласование, оплату или факт вручения.
// После снятия ордера у заказа остаётся его исходный этап на сайте.
const ORDER_STATUS = {
  new: 'Новый', confirmed: 'Подтверждён', warehouse: 'Передан на склад',
  to_ship: 'К отгрузке', prepared: 'Подготовлен', partial: 'Частично отгружен',
  shipped: 'Отгружен', delivered: 'Доставлен', cancelled: 'Отменён',
};
const active = ['new','confirmed','shipped'];
const deliveryStages = {courier:'Передан курьеру',failed:'Не доставлен'};

function orderStatus(o) {
  return active.includes(o.status) && o.warehouse_status || o.status;
}

function orderStatusSql(alias='o') {
  if (!/^[a-z_]+$/.test(alias)) throw Error('order alias');
  const s = alias+'.status';
  return `(CASE WHEN ${s} IN ('new','confirmed','shipped')
    THEN coalesce(${alias}.warehouse_status,${s}) ELSE ${s} END)`;
}

function deliveryLabel(o) {
  if (o.status==='cancelled') return 'Отменён';
  if (o.details?.method==='pickup') return o.status==='delivered'?'Получен':'Самовывоз';
  if (o.status==='delivered') return 'Доставлен';
  return deliveryStages[o.delivery_status] || (o.details?.date?'Запланирована':'Дата не назначена');
}

module.exports={ORDER_STATUS,orderStatus,orderStatusSql,deliveryLabel,deliveryStages};
