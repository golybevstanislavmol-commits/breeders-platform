const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {incomingItems}=require('../src/onec/incomingItems');
const {Stop}=require('../src/onec/exchange');
const {zero}=require('../src/onec/identity');

function fixture(){
 const vat=id(),warehouse=id(),lot=id();
 const env={ONEC_VAT_RATES:JSON.stringify({[vat]:22})};
 const p={id:1,brand:'Марка',name:'Корм',pack:'1 кг',sku:'A',price:15,
  onec_ref:id(),onec_pack:id(),onec_variant:null,onec_units:6};
 const gift={...p,id:2,sku:'B',name:'Пробник',pack:'100 г',onec_pack:id(),onec_variant:id(),onec_units:1};
 const rows=[p,gift];
 const db={query:async(sql,[refs])=>{
  assert.match(sql,/SELECT .*onec_pack.*onec_variant/);
  assert.match(sql,/FOR SHARE/);
  assert.deepEqual(refs,[p.onec_ref]);
  return {rows};
 }};
 const old={product_id:1,sku:'A',name:'Корм',price:12,qty:1,base_price:15,
  seriesChoice:[{id:lot,packs:1,label:'А'}]};
 const o={points_used:0,items:[old,{product_id:3,name:'Убрано',sku:'B',qty:1,price:7}]};
 const t={ИдентификаторСтроки:id(),Склад_Key:warehouse,СтавкаНДС_Key:vat,Номенклатура_Key:p.onec_ref,
  Упаковка_Key:p.onec_pack,Характеристика_Key:zero,Отменено:false,Количество:6,КоличествоУпаковок:1,
  Цена:10.01,Сумма:10.01,СуммаСНДС:10.01,СуммаНДС:1.81,ВариантОбеспечения:'Отгрузить',
  Серия_Key:lot,СтатусУказанияСерий:14};
 const extra={...t,ИдентификаторСтроки:id(),Упаковка_Key:gift.onec_pack,Характеристика_Key:gift.onec_variant,
  Количество:1,Цена:0,Сумма:0,СуммаСНДС:0,СуммаНДС:0,Серия_Key:zero,СтатусУказанияСерий:0,
  ВариантОбеспечения:'КОбеспечению'};
 const x={Склад_Key:warehouse,ЦенаВключаетНДС:true,СкидкиРассчитаны:true,СуммаДокумента:10.01,Товары:[t,extra]};
 return {run:()=>incomingItems(db,o,x,env),o,x,t,extra,p,rows,env};
}

test('Из 1С · заменяем состав по GUID, сохраняем подарок и совпавшую ручную серию',async()=>{
 const {o,x,run}=fixture();
 const before=structuredClone({o,x});
 const {items,names,total}=await run();
 assert.deepEqual({o,x},before);
 assert.deepEqual(items,[{...o.items[0],price:10.01},
  {product_id:2,sku:'B',name:'Марка — Пробник (100 г)',qty:1,price:0,base_price:15}]);
 assert.deepEqual(names,['Корм','Марка — Пробник (100 г)']);
 assert.equal(total,10.01);
});

test('Из 1С · две серии и потребность объединяются по упаковке, НДС распределён в копейках',async()=>{
 const {x,t,run}=fixture();
 x.Товары.push({...t,ИдентификаторСтроки:id(),Серия_Key:id(),СуммаНДС:1.8},
  {...t,ИдентификаторСтроки:id(),ВариантОбеспечения:'КОбеспечению',Серия_Key:zero,СтатусУказанияСерий:0});
 x.СуммаДокумента=30.03;
 const {items,names,total}=await run();
 assert.deepEqual(items[0],{product_id:1,sku:'A',name:'Корм',qty:3,price:10.01,base_price:15});
 assert.equal(items.length,2);
 assert.deepEqual(names,['Корм','Марка — Пробник (100 г)','Корм','Корм']);
 assert.equal(total,30.03);
});

test('Отмена одной партии не возвращает её количество в действующую строку той же фасовки',async()=>{
 const {x,t,run,o}=fixture();
 x.Товары.unshift({...t,ИдентификаторСтроки:id(),Отменено:true,Серия_Key:id()});
 const result=await run();
 assert.deepEqual(result.items[0],{...o.items[0],price:10.01});
 assert.deepEqual(result.names,[null,'Корм','Марка — Пробник (100 г)']);
});

test('Из 1С · проверяем распределение НДС по сериям после разделения по наличию',async()=>{
 const {x,t,run}=fixture();
 x.Товары=[2,19,2,2].map((qty,i)=>({...t,ИдентификаторСтроки:id(),
  КоличествоУпаковок:qty,Количество:qty*6,Цена:1001,Сумма:1001*qty,СуммаСНДС:1001*qty,
  СуммаНДС:i===1?3429.64:361.02,Серия_Key:i===3?zero:id(),СтатусУказанияСерий:i===3?0:14,
  ВариантОбеспечения:i===3?'КОбеспечению':'Отгрузить'}));
 x.СуммаДокумента=25025;
 assert.equal((await run()).items[0].qty,25);
 x.Товары[0].СуммаНДС=361.03;
 x.Товары[1].СуммаНДС=3429.63;
 await assert.rejects(run(),Stop);
});

test('Из 1С · смена серии и возврат базовой цены убирают старые ручные настройки',async()=>{
 const {x,t,run}=fixture();
 t.Серия_Key=id();
 t.Цена=t.Сумма=t.СуммаСНДС=x.СуммаДокумента=15;
 t.СуммаНДС=2.7;
 const {items}=await run();
 assert.deepEqual(items[0],{product_id:1,sku:'A',name:'Корм',qty:1,price:15});
});

for(const [reason,change] of [
 ['нет товара',({rows})=>rows.pop()],
 ['повтор привязки',({rows,p})=>rows.push({...p,id:5})],
 ['упаковка не проверена',({p})=>{p.onec_issue='ошибка'}],
 ['неизвестная фасовка',({t})=>{t.Упаковка_Key=id()}],
 ['иная характеристика',({t})=>{t.Характеристика_Key=id()}],
 ['повтор идентификатора',({t,extra})=>{extra.ИдентификаторСтроки=t.ИдентификаторСтроки.toUpperCase()}],
 ['неверный коэффициент',({t})=>{t.Количество=1}],
 ['дробные упаковки',({t})=>{t.КоличествоУпаковок=0.5}],
 ['иной склад',({t})=>{t.Склад_Key=id()}],
 ['неизвестная ставка',({t})=>{t.СтавкаНДС_Key=id()}],
 ['неверный НДС',({t})=>{t.СуммаНДС=1.8}],
 ['скидка',({t})=>{t.СуммаАвтоматическойСкидки=1}],
 ['другая цена в одной из серий',({x,t})=>{
  x.Товары.push({...t,ИдентификаторСтроки:id(),Серия_Key:id(),Цена:10,Сумма:10,СуммаСНДС:10,СуммаНДС:1.8});
  x.СуммаДокумента=20.01;
 }],
 ['сумма строки расходится',({t})=>{t.Сумма=10}],
 ['итог расходится',({x})=>{x.СуммаДокумента=10}],
 ['неверная серия',({t})=>{t.СтатусУказанияСерий=0}],
 ['неизвестное обеспечение',({extra})=>{extra.ВариантОбеспечения='Неизвестно'}],
 ['отменённая строка всё ещё в сумме документа',({t})=>{t.Отменено=true}],
 ['все строки отменены в открытом заказе',({t,extra})=>{t.Отменено=extra.Отменено=true}],
 ['неизвестный признак отмены',({extra})=>{extra.Отменено='false'}],
 ['списаны баллы',({o})=>{o.points_used=1}]
])test('Проверка товаров 1С · '+reason,async()=>{
 const data=fixture();
 change(data);
 await assert.rejects(data.run(),Stop);
});

test('Акционная цена из 1С · две цены одной серии в одном товаре, без допуска по итогу',async()=>{
 const {x,t,o,run}=fixture();
 o.details={offer:{mode:'two'}};
 Object.assign(o.items[0],{qty:3,price:10.01,offerTotal:30.02,offerPrice:15.01});
 delete o.items[0].base_price;
 o.items[0].seriesChoice[0].packs=3;
 o.items.length=1;
 Object.assign(t,{Количество:12,КоличествоУпаковок:2,Сумма:20.02,СуммаСНДС:20.02,СуммаНДС:3.61});
 x.Товары=[t,{...t,ИдентификаторСтроки:id(),Количество:6,КоличествоУпаковок:1,
  Цена:10,Сумма:10,СуммаСНДС:10,СуммаНДС:1.8}];
 x.СуммаДокумента=30.02;
 assert.deepEqual((await run()).items,o.items);
 x.СуммаДокумента=30.03;
 Object.assign(x.Товары[1],{Цена:10.01,Сумма:10.01,СуммаСНДС:10.01,СуммаНДС:1.81});
 await assert.rejects(run,Stop);
});
