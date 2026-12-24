// Явное принятие цен, серий и счёта. Номенклатура, количество, клиент и доставка
// должны совпадать с последней сверкой. В этом сценарии обращаемся к УТ только за чтением.
const {inspection,exchange,fingerprint,check,checkWarehouse,same}=require('./exchange');
const {guid,lineKey,ref,variant,zero}=require('./identity');
const {number}=require('./simulator');
const {condition}=require('./audit');
const {cents,totalFor}=require('../money');
const {validDay,moscowDay}=require('../delivery/runs');
const bills=require('./orderInvoice');

const manual='В 1С изменились состав, количество или условия заказа. Нужна ручная сверка.';
const changed='Документы 1С изменились. Повторите сверку.';
const amount=v=>Number.isFinite(v)&&v>=0&&v<1e10&&cents(v)/100===v;
const snapshot=(actual,expected)=>Object.fromEntries(Object.keys(expected).map(k=>
 [k,Object.hasOwn(actual,k)?actual[k]:expected[k]]));

async function lotsFor(doc,io){
 const ids=[...new Set(doc.Товары.map(t=>t.Серия_Key).filter(guid))];
 if(!ids.length)return new Map();
 const rows=await io.read('Catalog_СерииНоменклатуры',['Ref_Key','ГоденДо','DeletionMark'],
  condition(ids,'Ref_Key'),ids.length,'',0,true);
 const lots=new Map();
 for(const lot of rows){
  const day=lot.ГоденДо?.slice(0,10);
  check(lot.DeletionMark===false&&validDay(day)&&day>moscowDay()&&day>doc.ДатаОтгрузки?.slice(0,10),'Серия недоступна на дату отгрузки.');
  lots.set(lot.Ref_Key,'До '+day.split('-').reverse().join('.'));
 }
 check(ids.every(k=>lots.has(k)),'Проверьте серии в 1С.');
 return lots;
}

// В неотправленной правке doc уже содержит предложенный состав. Сверяем
// только prior и возвращаем задание опроса без возможности повторить правку.
function original(job){
 check(job.action==='edit'&&job.editAttempted===false&&job.editActor&&job.revision?.details&&
  job.prior?.Товары?.length&&job.priorNames?.length===job.prior.Товары.length&&
  !job.orderCheckpoint&&!job.invoiceStep&&!job.closed&&job.warehouse==='clear'&&
  job.remote==='КОбеспечению'&&job.seriesStatus===14,manual);
 return {...job,action:'poll',doc:job.prior,names:job.priorNames,prior:null,priorNames:null,
  revision:null,editActor:null,seriesChoices:null};
}

function rebindLines(d,x){
 check(d.Комментарий===x.Комментарий&&d.СуммаДокумента===x.СуммаДокумента,manual);
 const ids=rows=>{
  const keys=new Set(rows.map(t=>ref(t.ИдентификаторСтроки)));
  check(!keys.has(null)&&keys.size===rows.length&&new Set(rows.map(lineKey)).size===rows.length,manual);
  return keys;
 };
 const old=ids(d.Товары);
 ids(x.Товары);
 return {...d,Товары:d.Товары.map((t,i)=>{
  const row=x.Товары[i];
  check(t.ДатаОтгрузки===row.ДатаОтгрузки&&t.Цена===row.Цена&&t.СуммаНДС===row.СуммаНДС&&
   variant(t.Серия_Key)===variant(row.Серия_Key)&&
   variant(row.Серия_Key)&&variant(row.Характеристика_Key)&&lineKey(t)===lineKey(row),manual);
  if(t.ИдентификаторСтроки===row.ИдентификаторСтроки)return t;
  // УТ может пересоздать строку потребности. Никогда не сопоставляем
  // таким образом отгрузку, назначенную серию или переставленные строки.
  check(t.ВариантОбеспечения==='КОбеспечению'&&variant(row.Серия_Key)===zero&&
   !row.СтатусУказанияСерий&&!old.has(ref(row.ИдентификаторСтроки)),manual);
  return {...t,ИдентификаторСтроки:row.ИдентификаторСтроки};
 })};
}

function inspect(o,job,io=inspection){
 return review(o,job,io,false);
}
async function inspectUnsent(o,job,io=inspection){
 return review(o,original(job),io,true);
}
async function review(o,job,io,unsent){
 let d=job.doc;
 const external=number(o.id);
 check(job.hash===fingerprint(o)&&job.action==='poll'&&job.posted&&job.dispatch&&job.map?.retail&&
  guid(job.ref)&&guid(job.invoice?.ref)&&job.invoice.posted&&!job.invoice.annulled&&
  d.НомерПоДаннымКлиента===external&&d.СуммаДокумента===o.total&&d.Товары.length===o.items.length,manual);
 const x=await io.lookup(external);
 check(x&&x.Ref_Key===job.ref&&x.Number===job.number&&x.DataVersion&&x.Posted&&!x.DeletionMark&&
  x.Согласован&&x.Статус==='КОбеспечению'&&x.СкидкиРассчитаны&&x.ЦенаВключаетНДС&&
  x.Товары?.length===d.Товары.length&&x.ЭтапыГрафикаОплаты?.length===1,manual);
 check(['ДатаОтгрузки','Менеджер_Key','Подразделение_Key','БанковскийСчет_Key','БанковскийСчетКонтрагента_Key',
  'СпособДоставки','ТребуетсяДоставка','АдресДоставки','ДополнительнаяИнформацияПоДоставке']
  .every(k=>!Object.hasOwn(d,k)||d[k]===x[k])&&(!o.onec_manager_ref||o.onec_manager_ref===x.Менеджер_Key),manual);
 checkWarehouse(await io.warehouse(job.ref),job.ref);
 if(unsent)d=rebindLines(d,x);
 check(!o.details?.offer,manual);
 const items=o.items.map((item,i)=>{
  const t=x.Товары[i],prior=d.Товары[i];
  check(guid(t.ИдентификаторСтроки)&&lineKey(t)===lineKey(prior)&&guid(t.Упаковка_Key)&&guid(t.Номенклатура_Key)&&
   t.ИдентификаторСтроки===prior.ИдентификаторСтроки&&t.Склад_Key===x.Склад_Key&&t.Количество===prior.Количество&&
   item.qty===prior.КоличествоУпаковок&&item.qty===t.КоличествоУпаковок&&item.price===prior.Цена&&
   t.СтавкаНДС_Key===prior.СтавкаНДС_Key&&t.Отменено===false&&t.ВариантОбеспечения===prior.ВариантОбеспечения&&
   ['Отгрузить','КОбеспечению'].includes(t.ВариантОбеспечения)&&!item.seriesChoice,manual);
  check(!guid(t.Серия_Key)||t.СтатусУказанияСерий===14&&t.ВариантОбеспечения==='Отгрузить','Проверьте статус серии в 1С.');
  check(!guid(prior.Серия_Key)||guid(t.Серия_Key),'В 1С снята назначенная серия. Нужна проверка.');
  check(amount(t.Цена)&&amount(t.СуммаСНДС)&&t.Сумма===t.СуммаСНДС&&cents(t.Цена)*item.qty===cents(t.СуммаСНДС)&&
   amount(t.СуммаНДС)&&t.СуммаНДС<=t.СуммаСНДС&&!t.СуммаРучнойСкидки&&!t.СуммаАвтоматическойСкидки,
   'Сверьте цены, НДС и скидки в строках 1С.');
  const updated={...item,price:t.Цена,base_price:item.base_price??item.price};
  if(updated.price===updated.base_price)delete updated.base_price;
  return updated;
 });
 const total=totalFor(items);
 check(total>0&&total===x.СуммаДокумента,'Сумма заказа 1С не совпадает с товарами.');
 const doc={...d,СуммаДокумента:total,Комментарий:x.Комментарий,
  Товары:x.Товары.map((t,i)=>({...snapshot(t,d.Товары[i]),Серия_Key:t.Серия_Key,СтатусУказанияСерий:t.СтатусУказанияСерий})),
  ЭтапыГрафикаОплаты:[snapshot(x.ЭтапыГрафикаОплаты[0],d.ЭтапыГрафикаОплаты[0])]};
 // Сравниваем со старой шапкой и идентификаторами, меняя лишь ожидаемые суммы.
 check(same(x,{...d,СуммаДокумента:total,Товары:d.Товары.map((t,i)=>({...t,
  Цена:items[i].price,СуммаСНДС:x.Товары[i].СуммаСНДС,СуммаНДС:x.Товары[i].СуммаНДС}))}),manual);
 const bill=await bills.find(io.invoice,x,null,check);
 check(bill?.Posted&&!bill.Аннулирован,'Нужен единственный проведённый счёт 1С.');
 if(unsent)check(bill.Ref_Key===job.invoice.ref&&bill.DataVersion===job.invoice.version&&
  bill.Number===job.invoice.number,changed);
 if(bill.Ref_Key!==job.invoice.ref)
  check(await io.invoice.byId(job.invoice.ref)===null,'Прежний счёт ещё существует в 1С. Проверьте оба документа.');
 const invoice={ref:bill.Ref_Key,version:bill.DataVersion,number:bill.Number,posted:true,annulled:false};
 const lots=await lotsFor(doc,io);
 // Повторно читаем документ, движения, ордер и счёт по тем же правилам, что и фоновая сверка.
 const result=await exchange({...job,action:'poll',doc,invoice,seriesStatus:14},()=>check(false,manual),io);
 checkWarehouse(result.warehouse,job.ref);
 check(result.version===x.DataVersion&&result.number===x.Number&&!result.closed&&result.posted&&
  result.balances.every((b,i)=>!guid(doc.Товары[i].Серия_Key)||b.seriesMatch===true),changed);
 const lines=items.map((item,i)=>({name:item.name,sku:item.sku,qty:item.qty,priceBefore:o.items[i].price,
  priceAfter:item.price,series:lots.get(doc.Товары[i].Серия_Key)||null}));
 return {doc,invoice,items,total,lines,version:x.DataVersion,balances:result.balances,
  commentBefore:d.Комментарий||'',commentAfter:x.Комментарий||''};
}
module.exports={inspect,inspectUnsent,original};
