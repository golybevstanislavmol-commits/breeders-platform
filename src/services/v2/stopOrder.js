'use strict';
const {stop}=require('./crmCalendar');
const ut=require('./ut');
const pay=require('./pay');

// Only a buyer request for this exact approved revision can be acted on.
// The staff form is a hint. Re-read all facts under the order lock on POST.
async function request(db,o){
 return ut.one(db,`SELECT id,snapshot FROM ord_events WHERE order_id=$1
     AND event='cancel_requested' AND revision=$2`,[o.id,o.edit_revision]);
}
async function guidance(db,o){
 const s=await ut.state(db,o.id);
 if(s?.shipped||o.delivery_status||o.warehouse_status||
    await ut.one(db,"SELECT FROM v2_events WHERE order_id=$1 AND kind IN ('shipped','shipment_seen')",[o.id]))return 'Проверьте, кому передан заказ. После отгрузки обсудите с покупателем возврат.';
 if(!s?.posted||s.revision!==o.edit_revision||s.issue)return 'Для отмены нужна успешная сверка с 1С.';
 if(Number(s.paid)>0)return 'Есть оплата в 1С. Сначала согласуйте возврат денег.';
 if(await ut.one(db,'SELECT FROM ut_payment_keys WHERE order_id=$1',[o.id]))
   return 'По заказу были поступления. Перед отменой нужна проверка взаиморасчётов.';
 if(o.details.payment==='online'){
   const b=await pay.sync(db,o.id,{register:false});
   if(!b||b.review||b.returned)return 'Сначала сверьте оплату и возвраты.';
   if(b.paid)return 'Банк подтвердил оплату. Сначала согласуйте возврат денег.';
 }
 return '';
}
async function stopConfirmed(db,o,ctx,b){
 const id=o.id;
 const req=await request(db,o);
 if(!req||String(req.id)!==b.requestId)stop(409,'Обновите заказ и проверьте запрос покупателя.');
 if(b.stopped!=='1')stop(422,'Сначала подтвердите остановку выдачи на складе.');
 if(!await pay.allowed(db,'ut_dispatch'))stop(409,'Обмен с 1С приостановлен.');
 const q=await ut.one(db,'SELECT * FROM ut_queue WHERE order_id=$1 FOR UPDATE',[id]);
 const source=await ut.one(db,'SELECT * FROM ut_sandbox WHERE order_id=$1 FOR UPDATE',[id]);
 const prior=await ut.state(db,id);
 if(!prior?.posted||prior.shipped||Number(prior.paid)>0||prior.paid_at||prior.shipped_at||prior.issue||prior.revision!==o.edit_revision||
    q?.state!=='accepted'||q.revision!==o.edit_revision||source?.revision!==o.edit_revision||
    !Array.isArray(source.packages)||!Array.isArray(source.payments)||
    source.packages.some(x=>!x||x.posted!==true||x.revision!==o.edit_revision||
      x.warehouse!==o.details.warehouse||!['ready','assembling'].includes(x.stage))||
    source.documents?.[0]?.cancelled||source.bills?.[0]?.cancelled||
    await ut.one(db,`SELECT FROM kit_bookings k WHERE order_id=$1 AND
      (shipped>0 OR EXISTS (SELECT FROM kit_shipments WHERE kit_id=k.id))`,[id]))
   stop(409,'Сверьте заказ, счёт и отгрузку. После передачи товара обсудите возврат.');
 const cfg=await require('./sandbox').configuration(db,id,o.edit_revision);
 if(!(await ut.reconcile(db,id,cfg)).ok)stop(409,'Сведения в 1С изменились. Сверьте заказ заново.');
 const blocked=await guidance(db,o);
 if(blocked)stop(409,blocked);
 if((await require('./ret').signal(db,id)).blocked)stop(409,'Сначала проверьте возврат с менеджером.');
 // No network writer. The test UT cancels the matched documents together;
 // any conflict including point restoration rolls the entire transaction back.
 const revoke=x=>({...x,posted:false,cancelled:true});
 await db.query(`UPDATE ut_sandbox SET documents=$2,bills=$3,packages=$4 WHERE order_id=$1`,
   [id,...[source.documents,source.bills,source.packages].map(xs=>JSON.stringify(xs.map(revoke)))]);
 await db.query(`UPDATE ut_queue SET state='cancelled' WHERE order_id=$1`,[id]);
 await db.query(`UPDATE ut_state SET posted=false,covered=false,ready=false,updated_at=now() WHERE order_id=$1`,[id]);
 await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE order_id=$1 AND status='queued'
   AND kind NOT IN ('refund','cancelled')`,[id]);
 if(req.snapshot.taskId)await db.query(`UPDATE crm_tasks SET done_at=now(),done_by=$3,revision=revision+1
   WHERE id=$1 AND order_id=$2 AND done_at IS NULL`,[req.snapshot.taskId,id,ctx.actor.id]);
 await ut.event(db,id,'ut_cancelled',o.edit_revision,{actor:ctx.actor.id,requestId:req.id});
}
module.exports={request,guidance,stopConfirmed};
