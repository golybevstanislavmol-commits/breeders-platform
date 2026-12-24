const {randomUUID}=require('node:crypto');
const {lineKey,stockKey}=require('./identity');

const demand='КОбеспечению', warehouse='СоСклада', ship='Отгрузить';

// Остаток общий для всех фасовок одной номенклатуры и характеристики.
// При правке собственный резерв можно использовать ещё раз, чужой нельзя.
function totals(doc){
 const groups=new Map();
 for(const t of doc.Товары){
  const key=stockKey(t);
  if(!groups.has(key))groups.set(key,{reserved:0,need:0});
  // Оставляем ключ даже при полной отмене позиции. По нему надо убедиться,
  // что резерв, отгрузка и потребность действительно сняты.
  if(t.Отменено)continue;
  const group=groups.get(key);
  if(t.ВариантОбеспечения===ship)group.shipping=(group.shipping||0)+t.Количество;
  else group[t.ВариантОбеспечения===demand?'need':'reserved']+=t.Количество;
 }
 return doc.Товары.map(t=>groups.get(stockKey(t)));
}

// Один итог на номенклатуру и характеристику. К оформлению и к отгрузке
// относятся к одним и тем же единицам, складывать эти показатели нельзя.
function matches(doc,balances,closed=false){
 const expected=totals(doc);
 return balances.length===expected.length&&balances.every((b,i)=>{
  const {shipping=0,reserved=0,need=0}=closed?{}:expected[i];
  return b.shipping===shipping&&b.paperwork===shipping&&b.picking===false&&
   b.reserved===reserved&&b.need===need;
 });
}

const capacity=(balance,dispatch)=>Math.max(0,balance.free)+(dispatch?balance.shipping:balance.reserved);

function allocate(doc,balances,prior,names,check,dispatch=false,choices=null){
 const available=dispatch?ship:warehouse;
 const pools=new Map(),before=new Map(),rows=[];
 let maxKey=0;
 for(const t of prior?.Товары||[]){
  maxKey=Math.max(maxKey,Number(t.КлючСвязи));
  if(t.Отменено)continue;
  if(t.ВариантОбеспечения===available||dispatch&&t.ВариантОбеспечения===warehouse)
   before.set(lineKey(t),(before.get(lineKey(t))||0)+t.Количество);
 }
 for(const [i,t] of doc.Товары.entries()){
  const b=balances[i],key=stockKey(t),units=t.Количество/t.КоличествоУпаковок;
  check(Number.isSafeInteger(units)&&units>0&&Number.isSafeInteger(t.КоличествоУпаковок)&&t.КоличествоУпаковок>0,
   'Проверьте единицы измерения в заказе 1С');
  maxKey=Math.max(maxKey,Number(t.КлючСвязи));
  const limit=capacity(b,dispatch);
  const pool=pools.get(key)||{capacity:limit,left:limit};
  check(pool.capacity===limit,'При сверке изменился остаток. Повторите проверку.');
  pools.set(key,pool);
  const name=names?.[i];
  let qty=0;
  // Сначала откладываем все выбранные вручную упаковки. Ни одна из них
  // не должна уйти в потребность из-за другой фасовки того же товара.
  if(choices&&Object.hasOwn(choices,lineKey(t))){
   qty=t.КоличествоУпаковок;
   check(pool.left>=t.Количество,(name||'Строка '+(i+1))+' · для выбранных серий на складе доступно '+
    Math.floor(pool.left/units)+' из '+qty+' уп. Измените количество или выберите автоподбор.',
    {manualSeries:true,seriesKey:lineKey(t),available:pool.capacity,lots:null});
   pool.left-=t.Количество;
  }
  rows.push({t,pool,units,qty,name});
 }
 // Из оставшихся прежде всего сохраняем уже зарезервированные упаковки.
 for(const keep of [true,false])for(const r of rows){
  const limit=keep?Math.min(before.get(lineKey(r.t))||0,r.t.Количество):r.t.Количество;
  const count=Math.max(0,Math.floor(Math.min(limit-r.qty*r.units,r.pool.left)/r.units));
  r.qty+=count;
  r.pool.left-=count*r.units;
 }
 const lines=[],labels=[];
 for(const {t,units,qty,name} of rows){
  const rest=t.КоличествоУпаковок-qty;
  if(!rest||!qty){
   lines.push({...t,ВариантОбеспечения:rest?demand:available});
   labels.push(name);
   continue;
  }
  // Две строки в УТ, одна в корзине. Сумма и НДС сохраняются до копейки.
  const gross=Math.round(t.Сумма*100),vat=Math.round(t.СуммаНДС*100);
  const part=Math.round(t.Цена*100)*qty,tax=Math.round(vat*qty/t.КоличествоУпаковок);
  check(Number.isSafeInteger(maxKey)&&Number.isSafeInteger(vat)&&Number.isSafeInteger(gross)&&
   Math.round(t.Цена*100)*t.КоличествоУпаковок===gross&&Math.round(t.СуммаСНДС*100)===gross,
   'Не удалось разделить строку по наличию. Проверьте цену и НДС.');
  const make=(packs,cents,nds,mode)=>({...t,КоличествоУпаковок:packs,Количество:packs*units,
   Сумма:cents/100,СуммаСНДС:cents/100,СуммаНДС:nds/100,ВариантОбеспечения:mode});
  const old=prior?.Товары.find(v=>!v.Отменено&&lineKey(v)===lineKey(t)&&v.ВариантОбеспечения===demand&&v.ИдентификаторСтроки!==t.ИдентификаторСтроки);
  lines.push(make(qty,part,tax,available),{...make(rest,gross-part,vat-tax,demand),
   КлючСвязи:old?.КлючСвязи||String(++maxKey),ИдентификаторСтроки:old?.ИдентификаторСтроки||randomUUID()});
  labels.push(name,name);
 }
 // PATCH передаёт табличную часть целиком. Сохраняем отменённые в УТ
 // строки и их идентификаторы отдельно от нового распределения.
 for(const [i,t] of (prior?.Товары||[]).entries()){
  if(!t.Отменено)continue;
  lines.splice(i,0,t);
  labels.splice(i,0,null);
 }
 return {doc:{...doc,Товары:lines.map((t,i)=>({...t,LineNumber:i+1}))},names:labels};
}

function summary(doc,balances,names){
 const seen=new Set(),result=[];
 for(const [i,t] of doc.Товары.entries()){
  const b=balances[i],key=stockKey(t);
  if(t.Отменено||!b||seen.has(key))continue;
  seen.add(key);
  const labels=new Set();
  for(const [n,line] of doc.Товары.entries())if(!line.Отменено&&stockKey(line)===key)labels.add(names?.[n]);
  result.push({...b,name:[...labels].filter(Boolean).join(' / ')||names?.[i]||'Строка '+(i+1)});
 }
 return result;
}

function pending(doc,balances,names){
 return summary(doc,balances,names).filter(b=>b.need>0).map(({name,need,reserved,shipping})=>({name,need,reserved,shipping}));
}
module.exports={allocate,totals,summary,pending,matches,capacity};
