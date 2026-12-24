const {randomUUID}=require('node:crypto');
const {guid,ref,stockKey,lineKey}=require('./identity');
const {validDay,moscowDay}=require('../delivery/runs');

const ship='Отгрузить';
const invalid='Не удалось проверить остатки по сериям в 1С. Проверьте склад и сроки годности.';

// Привязка к строке по товару, упаковке и характеристике переживает
// разделение других строк на отгрузку и потребность. В документ УТ не уходит.
function choices(doc,items){
 const selected={};
 for(const [i,item] of items.entries()){
  if(item.seriesChoice!=null)selected[lineKey(doc.Товары[i])]=item.seriesChoice;
 }
 return Object.keys(selected).length?selected:null;
}

function lotPool(doc,inventory,check,today){
 const date=doc.ДатаОтгрузки?.slice(0,10);
 check(validDay(date)&&validDay(today),invalid);
 const day=date>today?date:today;
 const pools=new Map();
 return function pool(t){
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
 };
}

function reserve(t,list,lots,check,name){
 const units=t.Количество/t.КоличествоУпаковок,seen=new Set();
 const problem=name+' · проверьте серии и количество упаковок.',flags={manualSeries:true};
 check(lots,name+' · в 1С у товара нет серий. Выберите автоподбор.',flags);
 check(Array.isArray(list)&&list.length&&Number.isSafeInteger(units)&&units>0&&
  list.every(l=>guid(l?.id)&&Number.isSafeInteger(l.packs)&&l.packs>0)&&
  list.reduce((sum,l)=>sum+l.packs,0)===t.КоличествоУпаковок,problem,flags);
 return list.map(({id,packs,label},i)=>{
  id=ref(id);
  check(!seen.has(id),problem,flags);
  seen.add(id);
  const lot=lots.find(l=>l.id===id);
  const available=lot?Math.floor(lot.free/units):0;
  check(available>=packs,name+' · '+(label||'Серия № '+(i+1))+' · на дату отгрузки доступно '+
   available+' из '+packs+' уп. Выберите другую серию или измените количество.',flags);
  lot.free-=packs*units;
  return {id,packs};
 });
}

// При повторе PATCH без подтверждения используем только сохранённый состав
// и те же идентификаторы строк. Заново подобрать другие серии уже нельзя.
function recheck(doc,names,inventory,check,today=moscowDay()){
 const pool=lotPool(doc,inventory,check,today);
 for(const [i,t] of doc.Товары.entries()){
  if(t.ВариантОбеспечения!==ship||t.Отменено)continue;
  const lots=pool(t);
  if(!lots&&!guid(t.Серия_Key))continue;
  reserve(t,[{id:t.Серия_Key,packs:t.КоличествоУпаковок}],lots,check,names?.[i]||'Строка '+(i+1));
 }
}

// Общий остаток уже ограничен orderSupply. Здесь расходуем каждую серию
// в единицах хранения, в том числе при разных упаковках одного товара.
function allocate(doc,names,inventory,check,status,today=moscowDay(),selected=null){
 const pool=lotPool(doc,inventory,check,today),lines=[],labels=[],fixed=new Map();
 let next=Math.max(...doc.Товары.map(t=>Number(t.КлючСвязи)));
 // Бронируем ручные назначения до FEFO, сохраняя исходный порядок строк.
 if(selected){
  for(const [i,t] of doc.Товары.entries()){
   const key=lineKey(t);
   if(t.Отменено||!Object.hasOwn(selected,key))continue;
   check(t.ВариантОбеспечения===ship&&!t.Отменено,invalid);
   try{
    fixed.set(t,reserve(t,selected[key],pool(t),check,names?.[i]||'Строка '+(i+1)));
   }catch(e){
    if(e.manualSeries){
     // Берём исходные остатки того же чтения, без вычета этой или другой фасовки.
     const initial=lotPool(doc,inventory,check,today)(t);
     e.seriesKey=key;
     e.lots=initial?.map(({id,expiry,free})=>({id,expiry,free}))??[];
    }
    throw e;
   }
  }
  check(fixed.size===Object.keys(selected).length,invalid);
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
  const manual=fixed.get(t);
  for(const lot of manual||lots){
   const packs=manual?lot.packs:Math.min(count-used,Math.floor(lot.free/units));
   if(!packs)continue;
   // НДС округляется накопительно, чтобы не потерять копейку на нескольких сериях.
   const tax=Math.round(vat*(used+packs)/count)-Math.round(vat*used/count);
   const amount=cents*packs/100;
   const row={...t,Количество:packs*units,КоличествоУпаковок:packs,Сумма:amount,
    СуммаСНДС:amount,СуммаНДС:tax/100,Серия_Key:lot.id};
   row.СтатусУказанияСерий=status;
   if(used){row.КлючСвязи=String(++next);row.ИдентификаторСтроки=randomUUID()}
   add(row,i);
   if(!manual)lot.free-=packs*units;
   used+=packs;
   if(used===count)break;
  }
  check(used===count,'Не хватает годных серий на дату отгрузки · '+(names?.[i]||'строка '+(i+1))+
   ' · доступно '+used+' из '+count+' уп.',selected?{manualSeries:true}:undefined);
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

module.exports={allocate,matches,choices,recheck};
