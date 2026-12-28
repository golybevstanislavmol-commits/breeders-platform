// При ручном повторе точка уже выбрана, но за время ожидания менеджер мог
// оформить документ в УТ без номера сайта. Кандидатов не привязываем автоматически.
const {numbers}=require('./retail');
const {number}=require('./simulator');
const {read,condition}=require('./audit');
const {check,Stop}=require('./exchange');
const {ref}=require('./identity');
const {cents}=require('../money');

const incomplete='Не удалось сверить заказы в 1С. Отправка остановлена.';
const duplicate='В 1С найден возможный дубль заказа. До сверки с администратором отправка остановлена.';
const exists='В 1С уже есть заказ с таким номером сайта. Повторная отправка остановлена.';
const normalize=value=>String(value||'').toLowerCase().replace(/ё/g,'е').replace(/[^а-яa-z0-9]/g,'');
function goods(lines){
 const quantities=new Map();
 for(const t of lines){
  if(t.Отменено)continue;
  const key=ref(t.Номенклатура_Key);
  check(key&&Number(t.Количество)>0,incomplete);
  quantities.set(key,(quantities.get(key)||0)+Number(t.Количество));
 }
 return JSON.stringify([...quantities].sort());
}
async function guard(o,lines,query=read){
 try{
  const table='Document_ЗаказКлиента',external=number(o.id);
  const existing=await query(table,['Ref_Key'],"НомерПоДаннымКлиента eq '"+external+"'",2,'',0,true);
  check(existing.length===0,exists);
  const since=new Date(new Date(o.created_at).getTime()+10800000).toISOString().slice(0,10);
  const fields=['Комментарий','АдресДоставки','ДополнительнаяИнформацияПоДоставке'];
  const recent=await query(table,['Ref_Key',...fields,'СуммаДокумента'],
   "Date ge datetime'"+since+"T00:00:00' and DeletionMark eq false",501,'Ref_Key',0,true);
  check(recent.length<501&&lines.length>0,incomplete);
  const d=o.details,a=d.addr;
  const addr=a?.city&&a.street?require('../checkout').composeAddress({city:a.city,street:a.street,flat:a.flat}):d.address;
  const addresses=[d.address,addr].map(normalize).filter(Boolean);
  const phones=numbers([d.phone,d.buyer?.phone].join('\n'));
  const signature=goods(lines),total=cents(o.total)-100*o.points_used;
  check(addresses.length&&phones.size&&total>0,incomplete);
  const candidates=[];
  for(const doc of recent){
   check(ref(doc.Ref_Key)&&fields.every(f=>typeof doc[f]==='string')&&
    doc.СуммаДокумента!=null&&Number.isSafeInteger(cents(doc.СуммаДокумента)),incomplete);
   const notes=[doc.Комментарий,doc.АдресДоставки,doc.ДополнительнаяИнформацияПоДоставке].join('\n');
   check(!notes.includes(external)&&!addresses.includes(normalize(doc.АдресДоставки))&&
    ![...numbers(notes)].some(p=>phones.has(p)),duplicate);
   if(cents(doc.СуммаДокумента)===total)candidates.push(doc.Ref_Key);
  }
  // Строки товаров читаем только для совпавших сумм, чтобы не запрашивать
  // весь ассортимент всех заказов в большой выборке.
  for(let i=0;i<candidates.length;i+=10){
   const ids=candidates.slice(i,i+10);
   const docs=await query(table,['Ref_Key','Товары'],condition(ids,'Ref_Key'),ids.length+1,'',0,true);
   check(docs.length===ids.length&&ids.every(id=>docs.some(doc=>doc.Ref_Key===id)),incomplete);
   for(const doc of docs){
    check(Array.isArray(doc.Товары),incomplete);
    check(goods(doc.Товары)!==signature,duplicate);
   }
  }
 }catch(e){
  if(e instanceof Stop)throw e;
  throw new Stop(incomplete);
 }
}
module.exports={guard,incomplete,duplicate,exists};
