const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {zero}=require('../src/onec/identity');
const {match}=require('../src/onec/fulfillmentOnly');

const lot=()=>({Серия_Key:id(),СтатусУказанияСерий:14,ВариантОбеспечения:'Отгрузить'});
const count=(qty,price=122,vat=qty*22)=>({
 КоличествоУпаковок:qty,Количество:6*qty,Цена:price,Сумма:Math.round(price*100)*qty/100,
 СуммаСНДС:Math.round(price*100)*qty/100,СуммаНДС:vat
});
function fixture(){
 const warehouse=id();
 const first={
  ИдентификаторСтроки:id(),Склад_Key:warehouse,СтавкаНДС_Key:id(),Номенклатура_Key:id(),Упаковка_Key:id(),
  Отменено:false,ВариантОбеспечения:'КОбеспечению',ДатаОтгрузки:'2030-05-10T00:00:00',...count(1)
 };
 const other={...first,ИдентификаторСтроки:id(),Номенклатура_Key:id(),ВариантОбеспечения:'СоСклада',...count(3)};
 return {Склад_Key:warehouse,СуммаДокумента:488,ЦенаВключаетНДС:true,СкидкиРассчитаны:true,Товары:[first,other]};
}

test('№ 43 · потребность переходит в отгрузку с серией, пустая характеристика представлена нулевой ссылкой',()=>{
 const prior=fixture(),x=structuredClone(prior);
 Object.assign(x.Товары[0],lot(),{Характеристика_Key:zero,ИдентификаторСтроки:id(),СуммаРучнойСкидки:0});
 const before=structuredClone([prior,x]);
 const {indexes,changes}=match(prior,x);
 assert.deepEqual(indexes,[0,1]);
 assert.deepEqual(changes.map(c=>c.label),['Обеспечение · позиция 1','Серии · позиция 1']);
 assert.match(changes[0].from,/К обеспечению/);
 assert.match(changes[0].to,/Отгрузить/);
 assert.match(changes[1].from,/Без серии/);
 assert.doesNotMatch(JSON.stringify(changes),new RegExp(x.Товары[0].Серия_Key));
 assert.deepEqual([prior,x],before);
 assert.deepEqual(match(x,structuredClone(x)),{indexes:[0,1],changes:[]});
});

test('Разделение и объединение по сериям, перестановка строк и прежняя отмена',()=>{
 const prior=fixture();
 prior.Товары.push({...prior.Товары[1],ИдентификаторСтроки:id(),Отменено:true});
 const x=structuredClone(prior),[a,b,c]=x.Товары;
 const first={...b,...lot(),...count(2)},second={...b,...lot(),...count(1),ИдентификаторСтроки:id()};
 x.Товары=[second,c,a,first];
 assert.deepEqual(match(prior,x).indexes,[1,null,0,1]);
 assert.deepEqual(match(x,prior).indexes,[2,3,null]);
 const reordered={...x,Товары:[a,first,second,c]};
 assert.deepEqual(match(x,reordered),{indexes:[2,3,0,null],changes:[]});
 const replaced=structuredClone(x);
 replaced.Товары[0].Серия_Key=id();
 assert.deepEqual(match(x,replaced).changes.map(c=>c.label),['Серии · позиция 1']);
 c.Отменено=false;
 assert.equal(match(prior,x),null);
 c.Отменено=true;
 c.ИдентификаторСтроки=id();
 assert.equal(match(prior,x),null);
});

test('Соседние цены акционного набора сопоставляются отдельно, включая точный НДС',()=>{
 const prior=fixture(),[p]=prior.Товары;
 prior.Товары=[{...p,...count(3,10.01,5.42)},{...p,ИдентификаторСтроки:id(),...count(1,10.02,1.81)}];
 prior.СуммаДокумента=40.05;
 const x=structuredClone(prior),[a,b]=x.Товары;
 x.Товары=[b,{...a,...lot(),...count(2,10.01,3.61)},{...a,...lot(),ИдентификаторСтроки:id(),...count(1,10.01,1.81)}];
 assert.deepEqual(match(prior,x).indexes,[1,0,0]);
 const bad=structuredClone(x);
 bad.Товары[1].СуммаНДС=3.63;
 bad.Товары[2].СуммаНДС=1.79;
 assert.equal(match(prior,bad),null);
 const other=structuredClone(x);
 other.Товары[0].СуммаНДС=1.82;
 other.Товары[1].СуммаНДС=3.60;
 assert.equal(match(prior,other),null);
});

test('При сохранении общего итога нельзя переоценить или подменить две позиции',()=>{
 const prior=fixture();
 for(const f of [
  ([a,b])=>{Object.assign(a,count(1,125));Object.assign(b,count(3,121))},
  ([a,b])=>{Object.assign(a,count(2));Object.assign(b,count(2))},
  ([a,b])=>{a.СуммаНДС++;b.СуммаНДС--},
  ([a,b])=>{[a.ИдентификаторСтроки,b.ИдентификаторСтроки]=[b.ИдентификаторСтроки,a.ИдентификаторСтроки]},
  ([a,b])=>{b.ИдентификаторСтроки=a.ИдентификаторСтроки.toUpperCase()},
  ([a,b])=>{a.Количество++;b.Количество--}
 ]){
  const x=structuredClone(prior);
  f(x.Товары);
  assert.equal(match(prior,x),null);
 }
});

test('Неизвестные, двусмысленные и изменённые финансовые реквизиты исключают автоматическую сверку',()=>{
 const prior=fixture();
 for(const patch of [
  {ИдентификаторСтроки:zero},{Номенклатура_Key:id()},{Упаковка_Key:id()},{Склад_Key:id()},
  {Характеристика_Key:id()},{Характеристика_Key:'ошибка'},{СтавкаНДС_Key:id()},
  {СуммаРучнойСкидки:1},{СуммаАвтоматическойСкидки:1},{ПроцентАвтоматическойСкидки:1},{ПроцентРучнойСкидки:1},
  {ДатаОтгрузки:'2030-05-11T00:00:00'},{Количество:7},{КоличествоУпаковок:0.5},
  {Цена:122.001},{Сумма:122.01},{СуммаСНДС:121.99},{СуммаНДС:21.99},
  {Отменено:true},{Отменено:'false'},{ВариантОбеспечения:'Иной'},
  {Серия_Key:'не GUID'},{Серия_Key:zero,СтатусУказанияСерий:14},
  {...lot(),СтатусУказанияСерий:0},{...lot(),ВариантОбеспечения:'КОбеспечению'},
  {...lot(),ВариантОбеспечения:'СоСклада'}
 ]){
  const x=structuredClone(prior);
  Object.assign(x.Товары[0],patch);
  assert.equal(match(prior,x),null,JSON.stringify(patch));
  assert.equal(match(x,prior),null,JSON.stringify(patch));
 }
 for(const doc of [null,{}, {...prior,Товары:[]},{...prior,Товары:[null]},
  {...prior,СуммаДокумента:488.01},{...prior,ЦенаВключаетНДС:false},{...prior,СкидкиРассчитаны:false},
  {...prior,СкидкиНаценки:[{}]},{...prior,Склад_Key:zero}
 ])assert.equal(match(doc,doc),null);
});
