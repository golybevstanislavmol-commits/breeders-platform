'use strict';
const {isDeepStrictEqual:same}=require('node:util');
const {iamEnabled}=require('../../config');
const {stop}=require('./crmCalendar');
const ut=require('./ut');
const {one}=ut;
const unavailable='Сверьте заказ, счёт, оплату и состояние сборки. Изменения не сохранены.';
const ensure=ok=>{if(!ok)stop(409,unavailable);};

// All consumers already hold the checkout order lock. Lock the simulator
// through the last comparison so an incoming receipt cannot be overwritten.
async function verified(db,ctx,o){
  const d=o.details,id=o.id;
  if(!iamEnabled()||!ctx.manager||!ctx.work?.taken_at||ctx.work.worker!==ctx.actor.id||
    ctx.user.id!==o.user_id||ctx.iam.kind!==d.kind||ctx.iam.status!=='approved'||
    d.version!==2||d.payment!=='online'||d.collectMoney||o.status!=='confirmed'||
    o.delivery_status||o.warehouse_status||o.cancel_request_id||o.payment_choice||
    !Number.isSafeInteger(d.feeCents)||!Array.isArray(o.items)||!o.items.length)return null;
  const current=await ut.load(db,id);
  if(!current||current.approval!==o.edit_revision||!same(current.items,o.items)||
    !same(current.details,d)||current.status!==o.status||Number(current.total)!==Number(o.total)||
    current.user_id!==o.user_id||current.points_used!==o.points_used)return null;
  const s=await one(db,`SELECT s.* FROM ut_state s JOIN ut_queue q USING(order_id,revision)
    JOIN ut_sandbox t USING(order_id,revision)
    WHERE s.order_id=$1 AND s.revision=$2 AND s.posted AND s.issue IS NULL
      AND NOT s.covered AND NOT s.ready AND NOT s.shipped AND s.shipped_at IS NULL
      AND s.paid=0 AND s.paid_at IS NULL AND s.movements='[]'
      AND q.dispatched AND q.state='accepted' AND NOT t.payments_dirty AND t.payments='[]' AND t.packages='[]'
      AND t.bills->0->>'code'='TEST-'||$1::text
      AND t.bills->0->'payment'=s.last_snapshot->'payment'
      AND NOT EXISTS(SELECT FROM ut_payment_keys WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM pay_attempts WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM ut_orders WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM order_payment_links WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM order_payment_checks WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM kit_bookings WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM led_credits WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM led_cancellations WHERE order_id=$1)
      AND NOT EXISTS(SELECT FROM v2_events WHERE order_id=$1 AND kind IN
        ('shipment_seen','shipped','ready','settled','payment_ready','overpaid','refund'))
    FOR UPDATE OF s,t,q`,[id,o.edit_revision]);
  const total=Math.round(Number(o.total)*100);
  if(!s||s.ref!=='TEST-UT-'+id||s.bill!=='TEST-BILL-'+id||!Number.isSafeInteger(total)||total<=0||
    Number(s.bill_total)!==total||!await ut.currentSnapshot(db,current,s)||
    !await require('./pay').allowed(db,'ut_dispatch')||await require('./stopOrder').request(db,o)||
    await require('./pointHold').held(db,d)||(await require('./ret').signal(db,id)).blocked)return null;
  const cfg=d.feeCents?await require('./sandbox').configuration(db,id,o.edit_revision+1):ut.simulation;
  const doc=ut.payload(current,cfg);
  if(!doc.send||!await require('./opsPoint').bind(db,current,doc)||
    !same(JSON.parse(JSON.stringify(doc)),s.last_snapshot))return null;
  const debit=await one(db,'SELECT * FROM led_debits WHERE order_id=$1 ORDER BY revision DESC LIMIT 1',[id]);
  const snap=debit?.snapshot;
  if(!snap||debit.user_id!==o.user_id||debit.kind!==d.kind||debit.revision>o.edit_revision||
    snap.redeem!==o.points_used||!Array.isArray(snap.lines)||snap.lines.length!==o.items.length||
    snap.lines.some((line,i)=>['id','qty','cash','redeemed','gift','unit','discount'].some(k=>line[k]!==o.items[i][k])))return null;
  return {s,cfg};
}
async function inspect(db,ctx,o){
  return !!await verified(db,ctx,o);
}
async function save(db,m,a){
  const {ctx,order:o,loyalty,items,total}=m,id=o.id;
  const prior=await verified(db,ctx,o);
  ensure(prior&&m.valid&&m.b.action==='submit'&&a.base_id===id&&a.base_revision===o.edit_revision&&
    !a.result&&!a.sent_at&&same(a.quote,m.shown)&&Number.isSafeInteger(total)&&total>0);
  const d=o.details;
  const locked=['kind','payment','paymentForm','collectMoney','buyer_phone','method','warehouse','zoneId','feeCents',
    'city','address','point','pointGeneration','date','interval','desiredDate','recipientName','recipientPhone',
    'recipientOther','kennelId','contact','comment','wish'];
  if(locked.some(k=>(d[k]??null)!==(m.details[k]??null))||loyalty.redeem!==o.points_used||
     (d.method==='delivery'?m.details.needsApproval:items.some(require('./ordStock').requiresDate)&&!d.date))
    stop(409,'Правка изменит условия получения, оплаты или списание баллов. Оформите согласование заново.');
  // Keep every non-line term from the signed approval, including manual notes.
  const details={...d,gross:m.q.gross,discount:m.q.discount,applied:m.q.applied,earned:loyalty.earned};
  if(m.details.declinedGifts?.length)details.declinedGifts=m.details.declinedGifts;
  else delete details.declinedGifts;
  const fresh=await one(db,`UPDATE orders SET items=$3,details=$4,total=$5::bigint*0.01,
    edit_revision=edit_revision+1,updated_at=now() WHERE id=$1 AND edit_revision=$2 AND status='confirmed'
    AND warehouse_status IS NULL AND delivery_status IS NULL RETURNING *`,[id,o.edit_revision,JSON.stringify(items),details,total]);
  ensure(fresh);
  await require('./level').amend(db,{userId:o.user_id,kind:d.kind,orderId:id,revision:fresh.edit_revision,quote:loyalty,lines:m.q.lines});
  const snapshot={items,details,total:fresh.total,points_used:fresh.points_used,address:fresh.address,status:fresh.status};
  const actor=ctx.actor;
  ensure((await db.query(`UPDATE ord_approval SET revision=$2,actor=$3,name=$4,created=now(),snapshot=$5
    WHERE order_id=$1 AND revision=$6`,[id,fresh.edit_revision,actor.id,actor.name,snapshot,o.edit_revision])).rowCount===1);
  await db.query(`INSERT INTO ord_events(order_id,actor,revision,event,snapshot)
    VALUES($1,$2,$3,'edited',$4),($1,$2,$3,'approved',$4)`,[id,actor.id,fresh.edit_revision,snapshot]);
  // An existing accepted queue row and unchanged TEST identities are mandatory.
  // The simulator and points ledger share the outer transaction. No bank sync.
  const result=await ut.processJob(db,id,prior.cfg);
  const next=result.ok&&await verified(db,ctx,fresh);
  ensure(next&&next.s.ref===prior.s.ref&&next.s.bill===prior.s.bill&&next.s.number===prior.s.number&&
    Number(next.s.bill_total)===total&&next.s.sequence>prior.s.sequence);
  await require('./rep').matchOrder(db,{userId:o.user_id,kind:d.kind,items,previousItems:o.items,orderId:id});
  ensure((await db.query(`UPDATE ord_attempts SET result=$2 WHERE token=$1 AND base_id=$2 AND actor=$3
    AND buyer=$4 AND scope=$5 AND result IS NULL`,[a.token,id,actor.id,o.user_id,ctx.scope])).rowCount===1);
  return {result:id};
}
module.exports={inspect,save};
