// Сравниваем уже проверенный документ с новым ответом УТ. Цены берём из
// документа, в них уже учтены баллы. Карточки товаров сайта здесь не нужны.
const {cents}=require('../money');
const {ref,variant,zero,lineKey}=require('./identity');

const modes=new Map([['Отгрузить','Отгрузить'],['КОбеспечению','К обеспечению'],['СоСклада','Со склада']]);
const discounts=['СуммаРучнойСкидки','СуммаАвтоматическойСкидки','ПроцентРучнойСкидки','ПроцентАвтоматическойСкидки'];
const money=v=>Number.isFinite(v)&&v>=0&&v<1e12&&cents(v)/100===v;
const add=(map,key,n)=>map.set(key,(map.get(key)||0)+n);

function parse(doc){
 const warehouse=ref(doc?.Склад_Key);
 if(!warehouse||!Array.isArray(doc.Товары)||!doc.Товары.length||
    !money(doc.СуммаДокумента)||!doc.СуммаДокумента||
    doc.СкидкиРассчитаны!==true||doc.ЦенаВключаетНДС!==true||
    doc.СкидкиНаценки!=null&&(!Array.isArray(doc.СкидкиНаценки)||doc.СкидкиНаценки.length))return null;
 const ids=new Map(),cancelled=new Map(),groups=new Map(),products=new Map(),rows=[];
 let total=0;
 for(const [i,t] of doc.Товары.entries()){
  const id=ref(t?.ИдентификаторСтроки);
  if(!id||ids.has(id)||typeof t.Отменено!=='boolean'||ref(t.Склад_Key)!==warehouse||
     !ref(t.Номенклатура_Key)||!ref(t.Упаковка_Key)||!variant(t.Характеристика_Key))return null;
  const qty=t.КоличествоУпаковок;
  if(!Number.isSafeInteger(qty)||qty<=0||qty>999||!Number.isSafeInteger(t.Количество))return null;
  const units=t.Количество/qty,rate=ref(t.СтавкаНДС_Key);
  if(!Number.isSafeInteger(units)||units<=0||units>1000000||!rate||
     !money(t.Цена)||!money(t.Сумма)||t.СуммаСНДС!==t.Сумма||
     cents(t.Цена)*qty!==cents(t.Сумма)||!money(t.СуммаНДС)||t.СуммаНДС>t.Сумма||
     discounts.some(k=>t[k]!=null&&t[k]!==0))return null;
  const mode=t.ВариантОбеспечения,lot=variant(t.Серия_Key),status=t.СтатусУказанияСерий??0;
  if(!modes.has(mode)||!lot||(lot===zero?status!==0:mode!=='Отгрузить'||status!==14))return null;
  const product=lineKey(t),vat=cents(t.СуммаНДС);
  const key=JSON.stringify([product,warehouse,cents(t.Цена),rate,units,t.ДатаОтгрузки]);
  ids.set(id,{key,index:i});
  if(t.Отменено){
   // Отмена или восстановление строки требует полной проверки состава.
   cancelled.set(id,JSON.stringify([key,qty,vat,mode,lot]));
   rows.push(null);
   continue;
  }
  const p=products.get(product)||{rate,units,qty:0};
  p.qty+=qty;
  if(p.qty>999||p.rate!==rate||p.units!==units)return null;
  products.set(product,p);
  const g=groups.get(key)||{index:i,qty:0,vat:0,parts:[],modes:new Map(),lots:new Map()};
  g.qty+=qty;
  g.vat+=vat;
  g.parts.push({qty,vat});
  add(g.modes,mode,qty);
  add(g.lots,lot,qty);
  groups.set(key,g);
  rows.push({id,key});
  total+=cents(t.Сумма);
 }
 if(!products.size||products.size>100||total!==cents(doc.СуммаДокумента))return null;
 return {ids,cancelled,groups,rows};
}

// Налог в каждой группе должен совпадать до копейки. При разбивке на
// части копейки распределяются между упаковками, без переноса НДС на другой товар.
function sameTax(a,b){
 if(a.vat!==b.vat)return false;
 const sorted=g=>g.parts.slice().sort((x,y)=>x.qty-y.qty||x.vat-y.vat);
 const left=sorted(a),right=sorted(b);
 if(left.length===right.length&&left.every((t,i)=>t.qty===right[i].qty))
  return left.every((t,i)=>t.vat===right[i].vat);
 return right.every(t=>{
  const share=BigInt(b.vat)*BigInt(t.qty),n=BigInt(b.qty);
  return BigInt(t.vat)===share/n||BigInt(t.vat)===(share+n-1n)/n;
 });
}

function changesFor(before,after,changes){
 const position=' · позиция '+(before.index+1);
 function diff(label,keys,a,b,describe){
  const text=m=>keys.filter(k=>m.has(k)).map(k=>describe(k)+' · '+m.get(k)+' уп.').join(', ');
  const from=text(a),to=text(b);
  if(from!==to)changes.push({label:label+position,from,to});
 }
 diff('Обеспечение',[...modes.keys()],before.modes,after.modes,key=>modes.get(key));
 // Сквозная нумерация только внутри сравнения не раскрывает ссылки 1С.
 const lots=new Map([[zero,'Без серии']]);
 for(const lot of [...before.lots.keys(),...after.lots.keys()])if(!lots.has(lot))lots.set(lot,'Серия '+lots.size);
 diff('Серии',[...lots.keys()],before.lots,after.lots,key=>lots.get(key));
}

function match(prior,x){
 const a=parse(prior),b=parse(x);
 if(!a||!b||a.groups.size!==b.groups.size||a.cancelled.size!==b.cancelled.size)return null;
 for(const [id,key] of a.cancelled)if(b.cancelled.get(id)!==key)return null;
 const changes=[];
 for(const [key,g] of a.groups){
  const next=b.groups.get(key);
  if(!next||g.qty!==next.qty||!sameTax(g,next))return null;
  changesFor(g,next,changes);
 }
 // Идентификатор мог измениться при разделении. Не допускаем переноса
 // существующего идентификатора на другую цену, упаковку или товар.
 if(b.rows.some(r=>r&&a.ids.has(r.id)&&a.ids.get(r.id).key!==r.key))return null;
 const indexes=b.rows.map(r=>r?a.ids.get(r.id)?.index??a.groups.get(r.key).index:null);
 return {indexes,changes};
}

// Ручное назначение в корзине больше не должно подставлять старую
// серию при следующей правке. Остальные позиции оставляем как есть.
async function reconcileChoices(db,items,status){
 const manual=items.filter(i=>i.seriesChoice?.length);
 if(!manual.length)return items;
 const {rows}=await db.query('SELECT id,onec_ref,onec_pack,onec_variant FROM products WHERE id=ANY($1::int[]) FOR SHARE',
  [manual.map(i=>i.product_id)]);
 const products=new Map(rows.map(p=>[p.id,p]));
 return items.map(item=>{
  if(!item.seriesChoice?.length)return item;
  const product=products.get(item.product_id);
  const lines=product&&require('./lineStatus').forProduct(status,product);
  require('./exchange').check(lines,'Проверьте привязку товара с ручным выбором серии.');
  const lots=new Map();
  for(const row of lines)for(const lot of row.series||[])add(lots,lot.id,lot.packs);
  if(item.seriesChoice.length===lots.size&&item.seriesChoice.every(c=>lots.get(ref(c.id))===c.packs))return item;
  const {seriesChoice,...automatic}=item;
  return automatic;
 });
}

module.exports={match,reconcileChoices};
