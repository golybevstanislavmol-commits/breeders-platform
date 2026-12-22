const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const desk=require('../src/deskSeries');
const {snapshot}=require('../src/onec/lineStatus');
const {snapshot:stockSnapshot}=require('../src/onec/stockSnapshot');
const {zero}=require('../src/onec/identity');
const {forItem}=require('../src/orderLineView');
const {orderAvailability}=require('../src/deskData');

const warehouse=id(),other=id(),a=id(),b=id(),expired=id();
const product=n=>({id:n,sku:'A'+n,onec_ref:id(),onec_pack:id(),onec_variant:null,onec_units:2,
  store_stock:{Варшавка:5,СПБ:3}});
const p=product(1),plain=product(2),missing=product(3);
const row=(product,lot,count)=>({Склад_Key:warehouse,Номенклатура_Key:product.onec_ref,
  Характеристика_Key:zero,Назначение_Key:zero,Серия_Key:lot,ВНаличииBalance:count,КОтгрузкеBalance:0});
const metadata=[
  {id:a,label:'A<1>',expiry:'2090-05-04'},
  {id:b,label:'[М] до 15.06.91 ООО "БИОТЕХ"',expiry:'2091-06-15'},
  {id:expired,label:'X',expiry:'2020-01-01'}
];
const args={ids:'1,2,3',store:'Варшавка',date:'2090-01-01'};

test('Пустой снимок и потеря одного пакета из шести блокируют обновление склада',()=>{
  const stores=new Map([[warehouse,'Варшавка']]);
  const products=Array.from({length:144},(_,i)=>product(i+1));
  assert.throws(()=>stockSnapshot([{...p,store_stock:null}],stores,[[],[],[]]),/empty warehouse/);
  const physical=products.slice(24).map(x=>row(x,zero,10));
  const supply=physical.map(r=>({...r,ЗаблокированоВНаличииBalance:0,РезервироватьНаСкладеBalance:0,ПоступитBalance:0}));
  assert.throws(()=>stockSnapshot(products,stores,[physical,[],supply]),/пропало 24 из 24/);
});

test('Снимок серий учитывает отгрузки, сборку и резерв отдельно для каждого склада и характеристики',()=>{
  const physical=[row(p,b,30),row(p,expired,8),row(p,a,9),row(plain,zero,9),
    {...row(p,a,999),Характеристика_Key:id()},{...row(p,a,11),Склад_Key:other}];
  physical[2].КОтгрузкеBalance=2;
  const shipping=[{...row(p,a,0),КОтгрузкеBalance:3,ВРезервеBalance:1}];
  const supply=(product,n,r=0)=>({...row(product,zero,n),РезервироватьНаСкладеBalance:r,
    ЗаблокированоВНаличииBalance:0,ПоступитBalance:0});
  const stores=new Map([[warehouse,'Варшавка'],[other,'СПБ']]);
  const requirements=[supply(p,44,1),supply(plain,9),{...supply(p,11),Склад_Key:other}];
  const data=stockSnapshot([p,plain],stores,[physical,shipping,requirements]);
  assert.equal(data.stock[0].tracked,true);
  assert.deepEqual(data.stock[0].lots,{[a]:5,[b]:30,[expired]:8});
  assert.deepEqual(data.stock[1].lots,{[a]:11});
  assert.equal(data.stock[2].tracked,false);
  assert.equal(data.stock[3].observed,false);
  assert.deepEqual(p.next,{Варшавка:21,СПБ:5});
  assert.equal(stockSnapshot([p,plain],stores,[[...physical,row(p,zero,0)],shipping,requirements]).stock[0].tracked,null);
});

test('Подбор учитывает срок, фасовку и общий остаток. Товар без серий не мешает соседям',async()=>{
  const lots=[{...metadata[2],free:8},{...metadata[0],free:5},{...metadata[1],free:30}];
  const db={query:async(sql,params)=>({rows:[
    {...p,tracked:params[1]===warehouse,lots},{...plain,tracked:false},{...missing,tracked:null}
  ]})};
  const search=patch=>desk.search(db,{...args,...patch},name=>name==='СПБ'?other:warehouse);
  const {items}=await search();
  assert.deepEqual(items[0].series,[{label:'Серия A<1> до 04.05.90',packs:2},{label:'Серия [М] до 15.06.91',packs:3}]);
  assert.deepEqual(items[1],{id:2,sku:'A2',series:[]});
  assert.equal(items[2].unknown,true);
  assert.ok(!JSON.stringify(items).includes(a));
  const next=await search({date:'2090-05-04'});
  assert.deepEqual(next.items[0].series,[{label:'Серия [М] до 15.06.91',packs:5}]);
  assert.ok((await search({date:'2091-06-15'})).items[0].noneAvailable);
  assert.deepEqual((await search({store:'СПБ'})).items[0].series,[]);
});

test('Невалидные параметры не вызывают чтение. Нет остатка, нет привязки и нет снимка различаются',async()=>{
  const db={query:async()=>assert.fail()};
  for(const patch of [{ids:'0'},{ids:'2,'.repeat(25)+'1'},{ids:'2147483648'},{date:'2028-02-30'},{store:'unknown'}])
    assert.equal(await desk.search(db,{...args,...patch},()=>warehouse),null);
  assert.deepEqual(await desk.search(db,args,()=>null),{unavailable:true});
  const search=props=>desk.search({query:async()=>({rows:[{...p,...props}]})},args,()=>warehouse);
  assert.deepEqual(await search({store_stock:null}),{items:[]});
  assert.ok((await search({})).items[0].unknown);
  assert.ok((await search({stale:true})).stale);
});

test('Карточка показывает только назначенные партии. Пустые и отменённые строки без подписей, новая сверка важнее документа',async()=>{
  const line=lot=>({...row(p,lot,0),Упаковка_Key:p.onec_pack,Количество:2,КоличествоУпаковок:1,ВариантОбеспечения:'Отгрузить'});
  const lines=[line(a),line(b),line(a)],items=[{product_id:p.id,qty:3,sku:p.sku}];
  async function render(states,labels=metadata){
    const db={query:async sql=>({rows:sql.includes('FROM onec_series')?labels:[p]})};
    const order={items,exchange:'synced',line_statuses:states,assigned_lines:lines};
    const product=(await orderAvailability(db,order)).get(p.id);
    assert.ok(!JSON.stringify(product).includes(a));
    return String(forItem(order,items[0],product));
  }
  const states=snapshot(lines);
  const page=await render(states);
  assert.match(page,/Отгрузить · 3 уп.*Серия A&lt;1&gt; до 04.05.2090 · 2 уп.*Серия \[М\] до 15.06.91 ООО .*БИОТЕХ.* · 1 уп/s);
  const empty=snapshot([line(zero),line(null),line(undefined)]);
  assert.doesNotMatch(await render(empty),/ds-series/);
  assert.equal(await render({byLine:empty.byLine}),page);
  assert.doesNotMatch(await render(snapshot(lines.map(t=>({...t,Отменено:true})))),/ds-series/);
  assert.match(await render(states,[]),/Отгрузить · 3 уп.*временно недоступны/s);
});
