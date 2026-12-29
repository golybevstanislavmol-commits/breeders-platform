'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {html}=require('../src/html');
const {form}=require('../src/deskForm');
const {moscowDay,validDay}=require('../src/delivery/runs');
const price=require('../public/deskPrice');
const {normalize}=require('./access');
const lookup=require('./deskLookup');
const {frame,base}=require('./v2Checkout');

function page(options,session,client=null){
  const key=randomUUID();
  session.forms??=new Map();
  if(session.forms.size>=30)session.forms.delete(session.forms.keys().next().value);
  const pickup=options.pickup||[];
  session.forms.set(key,{pickup});
  const cfg={shadow:options,courier:true,slots:[],payments:['qr_cash','online'],pickup:!!pickup.length,
    pickup_points:pickup.map(p=>p.point),pickup_locations:pickup.map(p=>({...p,enabled:true}))};
  return frame(html`<h1 class="h1">Создать заказ</h1>
    ${form({base,token:session.token,key,cfg,managers:options.managers,client})}`,session.role);
}
function compose(snapshot,b){
  let lines;
  try{lines=JSON.parse(b.lines)}catch{}
  if(!Array.isArray(lines)||!lines.length||lines.length>100||
     !lines.every(l=>Number.isSafeInteger(l?.id)&&Number.isInteger(l.qty)&&l.qty>0&&l.qty<=999)||
     new Set(lines.map(l=>l.id)).size!==lines.length)return {error:'Проверьте состав заказа и количество упаковок.'};
  const catalog=new Map(lookup.catalog(snapshot).map(p=>[p.id,p]));
  const fields={},items=[];
  let expectedCents=0;
  for(const l of lines){
    const {id,qty}=l,p=catalog.get(id);
    if(!p||(p.sku||'')!==(l.sku||''))return {error:'Фасовка изменилась. Подберите товар заново.',productChange:{id,price:null}};
    if(b.subject==='new'){
      items.push({id,qty,sku:p.sku,name:p.name,pack:p.pack});
      continue;
    }
    if(l.price!==p.price)return {error:'Цена изменилась. Проверьте состав.',productChange:{id,price:p.price}};
    let amount=p.price;
    if(p.manualPrice){
      amount=price(l.customPrice);
      if(!amount)return {error:'Назначьте цену за упаковку · '+p.sku};
      fields['manual_'+id]=l.customPrice;
    }else if(l.customPrice!=null)return {error:'Цену можно назначить только для товара без цены.'};
    fields['qty_'+id]=String(qty);
    expectedCents+=Math.round(amount*100)*qty;
    items.push({id,qty,sku:p.sku,seriesChoice:l.seriesChoice});
  }
  if(!Number.isSafeInteger(expectedCents)||expectedCents>=1e14)return {error:'Проверьте итоговую сумму.'};
  return {items,fields,expectedCents};
}
async function order({b,session,sid,store,desk,snapshot,checkout}){
  const composed=compose(snapshot,b);
  if(composed.error)return composed;
  const {items,fields,expectedCents}=composed;
  if((b.kennel_names||'').length>150)return {error:'Сократите название питомника.'};
  if(b.subject==='new'){
    const phone=normalize(b.phone),buyer=b.name?.trim();
    if(!phone||!buyer||buyer.length>120)return {error:'Укажите имя и телефон покупателя.'};
    if(lookup.clients(store,{phone}).conflict)return {error:'Клиент уже есть в архиве.',phoneConflict:true};
    return {record:{id:b.key,draft:true,phone,buyer,kennel:b.kennel_names,items}};
  }
  const selected=lookup.resolveBuyer(store,b.subject);
  if(!selected)return {error:'Выберите клиента заново.'};
  const pickup=b.method==='pickup',date=pickup?'':b.date||'';
  const point=pickup&&/^(0|[1-9]\d{0,3})$/.test(b.point)&&session.forms.get(b.key).pickup[+b.point];
  if(pickup?!point:b.method!=='courier'||!b.city?.trim()||!b.street?.trim())
    return {error:'Укажите пункт самовывоза или адрес доставки.'};
  if(date&&(!validDay(date)||date<moscowDay()))return {error:'Проверьте дату доставки.'};
  if(!['qr_cash','online'].includes(b.payment)||b.points&&b.points!=='0')
    return {error:'Выберите способ оплаты без списания баллов.'};
  if((b.onec_comment||'').length>2000||(b.onec_delivery||'').length>2000)
    return {error:'Сократите комментарий до 2000 символов.'};
  Object.assign(fields,{method:pickup?'pickup':'delivery',payment:b.payment,redeem:'0',
    contact:'call',recipient:b.who==='other'?'other':'me'});
  if(fields.recipient==='other')Object.assign(fields,{recipientName:b.r_name,recipientPhone:b.r_phone});
  if(pickup)fields.point='shadow-pickup';
  else for(const [k,,max] of require('../src/checkoutFields').ADDR_FIELDS){
    if((b[k]||'').length>max)return {error:'Проверьте длину полей адреса.'};
    fields[k]=(b[k]||'').trim();
  }
  const verified=await desk.validate({orderWarehouse:b.orderWarehouse,order_manager:b.order_manager,date,items,pickup:point||undefined});
  if(verified.error)return verified;
  const result=await checkout.place({snapshot,buyer:selected.buyer,sessionID:sid,token:session.token,fields,expectedCents,
    pickup:point&&{city:point.city,address:point.address,hours:point.hours}});
  if(!result.order)return {error:result.problem||'Обновите состав заказа.'};
  const record=result.order;
  const checked=new Map(verified.items.map(l=>[l.id,l]));
  if(record.items.length!==checked.size||record.items.some(l=>{
    const p=checked.get(l.id);
    return !p||p.qty!==l.qty||(p.sku||'')!==(l.sku||'');
  }))return {error:'Состав изменился. Обновите товары.'};
  for(const line of record.items){
    const choice=checked.get(line.id).seriesChoice;
    if(choice)line.seriesChoice=choice.map(({label,packs})=>({label,packs}));
    // The worker has no live inventory. Only show the checked source state.
    line.stockLabel=choice?'Серии проверены, без резерва':null;
  }
  Object.assign(record.details,{orderWarehouse:verified.orderWarehouse,managerName:verified.manager?.name,
    onec_manager_id:verified.manager?.id,managerRevision:verified.manager?.revision,deskDate:date,
    pickup_location:point||undefined,kennel:b.kennel_names,onecNotes:{order:b.onec_comment,delivery:pickup?'':b.onec_delivery}});
  record.id=b.key;
  return {record};
}
async function submit(ctx){
  const {session,b,store,valid}=ctx,entry=session.forms?.get(b.key);
  if(!entry)return {error:'Форма устарела. Откройте заказ заново.'};
  const digest=createHash('sha256').update(JSON.stringify(b)).digest('hex');
  if(entry.digest&&digest!==entry.digest)return {error:'Эта форма уже отправлена. Откройте новый заказ.'};
  if(entry.done)return entry.done;
  if(entry.pending)return entry.pending;
  entry.digest=digest;
  entry.pending=order(ctx).then(result=>{
    if(!result.record)return result;
    if(!valid())return {error:'Войдите заново.'};
    store.saveTrial({...result.record,reviewRole:session.role||'admin'});
    entry.done={url:base+'/'+result.record.id};
    return entry.done;
  }).finally(()=>{delete entry.pending;if(!entry.done)delete entry.digest});
  return entry.pending;
}
// Private release checks use a fixed SKU and a public landmark. They never
// create a session, return order details, or pass a customer address to Yandex.
async function diagnostics(desk,snapshot){
  const options=await desk.options(),result=await desk.diagnostics();
  const markup=page(options,{token:'fixture'});
  result.pickup=options.pickup.length;
  result.form=['data-shadow','id="df-client"','id="df-picker-open"','name="orderWarehouse"',
    'id="df-lots"','id="df-full-address"','name="order_manager"'].every(key=>markup.includes(key));
  const stock=await desk.stocks(snapshot);
  const list=lookup.products(snapshot,{q:'34100028'},stock).items;
  const sample=list.find(p=>p.sku==='34100028'&&p.manualPrice);
  result.manual=list.length===1&&!!sample;
  if(!sample||!options.managers.length)return result;
  result.storesChecked=0;
  result.lotChecked=false;
  result.sampleStockKnown=!!sample.store_stock;
  result.sampleWarehouses=Object.keys(sample.store_stock||{}).length;
  result.sampleWithSeries=0;
  result.samplePositive=Object.values(sample.store_stock||{}).filter(n=>n>0).length;
  result.sampleLotChecked=false;
  for(const {id:store} of options.warehouses){
    const ids=[sample.id,...Array.from(stock).filter(([id,s])=>s?.[store]>0&&id!==sample.id).slice(0,24).map(([id])=>id)];
    const rows=await desk.inventory({ids,store});
    if(rows.items.find(i=>i.id===sample.id)?.series.length)result.sampleWithSeries++;
    const validate=(p,seriesChoice)=>desk.validate({orderWarehouse:store,order_manager:options.managers[0].value,
      items:[{id:p.id,sku:p.sku,qty:1,seriesChoice}]});
    if(rows.items.some(p=>p.id===sample.id)&&!(await validate(sample)).error)result.storesChecked++;
    const lot=rows.items.find(p=>p.tracked&&!p.unknown&&!p.stale&&p.series[0]?.packs>0);
    const target=rows.items.find(p=>p.id===sample.id&&!p.unknown&&!p.stale&&p.series[0]?.packs>0);
    const test=target||lot;
    if(test&&(!result.lotChecked||target&&!result.sampleLotChecked)){
      const verified=await validate(test,[{key:test.series[0].key,packs:1}]);
      const accepted=!!verified.items?.[0].seriesChoice?.[0].label;
      if(target)result.sampleLotChecked=accepted;
      if(accepted)result.lotChecked=true;
    }
  }
  result.registers=desk.health();
  return result;
}
async function geoCheck(){
  const r=await require('./addressHints').suggest({city:'Москва',street:'ул. Тверская, д. 13'},
    {interactive:true,session:{},diagnostics:true});
  const live=r.choices.filter(i=>i.source==='Яндекс Геосаджест');
  return {status:r.providerStatus,reason:r.providerReason,count:live.length,house:live.some(i=>i.hasHouse)};
}
module.exports={page,submit,diagnostics,geoCheck};
