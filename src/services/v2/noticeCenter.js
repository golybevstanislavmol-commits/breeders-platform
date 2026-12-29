'use strict';

const {hash}=require('../../phones');
const {iamEnabled}=require('../../config');
const {one}=require('./ut');
const {stop}=require('./crmCalendar');
const msg=require('./msg');

function testAddress(address){
 return iamEnabled()&&typeof address==='string'&&/^[a-z0-9][a-z0-9._+-]{0,63}@example[.]invalid$/.test(address);
}

// The local mailbox is only for the reserved test domain. Never return the
// message body or proof to the view, or accept a real mailbox on this path.
async function demo(db,uid){
 const row=await one(db,`SELECT o.id,o.body,c.challenge,c.email
   FROM msg_contacts c JOIN msg_outbox o ON o.user_id=c.user_id AND o.destination=c.email
   JOIN msg_receipts r ON r.envelope=o.id
   WHERE c.user_id=$1 AND c.challenge IS NOT NULL AND c.expires_at>now() AND o.kind='verify'
     AND o.recipient='buyer' AND o.channel='email' AND o.status='sent'
   ORDER BY o.id DESC LIMIT 1`,[uid]);
 if(!testAddress(row?.email))return null;
 const token=row.body.match(/[?]token=([a-f0-9]{48})$/)?.[1];
 return token&&hash('msg:'+token)===row.challenge?{id:String(row.id),token}:null;
}

// Removing one channel keeps other scheduled deliveries intact. The original
// revision must stay valid for those remaining channels.
async function cancelUnavailable(db,uid,c,only=['email','telegram']){
 const cancelled={};
 for(const use of ['repeat','care','marketing','order']){
   const available=msg.destinations(c,use);
   cancelled[use]=only.filter(channel=>!available[channel]);
 }
 await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND status='queued'
    AND kind<>'verify' AND channel=ANY(CASE kind WHEN 'repeat' THEN $2::text[] WHEN 'care' THEN $3::text[]
    WHEN 'marketing' THEN $4::text[] ELSE $5::text[] END)`,
   [uid,cancelled.repeat,cancelled.care,cancelled.marketing,cancelled.order]);
 if(cancelled.repeat.length)await db.query(`WITH kept AS (
   SELECT id,ARRAY(SELECT channel FROM unnest(channels) channel WHERE channel<>ALL($2::text[])) AS remaining
   FROM rep_reminders WHERE user_id=$1 AND day IS NOT NULL AND channels && $2::text[]
 )
 UPDATE rep_reminders r SET channels=k.remaining,day=CASE WHEN cardinality(k.remaining)>0 THEN r.day END,
   revision=r.revision+(cardinality(k.remaining)=0)::int,updated=now() FROM kept k WHERE k.id=r.id`,[uid,cancelled.repeat]);
 if(cancelled.care.length)await db.query(`UPDATE home_events e SET channels=ARRAY(
     SELECT ch FROM unnest(e.channels) ch WHERE ch<>ALL($2::text[]))
   FROM iam_pets p WHERE e.pet_id=p.id AND p.owner_id=$1 AND NOT e.done AND e.channels && $2::text[]`,
   [uid,cancelled.care]);
}

// Call after authorizing the current account. Reconnecting on this stand
// always addresses the simulator, never the old chat stored in users.
async function connectTg(db,uid){
 await db.query(`INSERT INTO msg_contacts(user_id,sandbox_tg) VALUES($1,true)
   ON CONFLICT(user_id) DO UPDATE SET sandbox_tg=true,telegram_disconnected=false,telegram=true,
     errors=msg_contacts.errors-'telegram'`,[uid]);
}

async function cancelProactive(db,uid){
   await db.query(`UPDATE msg_contacts SET repeat_tg=false,repeat_email=false,marketing_tg=false,marketing_email=false
     WHERE user_id=$1`,[uid]);
   await db.query(`UPDATE crm_tasks t SET done_at=now(),revision=t.revision+1 FROM crm_clients c
     WHERE t.subject=c.subject AND c.uid=$1 AND (t.repeat_product IS NOT NULL OR (t.callback AND t.order_id IS NULL) OR t.legacy_action IS NOT NULL) AND t.done_at IS NULL`,[uid]);
   // Do not alter a delivery call or an owner's independent care calendar.
   await db.query(`UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1
     AND status='queued' AND kind IN ('repeat','marketing')`,[uid]);
   await db.query(`UPDATE rep_reminders SET channels='{}',day=NULL,revision=revision+1,updated=now()
     WHERE user_id=$1 AND day IS NOT NULL`,[uid]);
}

async function change(db,uid,action){
 let channels;
 if(action==='stopContact'||action==='allowContact'){
   const stopped=action==='stopContact';
   await db.query('UPDATE users SET home_opt_out=$2 WHERE id=$1',[uid,stopped]);
   if(!stopped)return;
   await cancelProactive(db,uid);
   return;
 }else if(action==='removeEmail'){
   await db.query(`UPDATE msg_contacts SET email=NULL,email_verified_at=NULL,challenge=NULL,expires_at=NULL,
     errors=errors-'email',repeat_email=false,care_email=false,marketing_email=false WHERE user_id=$1`,[uid]);
   await db.query("UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND status='queued' AND kind='verify'",[uid]);
   channels=['email'];
 }else if(action==='disconnectTg'){
   await db.query(`INSERT INTO msg_contacts(user_id,telegram_disconnected,telegram) VALUES($1,true,false)
     ON CONFLICT(user_id) DO UPDATE SET sandbox_tg=false,telegram_disconnected=true,telegram=false,
       errors=msg_contacts.errors-'telegram',repeat_tg=false,care_tg=false,marketing_tg=false`,[uid]);
   channels=['telegram'];
 }else stop(422,'Выберите действие.');
 await cancelUnavailable(db,uid,await msg.channels(db,uid),channels);
}

function version(c,{kind,epoch,revision}){
 // Normalize defaults, including when the first save just created msg_contacts.
 return hash('msg-prefs:'+JSON.stringify([c.id,kind,epoch,revision,!!c.stopped,
   c.email||null,!!c.email_verified_at,!!c.tg_chat_id,!!c.sandbox_tg,!!c.telegram_disconnected,!!c.errors?.telegram,!!c.errors?.email,
   ...msg.flags.map(f=>c[f]??(f==='telegram'||f==='orders_email'))]));
}

async function read(db,req){
 await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY');
 const {id,access_epoch}=req.user;
 const {kind,epoch,revision}=req.iam;
 const membership=await one(db,`SELECT FROM iam_active a JOIN iam_memberships m USING(user_id,kind)
   JOIN users u ON u.id=a.user_id WHERE u.id=$1 AND u.access_epoch=$2 AND a.kind=$3
     AND a.epoch=$4 AND m.revision=$5 AND m.status='approved' AND u.home_closed_at IS NULL AND NOT u.desk_guest`,
   [id,access_epoch,kind,epoch,revision]);
 if(!membership)stop(403,'Откройте кабинет заново.');
 const c=await msg.channels(db,id);
 const mail=c.challenge&&await demo(db,id);
 const before=typeof req.query.before==='string'&&/^[1-9][0-9]{0,17}$/.test(req.query.before)?req.query.before:null;
 // Only the buyer's own orders from the active membership. A separate
 // recipient, even with a verified phone, cannot see the buyer's messages.
 const {rows}=await db.query(`SELECT e.id,e.order_id,e.kind,e.channel,e.body,e.status,
   coalesce(e.sent_at,e.created_at) AS at FROM msg_outbox e
   LEFT JOIN orders o ON o.id=e.order_id
   WHERE e.user_id=$1 AND e.recipient='buyer' AND ($3::bigint IS NULL OR e.id<$3)
     AND e.status IN ('sent','failed','review') AND (
      (o.user_id=$1 AND o.details->>'kind'=$2 AND e.kind IN ('accepted','changed','cancelled','payment_ready',
        'payment_reminder','manual','received','refund','shipped','pickup_reminder','ready','delivery_failed','pickup_paused'))
      OR (e.order_id IS NULL AND e.kind='care' AND $2='owner')
      OR (e.order_id IS NULL AND e.kind='repeat' AND EXISTS(
        SELECT FROM rep_reminders r WHERE r.id::text=e.attrs->>'reminder' AND r.user_id=$1 AND r.kind=$2)))
   ORDER BY e.id DESC LIMIT 13`,[id,kind,before]);
 return {kind,c,noticeVersion:version(c,req.iam),envelope:mail?.id,rows:rows.slice(0,12),before,more:rows.length>12,
   expired:c.expires_at&&+c.expires_at<=Date.now()};
}

module.exports={cancelProactive,version,testAddress,demo,cancelUnavailable,connectTg,change,read};
