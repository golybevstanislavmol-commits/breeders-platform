// Проверки в транзакции оформления. Запросы в 1С выполняет только очередь.
const {guid}=require('./identity');
const enabled=(env=process.env)=>env.ONEC_ORDER_EXCHANGE==='1' && env.ONEC_ORDER_AUTO==='1';
const retail=(env=process.env)=>env.ONEC_ORDER_MODE==='retail';
function warehouseFor(point,env=process.env) {
  try {
    const id=JSON.parse(env.ONEC_PICKUP_WAREHOUSES||'{}')?.[point];
    return guid(id)?id:null;
  } catch {return null}
}
function retailMap(d,env=process.env){
  const point=d.method==='pickup'?d.point:require('../cities').stores.find(k=>require('../warehouseLabel')(k)===d.delivery?.warehouse);
  const warehouse=warehouseFor(point,env);
  const {partner,party}=require('./retailAccount').configured(env)||{};
  return warehouse&&guid(partner)&&guid(party)?{warehouse,partner,party,retail:true}:null;
}
async function review(db,o,env=process.env){
  const d=o.details||{},buyer=d.for_other?d.buyer:d;
  if(!['card','cash','online'].includes(d.payment)||d.payment_review)return 'Проверьте способ оплаты и плательщика.';
  if(d.method==='courier'){
    if(!d.delivery?.matched||!d.date||!d.address)return 'Согласуйте склад, маршрут, адрес и дату доставки.';
    if(d.delivery_price!==0)return 'Проверьте стоимость доставки и позицию услуги в 1С.';
  }else if(d.method!=='pickup'||!warehouseFor(d.point,env))return 'Пункт выдачи не связан со складом 1С.';
  if(!retailMap(d,env))return 'Проверьте настройки розничного покупателя и склада.';
  if(!buyer?.phone||!buyer.name||!d.name||!d.phone)return 'Не заполнены данные покупателя или получателя.';
  const digits=n=>require('../input').normPhone(n)?.slice(1)||'';
  if(![buyer.phone,d.phone].every(n=>/^79\d{9}$/.test(digits(n))))return 'Проверьте номер телефона.';
  // created_by устанавливается сервером при заказе из рабочего места.
  if(!o.created_by){
    const {rowCount}=await db.query('SELECT FROM verified_phones WHERE uid=$1 AND phone IN ($2,$3)',[o.user_id,'+'+digits(buyer.phone),digits(buyer.phone)]);
    if(!rowCount)return 'Телефон покупателя не подтверждён.';
  }
  if(d.method==='courier'&&!(await require('./retailDelivery').references(db,d,retailMap(d,env).warehouse)).length)
    return 'Нет проверенной точки доставки 1С для этого получателя, адреса и склада.';
  const ids=o.items.map(t=>t.product_id);
  const result=await db.query(`SELECT id FROM products WHERE id=ANY($1::int[]) AND onec_issue IS NULL
    AND onec_ref IS NOT NULL AND onec_pack IS NOT NULL AND onec_units>0`,[ids]);
  if(!ids.length||result.rowCount!==ids.length)return 'Проверьте привязки товаров и упаковок к 1С.';
  return null;
}
async function record(db,o){
  if(!enabled())return;
  const {rows:[order]}=await db.query('UPDATE orders SET onec_auto=true WHERE id=$1 RETURNING *',[o.id]);
  if(retail())await require('./queue').automatic(db,order,order.created_by||order.user_id);
}
module.exports={enabled,warehouseFor,review,record,retail,retailMap};
