// Входящий обмен только читает 1С. Изменения заказа, версии и истории
// фиксируются вместе на сайте. Здесь нет продолжения прерванной записи.
const {isDeepStrictEqual}=require('node:util');
const {guid,stockKey}=require('./identity');
const {check,exchange,inspection,fingerprint,same}=require('./exchange');
const {number}=require('./simulator');
const shipment=require('./orderShipment');
const {readBill}=require('./shipmentBill');
const intake=require('./intake');
const {onReceipt}=require('../paymentMethods');
const {incomingHeader}=require('./incomingHeader');
const {incomingItems}=require('./incomingItems');
const audit=require('../orderAudit');
const blocked='Проверьте оплату, отгрузку и состояние заказа перед получением изменений из 1С.';
const different='В 1С изменились реквизиты заказа. Проверьте связь с сайтом.';

function eligible(o,j){
 if(!intake.enabled()||!intake.retail()||!o.onec_auto||!['new','confirmed','shipped'].includes(o.status)||
    !j.map?.retail||!j.dispatch||j.seriesStatus!==14||!j.posted||!j.invoice?.posted||
    j.invoice.annulled||!guid(j.invoice.ref)||!guid(j.ref)||!j.version||j.closed||
    j.invoiceStep||j.orderCheckpoint||j.editAttempted||j.remote!=='КОбеспечению')return false;
 if(j.action==='poll')return !j.prior&&!j.revision;
 return o.status!=='shipped'&&j.editAttempted===false&&!!j.revision?.details&&!!j.editActor&&
  (j.action==='prepareEdit'&&!j.prior||j.action==='edit'&&!!j.prior);
}

const fields=(src,keys)=>Object.fromEntries(keys.split(' ').filter(k=>Object.hasOwn(src,k)).map(k=>[k,src[k]]));
function snapshot(prior,x){
 // Не кладём целиком ответ OData в очередь или в следующую запись.
 const doc={...prior,...fields(x,'СуммаДокумента Менеджер_Key Комментарий ДатаОтгрузки'),
  Товары:x.Товары.map(t=>fields(t,'LineNumber КлючСвязи ИдентификаторСтроки ВариантОбеспечения Номенклатура_Key СтавкаНДС_Key Упаковка_Key Характеристика_Key КоличествоУпаковок Количество Цена Сумма СуммаСНДС СуммаНДС Отменено Склад_Key ДатаОтгрузки Серия_Key СтатусУказанияСерий')),
  ЭтапыГрафикаОплаты:[fields(x.ЭтапыГрафикаОплаты[0],'LineNumber ВариантОплаты ВариантОтсчета ДатаОтгрузки ДатаПлатежа СуммаПлатежа ПроцентПлатежа')]};
 if(prior.ТребуетсяДоставка)Object.assign(doc,fields(x,'ТочкаДоставки_Key ЗонаДоставки_Key АдресДоставки АдресДоставкиЗначение АдресДоставкиЗначенияПолей ДополнительнаяИнформацияПоДоставке'));
 return doc;
}

async function prepare(o,j,x,io=inspection,review){
 const prior=j.prior||j.doc;
 check(eligible(o,j)&&!o.cancel_request_id,blocked);
 check(x?.Ref_Key===j.ref&&x.Number===j.number&&x.НомерПоДаннымКлиента===number(o.id)&&
  x.DataVersion&&x.Posted&&x.Согласован&&!x.DeletionMark&&x.Статус==='КОбеспечению'&&
  Array.isArray(x.Товары)&&x.Товары.length>0&&x.ЭтапыГрафикаОплаты?.length===1&&
  (!prior.Менеджер_Key||Object.hasOwn(x,'Менеджер_Key'))&&
  (!prior.ТребуетсяДоставка||['ТочкаДоставки_Key','ЗонаДоставки_Key','АдресДоставки','ДатаОтгрузки']
   .every(k=>Object.hasOwn(x,k)))&&
  ['НомерПоДаннымКлиента','Партнер_Key','Контрагент_Key','Склад_Key','Соглашение_Key','Организация_Key',
   'Валюта_Key','Подразделение_Key','БанковскийСчет_Key','БанковскийСчетКонтрагента_Key',
   'ХозяйственнаяОперация','СпособДоставки','ТребуетсяДоставка','СпособДоставки25','СпособУказанияДоставки',
   'ВидПланированияДоставки'].every(k=>!Object.hasOwn(prior,k)||x[k]===prior[k])&&
  !!x.ТребуетсяДоставка===(o.details.method==='courier'),different);
 const reviewed=review||await shipment.review(o,j,x,io);
 const locked=reviewed.warehouse==='locked';
 const bill=reviewed.invoice;
 check(bill,'Проверьте действующий счёт 1С по заказу.');
 if(bill.ref!==j.invoice.ref){
  const old=await io.invoice.byId(j.invoice.ref);
  check(old===null||old?.Ref_Key===j.invoice.ref&&(old.DeletionMark===true||old.Аннулирован===true),
   'Прежний счёт ещё существует в 1С. Проверьте оба документа.');
 }
 // Отдельная смена счёта, ордера или комментария не затрагивает корзину,
 // ревизию платежа и баллы. Любое изменение самой продажи проверяется ниже.
 const metadata=j.action==='poll'&&j.forceRead!=='conflict'&&same(x,prior)&&
  ['Менеджер_Key','ДатаОтгрузки'].every(k=>x[k]===prior[k])&&
  require('./orderSeries').matches(x,prior)&&x.Товары.every((t,i)=>{
   const p=prior.Товары[i];
   return ['ВариантОбеспечения','Сумма','СтавкаНДС_Key'].every(k=>p[k]===t[k])&&
    !t.СуммаРучнойСкидки&&!t.СуммаАвтоматическойСкидки;
  });
 check(metadata||!o.points_used&&!o.details?.payment_review&&onReceipt(o.details?.payment)&&o.details.delivery_price===0,blocked);
 const doc=snapshot(prior,x);
 const base={...j,action:'poll',doc,received:true,prior:null,priorNames:null,revision:null,editActor:null,
  editAttempted:false,invoice:bill,shipment:reviewed.shipment,
  names:metadata?j.names:[],version:x.DataVersion};
 delete base.seriesChoices;
 delete base.seriesWarning;
 delete base.forceRead;
 // Обычный poll повторно читает документ, проверяет движения и тот же счёт.
 const result=await exchange(base,()=>check(false,different),io);
 check(result.warehouse===reviewed.warehouse&&result.version===x.DataVersion&&result.posted&&!result.closed&&
  result.number===j.number,different);
 // После начала сборки остатки уже списываются по ордеру. Сравнение
 // с полным резервом заказа имеет смысл только до этого момента.
 if(locked){
  check(isDeepStrictEqual(await readBill(x,io.invoice),{invoice:bill,warning:reviewed.shipment.warning}),
   'Во время сверки изменился счёт 1С.');
 }else check(result.balances.every((b,i)=>doc.Товары[i].Отменено||!guid(doc.Товары[i].Серия_Key)||b.seriesMatch===true),different);
 const keys=new Set(doc.Товары.map(stockKey));
 const removed=prior.Товары.filter(t=>!keys.has(stockKey(t)));
 if(!locked&&removed.length){
  const old={...prior,Товары:removed};
  check(require('./orderSupply').matches(old,await io.stock(old,j.ref),true),'По удалённым строкам остались движения в 1С.');
 }
 // Для проверки скидок и НДС берём исходные реквизиты УТ, а не значения
 // предыдущего снимка. Полный ответ остаётся только в памяти этой сверки.
 return {doc,prior,base,result,source:x,metadata};
}

async function apply(db,row,initial,prepared){
 const {doc,prior,base,result,metadata}=prepared;
 const {order_id:id,job}=row;
 const {rows:[o]}=await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id]);
 const {rows:[current]}=await db.query(`SELECT state,job,
  EXISTS(SELECT FROM order_payment_links WHERE order_id=$1) OR
  EXISTS(SELECT FROM order_payment_checks WHERE order_id=$1) AS payment,
  EXISTS(SELECT FROM order_edit_locks WHERE order_id=$1 AND expires_at>now()) AS busy
  FROM ut_orders WHERE order_id=$1 FOR UPDATE`,[id]);
 // В памяти подготовленной правки могут быть необязательные поля undefined,
 // которые не попадают в JSON очереди.
 check(current?.state==='working'&&!current.busy&&(metadata||!current.payment)&&isDeepStrictEqual(current.job,JSON.parse(JSON.stringify(job)))&&
  eligible(o,job)&&!o.cancel_request_id&&o.edit_revision===initial.edit_revision&&o.status===initial.status&&
  fingerprint(o)===job.hash,blocked);
 const linked=await db.query("SELECT FROM ut_orders WHERE order_id<>$1 AND job->'invoice'->>'ref'=$2",[id,base.invoice.ref]);
 check(!linked.rowCount,'Счёт уже привязан к другому заказу.');
 const header=metadata?{changes:[]}:await incomingHeader(db,o,prior,doc);
 const {items,total,names}=metadata?{items:o.items,total:o.total,names:job.names}:await incomingItems(db,o,prepared.source);
 const changes=[...audit.diff(o,{...o,...header,items,total}),...header.changes];
 if(job.invoice.ref!==base.invoice.ref||job.invoice.number!==base.invoice.number)
  changes.push({label:'Счёт 1С',from:job.invoice.number,to:base.invoice.number});
 let saved=o;
 if(!metadata){
  const update=await db.query(`UPDATE orders SET items=$2,total=$3,details=$4,address=$5,
   onec_manager_id=$6,onec_manager_ref=$7,series_alert=NULL,edit_revision=edit_revision+1,updated_at=now()
   WHERE id=$1 RETURNING *`,[id,JSON.stringify(items),total,header.details,header.address,header.onec_manager_id,header.onec_manager_ref]);
  saved=update.rows[0];
 }
 const conflict=job.action!=='poll'||job.forceRead==='conflict';
 await shipment.record(db,o,job.shipment,base.shipment);
 if(changes.length||conflict||base.invoice.version!==job.invoice.version)
  await audit.record(db,o,null,{source:'onec',changes,
   action:conflict?'conflict':base.invoice.version!==job.invoice.version?'invoice':null,note:conflict?
   'Принята версия 1С. Правка сайта не отправлена. Проверьте черновик.':'Получены изменения из 1С'});
 result.pendingSupply=require('./orderSupply').pending(doc,result.balances,names);
 const next={...base,...result,names,hash:fingerprint(saved)};
 await db.query(`UPDATE ut_orders SET state='synced',job=$2,observed_version=NULL,updated_at=now(),
  due=now()+interval '5 minutes',error=NULL WHERE order_id=$1`,[id,next]);
}

module.exports={eligible,prepare,apply};
