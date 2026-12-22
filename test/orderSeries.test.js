const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {stockKey}=require('../src/onec/identity');
const {allocate,matches}=require('../src/onec/orderSeries');

function sample(){
 const t={Номенклатура_Key:id(),Склад_Key:id(),Упаковка_Key:id(),КлючСвязи:'1',
  ИдентификаторСтроки:id(),ВариантОбеспечения:'Отгрузить',Количество:6,КоличествоУпаковок:3,
  Цена:10.01,Сумма:30.03,СуммаСНДС:30.03,СуммаНДС:5.42};
 const doc={Склад_Key:t.Склад_Key,ДатаОтгрузки:'2026-12-29T00:00:00',Товары:[t]};
 const lots=[{id:id(),free:8,expiry:'2027-06-30'},{id:id(),free:3,expiry:'2027-01-20'},
  {id:id(),free:10,expiry:'2026-12-28'},{id:id(),free:10,expiry:'2026-12-29'}];
 const inventory=new Map([[stockKey(t),{tracked:true,lots}]]);
 const run=()=>allocate(doc,['Корм','Корм 2'],inventory,assert.ok,14,'2026-12-22');
 return {t,doc,lots,inventory,run};
}

test('Серии · только целые упаковки годных партий, ближайший срок первым',()=>{
 const {doc,t,lots,run}=sample();
 const result=run(),rows=result.doc.Товары;
 assert.deepEqual(rows.map(t=>[t.Серия_Key,t.КоличествоУпаковок,t.Количество,t.Сумма,t.СуммаНДС]),
  [[lots[1].id,1,2,10.01,1.81],[lots[0].id,2,4,20.02,3.61]]);
 assert.deepEqual(result.names,['Корм','Корм']);
 assert.equal(rows[0].ИдентификаторСтроки,t.ИдентификаторСтроки);
 assert.notEqual(rows[0].ИдентификаторСтроки,rows[1].ИдентификаторСтроки);
 assert.deepEqual(rows.map(t=>t.КлючСвязи),['1','2']);
 assert.equal(doc.Товары.length,1);
 assert.equal(lots[1].free,3);
 assert.ok(matches(structuredClone(result.doc),result.doc));
 const changed=structuredClone(result.doc);
 changed.Товары[1].Серия_Key=lots[1].id;
 assert.equal(matches(changed,result.doc),false);
});

test('Серии · остаток общий для разных фасовок, повторное использование исключено',()=>{
 const {doc,t,lots,run}=sample();
 doc.Товары.push({...t,КлючСвязи:'2',ИдентификаторСтроки:id(),Упаковка_Key:id(),Количество:3});
 assert.deepEqual(run().doc.Товары.map(x=>x.Количество),[2,4,1,2]);
 lots[0].free=5;
 assert.throws(run,/Не хватает годных серий/);
});
test('Серии · потребность и товар без серий не получают партию',()=>{
 const {t,inventory,run}=sample();
 inventory.clear();
 t.ВариантОбеспечения='КОбеспечению';
 assert.equal(run().doc.Товары[0].Серия_Key,undefined);
 t.ВариантОбеспечения='Отгрузить';
 assert.throws(run,/остатки по сериям/);
 inventory.set(stockKey(t),{tracked:false});
 assert.equal(run().doc.Товары[0].Серия_Key,undefined);
});
test('Серии · отказ при неверном складе, дублировании, некорректных датах и остатках',()=>{
 for(const change of [
  ({t})=>t.Склад_Key=id(),({lots})=>lots[1].id=lots[0].id,
  ({lots})=>lots[0].expiry='2027-02-30',({lots})=>lots[0].free=NaN,
  ({lots})=>lots[0].id='00000000-0000-0000-0000-000000000000'
 ]){
  const s=sample();change(s);
  assert.throws(s.run,/остатки по сериям/);
 }
});

test('Движения по сериям сравниваются по заказу и складу, даже если общий итог совпадает',async()=>{
 const {stock}=require('../src/onec/orderStock');
 const {doc}=sample().run(),key=id();
 const moves=doc.Товары.map(t=>({Склад_Key:t.Склад_Key,ДокументОтгрузки:key,Серия_Key:t.Серия_Key,
  КОтгрузкеBalance:t.Количество,ВРезервеBalance:0,КОформлениюBalance:t.Количество,КСборкеBalance:0,СобираетсяBalance:0,СобраноBalance:0}));
 moves.push({...moves[0],ДокументОтгрузки:id()},{...moves[1],Склад_Key:id()});
 const query=async(path,cols)=>{
  if(!path.includes('КОтгрузке'))return [];
  assert.ok(cols.includes('Серия_Key'));
  return moves;
 };
 const [good]=await stock(doc,key,query);
 assert.equal(good.shipping,6);
 assert.ok(good.seriesMatch);
 moves[0].Серия_Key=moves[1].Серия_Key;
 const [bad]=await stock(doc,key,query);
 assert.equal(bad.shipping,6);
 assert.equal(bad.seriesMatch,false);
});
