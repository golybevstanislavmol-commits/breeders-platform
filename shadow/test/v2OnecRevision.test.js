'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {revisionItems}=require('../v2OnecRevision.mts');
const {zero}=require('../../src/onec/identity');

const warehouse=id(),currency=id(),customer=id(),lot=id(),vat=id();
const product={id:11,sku:'A',brand:'Тест',pack:'1 кг',name:'Корм',
  onec_ref:id(),onec_pack:id(),onec_variant:null,onec_units:6,onec_issue:null};
const added={...product,id:12,sku:'B',pack:'500 г',name:'Лакомство',onec_pack:id(),onec_variant:id(),onec_units:2};
const offline={query:()=>assert.fail('Сохранённая привязка не требует запроса в каталог')};
function line(p=product,n=1,patch={}){
  return {ИдентификаторСтроки:id(),Номенклатура_Key:p.onec_ref,Упаковка_Key:p.onec_pack,
    Характеристика_Key:p.onec_variant||zero,КоличествоУпаковок:n,Количество:n*p.onec_units,
    Склад_Key:warehouse,СтавкаНДС_Key:vat,ВариантОбеспечения:'Отгрузить',Отменено:false,
    Цена:100,Сумма:100*n,СуммаСНДС:100*n,СуммаНДС:0,...patch};
}
const doc=(rows,sum)=>({Склад_Key:warehouse,Валюта_Key:currency,Контрагент_Key:customer,
  ЦенаВключаетНДС:true,СкидкиРассчитаны:true,Товары:rows,СуммаДокумента:sum});
function record(p,qty){
  return {id:p.id,name:p.name,brand:p.brand,pack:p.pack,sku:p.sku,qty,unit:10000,price:100,
    packKey:[p.onec_ref,p.onec_variant,p.onec_pack,p.onec_units].join('/'),base:10000,manual:false};
}
const order={items:[record(product,2)],fee_cents:'0'};
const previous=doc([line(product,2)],200);
const read=(remote,db=offline)=>revisionItems(db,order,previous,remote);

test('1С · объединяем серии и потребность, применяем точные скидки и сохраняем исходный заказ',async()=>{
  const snapshot=structuredClone(order);
  const rows=[
    line(product,2,{Серия_Key:lot,СтатусУказанияСерий:14,СуммаРучнойСкидки:9.96,СуммаАвтоматическойСкидки:0.02,
      Сумма:190.02,СуммаСНДС:190.02}),
    line(product,1,{ВариантОбеспечения:'КОбеспечению',СуммаРучнойСкидки:4.99,Сумма:95.01,СуммаСНДС:95.01})
  ];
  const next=doc(rows,285.03);
  const {items,total,goods}=await read(next);
  assert.equal(total,28503);
  assert.equal(goods,total);
  assert.deepEqual(items,[{...record(product,3),unit:9501,price:95.01,base:9501,supply:1,sum:28503}]);
  assert.deepEqual(order,snapshot);
  assert.deepEqual((await revisionItems(offline,{items,fee_cents:0},next,{...next,DataVersion:id()})).items,items);
});

test('1С · сохраняем выбор серии только при той же разбивке, не оставляем старую акцию при изменении цены',async()=>{
  const current=doc([line(product,2,{Серия_Key:lot,СтатусУказанияСерий:14})],200);
  const item={...record(product,2),campaignId:'expired',discountPercent:20,base_price:125,priceSource:'campaign',
    seriesChoice:[{key:'a'.repeat(32),packs:2}],supply:0,sum:20000};
  const revise=next=>revisionItems(offline,{items:[item],fee_cents:0},current,next);
  assert.deepEqual((await revise(current)).items,[item]);
  const next=doc([line(product,2,{Серия_Key:id(),СтатусУказанияСерий:14,Цена:99,Сумма:198,СуммаСНДС:198})],198);
  const [actual]=(await revise(next)).items;
  assert.equal(actual.unit,9900);
  for(const key of ['campaignId','discountPercent','seriesChoice','base_price','priceSource'])assert.ok(!(key in actual));
});

test('1С · новая фасовка по полной привязке из локальной БД, снятие и удаление строк',async t=>{
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  const p=added;
  await db.query(`INSERT INTO products(id,brand,name,sku,pack,price,onec_ref,onec_pack,onec_variant,onec_units)
    VALUES($1,$2,$3,$4,$5,150,$6,$7,$8,$9)`,[p.id,p.brand,p.name,p.sku,p.pack,p.onec_ref,p.onec_pack,p.onec_variant,p.onec_units]);
  const next=doc([line(added),line(product,2,{Отменено:true})],100);
  const result=await read(next,db);
  assert.deepEqual(result.items,[{...record(added,1),sum:10000}]);
  assert.deepEqual(await read(doc([line(added)],100),db),result);
  assert.equal(await read(doc([line(added,1,{Характеристика_Key:zero})],100),db),null);
  const both=await read(doc([line(added),line(product)],200),db);
  assert.deepEqual(both.items.map(x=>x.id),[11,12]);
  assert.equal(await read(doc([line(product,2,{Отменено:true})],0)),null);
});

test('1С · не подменяем привязку по артикулу, исключаем услуги, неоднозначные товары и сбой каталога',async()=>{
  const remote=doc([line(added)],100);
  for(const rows of [[],[added,{...added,id:66}],[product],[{...added,onec_issue:'conflict'}],
    [{...added,onec_units:1}],[{...added,id:product.id}],[{...added,name:'Доставка курьером'}],
    [{...added,category:'Услуги'}],[{...added,onec_variant:null}]]){
    assert.equal(await read(remote,{query:async()=>({rows})}),null);
  }
  await assert.rejects(read(remote,{query:async()=>{throw Error('offline')}}),/offline/);
});

test('1С · документы с несогласованными суммами, упаковками, складом, серией или реквизитами отклоняются',async()=>{
  const next=doc([line()],100);
  for(const patch of [{Валюта_Key:id()},{Контрагент_Key:id()},{Склад_Key:id()},{СуммаДокумента:100.01},
    {СкидкиРассчитаны:false},{ЦенаВключаетНДС:false},{Товары:[]},{Товары:[null]}])
    assert.equal(await read({...next,...patch}),null);
  for(const patch of [{Сумма:99.99},{СуммаСНДС:99.99},{СуммаНДС:-1},{СуммаНДС:100.01},
    {Цена:100.001},{Цена:101},{СуммаАвтоматическойСкидки:-1},{СуммаРучнойСкидки:0.01},
    {Количество:3},{КоличествоУпаковок:1.5},{Отменено:null},{Склад_Key:id()},{ИдентификаторСтроки:zero},
    {Серия_Key:'bad'},{Серия_Key:lot},{СтатусУказанияСерий:14},{ВариантОбеспечения:'Неизвестно'},
    {Серия_Key:lot,СтатусУказанияСерий:14,ВариантОбеспечения:'КОбеспечению'},{ТипНоменклатуры:'Услуга'}])
    assert.equal(await read(doc([line(product,1,patch)],100)),null,JSON.stringify(patch));
  const row=line();
  assert.equal(await read(doc([row,row],200)),null);
  assert.equal(await read(doc([line(product,3,{СуммаРучнойСкидки:0.01,Сумма:299.99,СуммаСНДС:299.99})],299.99)),null);
  assert.equal(await revisionItems(offline,{...order,fee_cents:200},previous,next),null);
});
