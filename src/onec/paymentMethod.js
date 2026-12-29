// Одна команда на уже проведённые документы. Не проводит их повторно,
// не создаёт новый счёт и не участвует в распределении товара по складам.
const {check,Stop,fingerprint,paymentApi}=require('./exchange');
const queue=require('./queue');
const {number}=require('./simulator');
const {ref}=require('./identity');
const {validSettlement,readPayments}=require('./paymentRead');
const {readBill}=require('./shipmentBill');
const {dueKopecks}=require('../utPaymentView');
const {cents}=require('../money');
const {validOnecForm}=require('../paymentMethods');
const audit=require('../orderAudit');
const {facts,remaining,withMethod}=require('../deskPaymentChange');
const changed='Заказ изменился. Обновите карточку.';
const different='Документы 1С изменились. Смена оплаты остановлена.';
const billError='Не удалось однозначно определить действующий счёт 1С на сумму заказа.';
const balanceError='Остаток к оплате изменился или не подтверждён.';
const info='ДополнительнаяИнформацияПоДоставке';

async function enqueue(db,o,actor,choice,due){
 const {rows:[row]}=await db.query('SELECT * FROM ut_orders WHERE order_id=$1 FOR UPDATE',[o.id]);
 const job=row?.job;
 check(o.onec_auto&&job?.map?.retail&&job.dispatch&&job.posted&&!job.closed&&
   ['synced','done','error'].includes(row.state)&&job.ref===o.remote_ref&&job.version===o.remote_version&&
   ref(job.ref)&&job.version&&!o.cancel_request_id&&o.status!=='cancelled'&&Number.isSafeInteger(due)&&due>0,changed);
 if(o.payment_choice){
  check(row.state==='error'&&job.action==='payment'&&o.payment_choice.error&&
   job.paymentEdit?.details.payment===choice.payment,changed);
  job.paymentEdit.due=due;
  delete job.paymentEdit.readOnly;
  const {error,...original}=o.payment_choice;
  choice=original;
  job.paymentEdit.attempts=0;
 }else{
  check(job.action==='poll'&&o.details.payment!==choice.payment&&validOnecForm(choice.onecPaymentForm??''),changed);
  job.paymentEdit={due,details:withMethod(o,choice),revision:o.edit_revision};
  job.action='payment';
 }
 await db.query('UPDATE orders SET payment_choice=$2 WHERE id=$1',[o.id,choice]);
 await queue.enqueue(db,o.id,actor,job);
}

function assertLocal(o,job){
 const e=job.paymentEdit;
 check(o.onec_auto&&o.status!=='cancelled'&&!o.cancel_request_id&&o.payment_choice?.payment===e.details.payment&&
   e.revision===o.edit_revision&&job.hash===fingerprint(o)&&job.map?.retail&&job.dispatch&&job.posted&&!job.closed,changed);
}

async function outstanding(db,o,job,io){
 const key=ref(job.ref);
 const p=(await (io.readPayments||readPayments)([key])).get(key);
 check(validSettlement(p)&&!p.closed,balanceError);
 const proof=await facts(db,o.id);
 const due=remaining({...o,remote_ref:key,ut_payment:{...p,stale:false,checked_at:new Date()}},Number(proof.paid),proof);
 check(due>0&&due===job.paymentEdit.due,balanceError);
}

const form=d=>d.ФормаОплаты??'';
async function documents(io,o,job){
 const external=number(o.id);
 const x=await io.lookup(external);
 check(x&&x.Ref_Key===job.ref&&x.НомерПоДаннымКлиента===external&&job.doc.НомерПоДаннымКлиента===external&&
  x.Number&&x.Number===job.number&&x.Posted===true&&x.DeletionMark===false&&x.Статус!=='Закрыт'&&
  x.DataVersion&&Number.isFinite(x.СуммаДокумента)&&cents(x.СуммаДокумента)===dueKopecks(o)&&
  ['Склад_Key','Партнер_Key','Валюта_Key','Контрагент_Key','Организация_Key'].every(k=>x[k]===job.doc[k]),different);
 const rows=await (io.invoice.findActive||io.invoice.find)(x.Ref_Key);
 const {invoice,warning}=await readBill(x,{find:async()=>rows});
 if(warning?.kind==='mismatch'&&warning.collect!==null&&warning.collect!==warning.order)
  check(false,'Сумма к получению курьером отличается от суммы заказа. Сверьте инструкцию курьеру и счёт в 1С.');
 check(invoice&&!warning,billError);
 const b=rows.find(t=>t.Ref_Key===invoice.ref);
 const old=job.invoice?.ref;
 if(old&&old!==invoice.ref){
  const prior=rows.find(t=>t.Ref_Key===old)??await io.invoice.byId(old);
  check(prior===null||prior?.Ref_Key===old&&(prior.DeletionMark===true||prior.Аннулирован===true),billError);
 }
 check(validOnecForm(form(x))&&validOnecForm(form(b)),different);
 return {x,b,invoice};
}

// Меняем только известные строки прежнего способа. Текст от клиента
// после «Комментарий» или «Для курьера» в шаблон не попадает.
function plan(o,job,{x,b,invoice}){
 const edit=job.paymentEdit;
 const desired=edit.details.onecPaymentForm??'';
 check(validOnecForm(desired)&&x.DataVersion===job.version&&form(x)===form(job.doc)&&
  (form(b)===form(x)||form(b)===desired),different);
 const patch={ФормаОплаты:desired};
 for(const [key,delivery] of [['Комментарий',false],[info,true]]){
  const updated=require('./paymentNotes').paymentNotes(x[key],o.details,edit.details,delivery);
  if(updated!==x[key])patch[key]=updated;
 }
 if(edit.details.onecNotes){
  edit.details.onecNotes=require('./incomingNotes').fromDocument(
   {...o,details:edit.details},{...x,...patch}).onecNotes;
 }
 return {patch,bill:invoice.ref,billVersion:invoice.version,previous:form(b)};
}
function matches(x,patch){
 return Object.keys(patch).every(k=>k==='ФормаОплаты'?form(x)===patch[k]:x[k]===patch[k]);
}

async function finish(db,row,result){
 const {order_id:id,job}=row;
 const {o,row:current}=await queue.locked(db,id);
 check(current.state==='working'&&current.job.action==='payment',changed);
 assertLocal(o,job);
 const {details,plan:{patch}}=job.paymentEdit;
 const {rows:[saved]}=await db.query(`UPDATE orders SET details=$2,payment_choice=NULL,
  edit_revision=edit_revision+1,updated_at=now() WHERE id=$1 RETURNING *`,[id,details]);
 await require('../payments/orderLinks').methodChanged(db,id);
 await audit.record(db,o,row.actor,{source:'onec',note:audit.siteEditConfirmation,changes:audit.diff(o,saved)});
 const next={...job,action:'poll',doc:{...job.doc,...patch},hash:fingerprint(saved),
  version:result.x.DataVersion,invoice:result.invoice};
 delete next.paymentEdit;
 // Параллельные изменения других полей УТ должен увидеть входящий обмен.
 if(require('./incoming').eligible(saved,next))next.forceRead='refresh';
 if(next.shipment)next.shipment={...next.shipment,paymentReady:false};
 await db.query(`UPDATE ut_orders SET state='synced',job=$2,observed_version=NULL,
  error=NULL,due=now(),updated_at=now() WHERE order_id=$1`,[id,next]);
}

async function failure(db,row,err){
 const {order_id:id,job}=row,e=job.paymentEdit;
 const {o,row:current}=await queue.locked(db,id);
 if(current.state!=='working'||current.job.action!=='payment')return;
 if(e.readOnly){
  // После остановки записи фоновая проверка может только завершить уже
  // подтверждённое изменение. Новый PATCH требует свежего выбора сотрудника.
  await db.query(`UPDATE ut_orders SET state='error',due=now()+interval '5 minutes',
    updated_at=now() WHERE order_id=$1`,[id]);
  return;
 }
 const message=err instanceof Stop?err.message:'Не удалось подтвердить изменение в 1С.';
 const retry=!(err instanceof Stop)&&(e.attempts||0)<2;
 if(retry)e.attempts=(e.attempts||0)+1;
 else{
  // После возможной записи сохраняем команду до подтверждения обоих документов.
  // До первой записи можно безопасно вернуться к обычному опросу.
  if(!e.started){
   delete job.paymentEdit;
   job.action='poll';
   if(job.shipment)job.shipment={...job.shipment,paymentReady:false};
  }
  if(e.started)e.readOnly=true;
  const pending=e.started?{...o.payment_choice,error:message}:null;
  await db.query('UPDATE orders SET payment_choice=$2 WHERE id=$1',[id,pending]);
 }
 await db.query(`UPDATE ut_orders SET state=$2,job=$3,error=$4,updated_at=now(),
   due=now()+interval '30 seconds' WHERE order_id=$1`,[id,retry?'queued':'error',job,retry?null:'Смена оплаты. '+message]);
}

async function run(db,inTx,row,io=paymentApi){
 const {order_id:id,job}=row,e=job.paymentEdit;
 async function checkpoint(){
  e.started=true;
  const res=await db.query(`UPDATE ut_orders SET job=$2 WHERE order_id=$1 AND state='working'
    AND job->>'action'='payment'`,[id,job]);
  check(res.rowCount===1,changed);
 }
 try{
  const {rows:[o]}=await db.query('SELECT * FROM orders WHERE id=$1',[id]);
  assertLocal(o,job);
  let result=await documents(io,o,job);
  if(!e.plan)e.plan=plan(o,job,result);
  const {patch,bill,billVersion,previous}=e.plan;
  const target={ФормаОплаты:patch.ФормаОплаты};
  const checkBill=()=>check(result.invoice.ref===bill&&
    (matches(result.b,target)||result.invoice.version===billVersion&&form(result.b)===previous),different);
  checkBill();
  // После потери ответа сначала читаем оба документа. Если уже записано,
  // повторный PATCH не нужен. С другой версией исходные поля не затираем.
  if(e.readOnly){
   check(matches(result.x,patch)&&matches(result.b,target),different);
   await inTx(tx=>finish(tx,row,result));
   return;
  }
  if(!e.started)await outstanding(db,o,job,io);
  if(!matches(result.x,patch)){
   check(result.x.DataVersion===job.version&&form(result.x)===form(job.doc),different);
   if(e.started)await outstanding(db,o,job,io);
   await checkpoint();
   const changes={...patch};
   if(matches(result.x,target))delete changes.ФормаОплаты;
   await io.patch(job.ref,changes,result.x['odata.etag']);
   result=await documents(io,o,job);
   checkBill();
  }
  check(matches(result.x,patch),different);
  if(!matches(result.b,target)){
   await outstanding(db,o,job,io);
   await checkpoint();
   await io.invoice.patch(bill,target,result.b['odata.etag']);
   result=await documents(io,o,job);
  }
  check(result.invoice.ref===bill&&matches(result.x,patch)&&matches(result.b,target),different);
  await inTx(tx=>finish(tx,row,result));
 }catch(err){
  await inTx(tx=>failure(tx,row,err));
 }
}

module.exports={enqueue,run};
