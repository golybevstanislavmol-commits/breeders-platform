// Склад и счёт имеют свои версии. Читаем их при полном опросе, даже если
// версия заказа не изменилась. Состояние ордера не означает оплату или доставку.
const {isDeepStrictEqual}=require('node:util');
const {readBill}=require('./shipmentBill');
const {number}=require('./simulator');
const {check,inspection}=require('./exchange');
const audit=require('../orderAudit');
const {rub}=require('../html');

async function review(o,j,x,io=inspection){
 const prior=j.prior||j.doc;
 check(x.Ref_Key===j.ref&&x.Number===j.number&&x.НомерПоДаннымКлиента===number(o.id)&&
  ['Организация_Key','Партнер_Key','Контрагент_Key','Склад_Key','Валюта_Key']
   .every(k=>x[k]===prior[k])&&!x.DeletionMark&&x.Posted&&x.DataVersion,
  'Проверьте проведение и привязку заказа 1С.');
 const [wh,bill]=await Promise.all([
  io.shipment?io.shipment(j.ref):Promise.resolve(io.warehouse(j.ref)).then(state=>({state,orders:[]})),
  readBill(x,io.invoice)
 ]);
 check(wh.state==='clear'||wh.state==='locked','Не удалось проверить расходные ордера в 1С.');
 const shipment={orders:wh.orders,warning:bill.warning,checkedAt:new Date().toISOString()};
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
async function record(db,o,before,after){
 if(!after)return;
 const changes=[];
 const from=description(before),to=description(after);
 if(from!==to)changes.push({label:'Расходный ордер',from,to});
 if(!isDeepStrictEqual(before?.warning??null,after.warning)){
  changes.push({label:'Сверка сумм',from:amounts(before?.warning),to:amounts(after.warning)||'Расхождений нет'});
 }
 if(changes.length)await audit.record(db,o,null,{source:'onec',changes,
  note:after.warning?'Проверьте счёт и сумму к получению':'Сверка документов 1С'});
}
function report(id,before,s){
 if(!s||before&&isDeepStrictEqual(before.orders,s.orders)&&isDeepStrictEqual(before.warning,s.warning))return;
 console.log('ut-order shipment',JSON.stringify({order:id,documents:s.orders.length,warning:s.warning?.kind||null}));
}
module.exports={review,record,report};
