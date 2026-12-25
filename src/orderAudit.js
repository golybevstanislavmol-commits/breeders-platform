const { rub } = require('./html');
const {orderStatus}=require('./orderStatus');
const {paymentLabel}=require('./paymentMethods');

const siteEditConfirmation='Изменения заказа подтверждены в 1С';

// В журнале source указывает, откуда пришло подтверждение. При ручной
// сверке тоже есть actor, но тогда сотрудник принимает данные из 1С.
function eventOrigin({source,actor,note}) {
  return source==='onec' && actor && note===siteEditConfirmation ? 'site' : source;
}

// Журнал доступен в карточке сотрудника. В историю попадают только изменившиеся
// значения, а не тело HTTP-запроса, подписи или незавершённые правки.
function seriesChanges(before,after) {
  const key=item=>JSON.stringify(item?.seriesChoice?.map(l=>[l.id,l.packs]).sort());
  if(key(before)===key(after)) return [];
  const item=after||before;
  const label='Серии · '+[item.name,item.sku].filter(Boolean).join(' · ');
  const value=(line,showKey=false)=>!line?'':!line.seriesChoice?'Автоматически':
    require('./deskSeries').forEditor(line.seriesChoice)
      .map(l=>l.label+(showKey?' ('+l.key.slice(-6)+')':'')+' · '+l.packs+' уп.').join(', ');
  const same=value(before)===value(after);
  return [{label,from:value(before,same),to:value(after,same)}];
}

function diff(before, after) {
  const changes=[];
  function add(label,a,b,personal=false) {
    const from=a??'', to=b??'';
    if (from!==to) changes.push({label,from,to,...(personal && {personal})});
  }
  const lines=items=>new Map((items||[]).map((i,n)=>[(i.product_id??'old'+n)+'/'+(i.sku||''),i]));
  const old=lines(before.items), next=lines(after.items);
  for (const id of new Set([...old.keys(),...next.keys()])) {
    const a=old.get(id), b=next.get(id), item=b||a;
    const label=[item.name,item.sku].filter(Boolean).join(' · ') || 'Товар № '+item.product_id;
    const value=i=>!i ? '' : i.offerTotal==null ? i.qty+' шт. × '+rub(i.price) : i.qty+' шт. · по акции '+rub(i.offerTotal);
    // Количество сохраняем отдельно, чтобы отличать изменение состава от
    // переоценки без разбора названия товара и форматированной суммы.
    const fromQty=Number(a?.qty??0), toQty=Number(b?.qty??0);
    if (fromQty!==toQty) changes.push({label,from:value(a),to:value(b),item:{sku:item.sku||'',fromQty,toQty}});
    else add(label,value(a),value(b));
    changes.push(...seriesChanges(a,b));
  }
  add('Сумма товаров',rub(before.total),rub(after.total));
  const a=before.details||{}, b=after.details||{};
  const field=(title,fn,personal)=>add(title,fn(a),fn(b),personal);
  const { METHODS }=require('./checkout');
  field('Акция',d=>d.offer?.title);
  field('Способ получения',d=>METHODS[d.method]||d.method);
  field('Оплата',paymentLabel);
  field('Проверка оплаты',d=>d.payment_review?'Требуется':'');
  field('Пункт самовывоза',d=>d.point);
  for (const [k,name] of Object.entries({city:'Город склада',address:'Адрес склада',hours:'Часы выдачи',note:'Условия выдачи'})) {
    field(name,d=>d.pickup_location?.[k]);
  }
  add('Адрес доставки',a.method==='pickup'?'':before.address,b.method==='pickup'?'':after.address,true);
  field('Для курьера',d=>d.addr_note||d.addr?.note,true);
  field('Комментарий к заказу в 1С',d=>d.onecNotes?.order?.replace(/\r\n?/g,'\n'),true);
  field('Дополнительная информация по доставке в 1С',d=>d.onecNotes?.delivery?.replace(/\r\n?/g,'\n'),true);
  field('Доставка',d=>d.delivery_price==null ? (d.method==='courier'?'Уточнить':'') : rub(d.delivery_price));
  field('Дата доставки',d=>d.date?.split('-').reverse().join('.'));
  field('Интервал',d=>d.slot);
  field('Склад заказа',d=>require('./warehouseLabel')(d.orderWarehouse));
  field('Подразделение',d=>d.division?.name);
  field('Склад маршрута',d=>d.delivery?.warehouse);
  field('Маршрут',d=>d.delivery?.route);
  if (a.delivery?.route===b.delivery?.route) field('Зона доставки',d=>d.delivery?.zoneId);
  field('Покупатель',d=>(d.buyer||d).name,true);
  field('Телефон покупателя',d=>(d.buyer||d).phone,true);
  field('Связь',d=>({call:'Звонок',telegram:'Telegram',whatsapp:'WhatsApp'})[d.contact]||d.contact);
  field('Получатель',d=>d.for_other ? d.name : 'Покупатель',true);
  field('Телефон получателя',d=>d.for_other ? d.phone : '',true);
  add('Комментарий к заказу',before.comment,after.comment,true);
  add('Комментарий менеджера',before.manager_note,after.manager_note,true);
  return changes;
}

// Вызывается в той же транзакции, что и запись заказа. Сохраняем имя на дату правки.
async function record(db,order,actor,{from=orderStatus(order),status=order.status,note,changes,source,action}={}) {
  const next=status===order.status?orderStatus(order):status;
  const {rows:[event]}=await db.query(`INSERT INTO order_events
    (order_id,actor,actor_name,from_status,status,note,changes,source)
    VALUES ($1,$2,(SELECT name FROM users WHERE id=$2),$3,$4,$5,$6,$7) RETURNING id`,
    [order.id,actor,from,next,note,changes?.length ? JSON.stringify(changes) : null,source]);
  if (order.status!==status && (status==='shipped'&&source!=='onec'||['cancelled','delivered'].includes(status))) {
    await db.query('DELETE FROM order_edit_drafts WHERE order_id=$1',[order.id]);
  }
  const origin=eventOrigin({source,actor,note});
  await require('./adminOrderAlerts').changed(db,order.id,{actor,source:origin,from,status:next,changes,action});
  return event;
}

module.exports={diff,record,seriesChanges,siteEditConfirmation,eventOrigin};
