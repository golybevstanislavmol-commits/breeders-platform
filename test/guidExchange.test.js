const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID:id} = require('node:crypto');
const {reconcile} = require('../src/onec/catalogLinks');
const {wholesale} = require('../src/onec/wholesale');
const {lookup,build} = require('../src/onec/simulator');
const {archived} = require('../src/orderProducts');
const {lineKey,stockKey,zero} = require('../src/onec/identity');

function fixture() {
  const ref=id(), base=id();
  const product={Ref_Key:ref,Артикул:'A',Description:'Тест',ЕдиницаИзмерения_Key:base,
    ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать'};
  const packs=[1,12].map((n,i)=>({Ref_Key:id(),Owner:ref,Owner_Type:'StandardODATA.Catalog_Номенклатура',
    Числитель:n,Знаменатель:1,ВА_ИдентификаторСайта:'00'+i}));
  const source={products:new Map([[ref,product]]),packs:new Map(packs.map(p=>[p.Ref_Key,p]))};
  const xml=packs.map((p,i)=>({sku:'A',name:'Корм '+i,external_id:p.ВА_ИдентификаторСайта}));
  const old=xml.map((p,i)=>({...p,id:10+i}));
  return {source,product,packs,ref,base,xml,old};
}
test('Первичная связь только по ID упаковки, затем по GUID даже при смене артикула и ID XML',()=>{
  const {source,product,packs,xml,old}=fixture();
  const initial=reconcile(source,xml,old);
  assert.deepEqual(initial.items.map(p=>p.id),[10,11]);
  assert.equal(initial.matchedXML,2);
  product.Артикул='НОВЫЙ';
  packs[1].ВА_ИдентификаторСайта='22';
  const next=reconcile(source,[{external_id:'22',sku:'A',name:'Новый текст'}],initial.items);
  assert.equal(next.items[0].keepContent,true);
  assert.equal(next.items[1].id,11);
  assert.equal(next.items[1].sku,'НОВЫЙ');
  assert.equal(next.items[1].content.name,'Новый текст');
  assert.equal(next.review.length,0);
});
test('Никакой подстановки по артикулу при потере, повторе или переносе ID',()=>{
  const {source,xml,old,packs}=fixture();
  const linked=reconcile(source,xml,old).items;
  const extra={id:9,sku:'A',external_id:'missing'};
  const lost=reconcile(source,[...xml,extra],[...old,extra]);
  assert.deepEqual(lost.missing,[extra]);
  assert.match(lost.issues.get(9),/Нет упаковки/);
  packs[0].ВА_ИдентификаторСайта='001';
  assert.equal(reconcile(source,xml,old).items.length,0);
  packs[1].ВА_ИдентификаторСайта='000';
  assert.equal(reconcile(source,xml,linked).items.length,0);
  packs[0].ВА_ИдентификаторСайта='000';
  packs[1].ВА_ИдентификаторСайта='001';
  packs[1].Числитель=8;
  packs[0].Owner=id();
  const moved=reconcile(source,xml,linked);
  assert.match(moved.issues.get(10),/владелец/);
  assert.match(moved.issues.get(11),/коэффициент/);
});
test('Разные упаковки и характеристики не смешивают цены и запас',async()=>{
  const {source,xml,old,ref,base}=fixture();
  const [piece,box]=reconcile(source,xml,old).items;
  const v=id(),type=id(), wh=id(),other={...box,onec_variant:v};
  const row={Номенклатура_Key:ref,ВидЦены_Key:type,Period:'2023-01-01T00:00:00',Цена:11.11,Упаковка_Key:base};
  const query=async name=>{
    if(name==='Catalog_Склады')return ['Варшавка','Краснодар','СПБ'].map((Description,i)=>({Description,Ref_Key:i?id():wh}));
    if(name==='Catalog_ВидыЦен')return [{Description:'Оптовый прайс',Ref_Key:type}];
    if(name.startsWith('Information'))return [row,{...row,ХарактеристикаЦО_Key:v,Цена:21,УпаковкаЦО_Key:box.onec_pack,Упаковка_Key:box.onec_pack}];
    if(name.includes('ТоварыКОтгрузке'))return [];
    return [zero,v].map((c,i)=>({Номенклатура_Key:ref,Характеристика_Key:c,Склад_Key:wh,Склад:wh,
      ВНаличииBalance:i?48:25,РезервироватьНаСкладеBalance:0,ЗаблокированоВНаличииBalance:0,ПоступитBalance:0}));
  };
  const items=[piece,box,other];
  await wholesale(items,query);
  assert.deepEqual(items.map(p=>[Math.round(p.price*100),p.stock]),[[1111,25],[13332,2],[2100,4]]);
});
test('Передача в УТ сверяет GUID владельца и коэффициент. Две коробки по 12 дают 24 единицы',async()=>{
  const {source,xml,old,packs,product}=fixture();
  const products=reconcile(source,xml,old).items;
  const o={id:9,verified:[],details:{method:'pickup'},status:'confirmed',points_used:0,total:210,
    items:[{product_id:10,name:'старое',qty:1,price:10},{product_id:11,qty:2,price:100}]};
  const run=async()=>{
    const live=await lookup(products,'KM-000009',async (name,fields,filter)=>{
      assert.doesNotMatch(filter,/Артикул/);
      if(name==='Catalog_Номенклатура')return [product];
      if(name==='Catalog_УпаковкиЕдиницыИзмерения')return packs;
      return [];
    });
    return build(o,new Map(products.map(p=>[p.id,p])),live);
  };
  const s=await run();
  assert.equal(s.matched,2);
  const [a,b]=s.fields.Товары;
  assert.notEqual(lineKey(a),lineKey(b));
  assert.equal(stockKey(a),stockKey(b));
  assert.deepEqual([b.Упаковка_Key,b.КоличествоУпаковок,b.Количество,b.Сумма],[packs[1].Ref_Key,2,24,200]);
  packs[1].Owner=id();
  assert.equal((await run()).fields.СкидкиРассчитаны,false);
  products[0].onec_issue='Нет действующего товара';
  assert.equal((await run()).matched,0);
});
test('Архивный заказ не подменяет товар одноимённым при повторе',()=>{
  const {source,xml,old,ref}=fixture();
  const rows=reconcile(source,xml,old).items.map(p=>({...p,active:true,price:150}));
  const l={ref,qty:24,pack:2,sku:'старый'};
  assert.equal(archived(l,rows).id,11);
  assert.equal(archived({...l,packRef:rows[0].onec_pack},rows),null);
  assert.equal(archived({...l,ref:null,sku:'A'},rows),null);
});

test('Две фасовки одного товара используют один общий резерв в базовых единицах',async()=>{
  const {exchange}=require('../src/onec/exchange');
  const ref=id(),wh=id();
  const doc={НомерПоДаннымКлиента:'KM-1',Склад_Key:wh,СуммаДокумента:100,
    Товары:[1,12].map(n=>({Номенклатура_Key:ref,Упаковка_Key:id(),Количество:n,КоличествоУпаковок:1})),
    ЭтапыГрафикаОплаты:[{СуммаПлатежа:100}],СкидкиРассчитаны:true,Статус:'КОбеспечению'};
  let x=null,free=12;
  const io={lookup:async()=>x,stock:async()=>doc.Товары.map(()=>({free:x?0:free,reserved:x?13:0,shipping:0})),
    create:async()=>{x={...doc,Ref_Key:id(),DataVersion:'a',Posted:true,Согласован:true}}};
  await assert.rejects(exchange({doc,action:'create'},async()=>{},io),/Недостаточно/);
  assert.equal(x,null);
  free=13;
  assert.equal((await exchange({doc,action:'create'},async()=>{},io)).posted,true);
});

test('Товар без упаковки или с неразрешённой характеристикой попадает в отчёт',()=>{
  const {source,product,xml,old}=fixture();
  product.ИспользованиеХарактеристик='Индивидуальные';
  const blocked=reconcile(source,xml,old);
  assert.equal(blocked.items.length,0);
  assert.match(blocked.review[0].reason,/характеристика/);
  source.packs.clear();
  assert.ok(reconcile(source,[],[]).review.some(r=>r.ref===product.Ref_Key));
});
