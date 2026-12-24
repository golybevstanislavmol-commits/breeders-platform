const {randomUUID}=require('node:crypto');

// Generate once per new draft. Preserve these IDs when retrying the same document.
function orderFields(s,now=new Date()){
 const cents=n=>Math.round(n*100);
 const checked=s.consistent && s.lines.length>0 && s.lines.every(l=>
   Number.isSafeInteger(l.qty)&&l.qty>0&&Number.isFinite(l.unit)&&l.unit>=0&&
   Number.isSafeInteger(cents(l.net))&&(cents(l.unit)*l.qty===cents(l.net)||
    s.o.details?.offer&&l.unit>0&&Number.isSafeInteger(l.offerRemainder)&&l.offerRemainder>0&&
    l.offerRemainder<l.qty&&cents(l.unit)*l.qty+l.offerRemainder===cents(l.net))) &&
   s.lines.reduce((a,l)=>a+cents(l.net),0)===cents(s.goods);
 const pricesReady=checked && s.priceKnown && s.shipping===0 && s.payable===s.goods &&
   s.matched===s.lines.length && (s.o.status==='confirmed'||s.retail&&s.o.status==='new');
 return {
   Статус:'КОбеспечению', НомерПоДаннымКлиента:s.external,
   СуммаДокумента:s.priceKnown?s.payable:null,
   ДатаСогласования:new Date(now.getTime()+3*3600000).toISOString().slice(0,10)+'T00:00:00',
   СкидкиРассчитаны:pricesReady,
   Товары:s.lines.map((l,i)=>({
     LineNumber:i+1, КлючСвязи:String(i+1), ИдентификаторСтроки:randomUUID(),
     ВариантОбеспечения:'СоСклада', Номенклатура_Key:l.reason?null:l.match?.Ref_Key??null,
     СтавкаНДС_Key:l.reason?null:l.match?.СтавкаНДС_Key??null,
     ...(l.match?.Упаковка_Key?{Упаковка_Key:l.match.Упаковка_Key}:{}),
     ...(l.match?.Характеристика_Key?{Характеристика_Key:l.match.Характеристика_Key}:{}),
     КоличествоУпаковок:l.qty, Количество:l.qty*(l.match?.units??1), Цена:l.unit??null,
     Сумма:l.net??null, СуммаСНДС:l.net??null, Отменено:false
   }))
 };
}

// Merge with verified warehouse, VAT, payment and customer mappings for a new order.
function prepareOrder(mapped,fields){
 if(!fields.СкидкиРассчитаны||mapped.ЦенаВключаетНДС!==true||
    mapped.СуммаДокумента!==fields.СуммаДокумента||mapped.Товары?.length!==fields.Товары.length||
    mapped.НомерПоДаннымКлиента!==fields.НомерПоДаннымКлиента||mapped.Posted||mapped.Ref_Key)
   throw Error('Проверьте заказ и итоговые цены');
 const Товары=fields.Товары.map((t,i)=>{
   const row=mapped.Товары[i];
   if(!t.Номенклатура_Key||!t.СтавкаНДС_Key||!row.Упаковка_Key||!row.Склад_Key||
      !Number.isFinite(row.СуммаНДС)||row.Отменено||
      (t.Упаковка_Key && row.Упаковка_Key!==t.Упаковка_Key)||row.Характеристика_Key!==t.Характеристика_Key||
      ['Номенклатура_Key','СтавкаНДС_Key','Количество','КоличествоУпаковок','Цена','Сумма','СуммаСНДС'].some(k=>row[k]!==t[k]))
     throw Error('Проверьте строку '+(i+1));
   return {...row,...t};
 });
 const {Согласован,DataVersion,Number: documentNumber,...draft}=mapped;
 return {...draft,...fields,Товары,Posted:false};
}
module.exports={orderFields,prepareOrder};
