'use strict';
const {createHash}=require('node:crypto');
const {configure}=require('../src/paymentSettings');
const {deliveryPrice}=require('../src/checkoutFields');
const warehouseLabel=require('../src/warehouseLabel');
const logisticsGeo=require('./logisticsGeo');
const {paymentOption,onReceipt}=require('../src/paymentMethods');
const routing=require('../src/onec/orderRouting');
const {createOnec}=require('./onec');
const {moscowDay,validDay}=require('../src/delivery/runs');

const amount=v=>/^\d{1,10}$/.test(String(v).trim())?Number(v):null;
const addressValid=b=>typeof b.city==='string'&&b.city.trim()&&b.city.length<=80&&
  typeof b.street==='string'&&b.street.trim()&&b.street.length<=200;
function config(raw={},zones={}){
  const days=amount(raw.days);
  const slots=Array.isArray(raw.slots)?raw.slots:['9:00–14:00','14:00–18:00','18:00–22:00'];
  const settings={courier:raw.courier!==false,courier_price:amount(raw.courier_price),free_from:amount(raw.free_from),
    slots:slots.filter(s=>typeof s==='string').map(s=>s.trim()).filter(s=>s&&s.length<=40).slice(0,30),
    courier_note:typeof raw.courier_note==='string'?raw.courier_note.slice(0,300):'',...configure(raw)};
  if(zones.config?.enabled)settings.delivery={enabled:true,revision:zones.revision};
  else if(days!==null)settings.days=Math.min(14,days);
  settings.revision=createHash('sha256').update(JSON.stringify(settings)).digest('hex');
  return settings;
}
async function readCheckout(db){
  const {rows:[r]}=await db.query("SELECT to_regclass('public.settings') IS NOT NULL AS present");
  if(!r.present)return null;
  const {rows:[row]}=await db.query("SELECT value::text FROM public.settings WHERE key='checkout'");
  return JSON.parse(row?.value||'{}')||{};
}
async function read(db){
  const raw=await readCheckout(db);
  if(raw===null)return {settings:config()};
  // V1's read-only loader uses an unqualified name. The mirror deliberately
  // excludes public from its search path. Provide just the fixed settings row.
  const zones=await require('../src/delivery/config').load({query:()=>db.query(
    "SELECT value::text, extract(epoch FROM updated_at)::text AS version FROM public.settings WHERE key='delivery_zones'")});
  return {settings:config(raw,zones),zones:zones.config,checkout:raw,zoneRevision:zones.revision};
}
function compute(settings,zones,b,goods,address){
  if(b.method==='pickup')return {price:0,dates:[],matched:false};
  if(!settings.delivery?.enabled)return {price:deliveryPrice(settings,'courier',goods),dates:[],matched:true};
  return logisticsGeo.assess(zones,address||{city:b.city.trim(),street:b.street.trim()},goods);
}
function allowedDate(settings,date,customer){
  if(!date)return true;
  if(!validDay(date)||date<moscowDay())return false;
  // Only the customer's flat-rate calendar is bounded by the admin setting.
  if(!customer||settings.delivery?.enabled||settings.days===undefined)return true;
  return require('../src/checkout').dayOptions(settings).some(day=>day.value===date);
}
function terms({settings,zones},b,goods,entry,address){
  if(entry.settings?.revision!==settings.revision)return {error:'Условия доставки или оплаты изменились. Откройте форму заново.'};
  // Only an unpriced customer submission may defer the minimum and fee.
  // The final manager quote has to pass the normal amount and route checks.
  const pending=entry.customer===true&&entry.pending===true;
  if(!Number.isFinite(goods)||goods<0||!pending&&!goods||goods>=1e12)return {error:'Проверьте сумму товаров.'};
  // An old method can remain on this specific local order without becoming
  // selectable for other customers, new orders or the V2 dispatch queue.
  const previous=!entry.customer&&['site','trial'].includes(entry.change?.source)&&entry.fixed;
  const paymentCfg=previous?require('../src/deskPayments').editPaymentConfig(settings,previous,true):settings;
  if(!paymentCfg.payments.includes(b.payment))return {error:entry.change?
    'Сначала измените способ оплаты в карточке заказа.':'Проверьте способ оплаты.'};
  if(b.method==='courier'){
    if(!settings.courier&&(entry.customer||entry.pickup?.length))return {error:'Доставка курьером недоступна.'};
    if(!addressValid(b))return {error:'Проверьте адрес доставки.'};
  }else if(b.method!=='pickup'||!entry.pickup?.length)return {error:'Проверьте способ получения.'};
  const date=b.method==='courier'?b.date||'':'',slot=b.method==='courier'?b.slot||'':'';
  const q=compute(settings,zones,b,goods,address);
  if(q.warehouse&&b.orderWarehouse&&warehouseLabel(b.orderWarehouse)!==q.warehouse)
    return {error:(entry.customer?'Для этого адреса выберите город ':'Для этого адреса выберите склад ')+q.warehouse+'.'};
  if(!pending&&q.belowMinimum)return {error:'Сумма ниже минимальной для маршрута доставки.'};
  // A preferred date outside the runs needs review when the order is saved.
  if((q.dates.length&&!date)||!allowedDate(settings,date,entry.customer)||
    (slot&&(settings.delivery?.enabled||!settings.slots.includes(slot))))return {error:'Проверьте дату и время доставки.'};
  const fee=pending&&b.method==='courier'?null:q.price;
  if(!pending&&String(fee??'')!==b.expected_delivery)return {error:'Стоимость доставки изменилась. Проверьте сумму.'};
  return {fee,slot,date,route:q.route,payment:b.payment,paymentLabel:paymentOption(paymentCfg,b.payment)[0],
    workerPayment:onReceipt(b.payment)?'qr_cash':'online',
    onecPaymentForm:previous?previous.onecPaymentForm:settings.onecPaymentForms?.[b.payment]};
}

function create(source,env){
  const geo=logisticsGeo.service(env);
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
  async function validate(data,b,goods,entry){
    const address=b.method==='courier'&&addressValid(b)&&data.settings.delivery?.enabled?await geo.locate(b,data.zones):null;
    const t=terms(data,b,goods,entry,address);
    if(t.error||entry.customer||entry.priceEdit||!onec)return t;
    const details={method:b.method};
    const error=await routing.apply(details,{orderWarehouse:b.orderWarehouse},{},directory,config);
    if(error)t.routingNotice=error;
    else t.division=details.division?.name;
    return t;
  }
  return {
    async settings(){return (await source(read)).settings},
    async quote(b,{pending=false}={}){
      if(!/^\d{1,12}(?:\.\d{1,2})?$/.test(b.goods)||!pending&&Number(b.goods)<=0||!addressValid(b))return {error:'Проверьте адрес и сумму.'};
      const {settings,zones}=await source(read);
      const address=settings.delivery?.enabled?await geo.locate(b,zones):null;
      const q=compute(settings,zones,{method:'courier',city:b.city,street:b.street},Number(b.goods),address);
      // The browser never authorizes a route. The server recomputes it on submit.
      return {quote:q,ticket:'preview'};
    },
    async validate(b,goods,entry){return validate(await source(read),b,goods,entry)},
    // Bound only to the current validation request. Never store this
    // function or the private checkout settings in a session or a form.
    async receiving(db,pickupOf){
      const data=await read(db);
      return {settings:data.settings,pickup:pickupOf(data.checkout),
        validate:(b,goods,entry)=>validate(data,b,goods,entry)};
    }
  };
}
module.exports={read,readCheckout,config,create,terms,allowedDate};
