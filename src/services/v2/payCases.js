'use strict';
const {rub}=require('../../html');
const {one}=require('./ut');

// sync holds the order lock. Keep completed facts out of any subsequent case,
// including when a second, genuinely different receipt arrives after closure.
async function reviewPayment(db,o,{paid,total,over,review,returned},bank){
 const cancelled=o.status==='cancelled',excess=over>0&&!review;
 const keys=cancelled?bank.map(r=>o.id+':late_payment:'+r.bankId):
   excess?[o.id+':overpaid:'+paid+':'+total]:[];
 const open=await one(db,`SELECT t.id,t.title FROM v2_events e
   JOIN pay_case_tasks p ON p.event_id=e.id JOIN crm_tasks t ON t.id=p.task_id
   WHERE e.order_id=$1 AND t.done_at IS NULL LIMIT 1 FOR UPDATE OF t`,[o.id]);
 if(!open&&!keys.length)return;
 // Older checks labelled all paid attempts as late after cancellation. Compare
 // the original bank confirmation with the cancellation under the same order lock.
 const rows=keys.length?(await db.query(`SELECT e.id,e.info FROM v2_events e
   WHERE e.order_id=$1 AND e.event_key=ANY($2::text[])
     AND (e.kind<>'late_payment' OR EXISTS(
       SELECT FROM v2_events b WHERE b.order_id=e.order_id
         AND b.event_key=replace(e.event_key,':late_payment:',':bank_paid:')
         AND b.id>coalesce((SELECT max(id) FROM v2_events WHERE order_id=$1 AND kind='cancelled'),0)))
     AND NOT EXISTS(SELECT FROM pay_case_tasks p WHERE p.event_id=e.id)`,[o.id,keys])).rows:[];
 if(!open&&!rows.length)return;
 let title;
 if(cancelled&&review){
   title='Заказ № '+o.id+' · Сверить поступления после отмены. Сумма не подтверждена';
 }else if(cancelled){
   // Late deposits add up. Each overpayment event is a balance snapshot.
   const prior=open&&await one(db,`SELECT
       sum((info->>'paid')::bigint) FILTER (WHERE e.kind='late_payment') AS paid,
       bool_or(e.kind='overpaid') AS excess
     FROM pay_case_tasks p JOIN v2_events e ON e.id=p.event_id
     WHERE p.task_id=$1`,[open.id]);
   const amount=rows.reduce((sum,r)=>sum+r.info.paid,Number(prior?.paid||0));
   const earlier=prior?.excess&&over>amount&&!returned?
     'Переплата до отмены '+rub((over-amount)/100)+'. ':'';
   const late=amount?'После отмены поступило '+rub(amount/100)+'. ':'';
   if(earlier||late)title='Заказ № '+o.id+' · '+earlier+late+'Согласовать возврат';
 }else if(excess){
   title='Заказ № '+o.id+' · Переплата '+rub(over/100)+'. Сверить операции и согласовать возврат';
 }
 // A revised balance can revisit an already-linked event, or remove the excess.
 // Keep the case for a human decision without suggesting an unverified refund.
 if(!title)title='Заказ № '+o.id+' · Сверить поступления. Переплата не подтверждена';
 // A cancelled order has no crm_open_orders row. The client still has the
 // same permanent manager, with substitutions scoped to the task as usual.
 const task=open||await one(db,`INSERT INTO crm_tasks(subject,order_id,creator,title,due_at)
   SELECT subject,$2,$3,$4,now() FROM crm_clients WHERE uid=$1 RETURNING id`,
   [o.user_id,o.id,o.approved_by||o.user_id,title]);
 if(!task)return;
 if(open&&open.title!==title)await db.query('UPDATE crm_tasks SET title=$1,revision=revision+1 WHERE id=$2',[title,task.id]);
 if(rows.length)await db.query(`INSERT INTO pay_case_tasks(event_id,task_id) SELECT unnest($1::bigint[]),$2`,
   [rows.map(r=>r.id),task.id]);
}
module.exports=reviewPayment;
