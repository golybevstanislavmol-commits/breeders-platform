const {createHash}=require('node:crypto');
const D=require('./deskData');
const {isLead,isStaff}=require('./department');
const {fingerprint,Stop}=require('./onec/exchange');
const {enqueue}=require('./onec/queue');
const intake=require('./onec/intake');
const {isPointIssue}=require('./onec/deliveryPoints');
const delivery=require('./onec/retailDelivery');
const retry=require('./onec/deliveryRetry');
const {html}=require('./html');

const stale='Заказ или точки доставки изменились. Проверьте выбор заново.';
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function ensure(ok,message=stale){
 if(!ok)throw new D.DeskError(message,409);
}
function available(o,user){
 return o.exchange==='error'&&isPointIssue(o.exchange_error)&&o.details?.method==='courier'&&
  !o.remote_ref&&!o.remote_number&&o.onec_auto&&!o.cancel_request_id&&!o.warehouse_status&&!o.delivery_status&&
  !o.stopped&&!o.lock_id&&!o.readOnly&&o.assignable&&['new','confirmed'].includes(o.status)&&
  intake.enabled()&&intake.retail()&&
  (user.is_admin||isLead(user)||isStaff(user)&&o.in_my_queue);
}
async function local(db,req,lock=false){
 const o=lock?await D.lockedOrder(db,req):await D.order(db,req.user,req.params.id);
 ensure(available(o,req.user),'Выбор точки доставки недоступен. Обновите карточку.');
 const {rows:[row]}=await db.query(`SELECT job,updated_at::text AS stamp FROM ut_orders u
   WHERE order_id=$1 AND state='error' AND error=$2 AND NOT EXISTS
    (SELECT FROM order_edit_locks WHERE order_id=u.order_id AND expires_at>now())`,[o.id,o.exchange_error]);
 const j=row?.job;
 ensure(j?.action==='prepare'&&j.dispatch&&j.map?.retail&&j.seriesStatus===14&&j.hash===fingerprint(o)&&
   !j.ref&&!j.doc&&!j.attempted&&!j.number&&!j.posted&&!j.orderCheckpoint&&!j.invoiceStep&&!j.invoice&&!j.revision);
 return {o,job:j,stamp:digest([req.user.id,o.id,o.status,o.edit_revision,o.owner_id,row.stamp,j])};
}
async function preview(db,req){
 const {o,job,stamp}=await local(db,req);
 try{
  const ids=o.items.map(i=>i.product_id);
  const products=await db.query('SELECT id,onec_ref,onec_units FROM products WHERE id=ANY($1::int[]) AND onec_issue IS NULL',[ids]);
  const lines=o.items.map(i=>{
   const p=products.rows.find(row=>row.id===i.product_id);
   return {Номенклатура_Key:p?.onec_ref,Количество:p?.onec_units*i.qty};
  });
  await retry.guard(o,lines);
  const choices=await delivery.pointChoices(db,o,job.map);
  return {id:o.id,address:o.details.address,choices,stamp,version:digest([stamp,choices,lines])};
 }catch(e){
  throw new D.DeskError(e instanceof Stop?e.message:retry.incomplete,409);
 }
}
async function accept(pool,inTx,req){
 const {point,version}=req.body;
 ensure([point,version].every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))&&
  Object.keys(req.body).every(k=>['token','point','version'].includes(k)));
 const view=await preview(pool,req);
 ensure(view.version===version&&view.choices.some(c=>c.value===point));
 return inTx(async db=>{
  const {o,job,stamp}=await local(db,req,true);
  ensure(stamp===view.stamp);
  await enqueue(db,o.id,req.user.id,{...job,map:{...job.map,pointChoice:point},pointRetry:true});
  await require('./orderAudit').record(db,o,req.user.id,{note:'Выбрана точка доставки. Запрошена отправка с проверкой дублей в 1С'});
 });
}
function form(view,token,path){
 return html`<form method="post" action="${path}" class="ds-box ds-col">
   <input type="hidden" name="token" value="${token}">
   <input type="hidden" name="version" value="${view.version}">
   <h2>Точка доставки · заказ № ${view.id}</h2>
   <p>${view.address}</p>
   <p>Сверьте зону доставки с маршрутом. Если заказ уже ввели в 1С вручную, не отправляйте его повторно.</p>
   ${view.choices.map(c=>html`<label class="ds-tip"><input type="radio" name="point" value="${c.value}" required> ${c.label}</label>`)}
   <button class="ds-btn" type="submit">Проверить и отправить в 1С</button>
  </form>`;
}
module.exports={available,preview,accept,form};
