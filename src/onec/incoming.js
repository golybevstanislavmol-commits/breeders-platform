// Входящий обмен только читает 1С. Изменения заказа, версии и истории
// фиксируются вместе на сайте. Здесь нет продолжения прерванной записи.
const {isDeepStrictEqual}=require('node:util');
const {guid,ref,stockKey}=require('./identity');
const {readPayments,validSettlement}=require('./paymentRead');
const {check,exchange,inspection,fingerprint,same,sameTerms}=require('./exchange');
const {number}=require('./simulator');
const shipment=require('./orderShipment');
const divisions=require('./incomingDivision');
const fulfillment=require('./fulfillmentOnly');
const {cents}=require('../money');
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
 const doc={...prior,...fields(x,'СуммаДокумента Менеджер_Key Подразделение_Key Комментарий ДатаОтгрузки'),
  Товары:x.Товары.map(t=>fields(t,'LineNumber КлючСвязи ИдентификаторСтроки ВариантОбеспечения Номенклатура_Key СтавкаНДС_Key Упаковка_Key Характеристика_Key КоличествоУпаковок Количество Цена Сумма СуммаСНДС СуммаНДС Отменено Склад_Key ДатаОтгрузки Серия_Key СтатусУказанияСерий')),
  ЭтапыГрафикаОплаты:[fields(x.ЭтапыГрафикаОплаты[0],'LineNumber ВариантОплаты ВариантОтсчета ДатаОтгрузки ДатаПлатежа СуммаПлатежа ПроцентПлатежа')]};
 if(prior.ТребуетсяДоставка)Object.assign(doc,fields(x,'ТочкаДоставки_Key ЗонаДоставки_Key АдресДоставки АдресДоставкиЗначение АдресДоставкиЗначенияПолей ДополнительнаяИнформацияПоДоставке'));
 return doc;
}

function sameLines(x,prior){
 return require('./orderSeries').matches(x,prior)&&x.Товары.every((t,i)=>{
  const p=prior.Товары[i];
  return ['ВариантОбеспечения','Сумма','СтавкаНДС_Key'].every(k=>p[k]===t[k])&&
   !t.СуммаРучнойСкидки&&!t.СуммаАвтоматическойСкидки;
 });
}

function samePayment(o,prior,x,pickupClosed=false){
 const old=prior.ЭтапыГрафикаОплаты?.[0],stage=x.ЭтапыГрафикаОплаты?.[0];
 const terms=['ВариантОплаты','ВариантОтсчета','ПроцентПлатежа','СуммаПлатежа'];
 if(!pickupClosed)terms.push('ДатаПлатежа','ДатаОтгрузки');
 return cents(o.total)-cents(o.points_used)===cents(x.СуммаДокумента)&&
  ['ФормаОплаты','НалогообложениеНДС'].every(k=>!Object.hasOwn(prior,k)||x[k]===prior[k])&&
  old&&stage&&!stage.ЭтоЗалогЗаТару&&terms.every(k=>old[k]===stage[k]);
}

const divisionError='Проверьте поле в созданном заказе 1С · Подразделение';
function recoverable(o,j){
 return intake.enabled()&&intake.retail()&&o.onec_auto&&['new','confirmed'].includes(o.status)&&
  j.action==='recoverDivision'&&j.attempted===true&&j.dispatch&&j.map?.retail&&j.seriesStatus===14&&
  !j.ref&&!j.number&&!j.version&&!j.posted&&!j.invoice&&!j.orderCheckpoint&&!j.invoiceStep&&
  !j.prior&&!j.revision&&!j.editAttempted&&!j.cancelAttempted&&!j.cancelCheck&&!o.cancel_request_id;
}

// Незавершённое создание никогда не повторяем. Восстанавливаем только
// подтверждённую отгрузку с единственным счётом и исходным составом.
async function recover(o,j,io=inspection){
 const prior=j.doc,external=number(o.id);
 check(recoverable(o,j)&&prior.НомерПоДаннымКлиента===external&&
  o.details.division?.id===prior.Подразделение_Key&&guid(prior.Подразделение_Key),different);
 const x=await io.lookup(external);
 const pickup=o.details.method==='pickup';
 check(guid(x?.Ref_Key)&&x.Number?.trim()&&x.DataVersion&&x.Posted&&x.Согласован&&x.DeletionMark===false&&
  x.Статус==='Закрыт'&&x.СуммаДокумента>0&&Array.isArray(x.Товары)&&x.Товары.length&&
  Array.isArray(x.ЭтапыГрафикаОплаты)&&same(x,prior)&&sameLines(x,prior)&&samePayment(o,prior,x,pickup)&&
  ['Менеджер_Key','БанковскийСчет_Key','БанковскийСчетКонтрагента_Key','ХозяйственнаяОперация',
   'СпособДоставки','ТребуетсяДоставка','АдресДоставки','Комментарий','ДополнительнаяИнформацияПоДоставке']
   .every(k=>!Object.hasOwn(prior,k)||x[k]===prior[k])&&x.ТребуетсяДоставка===!pickup,different);
 // При закрытии самовывоза в УТ могут измениться даты отгрузки и графика.
 // Сохраняем их в снимке документа. Поля доставки на сайте не меняем.
 const comparison=pickup?{...prior,Товары:prior.Товары.map((t,i)=>({...t,ДатаОтгрузки:x.Товары[i].ДатаОтгрузки}))}:prior;
 check(fulfillment.match(comparison,x)?.changes.length===0,different);
 const division=await divisions.resolve(prior,x,io.read);
 check(division,different);
 const doc={...snapshot(prior,x),Подразделение_Key:division.id,Статус:x.Статус};
 const base={...j,action:'poll',doc,ref:x.Ref_Key,number:x.Number,version:x.DataVersion,posted:true,
  remote:x.Статус,received:true};
 delete base.seriesChoices;
 delete base.offerRounding;
 delete base.offerGift;
 delete base.pickupDivision;
 const review=await shipment.review(o,base,x,io);
 check(review.warehouse==='locked'&&!review.shipment.uncertain&&review.shipment.stage==='shipped',
  'Проверьте полную отгрузку закрытого заказа в 1С.');
 check(review.invoice&&!review.shipment.warning,'Проверьте счёт отгруженного заказа в 1С.');
 Object.assign(base,{invoice:review.invoice,shipment:review.shipment});
 const result=await exchange(base,()=>check(false,different),io);
 check(result.warehouse==='locked'&&result.version===x.DataVersion&&result.number===x.Number&&
  result.posted&&!result.closed&&result.remote==='Закрыт'&&
  isDeepStrictEqual(await readBill(x,io.invoice),{invoice:base.invoice,warning:null}),different);
 return {doc,prior,base,result,metadata:true,division,recover:true};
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
   'Валюта_Key','БанковскийСчет_Key','БанковскийСчетКонтрагента_Key',
   'ХозяйственнаяОперация','СпособДоставки','ТребуетсяДоставка','СпособДоставки25','СпособУказанияДоставки',
   'ВидПланированияДоставки'].every(k=>!Object.hasOwn(prior,k)||x[k]===prior[k])&&
  !!x.ТребуетсяДоставка===(o.details.method==='courier'),different);
 const division=await divisions.resolve(prior,x,io.read);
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
 const readOnly=j.action==='poll'&&j.forceRead!=='conflict'&&
  ['Менеджер_Key','ДатаОтгрузки'].every(k=>x[k]===prior[k])&&sameTerms(x,prior);
 const unchanged=readOnly&&same(x,prior)&&sameLines(x,prior);
 // Сравниваем цены и НДС с уже принятым снимком УТ после скидок и баллов.
 // Здесь нельзя пересобирать корзину из актуальных цен каталога.
 const warehouse=readOnly&&(!unchanged||division)&&samePayment(o,prior,x)&&!reviewed.shipment.warning
  ?fulfillment.match(prior,x):null;
 const supply=warehouse?.changes.length?warehouse:null;
 if(division&&unchanged)check(warehouse,blocked);
 const metadata=!!(unchanged||supply);
 const online=shipment.linkOrder(o)&&j.action==='poll'&&j.forceRead!=='conflict';
 if(online)check(shipment.paymentTerms(prior,x),blocked);
 check(metadata||!o.points_used&&!o.details?.payment_review&&o.details.delivery_price===0&&
  (onReceipt(o.details.payment)||online&&!reviewed.shipment.warning&&!reviewed.shipment.uncertain),blocked);
 const doc=snapshot(prior,x);
 if(division)doc.Подразделение_Key=division.id;
 const base={...j,action:'poll',doc,received:true,prior:null,priorNames:null,revision:null,editActor:null,
  editAttempted:false,invoice:bill,shipment:reviewed.shipment,
  names:supply?supply.indexes.map(i=>i===null?null:j.names?.[i]):metadata?j.names:[],version:x.DataVersion};
 delete base.seriesChoices;
 delete base.seriesWarning;
 delete base.forceRead;
 const managedEdit=online&&!metadata;
 if(managedEdit){
  const id=ref(j.ref),total=cents(x.СуммаДокумента);
  const p=(await (io.readPayments||readPayments)([id],io.read)).get(id);
  check(validSettlement(p)&&!p.closed&&p.total===total,blocked);
 }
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
 return {doc,prior,base,result,source:x,metadata,division,supply,reviewed,managedEdit};
}

async function apply(db,row,initial,prepared){
 const {doc,prior,base,result,metadata,division,supply,recover}=prepared;
 const {order_id:id,job}=row;
 const {rows:[o]}=await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id]);
 const managed=prepared.managedEdit===true&&shipment.linkOrder(o)&&job.action==='poll'&&!metadata;
 // Сводка банка относится к заказу, а не к сумме отдельной попытки.
 // Не принимаем правку, если есть ручные ссылки или неизвестная операция.
 const {rows:[current]}=await db.query(`SELECT state,job,
  EXISTS(SELECT FROM order_payment_links WHERE order_id=$1 AND (NOT $2::boolean OR NOT managed)) OR
  EXISTS(SELECT FROM order_payment_checks p WHERE p.order_id=$1 AND NOT EXISTS(
    SELECT FROM order_payment_links l WHERE l.order_id=p.order_id AND l.managed
      AND l.bank_number=p.bank_number AND l.bank_id=p.bank_id)) AS blocked_payment,
  EXISTS(SELECT FROM order_edit_locks WHERE order_id=$1 AND expires_at>now()) AS busy
  FROM ut_orders WHERE order_id=$1 FOR UPDATE`,[id,managed]);
 // В памяти подготовленной правки могут быть необязательные поля undefined,
 // которые не попадают в JSON очереди.
 check(current?.state==='working'&&!current.busy&&(metadata||!current.blocked_payment)&&isDeepStrictEqual(current.job,JSON.parse(JSON.stringify(job)))&&
  (recover?recoverable(o,job):eligible(o,job))&&!o.cancel_request_id&&o.edit_revision===initial.edit_revision&&o.status===initial.status&&
  fingerprint(o)===job.hash,blocked);
 const linked=await db.query("SELECT FROM ut_orders WHERE order_id<>$1 AND (job->'invoice'->>'ref'=$2 OR job->>'ref'=$3)",[id,base.invoice.ref,base.ref]);
 check(!linked.rowCount,'Счёт или документ уже привязан к другому заказу.');
 const header=metadata?{changes:[]}:await incomingHeader(db,o,prior,doc);
 if(division)header.details={...(header.details||o.details),division};
 const {items,total,names}=metadata?{items:supply?await fulfillment.reconcileChoices(db,o.items,result.lineStatuses):o.items,
  total:o.total,names:base.names}:await incomingItems(db,o,prepared.source);
 const changes=[...audit.diff(o,{...o,...header,items,total}),...header.changes,...(supply?.changes||[])];
 if(recover)changes.push({label:'Заказ 1С',from:'',to:base.number});
 if(job.invoice?.ref!==base.invoice.ref||job.invoice?.number!==base.invoice.number)
  changes.push({label:'Счёт 1С',from:job.invoice?.number||'',to:base.invoice.number});
 let saved=o;
 if(!metadata){
  const update=await db.query(`UPDATE orders SET items=$2,total=$3,details=$4,address=$5,
   onec_manager_id=$6,onec_manager_ref=$7,series_alert=NULL,edit_revision=edit_revision+1,updated_at=now(),
   sber_next_try=CASE WHEN $8 THEN NULL ELSE sber_next_try END
   WHERE id=$1 RETURNING *`,[id,JSON.stringify(items),total,header.details,header.address,header.onec_manager_id,header.onec_manager_ref,managed]);
  saved=update.rows[0];
  if(managed)await db.query(`UPDATE order_payment_links SET next_check=now()
    WHERE order_id=$1 AND managed AND closed_at IS NULL`,[id]);
 }else if(division||items!==o.items){
  const update=await db.query('UPDATE orders SET details=$2,items=$3,updated_at=now() WHERE id=$1 RETURNING *',
   [id,header.details||o.details,JSON.stringify(items)]);
  saved=update.rows[0];
 }
 const conflict=!recover&&(job.action!=='poll'||job.forceRead==='conflict');
 await shipment.record(db,o,job.shipment,base.shipment);
 const invoiceChanged=!recover&&base.invoice.version!==job.invoice.version;
 if(changes.length||conflict||invoiceChanged)
  await audit.record(db,o,null,{source:'onec',changes,
   action:conflict?'conflict':invoiceChanged?'invoice':null,note:recover?'Восстановлена связь с отгруженным заказом 1С':conflict?
   'Принята версия 1С. Правка сайта не отправлена. Проверьте черновик.':'Получены изменения из 1С'});
 result.pendingSupply=require('./orderSupply').pending(doc,result.balances,names);
 const next={...base,...result,names,hash:fingerprint(saved)};
 if(saved.details?.sberLink===true){
  next.shipment={...next.shipment,paymentReady:shipment.paymentReady(saved,next,prepared.reviewed)};
  // При успешном переносе корзины из УТ расхождение с прежней суммой уже устранено.
  if(!metadata||next.shipment.paymentReady)delete next.shipment.paymentConflict;
 }
 await db.query(`UPDATE ut_orders SET state='synced',job=$2,observed_version=NULL,updated_at=now(),
  due=now()+interval '5 minutes',error=NULL WHERE order_id=$1`,[id,next]);
}

module.exports={eligible,prepare,apply,recover,divisionError};
