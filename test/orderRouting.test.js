const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const routing=require('../src/onec/orderRouting');
const intake=require('../src/onec/intake');
const {form}=require('../src/deskForm');
const {config}=require('../src/checkout');
const moscow=id(),south=id(),sales=id(),other=id();
const env={ONEC_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:moscow,Краснодар:south}),ONEC_RETAIL_PARTNER:id(),ONEC_RETAIL_PARTY:id()};
const list=()=>routing.load(async(name,fields,filter)=>{
  assert.match(filter,/DeletionMark eq false/);
  if(name==='Catalog_СтруктураПредприятия')return [{Ref_Key:sales,Description:' Продажи '},{Ref_Key:other,Description:'Другое'}];
  assert.equal(name,'Catalog_Склады');
  assert.ok(filter.includes(south)&&filter.includes(moscow));
  return [{Ref_Key:south,Подразделение_Key:sales}];
},env);

test('Склад заказа имеет приоритет над пунктом выдачи и рейсом, подразделение выбирается независимо',async()=>{
  const data=await list();
  assert.deepEqual(data.defaults,{Краснодар:sales});
  for(const details of [{method:'pickup',point:'Варшавка'},{method:'courier',delivery:{warehouse:'Москва'}}]){
    assert.equal(intake.retailMap(details,env).warehouse,moscow);
    const before=structuredClone(details);
    assert.equal(await routing.apply(details,{orderWarehouse:'Краснодар',division:other},{},list,env),undefined);
    assert.deepEqual(details,{...before,orderWarehouse:'Краснодар',division:{name:'Другое',id:other}});
    assert.equal(intake.retailMap(details,env).warehouse,south);
    const o={exchange:'synced',details};
    assert.match(await routing.apply({},{orderWarehouse:'Варшавка'},o,list,env),/нельзя менять склад/);
    const next={...before};
    assert.equal(await routing.apply(next,{},o,assert.fail,env),undefined);
    assert.deepEqual(next,details);
    const delta=require('../src/orderAudit').diff({details:before},{details});
    assert.deepEqual(delta.map(x=>x.label),['Склад заказа','Подразделение']);
  }
});

test('Не сохраняем неизвестные склады и подменённые подразделения',async()=>{
  for(const body of [{division:'текст'},{division:id()},{orderWarehouse:'Москва'},{orderWarehouse:'СПБ'}])
    assert.ok(await routing.apply({},body,{},list,env));
  const d={};
  await routing.apply(d,{division:sales,divisionName:'Другое'}, {},list,env);
  assert.equal(d.division.name,'Продажи');
});

test('Реквизиты заказа входят в черновик и форму повтора до списка товаров',async t=>{
  const old=process.env.ONEC_PICKUP_WAREHOUSES;
  process.env.ONEC_PICKUP_WAREHOUSES=env.ONEC_PICKUP_WAREHOUSES;
  t.after(()=>{if(old)process.env.ONEC_PICKUP_WAREHOUSES=old;else delete process.env.ONEC_PICKUP_WAREHOUSES});
  const fields={division:other,orderWarehouse:'Краснодар'};
  const draft=require('../src/orderDraft').parse({revision:'x'.repeat(43),seq:'1',draft:JSON.stringify({fields,lines:[]})});
  assert.deepEqual(draft.fields,fields);
  const data={cfg:config(),days:[],base:'/manager/orders',routing:await list()};
  const details={orderWarehouse:'Краснодар',division:{id:other,name:'Другое'}};
  const page=String(form({...data,repeat:{details,lines:[]}}));
  assert.match(page,/Данные заказа.*Склад заказа.*Подразделение.*Товары.*Получение/s);
  assert.ok(page.includes('data-division="'+sales+'" selected>Краснодар'));
  assert.ok(page.includes('value="'+other+'" selected>Другое'));
  assert.ok(!page.includes(south));
  const edit=String(form({...data,client:{},edit:{details,linked:true,lines:[]}}));
  assert.match(edit,/name="orderWarehouse" disabled/);
});

test('Подсказка для доставки по истории продаж, при равенстве остаётся складская',async()=>{
 const opts={...env,ONEC_ORDER_MODE:'retail'};
 const rows=await routing.load(async(k,f,filter)=>{
  if(k==='Catalog_СтруктураПредприятия')return [{Ref_Key:sales,Description:'Москва'},{Ref_Key:other,Description:'Склад'}];
  if(k==='Catalog_Склады')return [moscow,south].map(Ref_Key=>({Ref_Key,Подразделение_Key:other}));
  assert.equal(k,'Document_ЗаказКлиента');
  assert.match(filter,/Posted eq true.*ТребуетсяДоставка eq true/);
  return (filter.includes(moscow)?[sales,sales,other]:[sales,other]).map(Подразделение_Key=>({Подразделение_Key}));
 },opts);
 assert.deepEqual(rows.defaults,{Варшавка:other,Краснодар:other});
 assert.deepEqual(rows.courierDefaults,{Варшавка:sales});
 const order={method:'courier'};
 await routing.apply(order,{orderWarehouse:'Варшавка',division:other},{},async()=>rows,opts);
 assert.equal(order.division.id,other);
});
