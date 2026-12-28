'use strict';
const {isDeepStrictEqual:equal}=require('node:util');
const {stop}=require('./crmCalendar');
const ut=require('./ut');
const pay=require('./pay');
const sandbox=require('./sandbox');
const guard=ok=>{if(!ok)stop(409,'Проверьте версию заказа, согласование отказа, выдачу наборов и оплату.');};
const empty=x=>Array.isArray(x)&&!x.length;

// The caller holds CRM, order and litter locks. No network calls. A failure
// to revise the same simulated documents rolls back the release as well.
async function refuse(db,actor,id,booking,revision,reason){
 const o=await ut.load(db,id);
 const snap=o.accepted_data;
 guard(o.status==='confirmed'&&revision===o.edit_revision&&revision===o.approval&&
   snap&&equal(snap.items,o.items)&&equal(snap.details,o.details)&&snap.address===o.address&&
   Number(snap.total)===Number(o.total)&&snap.points_used===o.points_used&&
   !o.delivery_status&&!o.warehouse_status&&!booking.shipped&&!booking.last_revision);
 const q=await ut.one(db,'SELECT * FROM ut_queue WHERE order_id=$1 FOR UPDATE',[id]);
 const source=await ut.one(db,'SELECT * FROM ut_sandbox WHERE order_id=$1 FOR UPDATE',[id]);
 const s=await ut.state(db,id);
 guard(q?.revision===revision&&!s?.issue);
 guard(!await require('./stopOrder').request(db,o));
 guard(!await ut.one(db,`SELECT 1 FROM pay_attempts WHERE order_id=$1
   UNION ALL SELECT 1 FROM ut_payment_keys WHERE order_id=$1
   UNION ALL SELECT 1 FROM led_credits WHERE order_id=$1
   UNION ALL SELECT 1 FROM led_cancellations WHERE order_id=$1
   UNION ALL SELECT 1 FROM v2_events WHERE order_id=$1 AND kind IN ('shipment_seen','shipped','ready','settled')
   UNION ALL SELECT 1 FROM kit_bookings k WHERE order_id=$1 AND
      (shipped>0 OR EXISTS(SELECT FROM kit_shipments WHERE kit_id=k.id)) LIMIT 1`,[id]));
 if(!source){
   guard(!s&&!q.dispatched&&q.state==='queued'&&booking.revision===revision);
 }else{
   guard(q.state==='accepted'&&q.dispatched&&s?.posted&&s.revision===revision&&!s.covered&&!s.ready&&
     !s.shipped&&!s.shipped_at&&!s.paid_at&&Number(s.paid)===0&&source.revision===revision&&
     empty(source.packages)&&empty(source.payments)&&!source.documents?.[0]?.cancelled&&!source.bills?.[0]?.cancelled);
   guard(await pay.allowed(db,'ut_dispatch'));
   const cfg=await sandbox.configuration(db,id,revision);
   guard((await ut.reconcile(db,id,cfg)).ok);
 }
 const released=await db.query(`UPDATE kit_bookings SET released_at=now(),release_actor=$2,release_reason=$3
   WHERE id=$1 AND order_id=$4 AND released_at IS NULL AND shipped=0`,[booking.id,actor.id,reason,id]);
 guard(released.rowCount===1);
 await ut.event(db,id,'kit_released',booking.id,{actor:actor.id,booking:booking.id,revision});
 // Before the first dispatch, the pending approval still governs the exact
 // goods and totals. With posted documents UT requires a new approved revision.
 if(!source)return;
 await db.query('UPDATE orders SET edit_revision=edit_revision+1,updated_at=now() WHERE id=$1',[id]);
 const approved=await db.query(`UPDATE ord_approval SET revision=$2,name=$3,actor=$4,created=now(),agreed=true
    WHERE order_id=$1 AND revision=$5`,[id,revision+1,actor.name,actor.id,revision]);
 guard(approved.rowCount===1);
 guard((await sandbox.advance(db,id,'accept',revision+1)).ok);
 const current=await ut.state(db,id);
 guard(current.revision===revision+1&&current.ref===s.ref&&current.bill===s.bill&&
   current.bill_total===s.bill_total&&!current.issue&&current.posted&&
   equal(current.last_snapshot.items,s.last_snapshot.items.filter(x=>x.kitId!==booking.id)));
}
module.exports={refuse};
