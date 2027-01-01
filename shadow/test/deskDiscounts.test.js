'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog');
const lookup=require('../deskLookup');
const form=require('../desk');
const {checkout}=require('../v2Checkout');

const item={id:1,sku:'34200059',pack:'17 кг'};
const priced={...item,price:101.05,qty:3},manual={id:2,sku:'34100028',price:0,qty:1,customPrice:'8017,77'};
const discounts=[['owner',10],['breeder',20]].map(([kind,percent])=>({
  name:'закрытое описание',id:randomUUID(),start:Date.now()-60000,end:Date.now()+3600000,
  items:[item],percent,roles:[kind],channels:['desk']
}));
function setup(){
  const make=({id,sku,price})=>({id,sku,cents:price?10105:0,pack:'17 кг',name:'Корм',brand:'Тест',
    active:!!price,linked:true,onec_ref:randomUUID(),onec_pack:randomUUID(),onec_units:1,
    priced:!!price,unpriced:!price});
  const snapshot=build({source:'test',readOnly:true,expected:1,rows:[make(priced)],excluded:[make(manual)]},'test',Date.now());
  const pickup=[{point:'Варшавка',city:'Москва',address:'Пример, 42',hours:'10–19'}];
  const options={managers:[{id:7,value:'7:1',revision:1,name:'Менеджер'}],pickup,warehouses:[{id:'Варшавка',name:'Москва'}]};
  const desk={
    stocks:async()=>new Map(),
    buyers:{resolveBuyer:async subject=>({subject,buyer:{id:27,kind:subject==='u27'?'owner':'breeder',
      phone:'+79000000027',name:'Покупатель',city:'Москва'}})},
    validate:async({items})=>({orderWarehouse:'Варшавка',manager:options.managers[0],items})
  };
  return {snapshot,options,desk};
}

test('Подбор и повтор возвращают ставки по ролям, не меняя прайс и не раскрывая кампании',async()=>{
  const {snapshot,options,desk}=setup();
  const params=new URLSearchParams({browse:'1'});
  const products=await lookup.productPage(snapshot,params,desk,discounts);
  const selected=products.items.find(p=>p.id===1);
  assert.deepEqual(selected.discountRates,{owner:10,breeder:20});
  assert.equal(selected.price,priced.price);
  assert.equal(products.items.find(p=>p.id===2).discountRates,undefined);
  assert.doesNotMatch(JSON.stringify(products),/закрытое описание/);
  assert.equal(lookup.catalog(snapshot).find(p=>p.id===1).discountRates,undefined);
  assert.equal((await lookup.productPage(snapshot,params,desk)).items.find(p=>p.id===1).discountRates,undefined);
  const range=(kind,active=discounts)=>lookup.productPage(snapshot,new URLSearchParams({
    browse:'1',priceKind:kind,pmin:'80',pmax:'90'
  }),desk,active);
  assert.deepEqual((await range('breeder')).items.map(p=>[p.id,p.price]),[[1,101.05]]);
  assert.equal((await range('owner')).total,0);
  assert.equal((await range('common')).total,0);
  const shared=[{...discounts[1],roles:['owner','breeder']}];
  assert.deepEqual((await range('common',shared)).items.map(p=>[p.id,p.price]),[[1,101.05]]);
  assert.equal((await range('common',[{...shared[0],channels:['shop']}])).total,0);
  const p=lookup.catalog(snapshot).find(p=>p.id===1);
  const repeat={id:'101',label:'Повтор',details:{},lines:[{p,qty:1}]};
  const buyer={subject:'u27',kind:'owner',name:'Покупатель',phone:'+79000000027'};
  const html=String(form.page(options,{role:'manager',token:'demo'},buyer,repeat,discounts));
  assert.match(html,/discountRates/);
  assert.doesNotMatch(html,/закрытое описание/);
  assert.equal(p.discountRates,undefined);
});

test('Заказ менеджера. Скидка по роли из профиля, копейки до умножения и расчёта доставки',async t=>{
  const {snapshot,options,desk}=setup();
  const session={role:'manager',token:randomUUID(),identity:{id:'7',role:'manager'}};
  const worker=checkout();
  t.after(()=>worker.close());
  const delivery=[];
  desk.terms={validate:async(_,goods)=>{
    delivery.push(goods);
    return {workerPayment:'qr_cash',payment:'qr_cash',fee:0};
  }};
  async function run(subject,lines,campaigns=discounts,kind='breeder'){
    form.page(options,session);
    const key=Array.from(session.forms.keys()).at(-1);
    const b={key,subject,kind,name:'Новый клиент',phone:'+79000000009',orderWarehouse:'Варшавка',method:'pickup',point:'0',payment:'qr_cash',
      who:'me',order_manager:'7:1',lines:JSON.stringify(lines)};
    let order;
    const result=await form.submit({b,session,sid:randomUUID(),desk,checkout:worker,snapshot,valid:()=>true,
      discounts:campaigns,orderAccess:{},store:{profiles:new Map(),currentOrders:()=>[]},orders:{submit:async ctx=>{
        order=ctx.record;
        return {path:'/saved'};
      }}});
    return order||result;
  }
  for(const [subject,percent,unit] of [['u27',10,9095],['u28',20,8084]]){
    const o=await run(subject,[{...priced,discountPercent:percent},manual]);
    assert.ok(o.items,o.error);
    const [line,noPrice]=o.items;
    assert.equal(line.unit,unit);
    assert.equal(line.discountPercent,percent);
    assert.equal(line.base_price,priced.price);
    assert.ok(!line.manual&&!line.manualPrice);
    assert.equal(noPrice.unit,801777);
    assert.equal(noPrice.discountPercent,undefined);
    assert.equal(o.total,(unit*3+801777)/100);
    assert.equal(delivery.at(-1),o.total);
  }
  desk.buyers.clients=async()=>({conflict:false});
  const first=await run('new',[{...priced,discountPercent:10}],discounts,'owner');
  assert.equal(first.details?.kind,'owner',first.error);
  assert.equal(first.total,272.85);
  assert.ok((await run('new',[{...priced,discountPercent:20}],discounts,'owner')).productChange);
  assert.match((await run('new',[priced],discounts,'manager')).error,/тип клиента/);
  for(const [amount,unit] of [['90,01',9001],['101.05',10105]]){
    const o=await run('u27',[{...priced,customPrice:amount}]);
    assert.ok(o.items,o.error);
    assert.equal(o.items[0].unit,unit);
    assert.equal(o.items[0].manual,true);
    assert.equal(o.items[0].discountPercent,undefined);
    assert.equal(o.total,unit*3/100);
  }
  for(const percent of [20,undefined,99]){
    const rejected=await run('u27',[{...priced,discountPercent:percent}]);
    assert.deepEqual(rejected.productChange?.discountRates,{owner:10,breeder:20});
  }
  const expired=await run('u27',[{...priced,discountPercent:10}],[]);
  assert.deepEqual(expired.productChange,{id:1,price:priced.price});
  const noDiscount=await run('u27',[priced],[]);
  assert.equal(noDiscount.items[0].unit,10105);
  assert.equal(noDiscount.items[0].discountPercent,undefined);
});
