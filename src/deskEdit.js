const { createHash } = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const D = require('./deskData');
const locks = require('./orderEditLocks');
const drafts = require('./orderDraft');
const audit = require('./orderAudit');
const { isLead } = require('./department');
const CO = require('./checkout');
const { editPaymentConfig } = require('./deskPayments');
const { paymentLabel } = require('./paymentMethods');
const { editBlock, reviewPayment } = require('./orderFlow');
const { checkoutConfig, checkoutRevision } = require('./services/checkoutConfig');
const { applyDelivery } = require('./delivery/ticket');
const { totalFor } = require('./money');
const { maxRedeem, loyalty } = require('./points');
const { rub } = require('./html');

function check(ok,message,status=409) {
  if (!ok) throw new D.DeskError(message,status);
}

// Помимо номера правки учитываем смену статуса, ответственного, согласованный
// тариф и дату. Внутренние заметки можно добавлять независимо от правки состава.
function version(o) {
  return createHash('sha256').update(JSON.stringify([o.id,o.edit_revision,o.subject,o.owner_id,
    o.stopped,o.status,o.items,o.details,o.total,o.points_used,o.address,o.comment,o.manager_note,...(o.exchange?[o.remote_ref,o.remote_version]:[])])).digest('hex');
}

async function prepare(db,user,id,href) {
  const o=await D.order(db,user,id);
  // При перезагрузке GET может прийти до pagehide. Право записи даст только новый acquire.
  if (o.lock_id && o.editor_id!==user.id) throw new D.DeskError(locks.busy(o.lock_name),409);
  const reason=editBlock(o);
  check(!reason,reason);
  if (o.exchange) {
    const warehouse=require('./onec/warehouse');
    const state=await warehouse.forDisplay(o.status,o.exchange,o.remote_ref,o.warehouse_state);
    check(state==='clear',warehouse.reason(state));
  }
  const [buyer,products,benefits]=await Promise.all([
    D.client(db,user,o.subject),
    db.query('SELECT id,brand,name,sku,pack,image,stock,store_stock,price,active FROM products WHERE id=ANY($1::int[])',
      [o.items.map(i=>i.product_id).filter(Number.isInteger)]),
    o.points_used ? loyalty(db,o.user_id) : null,
  ]);
  const byId=new Map(products.rows.map(p=>[p.id,p]));
  const lines=o.items.map(({product_id:id,qty,name,sku,price,seriesChoice,offerTotal,offerGiftQty})=>{
    const current=byId.get(id);
    const same=current && (current.sku||'')===(sku||'');
    // Старую позицию можно сохранить или убрать даже после снятия товара с продажи.
    const p=!Number.isInteger(id) ? null : same && current.active && current.price>0
      ? {...current,price} : {id,name,sku,price,unavailable:true};
    return {p,qty,name,price,offerTotal,offerGiftQty,seriesChoice:require('./deskSeries').forEditor(seriesChoice)};
  });
  return {client:buyer,edit:{id:o.id,linked:!!o.exchange,bankHistory:o.bank_history,href,version:version(o),lines,
    seriesNotice:require('./deskSeries').notice(o.series_alert),details:o.details,notes:o.displayNotes,comment:o.comment,address:o.address,
    points:o.points_used,total:o.total,maxPct:benefits?.tier.max_redeem_pct??100}};
}

function parse(o,b,cfg,total,actor) {
  const prev=o.details||{}, keep=b.keep_delivery==='1';
  const self=prev.buyer||prev;
  const input={...b,addr:'new',address:'',addr_label:prev.addr_label||'',
    name:b.name??(self.name||o.name),phone:b.phone??(self.phone||o.phone)};
  if (o.displayNotes) {
    input.comment??=o.comment;
    input.addr_note??=prev.addr_note;
  }
  if (o.stopped) Object.assign(input,{name:self.name||o.name,phone:self.phone||o.phone,who:prev.for_other?'other':'me',
    r_name:prev.name,r_phone:prev.phone,contact:prev.contact});
  check(!input.who || ['me','other'].includes(input.who),'Проверьте получателя.',400);
  check(!input.contact || ['call','telegram','whatsapp'].includes(input.contact),'Проверьте способ связи.',400);
  if (keep) {
    check(!b.slot && !b.delivery_ticket,'Для смены интервала пересчитайте доставку.');
    if (input.date===prev.date) input.date='';
    input.slot='';
  }
  const paymentCfg=editPaymentConfig(cfg,prev,o.exchange);
  const {details:d,comment,errors}=CO.parseCheckout(input,paymentCfg,o,[],{staffOrder:!!o.created_by,staffDates:true});
  check(!errors.length,errors.join('. '),400);
  // В связанном документе форма оплаты сохраняется при любой правке (queue.alignRevision).
  if (o.exchange || prev.payment===d.payment) {
    if (prev.onecPaymentForm) d.onecPaymentForm=prev.onecPaymentForm;
    else delete d.onecPaymentForm;
  }
  if (d.addr && (d.addr.city!==prev.addr?.city || d.addr.street!==prev.addr?.street)) d.addr.label=d.addr_label='';
  if (!input.contact) delete d.contact;
  if (prev.sberLink===true && d.payment===prev.payment) {
    d.sberLink=true;
    if (prev.sberNumberLink===true) d.sberNumberLink=true;
  }
  if (prev.payment_review || (prev.payment!==d.payment && reviewPayment(o))) d.payment_review=true;
  if (keep) {
    check(d.method==='courier' && prev.method==='courier' && total===o.total &&
      d.addr.city===prev.addr?.city && d.addr.street===prev.addr?.street,
      'Изменился адрес или сумма заказа. Пересчитайте доставку.');
    d.delivery_price=prev.delivery_price??null;
    d.date=d.date||prev.date||'';
    d.slot=prev.slot||'';
    if (prev.delivery) d.delivery=prev.delivery;
  } else {
    const err=applyDelivery(cfg,d,b,total,actor,undefined,{staffDates:true});
    check(!err,err);
  }
  check(String(d.delivery_price??'')===b.expected_delivery,'Стоимость доставки изменилась. Проверьте сумму.');
  return {details:d,comment};
}

// В журнале фиксируем состав и суммы без копий адреса, телефонов и комментария.
function changes(o,items,total,d,comment) {
  const before=o.details||{}, log=[];
  const qty=rows=>new Map(rows.map(i=>[i.product_id+'/' + (i.sku||''),i]));
  const old=qty(o.items), next=qty(items);
  for (const id of new Set([...old.keys(),...next.keys()])) {
    const a=old.get(id), b=next.get(id), item=b||a;
    if (a && b && a.price!==b.price) log.push((item.sku||item.name)+' · цена за шт. '+rub(a.price)+' → '+rub(b.price));
    if (a?.qty!==b?.qty) log.push((item.sku||item.name)+' · '+(a?.qty||0)+' → '+(b?.qty||0)+' шт.');
  }
  if (o.total!==total) log.push('Товары · '+rub(o.total)+' → '+rub(total));
  if (d.method!==before.method) log.push('Получение · '+CO.METHODS[d.method]);
  if (d.method==='pickup') {
    if (before.point!==d.point || !isDeepStrictEqual(before.pickup_location,d.pickup_location)) log.push('Склад или условия самовывоза');
  } else if (d.address!==o.address || (before.addr_note||'')!==(d.addr_note||'')) log.push('Адрес или инструкции для курьера');
  if (d.payment!==before.payment) log.push('Оплата · '+(paymentLabel(before)||'Не указана')+' → '+paymentLabel(d));
  if (d.date!==before.date || d.slot!==before.slot || !isDeepStrictEqual(d.delivery,before.delivery)) log.push('Срок или маршрут доставки');
  const fee=n=>n==null?'Уточнить':rub(n);
  if (fee(before.delivery_price)!==fee(d.delivery_price)) log.push('Доставка · '+fee(before.delivery_price)+' → '+fee(d.delivery_price));
  if (['name','phone','buyer','for_other','contact'].some(k=>!isDeepStrictEqual(before[k],d[k]))) log.push('Получатель или контакты');
  if ((o.comment||null)!==comment) log.push('Комментарий к заказу');
  return log;
}

function lost(message,canResume=false) {
  const error=new D.DeskError(message,409);
  error.lockLost=true;
  error.canResume=canResume;
  throw error;
}
const leaseLost=()=>lost('Блокировка снята или истекла. Ваши правки остались в этой вкладке.',true);
function checkVersion(o,b) {
  const reason=editBlock(o);
  if (reason) lost(reason);
  if (b.version!==version(o)) lost('Заказ уже изменён. Откройте его заново и проверьте данные.');
}

async function lock(db,req) {
  const b=req.body, actor=req.user.id;
  const o=await D.lockedOrder(db,req);
  if (b.op==='draft' || (b.op==='release' && b.draft!=null)) {
    checkVersion(o,b);
    if (!locks.uuid(b.lease)) leaseLost();
    const payload=drafts.parse(b);
    check(payload,'Не удалось сохранить черновик. Проверьте поля и состав заказа.',400);
    const saved=await drafts.write(db,o.id,actor,b,payload);
    if (!saved) lost('Черновик или блокировка изменились. Откройте заказ заново.',true);
    if (b.op==='draft') return {savedAt:saved.saved_at};
  }
  if (b.op==='discard') {
    checkVersion(o,b);
    if (!await locks.release(db,o.id,actor,b.lease)) leaseLost();
    await drafts.clear(db,o.id,actor);
    return {ok:true};
  }
  if (b.op==='release') {
    // Ушедшая вкладка не может снять блокировку следующего редактора.
    await locks.release(db,o.id,actor,b.lease);
    return {ok:true};
  }
  check(['acquire','renew','resume'].includes(b.op),'Неизвестное действие.',400);
  checkVersion(o,b);
  if (b.op==='renew') {
    const renewed=await locks.renew(db,o.id,actor,b.lease,b.activityAgeMs);
    if (!renewed) leaseLost();
    return renewed;
  }
  // Запасной выход для перезагрузки, если браузер не доставил pagehide.
  if (b.op==='acquire' && b.departed) await locks.release(db,o.id,actor,b.departed);
  if (b.op==='resume') {
    const cfg=await checkoutConfig(db);
    if (b.revision!==checkoutRevision(cfg,'desk')) lost('Условия оформления изменились. Сверьте заказ и откройте новую форму.');
    // Уведомление об уходе могло потеряться. Заменяем только ключ этой
    // вкладки. Другая вкладка даже того же сотрудника сохраняет свой ключ.
    await locks.release(db,o.id,actor,b.lease);
  }
  const result=await locks.acquire(db,o.id,actor);
  if (!result) {
    const editor=await locks.current(db,o.id);
    lost(editor ? locks.busy(editor) : 'Заказ освобождается. Повторите попытку.',true);
  }
  const draft=await drafts.read(db,o,actor,b);
  if (b.op==='resume') {
    if (draft && ![b.writer,b.baseWriter].includes(draft.writer)) lost('В другой вкладке есть более новый черновик. Откройте заказ заново.');
    result.baseWriter=draft?.writer;
  } else result.draft=draft;
  return result;
}

async function unlock(db,req) {
  check(req.user.is_admin || isLead(req.user),'Недостаточно прав для снятия блокировки.',403);
  const o=await D.lockedOrder(db,req);
  check(await locks.revoke(db,o.id,req.body.lock_id),'Блокировка уже изменилась. Откройте заказ заново.');
  await audit.record(db,o,req.user.id,{note:'Принудительно снята блокировка редактирования'});
}

async function save(db,req) {
  const b=req.body;
  const o=await D.lockedOrder(db,req);
  checkVersion(o,b);
  check(!Object.hasOwn(b,'order_manager'),'Менеджера 1С можно выбрать только при создании заказа.');
  if (!o.exchange && b.payment!==o.details?.payment) {
    const {rows:[current]}=await db.query(`SELECT ${require('./onec/onlineEdit').history}
      FROM orders o WHERE o.id=$1`,[o.id]);
    check(!current.bank_history,'Остаток к оплате не подтверждён.');
  }
  if (o.exchange) {
    check(b.payment===o.details?.payment && ['sberLink','sberNumberLink','onecPaymentForm','paymentLabel'].every(k=>!Object.hasOwn(b,k)),
      'Изменить оплату можно в карточке заказа.',400);
  }
  check(b.subject===o.subject,'Проверьте клиента заказа.');
  if (o.exchange && b.draft!=null) {
    let payload;
    try {
      const {fields}=JSON.parse(b.draft);
      const lines=JSON.parse(b.lines).map(l=>({...l,sku:l.sku??''}));
      const draft=JSON.stringify({fields,lines});
      payload=drafts.parse({...b,draft});
    } catch { /* Некорректный снимок не перезаписывает черновик. */ }
    check(payload,'Не удалось сохранить черновик с выбранными сериями. Проверьте состав.',400);
    check(await drafts.write(db,o.id,req.user.id,b,payload),'Черновик уже изменился. Обновите страницу и проверьте состав.');
  }
  if (!await locks.release(db,o.id,req.user.id,b.lease)) leaseLost();
  check(['total','points_used','points','user_id','status','created_by','payment_review','manager_note','delivery_price'].every(k=>b[k]==null),
    'Проверьте поля заказа.',400);
  const cfg=await checkoutConfig(db);
  check(b.revision===checkoutRevision(cfg,'desk'),'Условия оформления изменились. Обновите форму заказа.');
  const items=await D.cart(db,b.lines,o.items);
  const total=totalFor(items);
  const offer=o.details?.offer;
  if (offer) {
    // Условия могли измениться или истечь. Для правки адреса, оплаты и серий
    // сохраняем исходное распределение скидки вплоть до копейки.
    check(items.length===o.items.length && total===o.total && items.every((line,i)=>isDeepStrictEqual(line,o.items[i])),
      'Состав и цены акционного заказа закреплены. Чтобы изменить товары, повторите заказ с актуальными акциями.');
  }
  check(total>0 && total<1e12,'Проверьте сумму товаров.',400);
  if (o.points_used) {
    check(total>=o.points_used && (total>=o.total || maxRedeem(total,(await loyalty(db,o.user_id)).tier)>=o.points_used),
      'Сумма слишком мала для уже списанных баллов. Измените состав или обратитесь к администратору.');
    if (items.length!==o.items.length || items.some((l,i)=>l.price!==o.items[i].price || l.qty!==o.items[i].qty)) {
      check(require('../public/deskRedemption').fits(items,total,o.points_used),
        'После списания баллов цена за упаковку должна быть положительной и делиться до копейки. Проверьте состав.');
    }
  }
  const {details,comment}=parse(o,b,cfg,total,req.user.id);
  if (o.displayNotes) D.applyNotes(details,o.stopped?{}:b,o.id,o.displayNotes);
  const routingError=await require('./onec/orderRouting').apply(details,b,o);
  check(!routingError,routingError,409);
  if (offer) {
    check(details.orderWarehouse===o.details.orderWarehouse,'Для заказа с акцией нельзя менять склад.');
    details.offer=offer;
  }
  await require('./deskSeries').apply(db,items,b.lines,details,o);
  const kennelsSaved=await D.saveKennels(db,req,o.user_id,o.stopped);
  const before=o.displayNotes?{...o,details:{...o.details,onecNotes:o.displayNotes}}:o;
  const log=changes(before,items,total,details,comment);
  const delta=audit.diff(before,{...o,items,total,details,comment,address:details.address});
  if (o.exchange && (log.length || delta.length)) {
    const revision={items,total,details,comment,address:details.address};
    try {
      await require('./onec/queue').deskRevision(db,o,req.user.id,revision);
    } catch(e) {
      if (e instanceof require('./onec/exchange').Stop) throw new D.DeskError(e.message,409);
      throw e;
    }
    return 'queued';
  }
  await drafts.clear(db,o.id,req.user.id);
  if (!log.length && !delta.length) {
    // Автор отклонённой правки сохранил прежний состав. В 1С уже эта версия.
    if (o.series_alert?.edit && o.series_alert.actor===req.user.id && o.exchange==='synced') {
      await db.query('UPDATE orders SET series_alert=NULL WHERE id=$1',[o.id]);
      await db.query("UPDATE ut_orders SET job=job-'seriesWarning' WHERE order_id=$1",[o.id]);
      await audit.record(db,o,req.user.id,{note:'После отказа по серии сохранён прежний состав заказа 1С'});
    }
    return kennelsSaved;
  }
  await db.query(`UPDATE orders SET items=$2,total=$3,address=$4,details=$5,comment=$6,
    series_alert=NULL,onec_review=CASE WHEN series_alert IS NULL THEN onec_review END,
    updated_at=now(),edit_revision=edit_revision+1 WHERE id=$1`,
    [o.id,JSON.stringify(items),total,details.address,details,comment]);
  if (o.onec_auto && !o.exchange) await require('./onec/intake').record(db,o,req.user.id);
  await audit.record(db,o,req.user.id,{note:['Заказ изменён',...log].join('\n'),changes:delta});
  return true;
}

module.exports={prepare,lock,unlock,save,version};
