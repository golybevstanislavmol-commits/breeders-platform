const {exchange,Stop,check,checkWarehouse,fingerprint,draft,inspection}=require('./exchange');
const warehouse=require('./warehouse');
const {observe}=require('./orderWatch');
const incoming=require('./incoming');
const shipment=require('./orderShipment');
const {writeBlock}=require('./shipmentBill');
const {lineKey,ref,variant}=require('./identity');
const intake=require('./intake');
const clients=require('./newClient');
const {award}=require('../points');
const {randomUUID}=require('node:crypto');
const audit=require('../orderAudit');
const cancelPayment=require('../cancelPayment');
const onlineEdit=require('./onlineEdit');
const {onReceipt,requiresPaymentReview}=require('../paymentMethods');

async function enqueue(db,id,actor,job){
 await db.query(`INSERT INTO ut_orders(order_id,state,actor,job) VALUES ($1,'queued',$2,$3)
 ON CONFLICT (order_id) DO UPDATE SET state='queued',job=excluded.job,actor=excluded.actor,
 updated_at=now(),due=now(),error=NULL`,[id,actor,job]);
}
async function locked(db,id){
 const o=(await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE',[id])).rows[0];
 check(o&&String(o.details?.version)!=='2','Заказ не найден');
 const row=(await db.query('SELECT * FROM ut_orders WHERE order_id=$1 FOR UPDATE',[id])).rows[0];
 return {o,row};
}
// Reuse only a completed mapping for this account, pickup address and payment method.
async function previous(db,o){
 if(o.details?.method!=='pickup'||!o.details.point)return null;
 const {rows}=await db.query(`SELECT DISTINCT u.job->'map' AS mapping
 FROM ut_orders u JOIN orders prior ON prior.id=u.order_id
 WHERE prior.details->>'version' IS DISTINCT FROM '2' AND prior.user_id=$1 AND prior.id<>$2 AND prior.status<>'cancelled'
 AND prior.details->>'method'='pickup' AND prior.details->>'point'=$3
 AND u.job->'map'->>'retail' IS DISTINCT FROM 'true' AND prior.details->>'payment'=$4 AND u.state IN ('synced','done') AND u.job->>'ref' IS NOT NULL LIMIT 2`,
 [o.user_id,o.id,o.details.point,o.details.payment]);
 return rows.length===1?rows[0].mapping:null;
}
async function automatic(db,o,actor){
 if(String(o.details?.version)==='2'||!o.onec_auto||!intake.enabled()||!['new','confirmed'].includes(o.status))return;
 const hold=reason=>db.query('UPDATE orders SET onec_review=$2 WHERE id=$1',[o.id,reason]);
 if(intake.retail()){
  if((await db.query('SELECT FROM ut_orders WHERE order_id=$1',[o.id])).rowCount)return;
  const reason=await intake.review(db,o);
  if(reason)return hold(reason);
  await hold(null);
  const seriesStatus=14; // В УТ серия заполнена в строке заказа к отгрузке.
  return enqueue(db,o.id,actor,{action:'prepare',dispatch:true,seriesStatus,hash:fingerprint(o),map:intake.retailMap(o.details)});
 }
 if(o.status!=='confirmed')return;
 const prior=await previous(db,o);
 const map=prior||await clients.candidate(db,o);
 if(!map||map.warehouse!==intake.warehouseFor(o.details.orderWarehouse||o.details.point))return hold('Проверьте связь с партнёром, контрагентом и складом.');
 await hold(null);
 await enqueue(db,o.id,actor,{action:'prepare',newClient:!prior,hash:fingerprint(o),map});
}
function uniqueLines(doc){
 check(new Set(doc.Товары.map(lineKey)).size===doc.Товары.length,'Объедините повторяющиеся позиции');
}
function alignRevision(job,o,doc,revision){
 const old=job.doc;
 uniqueLines(doc);
 check(job.hash===fingerprint(o)&&['Соглашение_Key','Организация_Key','Валюта_Key','Склад_Key','Партнер_Key','Контрагент_Key','НомерПоДаннымКлиента']
  .every(k=>old[k]===doc[k]),'Изменились условия заказа');
 // Сохраняем реквизиты исходного документа, даже если за это время сменился менеджер.
 const fields=['Менеджер_Key','БанковскийСчет_Key','БанковскийСчетКонтрагента_Key','ФормаОплаты','Date','ДатаСогласования'];
 if(!revision.details)fields.push('АдресДоставки','Комментарий');
 if(job.map.retail)for(const key of fields){
  if(Object.hasOwn(old,key))doc[key]=old[key];
  else delete doc[key];
 }
 if(o.onec_manager_ref){
  check(old.Менеджер_Key===o.onec_manager_ref,'Проверьте менеджера исходного заказа 1С');
  doc.Менеджер_Key=old.Менеджер_Key;
 }
 const move=revision.details?.method==='courier'&&revision.details.date!==o.details.date;
 if(!move)doc.ДатаОтгрузки=old.ДатаОтгрузки;
 let next=Math.max(...old.Товары.map(t=>Number(t.КлючСвязи)));
 for(const t of doc.Товары){
  const before=old.Товары.find(v=>!v.Отменено&&lineKey(v)===lineKey(t));
  t.КлючСвязи=before?.КлючСвязи||String(++next);
  t.ИдентификаторСтроки=before?.ИдентификаторСтроки||t.ИдентификаторСтроки;
  t.ДатаОтгрузки=doc.ДатаОтгрузки;
 }
 doc.ЭтапыГрафикаОплаты=[{...old.ЭтапыГрафикаОплаты[0],СуммаПлатежа:doc.СуммаДокумента,
  ...(move?{ДатаОтгрузки:doc.ДатаОтгрузки,ДатаПлатежа:doc.ДатаОтгрузки}:{})}];
 require('./incomingNotes').alignNotes(job,o,doc,revision);
}
function checkWritable(job){
 checkWarehouse(job.warehouse,job.ref);
 const block=writeBlock(job.shipment);
 check(!block,block);
}
async function checkOnlineEdit(db,o,job,revision){
 if(o.details?.payment!=='online')return;
 const reason=await onlineEdit.currentReason(db,o,job,revision);
 check(!reason,reason,{editPayment:true});
}
async function reviewRevision(db,o,job,revision){
 check(intake.enabled()&&intake.retail()&&o.onec_auto&&job.map?.retail&&job.posted&&job.remote==='КОбеспечению'&&
  ['new','confirmed'].includes(o.status)&&!o.cancel_request_id&&job.hash===fingerprint(o),'Сначала сверьте заказ с 1С');
 checkWritable(job);
 check(o.details.payment===revision.details?.payment,'Измените оплату отдельно в карточке заказа.');
 check(revision.total>o.points_used&&revision.details&&(o.details.payment==='online'||
  [o.details,revision.details].every(d=>!d.payment_review&&onReceipt(d.payment))),
  'Проверьте оплату при получении и сумму после списания баллов.');
 await checkOnlineEdit(db,o,job,revision);
 check(o.details.method===revision.details.method,'В проведённом заказе нельзя менять способ получения.');
 const reason=await intake.review(db,{...o,...revision});
 check(!reason,reason);
 check(intake.retailMap(revision.details).warehouse===job.map.warehouse,'В проведённом заказе нельзя менять склад.');
}
async function deskRevision(db,o,actor,revision){
 const {rows:[row]}=await db.query('SELECT * FROM ut_orders WHERE order_id=$1 FOR UPDATE',[o.id]);
 check(row?.state==='synced'&&row.job.action==='poll'&&o.remote_ref&&o.remote_version&&
  row.job.ref===o.remote_ref&&row.job.version===o.remote_version,'Обновите заказ и проверьте состояние обмена.');
 await reviewRevision(db,o,row.job,revision);
 await enqueue(db,o.id,actor,{...row.job,action:'prepareEdit',revision,editActor:actor});
}
// Ранее очередь отклоняла дефицит до PATCH. Повтор только вручную,
// для исходного автора, главного менеджера или администратора.
async function refusedEdit(db,o,user){
 if(o.exchange!=='error'||o.exchange_error!=='Недостаточно свободного товара или уже началась отгрузка'||
  !intake.enabled()||!intake.retail()||!o.onec_auto||o.cancel_request_id||!['new','confirmed'].includes(o.status))return;
 const {rows:[row]}=await db.query("SELECT job FROM ut_orders WHERE order_id=$1 AND state='error' AND error=$2",[o.id,o.exchange_error]);
 const j=row?.job;
 if(!j?.map?.retail||j.action!=='edit'||!j.editActor||j.editAttempted||!j.prior||!j.revision?.details||
   !j.ref||!j.version||j.ref!==o.remote_ref||j.version!==o.remote_version||!j.posted||j.remote!=='КОбеспечению'||
   j.warehouse!=='clear'||j.hash!==fingerprint(o)||
   !(user.is_admin||require('../department').isLead(user)||user.id===j.editActor))return;
 return j;
}
async function retryEdit(db,o,user){
 const job=await refusedEdit(db,o,user);
 check(job,'Повторная отправка недоступна. Обновите заказ.');
 await reviewRevision(db,o,job,job.revision);
 await enqueue(db,o.id,user.id,{...job,doc:job.prior,names:job.priorNames,prior:null,priorNames:null,action:'prepareEdit'});
}
async function plan(pool,id,body){
 const o=(await pool.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
 check(o?.status==='confirmed'&&String(o.details?.version)!=='2','Сначала подтвердите заказ');
 const row=(await pool.query('SELECT * FROM ut_orders WHERE order_id=$1',[id])).rows[0];
 check(!row||row.state==='synced'&&row.job.posted&&row.job.remote==='КОбеспечению','Проверьте состояние обмена');
 const map=row?.job.map||{partner:body.partner,party:body.party,warehouse:body.warehouse};
 let revision=null;
 if(row){
  checkWritable(row.job);
  await checkOnlineEdit(pool,o,row.job,{});
  check(!o.details?.offer,'Изменение количества по акции недоступно. Повторите заказ с актуальными ценами.');
  checkWarehouse(await warehouse.inspect(row.job.ref),row.job.ref);
  const items=o.items.map((t,i)=>({...t,qty:Number(body['qty'+i])}));
  if(body.add){
   const p=(await pool.query('SELECT * FROM products WHERE active AND price>0 AND (in_stock OR $2) AND id=$1',[Number(body.add),!!map.retail])).rows[0];
   check(p&&!items.some(t=>t.product_id===p.id),'Проверьте код товара или измените количество существующей строки');
   items.push({product_id:p.id,qty:Number(body.count),price:p.price,name:p.brand+' — '+p.name+(p.pack?' ('+p.pack+')':'')});
  }
  check(items.every(t=>Number.isSafeInteger(t.qty)&&t.qty>=0&&t.qty<=999),'Неверное количество');
  const total=require('../money').totalFor(items);
  check(total>o.points_used&&total<=2147483647,'Проверьте сумму с учётом баллов');
  revision={items:items.filter(t=>t.qty),total};
 }
 const prepared=await draft(pool,id,map,process.env,undefined,revision);
 check(prepared.duplicate===!!row,'Номер 1С не соответствует привязке');
 const doc=prepared.doc;
 if(row)alignRevision(row.job,o,doc,revision);
 else uniqueLines(doc);
 return {...row?.job,...prepared,prior:row?.job.doc,priorNames:row?.job.names,map,hash:fingerprint(o),action:row?'edit':'create',revision,
  names:(revision||o).items.map(t=>t.name),id,token:randomUUID(),expires:Date.now()+300000};
}
async function confirm(db,job,actor){
 const {o,row}=await locked(db,job.id);
 const locks=require('../orderEditLocks');
 const editor=await locks.current(db,o.id);
 if(editor)throw new Stop(locks.busy(editor));
 check(job.expires>Date.now()&&o.status==='confirmed'&&job.hash===fingerprint(o)&&
  (job.action==='create'?!row:row?.state==='synced'&&row.job.version===job.version&&row.job.ref===job.ref),'Заказ изменён или истекло время проверки');
 if(row){
  checkWritable(row.job);
  await checkOnlineEdit(db,o,row.job,job.revision);
 }
 await enqueue(db,o.id,actor,job);
}
async function cancel(db,o,actor,{verifyPayment=false,note}={}){
 check(String(o.details?.version)!=='2','Заказ не найден');
 check(o.delivery_status!=='courier','Уточните статус у курьера перед отменой заказа.');
 const row=(await db.query('SELECT * FROM ut_orders WHERE order_id=$1 FOR UPDATE',[o.id])).rows[0];
 if(!row)return false;
 check((o.status==='confirmed'||o.status==='new'&&row.job.map?.retail)&&row.state==='synced'&&row.job.hash===fingerprint(o)&&row.job.remote==='КОбеспечению','Сначала сверьте заказ с 1С');
 checkWritable(row.job);
 const job={...row.job,action:'cancel'};
 if(verifyPayment)job.cancelCheck={actor,note};
 await enqueue(db,o.id,actor,job);
 return true;
}
// До первой попытки записи можно безопасно заменить отмену запросом.
// Повтор сверки после этого только читает документ.
async function requestReview(db,id,job){
 const {o,row}=await locked(db,id);
 check(!o.cancel_request_id&&row?.state==='working'&&row.job.action==='cancel'&&
  !row.job.cancelAttempted&&row.job.ref===job.ref&&row.job.version===job.version&&
  row.job.hash===fingerprint(o),'Обновите заказ перед проверкой отмены.');
 const {cancelCheck,...prior}=row.job;
 await cancelPayment.request(db,o,cancelCheck.actor,
  'Не удалось подтвердить отсутствие оплаты. '+cancelCheck.note);
 await db.query(`UPDATE ut_orders SET state='synced',job=$2,error=NULL,updated_at=now(),due=now()
    WHERE order_id=$1`,[id,{...prior,action:'poll'}]);
 await db.query('UPDATE ut_payment_snapshots SET stale=true,next_check=now() WHERE ref=$1',[job.ref]);
}
async function finish(db,id,job,result,review){
 const {o,row}=await locked(db,id);
 check(job.hash===fingerprint(o),'Состав заказа изменён на сайте');
 if(result.closed&&o.delivery_status==='courier')throw new Stop('Перед отменой заказа уточните статус у курьера.');
 if(result.closed&&job.action!=='cancel'&&(o.points_used||o.cancel_request_id||o.details?.payment_review||requiresPaymentReview(o.details?.payment))){
  throw new Stop('Заказ закрыт в 1С. Администратору нужно проверить оплату и баллы перед отменой.');
 }
 if(result.closed&&(o.status==='confirmed'||o.status==='new'&&job.map?.retail)){
  await db.query("UPDATE orders SET status='cancelled',updated_at=now() WHERE id=$1",[id]);
  await audit.record(db,o,job.action==='cancel'?row.actor:null,{status:'cancelled',source:'onec',note:'Отмена подтверждена в 1С'});
  if(o.points_used)await award(db,{userId:o.user_id,amount:o.points_used,reason:'refund',refType:'order',refId:id,comment:'Отмена заказа №'+id});
 }else if(result.closed&&o.status!=='cancelled')throw new Stop('Отмена после отгрузки требует проверки');
 else if(job.action==='edit'&&job.revision){
  const actor=job.editActor||row.actor;
  const {items,total,address,details,comment}={...o,...job.revision};
  const {rows:[updated]}=await db.query(`UPDATE orders SET items=$2,total=$3,address=$4,details=$5,comment=$6,
    edit_revision=edit_revision+1,updated_at=now() WHERE id=$1 RETURNING *`,
    [id,JSON.stringify(items),total,address,details,comment]);
  await audit.record(db,o,actor,{source:'onec',note:audit.siteEditConfirmation,changes:audit.diff(o,updated)});
  if(o.details.payment==='online')
   await db.query('UPDATE ut_payment_snapshots SET stale=true,next_check=now() WHERE ref=$1',[job.ref]);
  if(job.editActor)await require('../orderDraft').clear(db,id,actor);
  Object.assign(o,updated);
 }
 if(result.division&&job.action==='create'){
  const {rows:[updated]}=await db.query('UPDATE orders SET details=$2,updated_at=now() WHERE id=$1 RETURNING *',
   [id,{...o.details,division:result.division}]);
  await audit.record(db,o,null,{source:'onec',note:'Получено подразделение из 1С',changes:audit.diff(o,updated)});
  Object.assign(o,updated);
 }
 const saved={...job,...result,invoiceStep:null,orderCheckpoint:null,prior:null,priorNames:null,revision:null,editActor:null,editAttempted:false,action:'poll',hash:fingerprint(o)};
 delete saved.division;
 delete saved.pointRetry;
 delete saved.pickupDivision;
 delete saved.cancelCheck;
 delete saved.cancelAttempted;
 delete saved.cancelPostAttempted;
 delete saved.editPostVersion;
 if(result.shipment)await shipment.record(db,o,job.shipment,result.shipment);
 if(result.closed||job.action!=='poll')delete saved.shipment;
 if(saved.shipment&&o.details?.sberLink===true)
  saved.shipment={...saved.shipment,paymentReady:shipment.paymentReady(o,saved,review)};
 delete saved.seriesChoices;
 delete saved.offerRounding;
 delete saved.offerGift;
 if(['create','edit','cancel'].includes(job.action)){
  delete saved.seriesWarning;
  if(o.series_alert)await db.query('UPDATE orders SET series_alert=NULL WHERE id=$1',[id]);
 }
 await db.query("UPDATE ut_orders SET state=$2,job=$3,observed_version=NULL,updated_at=now(),due=now()+interval '5 minutes',error=NULL WHERE order_id=$1",
 [id,result.closed||o.status==='delivered'?'done':'synced',saved]);
}

// В уведомление передаём только отказавшую строку, без шапки заказа и контактов.
function seriesAlert(o,row,e){
 const {job}=row,edit=job.action==='edit';
 const alert={actor:job.editActor||row.actor||o.created_by,at:new Date().toISOString(),message:e.message,edit};
 if(!e.seriesKey||!Number.isFinite(e.available))return alert;
 const i=job.doc.Товары.findIndex(t=>lineKey(t)===e.seriesKey);
 const t=job.doc.Товары[i],p=(job.revision?.items||o.items)[i];
 const details=job.revision?.details||o.details||{};
 const store=require('./orderRouting').warehouse(details);
 if(!t||!Number.isSafeInteger(p?.product_id)||!Array.isArray(p.seriesChoice)||
    !p.seriesChoice.every(l=>ref(l?.id)&&Number.isSafeInteger(l.packs)&&l.packs>0)||
    !require('../cities').stores.includes(store))return alert;
 const units=t.Количество/t.КоличествоУпаковок;
 const item=ref(t.Номенклатура_Key),v=variant(t.Характеристика_Key),wh=ref(t.Склад_Key);
 if(!item||!v||!wh||!Number.isSafeInteger(units)||units<=0)return alert;
 return {...alert,productId:p.product_id,sku:p.sku||'',name:p.name||'',qty:p.qty,
  choice:p.seriesChoice.map(({id,packs,label})=>({id,packs,label:label||''})),
  store,date:require('../delivery/runs').validDay(details.date)?details.date:'',
  units,available:e.available,lots:e.lots,item,variant:v,warehouse:wh};
}

// Возвращаем доступ к редактированию только при отказе до записи заказа.
// После любой попытки POST/PATCH остаётся обычная ручная сверка с 1С.
async function refuseSeries(db,id,e){
 const {o,row}=await locked(db,id);
 const job=row?.job,{message}=e;
 if(row?.state!=='working'||!job.map?.retail||job.hash!==fingerprint(o)||job.orderCheckpoint)return false;
 if(job.action==='create'&&!job.attempted&&!job.ref){
  await db.query('UPDATE orders SET onec_review=$2,series_alert=$3 WHERE id=$1',[id,message,seriesAlert(o,row,e)]);
  await db.query('DELETE FROM ut_orders WHERE order_id=$1',[id]);
  return true;
 }
 if(job.action!=='edit'||job.editAttempted||!job.prior||!job.ref||!job.version)return false;
 const prior={...job,action:'poll',doc:job.prior,names:job.priorNames,seriesWarning:message,
  prior:null,priorNames:null,revision:null,editActor:null,editAttempted:false};
 delete prior.seriesChoices;
 await db.query('UPDATE orders SET series_alert=$2 WHERE id=$1',[id,seriesAlert(o,row,e)]);
 await db.query("UPDATE ut_orders SET state='synced',job=$2,error=NULL,updated_at=now(),due=now()+interval '5 minutes' WHERE order_id=$1",
  [id,prior]);
 return true;
}
// Session lock spans network calls. Durable attempt marker survives a lost response.
async function tick(pool,inTx,io){
 const client=await pool.connect();
 let held=false;
 try{
  held=(await client.query('SELECT pg_try_advisory_lock(810153,1) ok')).rows[0].ok;
  if(!held)return;
  // При старой ошибке подразделения меняем тип задания до сетевых запросов.
  // После сбоя или ручного повтора возможен только опрос, без повторного create.
  const row=(await client.query(`UPDATE ut_orders SET state='working',updated_at=now(),
    job=CASE WHEN state='error' AND job->>'action'='create' THEN jsonb_set(job,'{action}','"recoverDivision"') ELSE job END
    WHERE order_id=(
    SELECT order_id FROM ut_orders WHERE
    EXISTS(SELECT FROM orders o WHERE o.id=ut_orders.order_id AND o.details->>'version' IS DISTINCT FROM '2') AND
    ((state IN ('queued','working','synced') AND due<=now()) OR
     (state='error' AND due<=now() AND job->>'action'='payment' AND job->'paymentEdit'->>'readOnly'='true') OR
     (state='error' AND error=$1 AND job->>'action'='create' AND job->>'attempted'='true'
      AND job->>'ref' IS NULL AND job->>'orderCheckpoint' IS NULL AND job->>'invoiceStep' IS NULL
      AND job->>'dispatch'='true' AND job->'map'->>'retail'='true' AND job->>'seriesStatus'='14'))
    AND (state NOT IN ('synced','error') OR NOT EXISTS(SELECT FROM order_edit_locks l WHERE l.order_id=ut_orders.order_id AND l.expires_at>now()))
    ORDER BY (state='synced'),due LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,[incoming.divisionError])).rows[0];
  if(!row)return;
  const {order_id:id,job}=row;
  if(job.action==='payment'){
   await require('./paymentMethod').run(client,inTx,row,io);
   return;
  }
  let review;
  try{
   const o=(await client.query('SELECT * FROM orders WHERE id=$1',[id])).rows[0];
   check(job.hash===fingerprint(o)&&(job.action==='poll'||o.status==='confirmed'||o.status==='new'&&job.map?.retail),'Заказ изменился на сайте');
   if(job.action==='recoverDivision'){
    const remote=await incoming.recover(o,job,io);
    await inTx(db=>incoming.apply(db,row,o,remote));
    console.log('ut-order recovered',JSON.stringify({order:id,stage:remote.base.shipment.stage}));
    return;
   }
   // Если УТ уже изменила заказ, не готовим даже точку доставки для старой правки.
   // Для исходящей записи exchange дополнительно проверит версию перед PATCH.
   let current;
   const canImport=incoming.eligible(o,job);
   const watchShipment=shipment.tracks(o,job);
   if(canImport||watchShipment){
    current=await (io||inspection).lookup(require('./simulator').number(id));
    if(current&&((canImport&&current.Статус!=='Закрыт')||(watchShipment&&current.СуммаДокумента>0))){
     await observe(row,current,inTx);
     review=await shipment.review(o,job,current,io);
     if(canImport&&current.Статус!=='Закрыт'&&(job.forceRead||current.DataVersion!==job.version||
        !review.invoice||review.invoice.ref!==job.invoice.ref||
        review.invoice.version!==job.invoice.version||review.invoice.number!==job.invoice.number)){
      // Для оплаты по ссылке входящие изменения принимаем только при опросе.
      // Сначала снимаем с отправки правку, которая ещё не ушла в УТ.
      check(job.action==='poll'||o.details?.payment!=='online',
       'Заказ или счёт изменён в 1С. Обновите заказ после сверки.',{editPayment:true});
      const remote=await incoming.prepare(o,job,current,io,review);
      await inTx(db=>incoming.apply(db,row,o,remote));
      console.log('ut-order incoming',JSON.stringify({order:id,conflict:job.action!=='poll'||job.forceRead==='conflict',
       invoiceReplaced:review.invoice.ref!==job.invoice.ref,division:!!remote.division,fulfillment:!!remote.supply}));
      shipment.report(id,job.shipment,review.shipment);
      return;
     }
     // Только опрос использует сохранённый результат. Перед записью
     // штатная проверка блокировки выполняется заново.
     if(job.action!=='poll'){
      checkWritable({...review,ref:job.ref});
      review=null;
     }
    }
   }
   // Задержка до первой фиксации номера, включая время в очереди.
   // Повторные сверки и оформление счёта не должны давать новую метрику.
   let awaitingNumber=!!o.created_by && !job.number;
   function recordNumber(number){
    if(!awaitingNumber||job.action!=='create'||typeof number!=='string'||!number.trim())return;
    awaitingNumber=false;
    const ms=Date.now()-new Date(o.created_at).getTime();
    if(ms>=0)console.log('ut-order number',JSON.stringify({ms}));
   }
   const save=async patch=>{
    // Последняя проверка до фиксации попытки и POST. Выполняется также
    // при восстановлении задания после перезапуска между prepare и create.
    if(patch.attempted&&job.pointRetry){
     const current=await require('./retailDelivery').resolve(client,o.details,job.map,io?.read||inspection.read,null,{createdBy:o.created_by});
     check(current&&['ТочкаДоставки_Key','ЗонаДоставки_Key','АдресДоставки'].every(k=>current[k]&&current[k]===patch.doc[k]),
      'Выбранная точка доставки изменилась. Сверьте заказ в 1С.');
     await require('./deliveryRetry').guard(o,patch.doc.Товары,io?.read);
    }
    Object.assign(job,patch);
    await client.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[id,job]);
    recordNumber(patch.number);
   };
   // Ручной план или возобновление после подготовки без попытки записи.
   if(job.action==='create'&&!job.attempted&&o.onec_manager_id){
    const manager=await require('./managerLinks').resolve(client,o,io?.read);
    check(manager&&manager.Менеджер_Key===job.doc.Менеджер_Key,'Проверьте привязку выбранного менеджера к 1С');
   }
   const verifyEdit=o.details?.payment==='online'&&['prepareEdit','edit'].includes(job.action)?async amount=>{
    let unpaid=false;
    try{unpaid=await onlineEdit.verify(client,o,job,amount,io?.readPayments)}catch{}
    check(unpaid,'Изменение заказа остановлено. Проверьте оплату в 1С и банковские операции.',{editPayment:true});
   }:null;
   if(job.action==='edit'&&verifyEdit&&!job.editAttempted&&!job.orderCheckpoint)
    await checkOnlineEdit(client,o,job,job.revision);
   if(job.action==='prepareEdit'){
    if(!require('./retailAccount').configured())await require('./retailAccount').refresh();
    await reviewRevision(client,o,job,job.revision);
    const map={...job.map};
    if(map.pointChoice&&job.revision.details){
     const {pointAddress}=require('./retailDelivery');
     if(pointAddress(o.details)!==pointAddress(job.revision.details))delete map.pointChoice;
    }
    const prepared=await draft(client,id,map,process.env,io?.read,job.revision,null,{job,io,original:o,verifyEdit});
    check(prepared.duplicate===true,'Не найден номер исходного заказа 1С');
    alignRevision(job,o,prepared.doc,job.revision);
    await save({map,doc:prepared.doc,seriesChoices:prepared.seriesChoices,seriesWarning:null,
     offerRounding:prepared.offerRounding||null,offerGift:prepared.offerGift||null,
     prior:job.doc,priorNames:job.names,names:job.revision.items.map(t=>t.name),action:'edit'});
   }
   if(job.action==='prepare'){
    if(job.map?.retail){
     if(!require('./retailAccount').configured())await require('./retailAccount').refresh();
     const reason=await intake.review(client,o);
     check(intake.retail()&&o.onec_auto&&!reason,reason||'Розничная отправка отключена');
    }
    const resolve=job.newClient?async order=>{
     check(job.hash===fingerprint(order),'Изменился заказ');
     const allowed=await clients.candidate(client,order);
     check(allowed?.warehouse===job.map.warehouse,'Проверьте настройки создания клиента и склад');
     return clients.provision(client,order,io?.read,io?.insert);
    }:null;
    const prepared=await draft(client,id,job.map,process.env,io?.read,null,resolve,{job,io});
    check(prepared.hash===job.hash&&!prepared.duplicate,'Изменены данные или номер уже существует');
    await save({...prepared,map:job.map,names:o.items.map(i=>i.name),action:'create'});
   }
   const poll=review?{...(io||inspection),warehouse:async()=>review.warehouse}:io;
   const verifyCancel=()=>cancelPayment.verify(client,o,job,io?.readPayments);
   const result=await exchange(job,save,poll,x=>observe(row,x,inTx),job.action==='poll'?current:undefined,verifyCancel,verifyEdit);
   if(review)result.shipment=review.shipment;
   await inTx(db=>finish(db,id,job,result,review));
   recordNumber(result.number);
   shipment.report(id,job.shipment,result.shipment);
  }catch(e){
   if(e instanceof Stop&&e.cancelReview&&job.cancelCheck&&!job.cancelAttempted){
    await inTx(db=>requestReview(db,id,job));
    return;
   }
   if(e instanceof Stop&&e.manualSeries&&await inTx(db=>refuseSeries(db,id,e)))return;
   if(e instanceof Stop&&e.editPayment&&!job.editAttempted&&!job.orderCheckpoint){
    // Оплата могла поступить после открытия формы. Отбрасываем задание
    // записи, оставляя черновик и ставя на сверку только исходный заказ.
    await inTx(async db=>{
     const {o}=await locked(db,id);
     const prior={...job,action:'poll',doc:job.prior||job.doc,names:job.priorNames||job.names,
      prior:null,priorNames:null,revision:null,editActor:null,editAttempted:false};
     delete prior.seriesChoices;
     delete prior.offerRounding;
     delete prior.offerGift;
     await enqueue(db,id,row.actor,prior);
     await db.query('UPDATE ut_payment_snapshots SET stale=true,next_check=now() WHERE ref=$1',[job.ref]);
     await audit.record(db,o,null,{source:'onec',action:'conflict',note:'Правка сайта не отправлена. '+e.message});
    });
    return;
   }
   // Never replay a refused change after the warehouse releases an order.
   // If PATCH was already accepted, polling the original snapshot exposes the difference.
   const stopped=e instanceof Stop&&e.warehouse;
   const retry=stopped?{...job,action:'poll',ref:e.ref,warehouse:e.warehouse,
    doc:job.prior||job.doc,names:job.priorNames||job.names,prior:null,priorNames:null,revision:null,editActor:null,editAttempted:false}:job;
   if(stopped){
    delete retry.editPostVersion;
    delete retry.cancelCheck;
    delete retry.cancelAttempted;
    delete retry.cancelPostAttempted;
   }
   // При отказе проверки не принимаем новую версию или привязку счёта.
   // Менеджер всё равно должен видеть ордер и расхождение сумм.
   const failed=e instanceof Stop?e.message:'Обмен прерван. Проверьте соединение и повторите сверку';
   if(retry.shipment?.paymentReady)retry.shipment.paymentReady=false;
   if(retry.shipment?.paymentConflict)delete retry.shipment.paymentConflict;
   if((review||e instanceof Stop&&e.shipmentReason)&&retry.action==='poll'){
    // Отказ сверки позиций не означает сбой чтения ордеров. Запись
    // по-прежнему закрыта состоянием error до успешного опроса.
    const snapshot=review?{...retry,shipment:review.shipment,warehouse:review.warehouse}:
     {...retry,shipment:{...retry.shipment}};
    const recorded=await inTx(async db=>{
     const {o,row:current}=await locked(db,id);
     if(current?.state!=='working'||current.job.ref!==job.ref||current.job.version!==job.version)return;
     if(review)await shipment.record(db,o,job.shipment,review.shipment,false);
     // Сбой чтения не означает, что прежние ордера сняты или этап изменился.
     else await shipment.recordFailure(db,id,job.shipment,snapshot.shipment,e.shipmentReason);
     await db.query("UPDATE ut_orders SET state='error',updated_at=now(),error=$2,job=$3 WHERE order_id=$1",
      [id,failed,snapshot]);
     return true;
    });
    if(recorded)shipment.report(id,job.shipment,snapshot.shipment,!review);
    if(review)console.log('ut-order review',JSON.stringify({order:id,documents:review.shipment.orders.length,
     warning:review.shipment.warning?.kind||null}));
    return;
   }
   await client.query("UPDATE ut_orders SET state='error',updated_at=now(),error=$2,job=$3 WHERE order_id=$1",
    [id,failed,retry]);
  }
 }finally{
  if(held)try{await client.query('SELECT pg_advisory_unlock(810153,1)')}catch(e){client.release(e);throw e}
  client.release();
 }
}
module.exports={refusedEdit,retryEdit,deskRevision,previous,automatic,tick,plan,confirm,cancel,locked,enqueue};
