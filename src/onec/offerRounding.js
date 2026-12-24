// Для точного итога набора часть упаковок может стоить на копейку дороже.
// Сначала распределяем запасы и серии по целым упаковкам, затем распределяем
// копейки внутри этих строк. В УТ уходят обычные цены без служебных полей.
const {randomUUID}=require('node:crypto');
const {cents}=require('../money');
const {lineKey}=require('./identity');
const invalid='Проверьте распределение суммы акции по строкам заказа.';
function priced(t,count,price,rate){
 const gross=price*count;
 return {...t,Цена:price/100,КоличествоУпаковок:count,Количество:count*(t.Количество/t.КоличествоУпаковок),
  Сумма:gross/100,СуммаСНДС:gross/100,СуммаНДС:Math.round(gross*rate/(100+rate))/100};
}
module.exports=function rounding(doc,plan,check){
 const remaining=new Map();
 const basis={...doc,Товары:doc.Товары.map(t=>{
  const key=lineKey(t);
  if(!plan[key])return t;
  const {extra,rate}=plan[key],qty=t.КоличествоУпаковок,price=cents(t.Цена);
  check(!remaining.has(key)&&Number.isSafeInteger(extra)&&extra>0&&extra<qty&&price>0&&
   [0,5,7,10,20,22].includes(rate)&&price*qty+extra===cents(t.Сумма)&&t.СуммаСНДС===t.Сумма,invalid);
  remaining.set(key,{qty,extra,rate,price});
  return priced(t,qty,price,rate);
 })};
 check(remaining.size===Object.keys(plan).length,invalid);
 function finish(allocated,names){
  const rows=[],labels=[];
  let next=Math.max(...allocated.Товары.map(t=>Number(t.КлючСвязи)));
  for(const [i,t] of allocated.Товары.entries()){
   const append=row=>{rows.push({...row,LineNumber:rows.length+1});labels.push(names?.[i])};
   const p=!t.Отменено&&remaining.get(lineKey(t));
   if(!p){append(t);continue}
   const qty=t.КоличествоУпаковок,high=Math.min(p.extra,qty);
   check(Number.isSafeInteger(next)&&qty>0&&p.qty>=qty&&cents(t.Цена)===p.price,invalid);
   if(high)append(priced(t,high,p.price+1,p.rate));
   if(qty>high){
    const rest=priced(t,qty-high,p.price,p.rate);
    if(high){rest.ИдентификаторСтроки=randomUUID();rest.КлючСвязи=String(++next)}
    append(rest);
   }
   p.extra-=high;
   p.qty-=qty;
  }
  check([...remaining.values()].every(p=>p.qty===0&&p.extra===0)&&
   rows.reduce((s,t)=>s+(t.Отменено?0:cents(t.Сумма)),0)===cents(doc.СуммаДокумента),invalid);
  return {doc:{...allocated,Товары:rows},names:labels};
 }
 return {basis,finish};
};
