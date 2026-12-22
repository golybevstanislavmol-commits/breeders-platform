const {ref,variant,guid,stockKey,zero}=require('./identity');
const {read,condition}=require('./audit');
const {validDay}=require('../delivery/runs');
const invalid='Проверьте остатки по сериям и сроки годности на складе 1С.';
const fields=['Склад_Key','Номенклатура_Key','Характеристика_Key','Назначение_Key',
 'Серия_Key','ВНаличииBalance','КОтгрузкеBalance'];

// Доступность товара в целом ограничивает orderSupply. Для распределения по
// партиям нужен ещё складской остаток за вычетом уже назначенных отгрузок.
async function balances(doc,orderId,check,query=read){
 const warehouse=ref(doc.Склад_Key),groups=new Map();
 check(warehouse,invalid);
 for(const t of doc.Товары){
  if(t.ВариантОбеспечения!=='Отгрузить'||t.Отменено)continue;
  check(ref(t.Склад_Key)===warehouse&&ref(t.Номенклатура_Key)&&variant(t.Характеристика_Key),invalid);
  const key=stockKey(t);
  if(!groups.has(key))groups.set(key,{item:ref(t.Номенклатура_Key),lots:new Map()});
 }
 const ids=[...new Set([...groups.values()].map(g=>g.item))];
 for(let i=0;i<ids.length;i+=10){
  const batch=ids.slice(i,i+10);
  const filter=condition([warehouse],'Склад_Key')+' and ('+condition(batch)+')';
  const [rows,assigned]=await Promise.all([
   query('AccumulationRegister_ТоварыНаСкладах/Balance',fields,filter,2000,'',0,true),
   query('AccumulationRegister_ТоварыКОтгрузке/Balance',
    [...fields.slice(0,5),'ДокументОтгрузки','КОтгрузкеBalance','ВРезервеBalance'],filter,2000,'',0,true)
  ]);
  check(rows.length<2000&&assigned.length<2000,invalid);
  function group(r){
   check(ref(r.Склад_Key)===warehouse&&batch.includes(ref(r.Номенклатура_Key))&&
    Object.hasOwn(r,'Характеристика_Key')&&variant(r.Характеристика_Key)&&
    Object.hasOwn(r,'Назначение_Key')&&variant(r.Назначение_Key),invalid);
   const g=groups.get(stockKey(r));
   check(Object.hasOwn(r,'Серия_Key')&&variant(r.Серия_Key),invalid);
   return variant(r.Назначение_Key)===zero?g:null;
  }
  for(const r of rows){
   const g=group(r);
   if(!g)continue;
   const id=variant(r.Серия_Key),have=r.ВНаличииBalance,out=r.КОтгрузкеBalance;
   check(Object.hasOwn(r,'Серия_Key')&&id&&!g.lots.has(id)&&Number.isSafeInteger(have)&&
    Number.isSafeInteger(out)&&out>=0,invalid);
   g.lots.set(id,{id,have,out,assigned:0,reserved:0,own:0});
  }
  for(const r of assigned){
   const lot=group(r)?.lots.get(variant(r.Серия_Key));
   if(!lot)continue;
   const out=r.КОтгрузкеBalance,reserved=r.ВРезервеBalance;
   check(Number.isSafeInteger(out)&&out>=0&&Number.isSafeInteger(reserved)&&reserved>=0,invalid);
   lot.assigned+=out;
   lot.reserved+=reserved;
   if(guid(orderId)&&ref(r.ДокументОтгрузки)===ref(orderId))lot.own+=out;
  }
 }
 return groups;
}

// Сборка на складе входит в общее количество к отгрузке.
// Учитываем назначения до начала сборки и не вычитаем сборку дважды.
const free=l=>l.have-Math.max(l.out,l.assigned-l.own)-l.reserved;

async function inventory(doc,orderId,check,query=read){
 const groups=await balances(doc,orderId,check,query);
 const dates=new Map(),keys=[...new Set([...groups.values()].flatMap(g=>[...g.lots.keys()].filter(guid)))];
 for(let i=0;i<keys.length;i+=20){
  const batch=keys.slice(i,i+20);
  const rows=await query('Catalog_СерииНоменклатуры',['Ref_Key','ГоденДо','DeletionMark'],
   condition(batch,'Ref_Key'),batch.length+1,'',0,true);
  check(rows.length===batch.length,invalid);
  for(const r of rows){
   const key=ref(r.Ref_Key),day=r.ГоденДо?.slice(0,10);
   check(batch.includes(key)&&!dates.has(key)&&r.DeletionMark===false&&validDay(day)&&day>'0001-01-01',invalid);
   dates.set(key,day);
  }
 }
 const result=new Map();
 for(const [key,{lots}] of groups){
  check(lots.size>0&&(!lots.has(zero)||lots.size===1),invalid);
  result.set(key,lots.has(zero)?{tracked:false}:
   {tracked:true,lots:[...lots.values()].map(l=>({id:l.id,expiry:dates.get(l.id),
    free:free(l)}))});
 }
 return result;
}
module.exports={inventory,balances,free};
