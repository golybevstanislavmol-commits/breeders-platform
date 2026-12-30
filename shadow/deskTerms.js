'use strict';
const {createHash}=require('node:crypto');
const {configure}=require('../src/paymentSettings');
const {deliveryPrice}=require('../src/checkoutFields');
const {quote}=require('../src/delivery/engine');
const {paymentOption,onReceipt}=require('../src/paymentMethods');
const routing=require('../src/onec/orderRouting');
const {createOnec}=require('./onec');
const {moscowDay,validDay}=require('../src/delivery/runs');

const amount=v=>/^\d{1,10}$/.test(String(v).trim())?Number(v):null;
const addressValid=b=>typeof b.city==='string'&&b.city.trim()&&b.city.length<=80&&
  typeof b.street==='string'&&b.street.trim()&&b.street.length<=200;
function config(raw={},zones={}){
  const slots=Array.isArray(raw.slots)?raw.slots:['9:00–14:00','14:00–18:00','18:00–22:00'];
  const settings={courier:raw.courier!==false,courier_price:amount(raw.courier_price),free_from:amount(raw.free_from),
    slots:slots.filter(s=>typeof s==='string').map(s=>s.trim()).filter(s=>s&&s.length<=40).slice(0,30),
    courier_note:typeof raw.courier_note==='string'?raw.courier_note.slice(0,300):'',...configure(raw)};
  if(zones.config?.enabled)settings.delivery={enabled:true,revision:zones.revision};
  settings.revision=createHash('sha256').update(JSON.stringify(settings)).digest('hex');
  return settings;
}
async function read(db){
  const {rows:[r]}=await db.query("SELECT to_regclass('public.settings') IS NOT NULL AS present");
  if(!r.present)return {settings:config()};
  const {rows:[row]}=await db.query("SELECT value::text FROM public.settings WHERE key='checkout'");
  const raw=JSON.parse(row?.value||'{}');
  // V1's read-only loader uses an unqualified name. The mirror deliberately
  // excludes public from its search path. Provide just the fixed settings row.
  const zones=await require('../src/delivery/config').load({query:()=>db.query(
    "SELECT value::text, extract(epoch FROM updated_at)::text AS version FROM public.settings WHERE key='delivery_zones'")});
  return {settings:config(raw||{},zones),zones:zones.config};
}
function compute(settings,zones,b,goods){
  if(b.method==='pickup')return {price:0,dates:[],matched:false};
  if(!settings.delivery?.enabled)return {price:deliveryPrice(settings,'courier',goods),dates:[],matched:true};
  const q=quote(zones,{city:b.city.trim(),street:b.street.trim()},goods);
  // Shadow cannot infer a free delivery from an address with no known route.
  return q.matched?q:{...q,price:null};
}
// Customers choose an advertised run. Only staff may override its date.
function offeredDate(q,date){
  return q.dates.length?q.dates.includes(date):!date;
}
function terms({settings,zones},b,goods,entry){
  if(entry.settings?.revision!==settings.revision)return {error:'Условия доставки или оплаты изменились. Откройте форму заново.'};
  if(!Number.isFinite(goods)||goods<=0||goods>=1e12)return {error:'Проверьте сумму товаров.'};
  if(!settings.payments.includes(b.payment))return {error:'Проверьте способ оплаты.'};
  if(b.method==='courier'){
    if(!settings.courier&&(entry.customer||entry.pickup?.length))return {error:'Доставка курьером недоступна.'};
    if(!addressValid(b))return {error:'Проверьте адрес доставки.'};
  }else if(b.method!=='pickup'||!entry.pickup?.length)return {error:'Проверьте способ получения.'};
  const date=b.method==='courier'?b.date||'':'',slot=b.method==='courier'?b.slot||'':'';
  const q=compute(settings,zones,b,goods);
  if(q.belowMinimum)return {error:'Сумма ниже минимальной для маршрута доставки.'};
  // The manager may select a date outside the suggested runs (V1 staffDates).
  if((entry.customer&&b.method==='courier'&&settings.delivery?.enabled&&!offeredDate(q,date))||
    (q.dates.length&&!date)||(date&&(!validDay(date)||date<moscowDay()))||
    (slot&&(settings.delivery?.enabled||!settings.slots.includes(slot))))return {error:'Проверьте дату и время доставки.'};
  const fee=q.price;
  if(String(fee??'')!==b.expected_delivery)return {error:'Стоимость доставки изменилась. Проверьте сумму.'};
  return {fee,slot,date,route:q.route,payment:b.payment,paymentLabel:paymentOption(settings,b.payment)[0],
    workerPayment:onReceipt(b.payment)?'qr_cash':'online',onecPaymentForm:settings.onecPaymentForms?.[b.payment]};
}

function create(source,env){
  const onec=env.SHADOW_ONEC_URL&&createOnec({url:env.SHADOW_ONEC_URL,user:env.SHADOW_ONEC_USER,password:env.SHADOW_ONEC_PASSWORD});
  const config={ONEC_PICKUP_WAREHOUSES:env.SHADOW_PICKUP_WAREHOUSES};
  let expires=0,pending;
  function directory(){
    if(!pending||expires<Date.now()){
      expires=Date.now()+300000;
      pending=onec.directory(config).catch(()=>{expires=Date.now()+30000;return {divisions:[],defaults:{}}});
    }
    return pending;
  }
  return {
    async settings(){return (await source(read)).settings},
    async quote(b){
      if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(b.goods)||Number(b.goods)<=0||!addressValid(b))return {error:'Проверьте адрес и сумму.'};
      const {settings,zones}=await source(read);
      const q=compute(settings,zones,{method:'courier',city:b.city,street:b.street},Number(b.goods));
      // The browser never authorizes a route. The server recomputes it on submit.
      return {quote:q,ticket:'preview'};
    },
    async validate(b,goods,entry){
      const t=terms(await source(read),b,goods,entry);
      if(t.error||entry.customer||!onec)return t;
      const details={method:b.method};
      const error=await routing.apply(details,{orderWarehouse:b.orderWarehouse},{},directory,config);
      if(error)t.routingNotice=error;
      else t.division=details.division?.name;
      return t;
    }
  };
}
module.exports={read,config,create,terms,offeredDate};
