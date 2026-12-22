const {randomUUID}=require('node:crypto');
const {guid,ref,stockKey,lineKey}=require('./identity');
const {validDay,moscowDay}=require('../delivery/runs');

const ship='Отгрузить';
const invalid='Не удалось проверить остатки по сериям в 1С. Проверьте склад и сроки годности.';

// Общий остаток уже ограничен orderSupply. Здесь расходуем каждую серию
// в единицах хранения, в том числе при разных упаковках одного товара.
function allocate(doc,names,inventory,check,status,today=moscowDay()){
 const date=doc.ДатаОтгрузки?.slice(0,10);
 check(validDay(date)&&validDay(today),invalid);
 const day=date>today?date:today;
 const pools=new Map(),lines=[],labels=[];
 let next=Math.max(...doc.Товары.map(t=>Number(t.КлючСвязи)));
 function pool(t){
  const key=stockKey(t);
  if(pools.has(key))return pools.get(key);
  const info=inventory.get(key);
  check(info&&typeof info.tracked==='boolean'&&(!info.tracked||Array.isArray(info.lots)),invalid);
  if(!info.tracked)return null;
  const seen=new Set();
  const lots=info.lots.map(lot=>{
   const id=ref(lot.id);
   check(id&&!seen.has(id)&&validDay(lot.expiry)&&Number.isSafeInteger(lot.free),invalid);
   seen.add(id);
   return {...lot,id};
  }).filter(l=>l.free>0&&l.expiry>day)
    .sort((a,b)=>a.expiry.localeCompare(b.expiry)||a.id.localeCompare(b.id));
  pools.set(key,lots);
  return lots;
 }
 const add=(t,i)=>{lines.push({...t,LineNumber:lines.length+1});labels.push(names?.[i])};
 for(const [i,t] of doc.Товары.entries()){
  if(t.ВариантОбеспечения!==ship||t.Отменено){add(t,i);continue}
  check(guid(doc.Склад_Key)&&t.Склад_Key===doc.Склад_Key&&guid(t.Номенклатура_Key),invalid);
  const lots=pool(t);
  if(!lots){add(t,i);continue}
  const count=t.КоличествоУпаковок,units=t.Количество/count;
  const cents=Math.round(t.Цена*100),vat=Math.round(t.СуммаНДС*100);
  check(Number.isSafeInteger(count)&&count>0&&Number.isSafeInteger(units)&&units>0&&
   Number.isSafeInteger(next)&&Number.isSafeInteger(vat)&&Number.isSafeInteger(cents*count)&&
   cents*count===Math.round(t.Сумма*100)&&cents*count===Math.round(t.СуммаСНДС*100),
   'Проверьте количество, сумму и НДС строки перед распределением по сериям.');
  let used=0;
  for(const lot of lots){
   const packs=Math.min(count-used,Math.floor(lot.free/units));
   if(!packs)continue;
   // НДС округляется накопительно, чтобы не потерять копейку на нескольких сериях.
   const tax=Math.round(vat*(used+packs)/count)-Math.round(vat*used/count);
   const amount=cents*packs/100;
   const row={...t,Количество:packs*units,КоличествоУпаковок:packs,Сумма:amount,
    СуммаСНДС:amount,СуммаНДС:tax/100,Серия_Key:lot.id};
   row.СтатусУказанияСерий=status;
   if(used){row.КлючСвязи=String(++next);row.ИдентификаторСтроки=randomUUID()}
   add(row,i);
   lot.free-=packs*units;
   used+=packs;
   if(used===count)break;
  }
  check(used===count,'Не хватает годных серий на дату отгрузки · '+(names?.[i]||'строка '+(i+1)));
 }
 return {doc:{...doc,Товары:lines},names:labels};
}

function matches(actual,expected){
 return expected.Товары.every((t,i)=>{
  const x=actual.Товары?.[i];
  if(!guid(t.Серия_Key))return !guid(x?.Серия_Key);
  return x&&lineKey(x)===lineKey(t)&&x.Количество===t.Количество&&
   ref(x.Серия_Key)===ref(t.Серия_Key)&&
   (t.СтатусУказанияСерий==null||x.СтатусУказанияСерий===t.СтатусУказанияСерий);
 });
}

module.exports={allocate,matches};
