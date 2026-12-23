const {createHash}=require('node:crypto');
const D=require('./deskData');
const {isLead}=require('./department');
const audit=require('./orderAudit');
const {onReceipt}=require('./paymentMethods');
const {Stop,fingerprint}=require('./onec/exchange');
const {enqueue}=require('./onec/queue');
const reconciliation=require('./onec/reconcile');
const intake=require('./onec/intake');
const {lineKey}=require('./onec/identity');

const stale='Заказ или документы 1С изменились. Откройте сверку заново.';
function ensure(ok,message=stale){
 if(!ok)throw new D.DeskError(message,409);
}
function available(o){
 return intake.enabled()&&intake.retail()&&o.onec_auto&&o.exchange==='error'&&o.retail_edit&&
  /^(Состав или сумма изменены в 1С|Привязанный счёт 1С отсутствует или заменён|Счёт изменён в 1С|Серии товаров в 1С)/.test(o.exchange_error)&&
  o.remote_ref&&o.remote_invoice?.posted&&!o.lock_id&&!o.stopped&&!o.cancel_request_id&&
  ['new','confirmed'].includes(o.status)&&!o.points_used&&!o.details?.payment_review&&
  onReceipt(o.details?.payment)&&o.details?.delivery_price===0;
}
const digest=values=>createHash('sha256').update(JSON.stringify(values)).digest('hex');

async function local(db,req,lock=false){
 if(!isLead(req.user))throw new D.DeskError('Сверка доступна только главному менеджеру.',403);
 const o=lock?await D.lockedOrder(db,req):await D.order(db,req.user,req.params.id);
 ensure(available(o),'Сверка для этого заказа недоступна. Обновите карточку.');
 const {rows:[row]}=await db.query(`SELECT u.job,
  EXISTS(SELECT FROM order_payment_links WHERE order_id=u.order_id)
  OR EXISTS(SELECT FROM order_payment_checks WHERE order_id=u.order_id) AS payment,
  EXISTS(SELECT FROM order_edit_locks WHERE order_id=u.order_id AND expires_at>now())
  OR EXISTS(SELECT FROM order_edit_drafts WHERE order_id=u.order_id) AS editing
  FROM ut_orders u WHERE u.order_id=$1 AND u.state='error'`,[o.id]);
 ensure(row);
 ensure(!row.payment,'Перед изменением нужно сверить оплату.');
 ensure(!row.editing,'В заказе есть черновик или активная правка. Завершите редактирование.');
 const j=row.job;
 ensure(j.hash===fingerprint(o)&&j.dispatch&&j.action==='poll'&&!j.orderCheckpoint&&!j.invoiceStep&&
  !j.closed&&!j.revision&&!j.prior&&!j.editAttempted&&j.ref===o.remote_ref&&j.version===o.remote_version);
 return {o,job:j,stamp:digest([req.user.id,o.id,o.edit_revision,o.status,o.exchange_error,j])};
}

async function prepare(db,req){
 const {o,job,stamp}=await local(db,req);
 let state;
 try{
  state=await reconciliation.inspect(o,job);
 }catch(e){
  throw new D.DeskError(e instanceof Stop?e.message:'Не удалось сверить документы 1С. Повторите проверку позже.',409);
 }
 const version=digest([stamp,state.version,state.invoice,state.doc,state.lines]);
 return {state,stamp,view:{id:o.id,number:job.number,version,
  invoiceBefore:job.invoice.number,invoiceAfter:state.invoice.number,totalBefore:o.total,totalAfter:state.total,
  lines:state.lines,commentBefore:state.commentBefore,commentAfter:state.commentAfter}};
}

async function preview(db,req){
 return (await prepare(db,req)).view;
}

async function accept(pool,inTx,req){
 // Проверяем 1С заново до захвата блокировок БД. Из формы не принимаем суммы или идентификаторы документов.
 const {view,state,stamp}=await prepare(pool,req);
 ensure(req.body.version===view.version);
 return inTx(async db=>{
  const {o,job,stamp:current}=await local(db,req,true);
  ensure(stamp===current);
  const other=await db.query(`SELECT FROM ut_orders WHERE order_id<>$1 AND job->'invoice'->>'ref'=$2`,
   [o.id,state.invoice.ref]);
  ensure(!other.rowCount,'Счёт уже привязан к другому заказу.');
  const products=await db.query(`SELECT id,sku,onec_ref,onec_pack,onec_variant,onec_units FROM products
   WHERE id=ANY($1::int[]) FOR SHARE`,[o.items.map(i=>i.product_id)]);
  for(const [i,t] of state.doc.Товары.entries()){
   const p=products.rows.find(p=>p.id===o.items[i].product_id);
   ensure(p&&p.sku===o.items[i].sku&&lineKey(t)===lineKey({Номенклатура_Key:p.onec_ref,
    Упаковка_Key:p.onec_pack,Характеристика_Key:p.onec_variant})&&p.onec_units*o.items[i].qty===t.Количество,
    'Привязка товара к 1С изменилась. Сверьте упаковку.');
  }
  const {rows:[saved]}=await db.query(`UPDATE orders SET items=$2,total=$3,
   edit_revision=edit_revision+1,updated_at=now() WHERE id=$1 RETURNING *`,
   [o.id,JSON.stringify(state.items),state.total]);
  const changes=audit.diff(o,saved);
  if(job.invoice.ref!==state.invoice.ref)changes.push({label:'Счёт 1С',from:job.invoice.number,to:state.invoice.number});
  for(const [i,line] of state.lines.entries()){
   if(line.series&&job.doc.Товары[i].Серия_Key!==state.doc.Товары[i].Серия_Key)
    changes.push({label:'Серия 1С · '+line.sku,from:job.doc.Товары[i].СтатусУказанияСерий===14?'Прежняя серия':'',to:line.series+' · '+line.qty+' уп.'});
  }
  await audit.record(db,o,req.user.id,{source:'onec',note:'Приняты данные из заказа 1С № '+job.number,changes});
  // Только штатный опрос. Редактор откроется после независимой проверки очередью.
  await enqueue(db,o.id,req.user.id,{...job,hash:fingerprint(saved),action:'poll',seriesStatus:14,
   version:state.version,invoice:state.invoice,doc:state.doc,balances:state.balances,lineStatuses:null});
  return o.id;
 });
}
module.exports={available,preview,accept};
