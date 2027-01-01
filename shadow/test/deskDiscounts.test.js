'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {build}=require('../catalog.cts');
const lookup=require('../deskLookup.cts');
const form=require('../desk.cts');
const {checkout}=require('../v2Checkout.cts');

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

test('Редактор сохраняет согласованную акцию после её окончания, повтор получает текущую цену',async()=>{
  const {snapshot,options,desk}=setup();
  const session={role:'manager',token:randomUUID(),identity:{id:'7',role:'manager'}};
  const client={subject:'u27',kind:'owner',name:'Покупатель',phone:'+79000000027'};
  desk.buyers.client=async()=>client;
  desk.terms={validate:async()=>({workerPayment:'qr_cash',payment:'qr_cash',fee:0})};
  const store={profiles:new Map(),currentOrders:()=>[]};
  const winner={...discounts[0],id:randomUUID(),percent:15};
  const repeat=require('../deskRepeat.cts');
  async function place(line,campaigns,edit,street='Дом 1'){
    form.page(options,session,client,edit,campaigns);
    const key=Array.from(session.forms.keys()).at(-1);
    const b={key,subject:client.subject,orderWarehouse:'Варшавка',method:'courier',city:'Москва',street,
      payment:'qr_cash',who:'me',order_manager:'7:1',lines:JSON.stringify([line]),...(edit&&{repeat_id:edit.id})};
    let saved;
    const save=async({record})=>{saved=record;return {path:'/saved',url:'/saved'}};
    const result=await form.submit({b,session,sid:randomUUID(),desk,checkout:checkout(),snapshot,valid:()=>true,
      discounts:campaigns,orderAccess:{},store,orders:{submit:save},revise:save});
    return saved||result;
  }
  const initial=await place({...priced,discountPercent:15},[...discounts,winner]);
  assert.equal(initial.items[0].campaignId,winner.id);
  const {repeat:edit}=await repeat.editRecord({record:initial,store,desk,snapshot,session,
    change:{source:'ledger',id:initial.id,version:1}});
  assert.equal(edit.lines[0].customPrice,undefined);
  assert.equal(edit.lines[0].discountPercent,15);
  assert.equal(edit.lines[0].agreedPrice,8589);
  const line={...priced,discountPercent:15,campaignId:'ignored'};
  for(const qty of [3,4]){
    const saved=await place({...line,qty},[],edit,'Дом 2');
    const p=saved.items[0];
    assert.equal(saved.details.street,'Дом 2');
    assert.equal(p.priceSource,'campaign');
    assert.equal(p.campaignId,winner.id);
    assert.equal(p.discountPercent,15);
    assert.equal(p.base_price,101.05);
    assert.equal(p.unit,8589);
    assert.equal(p.cash,8589*qty);
    assert.ok(!p.manual);
  }
  assert.ok((await place({...line,discountPercent:70},[],edit)).error);
  const changed=await place({...priced,customPrice:'81,01'},[],edit);
  assert.equal(changed.items[0].priceSource,'manual');
  assert.equal(changed.items[0].unit,8101);
  assert.equal(changed.items[0].campaignId,undefined);
  const copy={id:initial.id,lines:repeat.linesOf(snapshot,initial.items),details:initial.details};
  const again=await place({...priced,discountPercent:10},discounts,copy);
  assert.equal(again.items[0].unit,9095);
  assert.equal(again.items[0].campaignId,discounts[0].id);
});
