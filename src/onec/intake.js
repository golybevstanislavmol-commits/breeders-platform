// Проверки в транзакции оформления. Запросы в 1С выполняет только очередь.
const {guid}=require('./identity');
const {onReceipt,isCustomPayment,hasSavedCustomPayment}=require('../paymentMethods');
const enabled=(env=process.env)=>env.ONEC_ORDER_EXCHANGE==='1' && env.ONEC_ORDER_AUTO==='1';
const retail=(env=process.env)=>env.ONEC_ORDER_MODE==='retail';
const {warehouseFor,warehouse:orderWarehouse,manualCourier}=require('./orderRouting');
function retailMap(d,env=process.env){
  const point=orderWarehouse(d);
  const warehouse=warehouseFor(point,env);
  const {partner,party}=require('./retailAccount').configured(env)||{};
  return warehouse&&guid(partner)&&guid(party)?{warehouse,partner,party,retail:true}:null;
}
const {normPhone}=require('../input');
function contacts(d){
  return d.for_other?[d.buyer?.phone,d.phone]:[d.phone];
}
const filledNumber=n=>typeof n==='string' && n.trim().length>0;
const mobile=n=>/^\+79\d{9}$/.test(normPhone(n)||'');
function phoneWarning(o){
  return o.created_by && contacts(o.details||{}).some(n=>filledNumber(n)&&!mobile(n));
}
function canRetry(o){
  return enabled()&&retail()&&o.onec_auto&&o.created_by&&o.onec_review&&!o.exchange&&
    !o.cancel_request_id&&['new','confirmed'].includes(o.status);
}
async function review(db,o,env=process.env){
  const d=o.details||{},buyer=d.for_other?d.buyer:d;
  const allowed = isCustomPayment(d.payment) ? hasSavedCustomPayment(d) : onReceipt(d.payment) || d.payment==='online';
  if(!allowed||d.payment_review)return 'Проверьте способ оплаты и плательщика.';
  if(d.method==='courier'){
    if(!d.delivery?.matched&&!manualCourier(d,o.created_by))
      return o.created_by?'Выберите склад заказа.':'Согласуйте маршрут доставки.';
    if(!d.address?.trim())return 'Укажите адрес доставки.';
    const {validDay,moscowDay}=require('../delivery/runs');
    if(!validDay(d.date)||d.date<moscowDay())return 'Выберите сегодняшнюю или будущую дату доставки.';
    if(d.delivery_price==null)return 'Согласуйте стоимость доставки.';
    if(d.delivery_price!==0)return 'Проверьте стоимость доставки и позицию услуги в 1С.';
  }else if(d.method!=='pickup'||!warehouseFor(d.orderWarehouse||d.point,env))return d.orderWarehouse?'Проверьте склад заказа в 1С.':'Пункт выдачи не связан со складом 1С.';
  if(!retailMap(d,env))return 'Проверьте настройки розничного покупателя и склада.';
  if(!buyer?.name||!d.name||!contacts(d).every(filledNumber))return 'Не заполнены данные покупателя или получателя.';
  // В рознице у сотрудника телефон идёт в комментарий. Для сайта сохраняем проверку номера и СМС.
  if(!o.created_by){
    if(!contacts(d).every(mobile))return 'Проверьте номер телефона.';
    const phone=normPhone(buyer.phone);
    const {rowCount}=await db.query('SELECT FROM verified_phones WHERE uid=$1 AND phone IN ($2,$3)',[o.user_id,phone,phone.slice(1)]);
    if(!rowCount)return 'Телефон покупателя не подтверждён.';
  }
  if(d.method==='courier'&&!require('./deliveryPoints').eligible(d,o.created_by)&&!(await require('./retailDelivery').references(db,d,retailMap(d,env).warehouse)).length)
    return 'Нет проверенной точки доставки 1С для этого получателя, адреса и склада.';
  const ids=o.items.map(t=>t.product_id);
  const result=await db.query(`SELECT id FROM products WHERE id=ANY($1::int[]) AND onec_issue IS NULL
    AND onec_ref IS NOT NULL AND onec_pack IS NOT NULL AND onec_units>0`,[ids]);
  if(!ids.length||result.rowCount!==ids.length)return 'Проверьте привязки товаров и упаковок к 1С.';
  return null;
}
async function record(db,o,actor){
  if(!enabled())return;
  const {rows:[order]}=await db.query('UPDATE orders SET onec_auto=true WHERE id=$1 RETURNING *',[o.id]);
  if(retail())await require('./queue').automatic(db,order,actor||order.created_by||order.user_id);
}
module.exports={canRetry,phoneWarning,enabled,warehouseFor,review,record,retail,retailMap};
