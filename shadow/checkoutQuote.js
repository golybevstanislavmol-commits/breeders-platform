'use strict';

// The live order writers reauthorize the buyer and verify catalog prices,
// stock choices, discounts and shipping in PostgreSQL before issuing a KM.
// This step only calculates a quote from already selected server-side data.
// It cannot open an account, save a cart, register a payment or send a job.
const {randomUUID}=require('node:crypto');
const {selectable}=require('./catalog');
const {ref,variant}=require('../src/onec/identity');
const {checkoutPayments,onReceipt,paymentOption}=require('../src/paymentMethods');
const {shopper}=require('./roles.mts');
const {stop}=require('../src/services/v2/crmCalendar');
const {band}=require('../src/services/v2/sku');
const {customerText}=require('../src/services/v2/iamShop');
const manual=require('../src/services/v2/ordManual');
const ord=require('../src/services/v2/ord');
const ship=require('../src/services/v2/ship');
const calc=require('../src/services/v2/calc');
const {unit}=require('../src/services/v2/cart');
const level=require('../src/services/v2/level');
const payments=checkoutPayments.map(key=>({key,label:paymentOption(null,key)[0],
  form:'',receipt:onReceipt(key),breeder:true,owner:true}));
const indexed=new WeakMap();
const shopperId=kind=>kind==='owner'?2147483645:2147483646;

function context(buyer,customer){
  const kind=buyer?.kind;
  if(!shopper(kind))stop(403,'Проверьте выбранные условия клуба.');
  if(customer){
    if(buyer.id!==shopperId(kind))stop(403,'Проверьте профиль покупателя.');
  }else if(buyer.id===null){
    if(buyer.fresh===true?buyer.contactId!=null:!Number.isSafeInteger(buyer.contactId)||buyer.contactId<1)
      stop(403,'Проверьте данные клиента.');
  }else if(!Number.isSafeInteger(buyer.id)||buyer.id<1||buyer.id>2147483647)stop(403,'Нет доступа к заказу.');
  return {manager:!customer,user:buyer,iam:{kind}};
}

function shipping(ctx,fields,pickup){
  // The real tariff and warehouse are checked by deskTerms/desk.validate.
  // This existing projection checks address, contact, recipient and payment
  // method only. It must never charge for a route twice.
  const points=pickup?[{point:'shadow-pickup',city:pickup.city,address:pickup.address||'',
    enabled:true,generation:0,effective_warehouse:randomUUID()}]:[];
  return ship.resolve(ctx,fields,{
    profile:{prefs:{},addresses:[],kennels:[],recipients:[]},cities:{},
    cfg:{revision:1,payments,points,calendar:[],config:{enabled:false,zones:[]}}
  });
}
function projection(snapshot){
  // Even a previously indexed generation must still be available and current.
  const packs=selectable(snapshot);
  let data=indexed.get(snapshot);
  if(!data){
    if(!packs.some(p=>p.cents>0))throw Error('catalog_unavailable');
    data={byId:new Map(packs.map(p=>[p.id,p])),offers:new Map()};
    for(const p of snapshot.products)if(p.discount)data.offers.set(p.id,p);
    indexed.set(snapshot,data);
  }
  return data;
}
const wrongItems='Проверьте доступность выбранных товаров.';
const changed='Условия заказа изменились. Проверьте состав и получение.';

function basket(snapshot,ctx,fields,overrides){
  const {byId,offers}=projection(snapshot);
  if(!ctx.manager&&manual.hasInput(fields))stop(422,'Назначить цену может только менеджер.');
  const rates=new Map();
  // Overrides come exclusively from the server's validated desk composition.
  if(ctx.manager)for(const rate of overrides||[]){
    if(!Object.hasOwn(fields,'qty_'+rate.id)||rates.has(rate.id)||!Number.isSafeInteger(rate.to)||rate.to<=0)
      stop(409,changed);
    rates.set(rate.id,rate);
  }
  if(Object.hasOwn(fields,'addProduct'))stop(422,wrongItems);
  const packKeys=new Map();
  const selection=ord.selected(fields);
  if(!ctx.manager){
    // Customer cart rows were inserted in one transaction. iamShop.basket
    // orders tied timestamps by product_id, desk selections keep their rank.
    const keys=Object.keys(fields).filter(k=>k.startsWith('qty_'));
    if(!selection.length||selection.length!==keys.length||
      selection.some(({id,qty})=>fields['qty_'+id]!==String(qty)))stop(422,wrongItems);
    selection.sort((a,b)=>a.id-b.id);
  }
  const rows=selection.map(({id,qty})=>{
    const pack=byId.get(id);
    if(!pack||!ref(pack.item)||!ref(pack.unit)||!variant(pack.variant)||packKeys.has(id))stop(422,wrongItems);
    const {sku,name,cents}=pack;
    const offer=!ctx.manager&&offers.get(id);
    const rate=ctx.manager?rates.get(id):offer&&{from:offer.discount.before,to:offer[ctx.iam.kind]};
    if(rate&&(!cents||cents!==rate.from||!Number.isSafeInteger(rate.to)||rate.to<=0))stop(409,changed);
    if(!ctx.manager&&!cents)stop(422,wrongItems);
    packKeys.set(id,[pack.item,pack.variant,pack.unit,pack.factor].join('/'));
    return customerText({id,sku,name,pack:pack.pack,qty,price:(rate?.to??cents)/100,active:!!cents,
      selected:true,eligible:cents===0,stockLabel:band(null)});
  });
  if(ctx.manager)manual.apply(rows,manual.input(fields));
  const unpriced=rows.filter(r=>r.manualPrice&&!r.price);
  const selected=rows.filter(r=>r.active&&r.price>0);
  if(selected.length+unpriced.length!==rows.length)stop(422,wrongItems);
  return {inv:{rows,selected},unpriced,packKeys};
}

async function place({snapshot,buyer,fields,expectedCents,pickup,overrides,customer=false}){
  try{
    const ctx=context(buyer,customer);
    if(fields.redeem!=null&&fields.redeem!=='0')stop(422,'Обновите форму заказа.');
    // Keep the existing village/short house number normalization local.
    const b=fields.method==='delivery'&&/^\d{1,2}$/.test(fields.street)?{...fields,street:'д. '+fields.street}:fields;
    const {inv,unpriced,packKeys}=basket(snapshot,ctx,b,overrides);
    const d=shipping(ctx,b,pickup);
    // Discounted cents have already been resolved in the channel. There is
    // no second campaign pass or loyalty debit. Preserve ORD line metadata.
    const q=calc.quote(inv.selected.map(unit));
    const policy=level.model(ctx.iam.kind);
    const loyalty=level.calculate(policy,{goods:q.total,balance:policy.welcome,requested:0});
    const m=ord.finishQuote({ctx,b,inv,loyalty,d,q,declined:[],requested:'0',unpriced,packKeys,state:{version:0}});
    if(!m.valid||m.total!==expectedCents)stop(409,m.errors[0]||changed);
    return {order:{id:randomUUID(),items:m.items,total:m.total/100,details:m.details,
      points_used:loyalty.redeem,status:'new',buyer:buyer.name}};
  }catch(e){
    const status=e.iamStatus||e.levelStatus||e.shipStatus;
    if(status)return {status,problem:e.message};
    throw e;
  }
}

// Run against one published generation, with no persistence handles. Return
// counters and booleans only. In particular do not expose article identities,
// prices, buyers, warehouse references, address strings or document numbers.
async function preflight(snapshot){
  const packs=selectable(snapshot);
  const first=packs.find(p=>p.cents>0&&p.cents<1e12);
  const matches=packs.filter(p=>p.sku==='34100028');
  const manualPack=matches.find(p=>!p.cents)||packs.find(p=>!p.cents);
  const result={packs:packs.length,matched:matches.length,manual:!!matches.find(p=>!p.cents),calculated:0,
    checked:0,mismatches:0,manualChecked:false,priceChanged:false};
  if(!first)return result;
  const buyer={id:shopperId('breeder'),phone:'+70000000001',name:'Проверка',city:'Москва',kind:'breeder'};
  const delivery={method:'delivery',city:'Москва',street:'Тестовая, д. 1',payment:'qr_cash',recipient:'me'};
  const args={snapshot,buyer,fields:{...delivery,['qty_'+first.id]:'2'},expectedCents:first.cents*2};
  const jobs=[args,{...args,customer:true},{...args,customer:true,buyer:{...buyer,kind:'owner',id:shopperId('owner')}}];
  if(manualPack)jobs.push({...args,fields:{...delivery,['qty_'+manualPack.id]:'1',['manual_'+manualPack.id]:'8017,25'},expectedCents:801725});
  for(const [i,job] of jobs.entries()){
    const {order}=await place(job);
    const line=order?.items?.[0];
    const ok=order?.items?.length===1&&order.details.kind===job.buyer.kind&&Math.round(order.total*100)===job.expectedCents&&
      line.cash===job.expectedCents&&line.id===(i===3?manualPack:first).id&&
      (i===3?line.manual&&line.unit===801725&&manualPack.cents===0:!line.manual&&line.unit===first.cents);
    result.checked++;
    if(ok)result.calculated++;else result.mismatches++;
    if(i===3)result.manualChecked=!!ok;
  }
  result.priceChanged=(await place({...args,expectedCents:args.expectedCents+1})).status===409;
  // Measure only in-process calculation on a published snapshot. This
  // deliberately excludes HTTP, writes, external calls and warmup.
  const start=performance.now();
  const completed=await Promise.all(Array.from({length:20},(_,i)=>place(jobs[i%3])));
  result.batchMs=Math.ceil(performance.now()-start);
  result.batch=completed.length;
  result.batchOk=completed.filter(r=>r.order?.items[0]?.cash===args.expectedCents).length;
  return result;
}
module.exports={place,preflight};
