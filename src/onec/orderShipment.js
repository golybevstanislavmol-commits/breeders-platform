// Склад и счёт имеют свои версии. Читаем их при полном опросе, даже если
// версия заказа не изменилась. Состояние ордера не означает оплату или доставку.
const {isDeepStrictEqual}=require('node:util');
const {readBill}=require('./shipmentBill');
const {number}=require('./simulator');
const {check,inspection,same}=require('./exchange');
const audit=require('../orderAudit');
const {rub}=require('../html');
const {orderStatus}=require('../orderStatus');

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

async function review(o,j,x,io=inspection){
 const prior=j.prior||j.doc;
 check(x.Ref_Key===j.ref&&x.Number===j.number&&x.НомерПоДаннымКлиента===number(o.id)&&
  ['Организация_Key','Партнер_Key','Контрагент_Key','Склад_Key','Валюта_Key']
   .every(k=>x[k]===prior[k])&&!x.DeletionMark&&x.Posted&&x.DataVersion,
  'Проверьте проведение и привязку заказа 1С.');
 const read=()=>io.shipment?io.shipment(j.ref,undefined,x.Товары):
  Promise.resolve(io.warehouse(j.ref)).then(state=>({state,orders:[]}));
 const [wh,bill]=await Promise.all([
  read(),
  readBill(x,io.invoice)
 ]);
 check(wh.state==='clear'||wh.state==='locked','Не удалось проверить расходные ордера в 1С.');
 const current=stage(wh);
 if((current==='shipped'||current==='partial')&&
    (current!==o.warehouse_status||x.DataVersion!==j.version)){
  const latest=await io.lookup(number(o.id));
  check(latest?.Ref_Key===x.Ref_Key&&latest.DataVersion===x.DataVersion&&latest.Posted&&!latest.DeletionMark,
   'Состав заказа изменился при проверке отгрузки. Дождитесь повторной сверки.');
 }
 if(current===null&&(o.warehouse_status||j.shipment?.orders?.some(t=>!t.deleted))){
  // Ордер мог быть заменён между запросами. Не снимаем этап и блокировку
  // по единственному пустому ответу.
  const again=await read();
  check(isDeepStrictEqual(wh,again),'Изменились расходные ордера. Дождитесь повторной сверки.');
 }
 const shipment={orders:wh.orders,warning:bill.warning,checkedAt:new Date().toISOString(),
  stage:current,uncertain:current===undefined};
 if(shipment.uncertain){
  // Полная отгрузка прежнего состава не подтверждает выдачу новых строк.
  shipment.stage=o.warehouse_status&&(x.DataVersion===j.version||same(x,prior))?o.warehouse_status:'warehouse';
 }
 return {shipment,warehouse:wh.state,invoice:bill.invoice};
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
}
function report(id,before,s){
 if(!s||before&&isDeepStrictEqual(before.orders,s.orders)&&isDeepStrictEqual(before.warning,s.warning)&&
    before.stage===s.stage&&before.uncertain===s.uncertain)return;
 console.log('ut-order shipment',JSON.stringify({order:id,documents:s.orders.length,warning:s.warning?.kind||null,
  stage:s.stage,uncertain:s.uncertain}));
}
module.exports={review,record,report,stage,tracks};
