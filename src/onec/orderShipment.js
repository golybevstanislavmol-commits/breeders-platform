// Склад и счёт имеют свои версии. Читаем их при полном опросе, даже если
// версия заказа не изменилась. Состояние ордера не означает оплату или доставку.
const {isDeepStrictEqual}=require('node:util');
const {readBill}=require('./shipmentBill');
const {number}=require('./simulator');
const {check,inspection,same,fingerprint}=require('./exchange');
const {cents,totalFor}=require('../money');
const audit=require('../orderAudit');
const {rub}=require('../html');
const {orderStatus}=require('../orderStatus');
const {isShipmentReason}=require('./warehouse');
const alerts=require('../adminOrderAlerts');
const failureLimit=3;
const reviewReasons=new Set(['orders_missing','status_unknown','coverage_unknown','mixed_stages','order_changed','orders_changed']);

// Закрытый в УТ заказ с ненулевой суммой может быть выполнен.
// Отслеживание его ордера не даёт разрешения менять состав или счёт.
function tracks(o,j) {
 return ['new','confirmed','shipped'].includes(o.status)&&j.action==='poll'&&j.dispatch&&
  j.map?.retail&&j.posted&&j.ref&&j.number&&j.version&&!j.closed&&
  !j.orderCheckpoint&&!j.invoiceStep&&!j.editAttempted&&!j.revision&&!j.prior;
}

// Состояние относится ко всему заказу. Для завершения отгрузки нужно
// подтвердить количества по всем товарам, даже при единственном ордере.
function stage(wh) {
 if(!['clear','locked'].includes(wh.state))return undefined;
 const active=wh.orders.filter(t=>!t.deleted);
 if(!active.length)return wh.state==='locked'&&!wh.orders.length?undefined:null;
 const steps={КОтбору:'warehouse',ВОтборе:'warehouse',КСборке:'warehouse',НаСборке:'warehouse',
  ВРаботе:'warehouse',КПроверке:'warehouse',КВыполнению:'warehouse',
  КОтгрузке:'to_ship',Подготовлен:'prepared',Отгружен:'shipped'};
 const states=active.map(t=>!t.posted?'warehouse':Object.hasOwn(steps,t.status)?steps[t.status]:undefined);
 if(states.includes(undefined))return undefined;
 if(states.includes('shipped')){
  if(wh.coverage==='partial')return 'partial';
  return wh.coverage==='full'&&states.every(s=>s==='shipped')?'shipped':undefined;
 }
 return states.includes('warehouse')?'warehouse':states.includes('to_ship')?'to_ship':'prepared';
}

// Проверка склада не заменяет сверку фактической оплаты с банком и УТ.
// Старые заказы могли получить ссылку вручную вне сайта.
function linkOrder(o){
 return o.details?.sberLink===true&&o.details.payment==='online'&&!o.details.payment_review&&
  o.details.delivery_price===0&&!o.cancel_request_id&&o.onec_auto===true;
}
// После смены на «Любая» в снимке остаётся явная пустая строка.
// УТ может не вернуть пустой реквизит. НДС сравниваем без подстановки.
function samePaymentFields(prior,x){
 return (!Object.hasOwn(prior,'ФормаОплаты')||(prior.ФормаОплаты??'')===(x.ФормаОплаты??''))&&
  (!Object.hasOwn(prior,'НалогообложениеНДС')||prior.НалогообложениеНДС===x.НалогообложениеНДС);
}
function paymentTerms(prior,x){
 const previous=prior.ЭтапыГрафикаОплаты?.[0],stage=x.ЭтапыГрафикаОплаты?.[0];
 return x.Статус==='КОбеспечению'&&x.Согласован===true&&x.Posted===true&&x.DeletionMark===false&&
  samePaymentFields(prior,x)&&
  previous&&stage&&x.ЭтапыГрафикаОплаты.length===1&&stage.СуммаПлатежа===x.СуммаДокумента&&
  stage.ПроцентПлатежа===100&&!stage.ЭтоЗалогЗаТару&&
  ['ВариантОплаты','ВариантОтсчета'].every(k=>previous[k]===stage[k]);
}

async function review(o,j,x,io=inspection){
 const prior=j.prior||j.doc;
 check(x.Ref_Key===j.ref&&x.Number===j.number&&x.НомерПоДаннымКлиента===number(o.id)&&
  ['Организация_Key','Партнер_Key','Контрагент_Key','Склад_Key','Валюта_Key']
   .every(k=>x[k]===prior[k])&&!x.DeletionMark&&x.Posted&&x.DataVersion,
  'Проверьте проведение и привязку заказа 1С.');
 const linked=linkOrder(o)&&j.action==='poll';
 const forPayment=linked&&paymentTerms(prior,x)&&Array.isArray(x.Товары)&&
  x.Товары.some(t=>t.Отменено===false)&&x.Товары.every(t=>t.Отменено===true||
   t.Отменено===false&&t.Склад_Key===x.Склад_Key&&['Отгрузить','СоСклада'].includes(t.ВариантОбеспечения));
 const read=()=>io.shipment?io.shipment(j.ref,undefined,x.Товары,forPayment):
  Promise.resolve(io.warehouse(j.ref)).then(state=>({state,orders:[]}));
 const [wh,bill]=await Promise.all([
  read(),
  readBill(x,io.invoice)
 ]);
 check(wh.state==='clear'||wh.state==='locked','Не удалось проверить расходные ордера в 1С.',
  {shipmentReason:isShipmentReason(wh.reason)?wh.reason:'warehouse_unknown'});
 const current=stage(wh);
 const covered=!!(forPayment&&bill.invoice&&!bill.warning&&wh.state==='locked'&&
  wh.orders.every(d=>d.deleted||d.posted)&&wh.paymentCoverage==='full'&&current&&current!=='partial');
 const removed=current===null&&(o.warehouse_status||j.shipment?.paymentReady||j.shipment?.orders?.some(t=>!t.deleted));
 const partial=linked&&(current==='partial'||wh.paymentCoverage==='partial');
 if(removed||partial){
  // Ордер мог быть заменён между запросами. Для снятия ордера и неполного
  // состава нужно второе подтверждение, в том числе во время сборки.
  const again=await read();
  check(isDeepStrictEqual(wh,again),'Изменились расходные ордера. Дождитесь повторной сверки.',
   {shipmentReason:isShipmentReason(again.reason)?again.reason:'orders_changed'});
 }
 const total=cents(x.СуммаДокумента);
 const amountChanged=Number.isSafeInteger(total)&&total>=0&&total/100===x.СуммаДокумента&&
  total!==cents(o.total)-cents(o.points_used);
 const conflict=linked&&(removed||partial||amountChanged);
 if(covered||conflict||(current==='shipped'||current==='partial')&&
    (current!==o.warehouse_status||x.DataVersion!==j.version)){
  const latest=await io.lookup(number(o.id));
  check(latest?.Ref_Key===x.Ref_Key&&latest.DataVersion===x.DataVersion&&latest.Posted&&!latest.DeletionMark&&
   (!linked||latest.СуммаДокумента===x.СуммаДокумента),
   'Состав заказа изменился при проверке отгрузки. Дождитесь повторной сверки.',{shipmentReason:'order_changed'});
 }
 const shipment={orders:wh.orders,warning:bill.warning,checkedAt:new Date().toISOString(),
  stage:current,uncertain:current===undefined};
 if(conflict)shipment.paymentConflict=true;
 if(shipment.uncertain){
  shipment.reason=isShipmentReason(wh.reason)?wh.reason:!wh.orders.length?'orders_missing':
   wh.coverage==='unknown'?'coverage_unknown':wh.coverage==='full'?'mixed_stages':'status_unknown';
  // Полная отгрузка прежнего состава не подтверждает выдачу новых строк.
  shipment.stage=o.warehouse_status&&(x.DataVersion===j.version||same(x,prior))?o.warehouse_status:'warehouse';
 }
 return {shipment,warehouse:wh.state,invoice:bill.invoice,covered};
}

// Только после успешной сверки состава и движений фиксируем разрешение.
// При ошибке опроса в очереди тоже сохраняются ордера, но без разрешения.
function paymentReady(o,j,review){
 return !!(review?.covered&&linkOrder(o)&&tracks(o,j)&&j.remote==='КОбеспечению'&&
  j.hash===fingerprint(o)&&j.warehouse==='locked'&&!review.shipment.uncertain&&!review.shipment.warning&&
  isDeepStrictEqual(j.invoice,review.invoice)&&j.invoice?.posted&&!j.invoice.annulled&&
  j.balances?.length===j.doc.Товары.length&&j.balances.every(b=>b.need===0)&&
  totalFor(o.items)===o.total&&cents(o.total)-cents(o.points_used)===cents(j.doc.СуммаДокумента));
}

// Вызов перед регистрацией и при переходе по ссылке. Данные склада и счёта
// могут измениться независимо от DataVersion самого заказа.
async function verifyPaymentReady(o,j,io=inspection){
 const pending='Дождитесь сверки заказа, расходных ордеров и счёта в 1С.';
 check(linkOrder(o)&&tracks(o,j)&&j.shipment?.paymentReady===true&&!j.shipment.warning&&
  !j.shipment.uncertain&&!j.shipment.paymentConflict&&j.hash===fingerprint(o),pending);
 const x=await io.lookup(number(o.id));
 check(x,pending);
 const latest=await review(o,j,x,io);
 // false означает подтверждённое расхождение. При любой неопределённости
 // останавливаем переход, не давая основания отменять платёж в банке.
 if(latest.shipment.paymentConflict)return false;
 check(x.DataVersion===j.version&&same(x,j.doc)&&paymentReady(o,j,latest),pending);
 // Счёт могли заменить, пока сверяли строки нескольких ордеров.
 check(isDeepStrictEqual(await readBill(x,io.invoice),{invoice:j.invoice,warning:null}),pending);
 return true;
}

function description(s){
 return s?.orders?.map(t=>t.number+' · '+(t.deleted?'Помечен на удаление':!t.posted?'Черновик':
  t.status.replace(/([а-яё])([А-ЯЁ])/gu,'$1 $2').replace(/^К([А-ЯЁ])/u,'К $1').toLocaleLowerCase('ru'))).join(', ')||'';
}
function amounts(w){
 if(!w)return '';
 const money=n=>n==null?'—':rub(n);
 return 'Заказ '+money(w.order)+', счёт '+money(w.invoice)+', к получению '+money(w.collect);
}
// Счётчик и уведомление сохраняются в одной транзакции с результатом опроса.
// При откате считаем от прежнего снимка. Новая успешная сверка заменяет его целиком.
async function recordFailure(db,id,before,after,reason){
 const previous=before?.failures??0;
 after.failures=Math.min(previous+1,failureLimit);
 after.reason=isShipmentReason(reason)||reviewReasons.has(reason)?reason:'warehouse_unknown';
 if(previous===failureLimit-1)await alerts.enqueue(db,id,{kind:'change',source:'1С',parts:[alerts.shipmentWarning]});
}
async function record(db,o,before,after,accepted=true){
 if(!after)return;
 const changes=[];
 const previous=orderStatus(o);
 // При отказе сверки состава ордер виден менеджеру, но переход заказа
 // откладывается до приёма данных. Закрытые заказы не переоткрываем.
 if(accepted&&['new','confirmed','shipped'].includes(o.status)&&
    after.stage!==undefined&&(o.warehouse_status??null)!==after.stage){
  await db.query('UPDATE orders SET warehouse_status=$2,updated_at=now() WHERE id=$1',[o.id,after.stage]);
  o.warehouse_status=after.stage;
 }
 const current=orderStatus(o);
 if(!!before?.uncertain!==!!after.uncertain)changes.push({label:'Проверка отгрузки',
  from:before?.uncertain?'Требуется сверка':'',to:after.uncertain?'Требуется сверка':'Проверено'});
 const from=description(before),to=description(after);
 if(from!==to)changes.push({label:'Расходный ордер',from,to});
 if(!isDeepStrictEqual(before?.warning??null,after.warning)){
  changes.push({label:'Сверка сумм',from:amounts(before?.warning),to:amounts(after.warning)||'Расхождений нет'});
 }
 if(changes.length||previous!==current)await audit.record(db,o,null,{source:'onec',changes,from:previous,status:current,
  note:after.warning?'Проверьте счёт и сумму к получению':'Сверка документов 1С'});
 if(after.uncertain)await recordFailure(db,o.id,before,after,after.reason);
}
function report(id,before,s,cached=false){
 if(!s)return;
 // Сохраняем в журнале каждый сбой и первое успешное чтение после него.
 if(before&&!s.failures&&!before.failures&&isDeepStrictEqual(before.orders,s.orders)&&isDeepStrictEqual(before.warning,s.warning)&&
    before.stage===s.stage&&before.uncertain===s.uncertain)return;
 console.log('ut-order shipment',JSON.stringify({order:id,documents:s.orders?.length??null,warning:s.warning?.kind||null,
  stage:s.stage,uncertain:cached||s.uncertain,cached,failures:s.failures||0,reason:s.reason||null}));
}
module.exports={review,record,recordFailure,report,stage,tracks,linkOrder,samePaymentFields,paymentTerms,paymentReady,verifyPaymentReady};
