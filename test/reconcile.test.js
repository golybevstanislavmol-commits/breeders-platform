const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {fingerprint,Stop}=require('../src/onec/exchange');
const {inspect,inspectUnsent}=require('../src/onec/reconcile');

function fixture(){
 const o={id:38,user_id:9,created_by:3,status:'new',onec_auto:true,comment:'До обеда',
  details:{method:'pickup',payment:'cash',delivery_price:0},points_used:0,total:244,
  items:[{product_id:7,qty:2,sku:'TEST-1',name:'Корм',price:122}]};
 const map={retail:true,partner:id(),party:id(),warehouse:id()};
 const date='2026-12-24T00:00:00';
 const keys={Организация_Key:id(),Партнер_Key:map.partner,Контрагент_Key:map.party,
  Валюта_Key:id(),БанковскийСчет_Key:id(),Менеджер_Key:id()};
 const stage=amount=>[{LineNumber:1,ДатаПлатежа:date,ПроцентПлатежа:100,СуммаПлатежа:amount,ЭтоЗалогЗаТару:false}];
 const doc={...keys,НомерПоДаннымКлиента:'KM-000038',Date:date,ДатаОтгрузки:date,Склад_Key:map.warehouse,
  Соглашение_Key:id(),Статус:'КОбеспечению',СкидкиРассчитаны:true,ЦенаВключаетНДС:true,
  ТребуетсяДоставка:false,СпособДоставки:'Самовывоз',Комментарий:'Заказ сайта № KM-000038\nДо обеда',
  СуммаДокумента:o.total,ЭтапыГрафикаОплаты:stage(o.total),
  Товары:[{LineNumber:1,КлючСвязи:'1',ИдентификаторСтроки:id(),СтавкаНДС_Key:id(),
   Номенклатура_Key:id(),Упаковка_Key:id(),Склад_Key:map.warehouse,ДатаОтгрузки:date,
   КоличествоУпаковок:2,Количество:2,Цена:122,Сумма:244,СуммаСНДС:244,СуммаНДС:44,
   Отменено:false,ВариантОбеспечения:'Отгрузить',Серия_Key:id(),СтатусУказанияСерий:14}]};
 const job={id:o.id,hash:fingerprint(o),doc,map,ref:id(),action:'poll',dispatch:true,seriesStatus:14,
  posted:true,warehouse:'clear',remote:doc.Статус,number:'UT-38',version:'1',names:['Корм'],
  invoice:{ref:id(),version:'1',number:'INV-38',posted:true,annulled:false}};
 const x={...structuredClone(doc),Ref_Key:job.ref,Number:job.number,DataVersion:'2',Posted:true,
  Согласован:true,DeletionMark:false,СуммаДокумента:246.9,ЭтапыГрафикаОплаты:stage(246.9),
  Комментарий:doc.Комментарий+'\nПозвонить заранее'};
 Object.assign(x.Товары[0],{Цена:123.45,Сумма:246.9,СуммаСНДС:246.9,СуммаНДС:44.52,Серия_Key:id()});
 const bill={...keys,Ref_Key:id(),Number:'INV-39',DataVersion:'3',Posted:true,DeletionMark:false,
  ДокументОснование:job.ref,ДокументОснование_Type:'StandardODATA.Document_ЗаказКлиента',
  ЧастичнаяОплата:false,Аннулирован:false,СуммаДокумента:246.9,ЭтапыГрафикаОплаты:stage(246.9)};
 const lot={Ref_Key:x.Товары[0].Серия_Key,ГоденДо:'2099-12-31T00:00:00',DeletionMark:false,Description:'М'};
 const balance={free:10,shipping:2,paperwork:2,reserved:0,need:0,picking:false,seriesMatch:true};
 const io={
  lookup:async external=>{assert.equal(external,doc.НомерПоДаннымКлиента);return structuredClone(x)},
  stock:async()=>[balance],warehouse:async()=>'clear',
  invoice:{
   find:async ref=>{assert.equal(ref,job.ref);return [structuredClone(bill)]},
   byId:async ref=>{assert.equal(ref,job.invoice.ref);return null}
  },
  read:async name=>{assert.equal(name,'Catalog_СерииНоменклатуры');return [lot]}
 };
 return {o,job,x,bill,lot,balance,io};
}

test('Сверка с 1С · в предпросмотре новая цена, серия, комментарий и замена удалённого счёта',async()=>{
 const {o,job,x,bill,io}=fixture();
 const before=structuredClone({o,job});
 const preview=await inspect(o,job,io);
 assert.deepEqual({o,job},before);
 assert.equal(preview.version,x.DataVersion);
 assert.equal(preview.invoice.ref,bill.Ref_Key);
 assert.equal(preview.invoice.version,bill.DataVersion);
 assert.equal(preview.total,246.9);
 assert.equal(preview.items[0].price,123.45);
 assert.equal(preview.items[0].base_price,122);
 assert.equal(preview.items[0].qty,2);
 assert.equal(preview.items[0].product_id,o.items[0].product_id);
 assert.equal(preview.lines[0].priceBefore,122);
 assert.equal(preview.lines[0].priceAfter,123.45);
 assert.ok(preview.lines[0].series);
 assert.equal(preview.doc.Товары[0].Серия_Key,x.Товары[0].Серия_Key);
 assert.equal(preview.commentBefore,job.doc.Комментарий);
 assert.equal(preview.commentAfter,x.Комментарий);
});

test('Сверка с 1С · у товара без серии обновлён прежний счёт, привязка сохранена',async()=>{
 const {o,job,x,bill,io}=fixture();
 for(const doc of [job.doc,x]){
  delete doc.Товары[0].Серия_Key;
  delete doc.Товары[0].СтатусУказанияСерий;
 }
 io.read=assert.fail;
 Object.assign(bill,{Ref_Key:job.invoice.ref,Number:job.invoice.number});
 io.invoice.byId=async()=>bill;
 const preview=await inspect(o,job,io);
 assert.equal(preview.lines[0].series,null);
 assert.equal(preview.invoice.ref,job.invoice.ref);
 assert.equal(preview.invoice.version,bill.DataVersion);
});

for(const [reason,change] of [
 ['после отправки заказ на сайте изменился',({o})=>{o.comment='После обеда'}],
 ['другая ссылка при том же номере',({x})=>{x.Ref_Key=id()}],
 ['новая версия заказа между чтениями',({io,x})=>{
  let version=1;
  io.lookup=async()=>({...x,DataVersion:String(++version)});
 }],
 ['иной склад',({x})=>{x.Склад_Key=id()}],
 ['снято проведение',({x})=>{x.Posted=false}],
 ['другая номенклатура',({x})=>{x.Товары[0].Номенклатура_Key=id()}],
 ['новый идентификатор строки',({x})=>{x.Товары[0].ИдентификаторСтроки=id()}],
 ['изменено количество при том же итоге',({x,balance})=>{
  Object.assign(x.Товары[0],{Количество:1,КоличествоУпаковок:1,Цена:246.9});
  balance.shipping=balance.paperwork=1;
 }],
 ['цена не соответствует сумме строки',({x})=>{x.Товары[0].Цена=123.46}],
 ['началась сборка',({balance})=>{balance.picking=true}],
 ['есть расходный ордер',({io})=>{io.warehouse=async()=>'locked'}],
 ['расходный ордер не проверен',({io})=>{io.warehouse=async()=>'unknown'}],
 ['не совпадают движения серии',({balance})=>{balance.seriesMatch=false}],
 ['нет данных о движении серии',({balance})=>{delete balance.seriesMatch}],
 ['просроченная серия',({lot})=>{lot.ГоденДо='2001-01-01T00:00:00'}],
 ['счёт связан с другим заказом',({bill})=>{bill.ДокументОснование=id()}],
 ['сумма счёта отличается',({bill})=>{bill.СуммаДокумента=245}],
 ['счёт изменился во время сверки',({bill,io})=>{
  let version=2;
  io.invoice.find=async()=>[{...bill,DataVersion:String(++version)}];
 }],
 ['два счёта по заказу',({bill,io})=>{io.invoice.find=async()=>[bill,{...bill,Ref_Key:id()}]}],
 ['старый счёт тоже действует',({job,bill,io})=>{
  io.invoice.byId=async()=>({...bill,Ref_Key:job.invoice.ref,Number:job.invoice.number});
 }]
])test('Сверка с 1С отклонена · '+reason,async()=>{
 const data=fixture();
 change(data);
 await assert.rejects(inspect(data.o,data.job,data.io),Stop);
});

function unsentFixture(){
 const data=fixture();
 const {o,job,x,bill,lot,balance,io}=data;
 // В очереди уже подготовлено удаление второй строки, в УТ всё ещё исходный состав.
 const prior=structuredClone(job.doc);
 const revision={items:structuredClone(o.items),total:o.total,details:structuredClone(o.details)};
 o.items.push({product_id:8,qty:1,sku:'TEST-2',name:'Масло',price:295});
 o.total+=295;
 prior.Товары.push({LineNumber:2,КлючСвязи:'2',ИдентификаторСтроки:id(),СтавкаНДС_Key:id(),
  Номенклатура_Key:id(),Упаковка_Key:id(),Склад_Key:prior.Склад_Key,ДатаОтгрузки:prior.ДатаОтгрузки,
  КоличествоУпаковок:1,Количество:1,Цена:295,Сумма:295,СуммаСНДС:295,СуммаНДС:53.2,
  Отменено:false,ВариантОбеспечения:'КОбеспечению'});
 prior.СуммаДокумента=prior.ЭтапыГрафикаОплаты[0].СуммаПлатежа=o.total;
 Object.assign(job,{action:'edit',prior,priorNames:o.items.map(i=>i.name),revision,editActor:o.created_by,
  editAttempted:false,hash:fingerprint(o)});
 Object.assign(x,structuredClone(prior));
 Object.assign(x.Товары[1],{ИдентификаторСтроки:id(),Серия_Key:'00000000-0000-0000-0000-000000000000',
  СтатусУказанияСерий:0});
 lot.Ref_Key=x.Товары[0].Серия_Key;
 Object.assign(bill,{Ref_Key:job.invoice.ref,Number:job.invoice.number,DataVersion:job.invoice.version,
  СуммаДокумента:o.total,ЭтапыГрафикаОплаты:structuredClone(prior.ЭтапыГрафикаОплаты)});
 const demand={free:0,shipping:0,paperwork:0,reserved:0,need:1,picking:false};
 io.stock=async()=>[balance,demand];
 return {...data,demand};
}

test('Сверка до отправки правки · загружен исходный заказ с новым идентификатором строки к обеспечению',async()=>{
 const {o,job,x,io}=unsentFixture();
 const before=structuredClone({o,job});
 const preview=await inspectUnsent(o,job,io);
 assert.deepEqual({o,job},before);
 assert.equal(preview.version,x.DataVersion);
 assert.deepEqual(preview.invoice,job.invoice);
 assert.equal(preview.total,o.total);
 assert.deepEqual(preview.items,o.items);
 assert.deepEqual(preview.doc.Товары.map(t=>t.ИдентификаторСтроки),x.Товары.map(t=>t.ИдентификаторСтроки));
 assert.equal(preview.doc.Товары[0].Серия_Key,job.prior.Товары[0].Серия_Key);
 assert.equal(preview.balances[1].need,1);
});

for(const [reason,change] of [
 ['дублирован идентификатор строки',({x})=>{x.Товары[1].ИдентификаторСтроки=x.Товары[0].ИдентификаторСтроки}],
 ['другой идентификатор у строки к отгрузке',({x})=>{x.Товары[0].ИдентификаторСтроки=id()}],
 ['иная упаковка',({x})=>{x.Товары[1].Упаковка_Key=id()}],
 ['другая характеристика',({x})=>{x.Товары[1].Характеристика_Key=id()}],
 ['иная дата отгрузки в строке',({x})=>{x.Товары[0].ДатаОтгрузки='2026-12-29T00:00:00'}],
 ['изменён комментарий',({x})=>{x.Комментарий+=' Важная правка'}],
 ['неясен результат записи',({job})=>{delete job.editAttempted}],
 ['другая версия между чтениями',({io,x})=>{
  let version=1;
  io.lookup=async()=>({...x,DataVersion:String(++version)});
 }],
 ['иной склад в строке',({x})=>{x.Товары[1].Склад_Key=id()}],
 ['изменено количество',({x})=>{x.Товары[1].Количество=2}],
 ['изменены цены при том же итоге',({x})=>{
  Object.assign(x.Товары[0],{Цена:123,Сумма:246,СуммаСНДС:246});
  Object.assign(x.Товары[1],{Цена:293,Сумма:293,СуммаСНДС:293});
 }],
 ['назначена другая серия',({x,lot})=>{lot.Ref_Key=x.Товары[0].Серия_Key=id()}],
 ['появился новый счёт',({bill})=>{bill.Ref_Key=id()}],
 ['изменилась версия счёта',({bill})=>{bill.DataVersion='4'}],
 ['есть расходный ордер',({io})=>{io.warehouse=async()=>'locked'}],
 ['нет потребности по второй строке',({demand})=>{demand.need=0}]
])test('Сверка до отправки правки отклонена · '+reason,async()=>{
 const data=unsentFixture();
 change(data);
 await assert.rejects(inspectUnsent(data.o,data.job,data.io),Stop);
});
