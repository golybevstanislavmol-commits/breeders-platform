'use strict';
const {stop}=require('./crmCalendar');

// crm.actor() has checked the staff role, lease and access epoch on this request.
// Unlike customer settings these actions do not require a club membership.
async function change(db,user,action){
 const center=require('./noticeCenter');
 if(action==='sandbox')return center.connectTg(db,user.id);
 if(action==='disconnectTg')return center.change(db,user.id,action);
 stop(422,'Выберите действие для Telegram.');
}

const key=r=>['task',r.task_id,r.revision,r.manager,r.notify_at.toISOString()].join(':');
function body(r){
 const time=r.due_at.toLocaleString('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});
 return (r.contact?'Контакт':'Задача')+' № '+r.task_id+' · '+time+' МСК. Откройте «Мой день».';
}

// Editing an unrelated note increments the task revision. Changing personal
// preferences moves notify_at. Neither starts a second reminder for the same
// employee at the same deadline. A new due date or substitute still can.
const sameDeadline=`o.user_id=r.manager AND o.kind='task' AND o.channel='telegram'
  AND o.attrs->>'task_id'=r.task_id::text
  AND (o.attrs->>'revision'=r.revision::text OR
    o.attrs->>'due_at'=to_char(t.due_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))`;
// Re-enabling notifications today must not replay yesterday's overdue work.
async function due(db,at,id=null){
 const {rows}=await db.query(`SELECT r.*,t.due_at,EXISTS(
     SELECT FROM crm_events e WHERE e.task_id=r.task_id AND e.action='scheduled' AND e.details->>'source' IS NOT NULL
   ) AS contact
   FROM crm_reminders r JOIN crm_tasks t ON t.id=r.task_id
   WHERE r.notify_at<=$1 AND r.notify_at>$1::timestamptz-interval '1 day'
     AND (t.due_at AT TIME ZONE 'Europe/Moscow')::date>=($1::timestamptz AT TIME ZONE 'Europe/Moscow')::date
     AND ($2::int IS NULL OR r.task_id=$2)
     AND NOT EXISTS(SELECT FROM msg_outbox o WHERE ${sameDeadline} AND o.status IN ('sent','review'))`,[at,id]);
 return rows;
}

async function valid(db,r,at){
 if(r.channel!=='telegram'||r.order_id||r.attrs.manager!==r.user_id||
   !Number.isInteger(r.attrs.task_id)||!['staff','buyer'].includes(r.recipient))return false;
 const [current]=await due(db,at,r.attrs.task_id);
 if(!current||current.manager!==r.user_id||key(current)!==r.event_key||
   current.revision!==r.attrs.revision||current.notify_at.toISOString()!==r.attrs.notify_at)return false;
 // Older queued envelopes carried the default recipient and a generic body.
 if(r.recipient!=='staff'||r.body!==body(current)){
   r.recipient='staff';
   r.body=body(current);
   await db.query("UPDATE msg_outbox SET recipient='staff',body=$2 WHERE id=$1",[r.id,r.body]);
 }
 return true;
}

async function dashboard(db,uid,tasks){
 const msg=require('./msg');
 const connected=!!msg.destinations(await msg.channels(db,uid),'task').telegram;
 if(!tasks.length)return connected;
 const {rows}=await db.query(`SELECT r.task_id,r.notify_at,m.sent_at,m.status,m.retry_at
   FROM crm_reminders r JOIN crm_tasks t ON t.id=r.task_id
   LEFT JOIN LATERAL (
     SELECT o.status,o.sent_at,o.due_at AS retry_at FROM msg_outbox o WHERE ${sameDeadline}
      AND (o.status IN ('sent','review') OR (o.status IN ('queued','failed') AND o.attrs->>'revision'=r.revision::text
        AND o.attrs->>'notify_at'=to_char(r.notify_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')))
     ORDER BY o.id DESC LIMIT 1
   ) m ON true
   WHERE r.manager=$1`,[uid]);
 const byTask=new Map(rows.map(r=>[r.task_id,r]));
 for(const task of tasks)if(task.worker===uid)task.reminder=byTask.get(task.task_id);
 return connected;
}

module.exports={change,key,body,due,valid,dashboard};
