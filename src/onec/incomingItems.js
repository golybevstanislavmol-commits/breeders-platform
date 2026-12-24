const {cents,totalFor}=require('../money');
const {check}=require('./exchange');
const {guid,ref,variant,zero,lineKey}=require('./identity');

const invalid='Проверьте товары, упаковки и количество в заказе 1С.';
const prices='Проверьте цены, скидки и НДС в заказе 1С.';
const money=v=>Number.isFinite(v)&&v>=0&&v<1e12&&cents(v)/100===v;
const tax=(gross,rate)=>Math.round(gross*rate/(100+rate));

function checkPrice(t,rate){
 check([0,5,7,10,20,22].includes(rate)&&money(t.Цена)&&money(t.СуммаСНДС)&&
  t.Сумма===t.СуммаСНДС&&cents(t.Цена)*t.КоличествоУпаковок===cents(t.Сумма)&&
  money(t.СуммаНДС)&&t.СуммаНДС<=t.Сумма&&!t.СуммаРучнойСкидки&&!t.СуммаАвтоматическойСкидки,prices);
}

// В УТ возможно построчное округление. При разбиении на сайте orderSupply
// сначала делит налог с потребностью, затем orderSeries распределяет долю
// отгрузки накопительно. Проверяем оба варианта, без допуска на расхождение.
function taxMatches({rows,rate,price,qty}){
 if(rows.every(t=>tax(cents(t.Сумма),rate)===cents(t.СуммаНДС)))return true;
 const total=tax(cents(price)*qty,rate);
 const supply=rows.filter(t=>t.ВариантОбеспечения!=='КОбеспечению');
 const demand=rows.filter(t=>t.ВариантОбеспечения==='КОбеспечению');
 const packs=supply.reduce((n,t)=>n+t.КоличествоУпаковок,0);
 const part=Math.round(total*packs/qty);
 function matches(lines,count,vat){
  let used=0,allocated=0;
  for(const t of lines){
   used+=t.КоличествоУпаковок;
   allocated+=cents(t.СуммаНДС);
   if(allocated!==Math.round(vat*used/count))return false;
  }
  return allocated===vat;
 }
 return matches(supply,packs,part)&&matches(demand,qty-packs,total-part);
}

function sameChoice(old,qty,lots){
 const choices=old?.seriesChoice;
 return old?.qty===qty&&Array.isArray(choices)&&choices.length>0&&choices.length===lots.size&&
  new Set(choices.map(c=>ref(c.id))).size===lots.size&&
  choices.every(c=>lots.get(ref(c.id))===c.packs)&&choices.reduce((n,c)=>n+c.packs,0)===qty;
}

// УТ может разбить одну фасовку по сериям и обеспечению. В корзине ей
// соответствует одна позиция, но для движений нужны имена всех исходных строк.
async function incomingItems(db,o,x,env=process.env){
 check(Array.isArray(x.Товары)&&x.Товары.length&&guid(x.Склад_Key)&&!o.points_used,invalid);
 check(x.ЦенаВключаетНДС===true&&x.СкидкиРассчитаны===true&&money(x.СуммаДокумента)&&x.СуммаДокумента>0,prices);
 const rates=JSON.parse(env.ONEC_VAT_RATES||'{}');
 const ids=new Set(),groups=new Map();
 for(const t of x.Товары){
  const id=ref(t?.ИдентификаторСтроки);
  check(id&&!ids.has(id)&&typeof t.Отменено==='boolean'&&ref(t.Склад_Key)===ref(x.Склад_Key)&&
   guid(t.Номенклатура_Key)&&guid(t.Упаковка_Key)&&variant(t.Характеристика_Key)&&
   Number.isSafeInteger(t.КоличествоУпаковок)&&t.КоличествоУпаковок>0&&
   Number.isSafeInteger(t.Количество)&&t.Количество>0,invalid);
  ids.add(id);
  // В УТ удаление часто оставляет исходную строку с ценой и количеством.
  // Она нужна для сверки движений, но не участвует в продаже и расчёте НДС.
  if(t.Отменено)continue;
  const lot=variant(t.Серия_Key);
  check(['Отгрузить','КОбеспечению','СоСклада'].includes(t.ВариантОбеспечения)&&lot&&
   (lot===zero?!t.СтатусУказанияСерий:t.ВариантОбеспечения==='Отгрузить'&&t.СтатусУказанияСерий===14),
   'Проверьте серии и обеспечение строк в заказе 1С.');
  const key=lineKey(t),vat=ref(t.СтавкаНДС_Key);
  const rate=vat&&rates[vat];
  checkPrice(t,rate);
  const g=groups.get(key)||{price:t.Цена,vat,rate,qty:0,units:t.Количество/t.КоличествоУпаковок,
   lots:new Map(),rows:[]};
  check(g.vat===vat,prices);
  check(Number.isSafeInteger(g.units)&&g.units*t.КоличествоУпаковок===t.Количество,invalid);
  g.qty+=t.КоличествоУпаковок;
  check(g.qty<=999,invalid);
  if(lot!==zero)g.lots.set(lot,(g.lots.get(lot)||0)+t.КоличествоУпаковок);
  g.rows.push(t);
  groups.set(key,g);
 }
 check(groups.size>0&&groups.size<=100,invalid);
 const refs=[...new Set(x.Товары.filter(t=>!t.Отменено).map(t=>ref(t.Номенклатура_Key)))];
 const {rows}=await db.query(`SELECT id,brand,name,pack,sku,price,onec_ref,onec_pack,onec_variant,onec_units,onec_issue
  FROM products WHERE onec_ref=ANY($1::uuid[]) ORDER BY id FOR SHARE`,[refs]);
 for(const p of rows){
  const group=groups.get(lineKey({Номенклатура_Key:p.onec_ref,Упаковка_Key:p.onec_pack,Характеристика_Key:p.onec_variant}));
  if(!group)continue;
  check(!group.product&&!p.onec_issue&&p.onec_units===group.units,invalid);
  group.product=p;
 }
 const prior=new Map(o.items.map(i=>[i.product_id,i]));
 const items=[];
 for(const g of groups.values()){
  const {product:p,qty,price}=g;
  check(p,invalid);
  const old=prior.get(p.id);
  if(o.details?.offer&&old?.offerTotal!=null){
   // Для одной позиции набора в УТ допустимы соседние цены, если число
   // упаковок и точная сумма совпадают с сохранённым расчётом сайта.
   const gross=cents(old.offerTotal),low=Math.floor(gross/qty),high=Math.ceil(gross/qty);
   check(qty===old.qty&&g.rows.every(t=>[low,high].includes(cents(t.Цена)))&&
    g.rows.reduce((s,t)=>s+cents(t.Сумма),0)===gross&&
    (low===high?taxMatches(g):g.rows.every(t=>tax(cents(t.Сумма),g.rate)===cents(t.СуммаНДС))),
    'В 1С изменилась акционная позиция. Проверьте цены и количество.');
   const item={...old};
   if(!sameChoice(old,qty,g.lots))delete item.seriesChoice;
   g.name=item.name;
   items.push(item);
   continue;
  }
  check(g.rows.every(t=>t.Цена===price)&&taxMatches(g),prices);
  const item=old?{...old,price,qty}:{product_id:p.id,sku:p.sku,
   name:p.brand+' — '+p.name+(p.pack?' ('+p.pack+')':''),qty,price};
  const base=old?.base_price??old?.price??p.price;
  if(price===base)delete item.base_price;
  else item.base_price=base;
  if(!sameChoice(old,qty,g.lots))delete item.seriesChoice;
  g.name=item.name;
  items.push(item);
 }
 if(o.details?.offer)check(items.length===o.items.length&&items.every(i=>{
  const old=prior.get(i.product_id);
  return old&&old.qty===i.qty&&old.price===i.price;
 }),'В 1С изменился состав акционного заказа. Проверьте условия акции.');
 const total=totalFor(items);
 check(total===x.СуммаДокумента,'Итог заказа 1С отличается от суммы товаров.');
 return {items,total,names:x.Товары.map(t=>t.Отменено?null:groups.get(lineKey(t)).name)};
}

module.exports={incomingItems};
