const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {service}=require('../src/deskSeries');
const {snapshot}=require('../src/onec/lineStatus');
const {zero}=require('../src/onec/identity');
const {forItem}=require('../src/orderLineView');
const {orderAvailability}=require('../src/deskData');

const warehouse=id(),other=id(),a=id(),b=id(),expired=id();
const product=n=>({id:n,sku:'A'+n,onec_ref:id(),onec_pack:id(),onec_variant:null,onec_units:2,
  store_stock:{Варшавка:5,СПБ:3}});
const p=product(1),plain=product(2),missing=product(3);
const db={query:async()=>({rows:[p,plain,missing]})};
const row=(product,lot,count)=>({Склад_Key:warehouse,Номенклатура_Key:product.onec_ref,
  Характеристика_Key:zero,Назначение_Key:zero,Серия_Key:lot,ВНаличииBalance:count,КОтгрузкеBalance:0});
const metadata=[
  {Ref_Key:a,Номер:'A<1>',ГоденДо:'2090-05-04',DeletionMark:false},
  {Ref_Key:b,Description:'[М] до 15.06.91 ООО "БИОТЕХ"',ГоденДо:'2091-06-15T00:00:00',DeletionMark:false},
  {Ref_Key:expired,Номер:'X',ГоденДо:'2020-01-01',DeletionMark:false}
];
const args={ids:'1,2,3',store:'Варшавка',date:'2090-01-01'};
test('Подбор по складу учитывает срок, отгрузки, резерв, фасовку и общий остаток. Товар без серий не мешает соседям',async()=>{
  const calls=[];
  const s=service(async(path,fields,filter)=>{
    calls.push(path);
    if(path==='Catalog_СерииНоменклатуры')return metadata;
    if(filter.includes(other))return [ {...row(p,zero,6),Склад_Key:other,ВРезервеBalance:0} ];
    assert.ok(filter.includes(warehouse));
    if(path.includes('НаСкладах'))return [row(p,b,30),row(p,expired,8),row(p,a,9),row(plain,zero,9)];
    if(path.includes('КОтгрузке'))return [{...row(p,a,0),КОтгрузкеBalance:3,ВРезервеBalance:1}];
    throw Error('unexpected');
  },name=>name==='СПБ'?other:warehouse);
  const {items}=await s.search(db,args);
  assert.deepEqual(items[0].series,[{label:'Серия A<1> до 04.05.90',packs:2},{label:'Серия [М] до 15.06.91',packs:3}]);
  assert.deepEqual(items[1],{id:2,sku:'A2',series:[]});
  assert.equal(items[2].unknown,true);
  assert.ok(!JSON.stringify(items).includes(a));
  const next=await s.search(db,{...args,date:'2090-05-04'});
  assert.deepEqual(next.items[0].series,[{label:'Серия [М] до 15.06.91',packs:5}]);
  assert.ok((await s.search(db,{...args,date:'2091-06-15'})).items[0].noneAvailable);
  assert.equal(calls.length,3);
  assert.deepEqual((await s.search(db,{...args,store:'СПБ'})).items[0].series,[]);
  assert.equal(calls.length,5);
});

test('Невалидные параметры не вызывают 1С. Ошибка сервера отличима от отсутствия серий',async()=>{
  let calls=0;
  const s=service(async()=>{calls++;throw Error('offline')},()=>warehouse);
  for(const patch of [{ids:'0'},{ids:'2,'.repeat(25)+'1'},{ids:'2147483648'},{date:'2028-02-30'},{store:'unknown'}])
    assert.equal(await s.search(db,{...args,...patch}),null);
  assert.deepEqual(await s.search({...db,query:async()=>({rows:[{...p,store_stock:null}]})},args),{items:[]});
  assert.equal(calls,0);
  assert.deepEqual(await s.search(db,args),{unavailable:true});
});

test('Карточка показывает только назначенные партии. Пустые и отменённые строки без подписей, новая сверка важнее документа',async()=>{
  const s=service(async path=>{assert.equal(path,'Catalog_СерииНоменклатуры');return metadata});
  const line=lot=>({...row(p,lot,0),Упаковка_Key:p.onec_pack,Количество:2,КоличествоУпаковок:1,ВариантОбеспечения:'Отгрузить'});
  const lines=[line(a),line(b),line(a)],items=[{product_id:p.id,qty:3,sku:p.sku}];
  async function render(states,reader=s){
    const order={items,exchange:'synced',line_statuses:states,assigned_lines:lines};
    const product=(await orderAvailability(db,order,reader)).get(p.id);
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
  assert.match(await render(states,service(async()=>{throw Error('offline')})),/Отгрузить · 3 уп.*временно недоступны/s);
});
