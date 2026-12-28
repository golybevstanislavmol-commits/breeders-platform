'use strict';
const crm=require('./crm');
const {one}=require('./ut');
const {stop}=require('./crmCalendar');
const outcomes={
 lost:'Ответ потерян, квитанция есть',
 unknown:'Ответ потерян, квитанции нет',
 temporary:'Временный сбой',
 permanent:'Канал недоступен до переподключения'
};
const id=s=>typeof s==='string'&&/^[1-9]\d{0,9}$/.test(s)&&+s<=2147483647?+s:null;
async function access(db,req){
 const user=await crm.actor(db,req.user);
 if(!crm.elevated(user))stop(403,'Нет доступа.');
 return user;
}
async function read(db,req){
 const user=await access(db,req);
 const order=id(req.query.order);
 if(req.query.order&&!order)stop(422,'Проверьте номер заказа.');
 const policy=await one(db,'SELECT hours FROM msg_schedule');
 const {rows:totals}=await db.query(`SELECT kind,status,count(*)::int AS n FROM msg_outbox
   WHERE $1::int IS NULL OR order_id=$1 GROUP BY kind,status ORDER BY kind,status`,[order]);
 const {rows}=await db.query(`SELECT o.id,o.order_id,o.kind,o.channel,o.recipient,o.attempts,o.status,
      o.created_at,o.sent_at,o.due_at FROM msg_outbox o JOIN orders d ON d.id=o.order_id
      WHERE d.details->>'version'='2' AND
       (CASE WHEN $1::int IS NULL THEN o.status IN ('failed','review') ELSE o.order_id=$1 END)
      ORDER BY o.id DESC LIMIT 40`,[order]);
 const {rows:trials}=await db.query(`SELECT id,order_id,channel,result,expires_at FROM msg_trials
   WHERE envelope IS NULL AND cancelled_at IS NULL AND expires_at>now() AND ($1::int IS NULL OR order_id=$1)
   ORDER BY id DESC LIMIT 40`,[order]);
 return {order,policy,rows,totals,trials,isAdmin:user.is_admin};
}
async function change(db,req){
 const user=await access(db,req);
 const b=req.body,order=id(b.order);
 if(!order)stop(422,'Проверьте номер заказа.');
 if(b.action==='receipt'){
   if(typeof b.envelope!=='string'||!/^[1-9]\d{0,17}$/.test(b.envelope))stop(422,'Проверьте номер отправки.');
   const done=await one(db,`UPDATE msg_outbox o SET status='sent',sent_at=r.accepted_at
     FROM msg_receipts r,orders d WHERE o.id=$1 AND o.order_id=$2 AND d.id=o.order_id
     AND d.details->>'version'='2' AND o.status='review' AND r.envelope=o.id RETURNING o.id`,[b.envelope,order]);
   if(!done)stop(409,'Новой квитанции нет. Повторное сообщение не отправляли.');
   return {order,info:'Квитанция найдена. Повторной отправки не было.'};
 }
 if(!user.is_admin)stop(403,'Только для администратора.');
 if(b.action==='removeTrial'){
   const row=await one(db,`UPDATE msg_trials SET cancelled_at=now() WHERE order_id=$1 AND id=$2
       AND envelope IS NULL AND cancelled_at IS NULL AND expires_at>now() RETURNING id`,[order,id(b.trial)]);
   if(!row)stop(409,'Проверка уже завершилась.');
   return {order,info:'Проверка отменена.'};
 }
 if(b.action!=='trial'||!['telegram','email'].includes(b.channel)||typeof b.result!=='string'||!Object.hasOwn(outcomes,b.result))
   stop(422,'Уточните канал и сценарий проверки.');
 if(!await one(db,`SELECT FROM orders WHERE id=$1 AND details->>'version'='2' AND status<>'cancelled' FOR SHARE`,[order]))
   stop(409,'Выберите действующий тестовый заказ.');
 await db.query(`UPDATE msg_trials SET cancelled_at=now() WHERE order_id=$1 AND channel=$2
     AND envelope IS NULL AND cancelled_at IS NULL AND expires_at<=now()`,[order,b.channel]);
 const trial=await one(db,`INSERT INTO msg_trials(order_id,channel,result,actor) VALUES($1,$2,$3,$4)
   ON CONFLICT DO NOTHING RETURNING id`,[order,b.channel,b.result,user.id]);
 if(!trial)stop(409,'Для этого заказа и канала уже запланирована проверка.');
 return {order,info:'Проверка включена на 15 минут для одного сообщения.'};
}
// Only the isolated preview worker injects this transport. A missing reply must never trigger a resend.
const simulate=(db,at=new Date())=>async r=>{
 if(!r.order_id||r.recipient!=='buyer'||r.attempts||!['telegram','email'].includes(r.channel))return 'sent';
 const trial=await one(db,`UPDATE msg_trials SET envelope=$1 WHERE order_id=$2 AND channel=$3 AND
   envelope IS NULL AND cancelled_at IS NULL AND expires_at>$4 RETURNING result`,[r.id,r.order_id,r.channel,at]);
 if(!trial)return 'sent';
 if(trial.result!=='lost')return trial.result;
 await db.query('INSERT INTO msg_receipts(envelope,accepted_at) VALUES($1,$2) ON CONFLICT DO NOTHING',[r.id,at]);
 return 'unknown';
};
module.exports={change,read,simulate,outcomes};
