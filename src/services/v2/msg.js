'use strict';
const {randomBytes}=require('node:crypto');
const {html}=require('../../html');
const {content,changes,short,url}=require('./msgContent');
const {hash}=require('../../phones');
const {phoneBlocked}=require('./identity');
const {normPhone,EMAIL_RE}=require('../../input');
const {one,state,load,currentSnapshot}=require('./ut');
const {stop}=require('./crmCalendar');
const crm=require('./crm');
const ops=require('./ops');
const pay=require('./pay');
const {get}=require('./ord');
const path='/app/orders/notifications';
const flags=['orders_email','telegram','repeat_tg','repeat_email','care_tg','care_email','marketing_tg','marketing_email'];
const hour=3600000;
const moscowDate=at=>new Date(+at+3*hour).toISOString().slice(0,10);
const preferences=(_,{verifiedEmail,tg})=>({autoBuyerOrderSms:false,channels:+!!verifiedEmail + +!!tg});
const outbox=(_,{tg,mail,retry})=>({newTelegram:Number(retry&&tg==='failed'),newEmail:Number(retry&&mail==='failed')});
const confirmation=(_,{accepted})=>({messages:Number(!!accepted)});
const recipient=(_,{different,phoneOnly,event})=>({recipientSms:Number(different&&phoneOnly&&['courier','ready','delivery_date','delivery_failed','withdraw_recipient','pickup_paused'].includes(event))});
const paymentNotice=(_,{due,dispatched,review,cancelled,expired})=>({reminders:Number(due>0&&!dispatched&&!review&&!cancelled&&!expired)});
const handoff=(_,{pickup,fullyReady})=>({invite:!!(pickup&&fullyReady)});
const paymentKinds=['payment_ready','payment_reminder','manual'];
const log=async(db,key)=>db.query("INSERT INTO msg_seen(key) VALUES($1) ON CONFLICT DO NOTHING",[key]);
const list=async(db,q,args)=>(await db.query(q,args)).rows;
async function channels(db,uid){
 return uid?await one(db,`SELECT c.*,u.id,u.phone,u.tg_chat_id,u.home_opt_out,
     (u.home_opt_out OR EXISTS(SELECT FROM crm_clients WHERE uid=u.id AND stopped)) AS stopped
     FROM users u LEFT JOIN msg_contacts c ON c.user_id=u.id
     WHERE u.id=$1 AND NOT u.desk_guest AND to_jsonb(u)->>'home_closed_at' IS NULL`,[uid])||{}:{};
}
function destinations(c,kind){
 const target={};
 if(c.stopped&&['repeat','marketing'].includes(kind))return target;
 const purpose=['repeat','care','marketing'].includes(kind)?kind:null;
 if(!c.telegram_disconnected&&(purpose?c[purpose+'_tg']:c.telegram!==false)&&(c.tg_chat_id||c.sandbox_tg)&&!c.errors?.telegram)
   target.telegram=c.sandbox_tg?'test-'+c.id:String(c.tg_chat_id);
 if((purpose?c[purpose+'_email']:c.orders_email!==false)&&c.email&&c.email_verified_at&&!c.errors?.email)
   target.email=c.email;
 return target;
}
async function enqueue(db,{uid,order,channel,destination,kind,key,body,recipient='buyer',at,attrs={}}){
 if(!destination||!body)return;
 await db.query(`INSERT INTO msg_outbox(user_id,order_id,channel,kind,event_key,body,recipient,destination,due_at,attrs)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,coalesce($9,now()),$10) ON CONFLICT DO NOTHING`,
   [uid,order,channel,kind,key,body,recipient,destination,at,attrs]);
}
async function settings(db,req){
 const b=req.body,id=req.user.id;
 await crm.lock(db);
 const u=await one(db,`SELECT FROM users u JOIN iam_active a ON a.user_id=u.id JOIN iam_memberships m USING(user_id,kind)
   WHERE u.id=$1 AND u.access_epoch=$2 AND u.home_closed_at IS NULL AND NOT u.desk_guest
   AND a.kind=$3 AND a.epoch=$4 AND m.revision=$5 AND m.status='approved' FOR UPDATE OF u`,
   [id,req.user.access_epoch,req.iam?.kind,req.iam?.epoch,req.iam?.revision]);
 if(!u)stop(403,'Войдите снова.');
 await db.query('INSERT INTO msg_contacts(user_id) VALUES($1) ON CONFLICT DO NOTHING',[id]);
 const center=require('./noticeCenter');
 if(b.action==='openDemo'){
   const mail=await center.demo(db,id);
   if(!mail||mail.id!==b.envelope)stop(403,'Письмо уже недоступно.');
   b.action='verify';
   b.token=mail.token;
 }
 if(['stopContact','allowContact','removeEmail','disconnectTg'].includes(b.action)){
   return center.change(db,id,b.action);
 }
 if(b.action==='email'){
   const email=typeof b.email==='string'?b.email.trim().toLowerCase():'';
   if(!EMAIL_RE.test(email)||!center.testAddress(email))stop(422,'На стенде используйте адрес вида name@example.invalid.');
   const token=randomBytes(24).toString('hex');
   await db.query(`UPDATE msg_contacts SET email=$2,email_verified_at=NULL,challenge=$3,expires_at=now()+interval '30 minutes',
       errors=errors-'email' WHERE user_id=$1`,[id,email,hash('msg:'+token)]);
   await db.query("UPDATE msg_outbox SET status='cancelled' WHERE user_id=$1 AND channel='email' AND status='queued'",[id]);
   await center.cancelUnavailable(db,id,await channels(db,id),['email']);
   await enqueue(db,{uid:id,channel:'email',destination:email,kind:'verify',key:'verify:'+hash(token),
     body:'Подтвердите почту ЛигаЛап в течение 30 минут. '+process.env.PUBLIC_URL+path+'?token='+token});
 }else if(b.action==='verify'){
   if(!/^[a-f0-9]{48}$/.test(b.token))stop(403,'Ссылка недоступна.');
   const result=await db.query(`UPDATE msg_contacts SET email_verified_at=now(),challenge=NULL,expires_at=NULL
     WHERE user_id=$1 AND challenge=$2 AND expires_at>now()`,[id,hash('msg:'+b.token)]);
   if(!result.rowCount)stop(403,'Ссылка уже использована или устарела.');
 }else if(b.action==='preferences'){
   const sets=flags.map((f,i)=>f+'=$'+(i+2));
   const before=await channels(db,id);
   if(center.version(before,req.iam)!==b.noticeVersion)
     stop(409,'Профиль или настройки уже изменились. Откройте уведомления заново.');
   const args=[id,...flags.map(f=>before.telegram_disconnected&&(f==='telegram'||f.endsWith('_tg'))?false:
     req.iam.kind!=='owner'&&f.startsWith('care_')?before[f]:
     b[f]==='1'&&!(before.stopped&&/^(repeat|marketing)_/.test(f)))];
   await db.query('UPDATE msg_contacts SET '+sets.join(',')+' WHERE user_id=$1',args);
   const c=await channels(db,id);
   await center.cancelUnavailable(db,id,c);
 }else if(b.action==='sandbox'){
   await center.connectTg(db,id);
 }else stop(422,'Уточните действие.');
}
async function policy(db,req){
 const actor=await crm.actor(db,req.user);
 if(!crm.elevated(actor))stop(403,'Нет доступа.');
 const raw=req.body.offsets;
 if(typeof raw!=='string'||raw.length>100)stop(422,'Укажите часы.');
 const offsets=raw.trim()?raw.split(',').map(Number):[];
 if(offsets.length>6||new Set(offsets).size!==offsets.length||offsets.some(n=>!Number.isInteger(n)||!n||Math.abs(n)>168))
   stop(422,'До шести разных сроков от 1 до 168 часов.');
 await db.query('UPDATE msg_schedule SET actor=$1,hours=$2,changed_at=now()',[actor.id,offsets]);
}
// An order preserves the original contact. The number can subsequently be
// released to someone else, so it cannot authorise a payment SMS.
async function buyerPhone(db,uid){
 const row=await one(db,`SELECT v.phone FROM users u JOIN verified_phones v
   ON v.uid=u.id AND v.main AND v.phone=u.phone
   WHERE u.id=$1 AND u.home_closed_at IS NULL AND NOT u.desk_guest
   AND NOT EXISTS(SELECT FROM iam_identity_cases i WHERE i.phone=v.phone AND i.reason='dispute' AND i.decision IS NULL)`,[uid]);
 return normPhone(row?.phone);
}
async function manualKey(db,id,attempt){
 const key='sms:'+id+':'+attempt;
 const last=await one(db,`SELECT q.id,q.status,r.envelope FROM msg_outbox q
   LEFT JOIN msg_receipts r ON r.envelope=q.id WHERE q.order_id=$1 AND q.kind='manual'
   AND q.attrs->>'attempt'=$2 ORDER BY q.id DESC LIMIT 1`,[id,String(attempt)]);
 if(!last)return key;
 // A fresh staff action can replace a cancelled, undelivered envelope.
 // Never resend a delivery with a missing acknowledgement.
 return last.status==='cancelled'&&!last.envelope?key+':after:'+last.id:null;
}
async function manual(db,req){
 if(req.body.recipient!=='buyer')stop(403,'Ссылка доступна только покупателю.');
 const {ctx,order:o}=await get(db,req,req.params.id,true);
 const bank=await pay.sync(db,o.id,{register:false});
 const destination=await buyerPhone(db,o.user_id);
 if(!bank?.canPay||!destination)stop(409,'Проверьте доступность оплаты и подтверждённый номер покупателя.');
 const row=await one(db,"SELECT id FROM pay_attempts WHERE order_id=$1 AND status='pending'",[o.id]);
 const key=await manualKey(db,o.id,row.id);
 if(key)await enqueue(db,{uid:o.user_id,order:o.id,kind:'manual',channel:'sms',destination,
   key,body:'№'+o.id+' '+url(o.id),attrs:{actor:ctx.actor.id,revision:o.edit_revision,attempt:row.id}});
}
async function other(db,o,kind,key,at,revision,{buyer={},prior,point}={}){
 const d=o.details,phone=normPhone(d.recipientPhone);
 if(!d.recipientOther||!phone||phone===normPhone(d.buyer_phone))return;
 const uid=(await one(db,'SELECT uid FROM verified_phones WHERE phone=$1',[phone]))?.uid;
 if(uid===o.user_id||prior&&(uid??null)!==prior.user_id)return;
 const c=await channels(db,uid);
 const targets=destinations(c,kind);
 if(recipient({},{different:true,phoneOnly:!Object.keys(targets).length,event:kind==='shipped'?'courier':kind==='changed'?'delivery_date':kind}).recipientSms)
   targets.sms=phone;
 for(const [channel,destination] of Object.entries(targets)){
   if(buyer[channel]===destination)continue;
   await enqueue(db,{uid,order:o.id,kind,key:key+':other',channel,destination,recipient:'other',at,
     body:short(o,kind,point),attrs:{revision,phone}});
 }
}
// A confirmed payout supersedes unsent confirmations for the original
// purchase. Keep the payout itself, including a second legitimate tranche.
const purchaseNotices=new Set(['accepted','bank_paid','settled','received','ready','shipped','pickup_reminder',...paymentKinds]);
async function superseded(db,id,kind){
 return purchaseNotices.has(kind)&&!!await one(db,`SELECT FROM ret_units u JOIN ret_payouts p ON p.unit_id=u.id
   WHERE u.order_id=$1 LIMIT 1`,[id]);
}
async function schedule(db,e,at){
 const o=await load(db,e.order_id);
 if(!o||!o.details.kind)return true;
 const d=o.details,info=e.info||{},rev=o.edit_revision;
 const s=await state(db,o.id);
 let kind=e.kind;
 if(await superseded(db,o.id,kind))return true;
 if(kind==='withdraw_recipient'){
   const previous=await one(db,`SELECT user_id,kind,attrs->>'phone' AS phone FROM msg_outbox
      WHERE order_id=$1 AND recipient='other' AND status='sent' AND kind IN ('ready','shipped')
        AND (attrs->>'revision')::int=$2 ORDER BY id DESC LIMIT 1`,[o.id,info.beforeRevision]);
   // Two approved changes may arrive before the worker runs. Do not revoke
   // the current recipient's invitation when the original choice was restored.
   if(previous?.phone&&d.recipientOther&&normPhone(d.recipientPhone)===previous.phone&&
      d.method===(previous.kind==='ready'?'pickup':'delivery')&&o.status==='confirmed')return true;
   if(previous?.phone)await other(db,{...o,details:{...d,recipientOther:true,recipientPhone:previous.phone}},kind,e.event_key,at,rev,{prior:previous});
   return true;
 }
 if(o.status==='cancelled'&&!['cancelled','refund'].includes(kind))return true;
 if(kind==='pickup_paused'){
   if(info.revision!==rev||s?.shipped||!await require('./pointHold').held(db,d))return true;
   const buyer=destinations(await channels(db,o.user_id),kind);
   for(const [channel,destination] of Object.entries(buyer)){
     await enqueue(db,{uid:o.user_id,order:o.id,kind,key:e.event_key,at,channel,destination,
       body:content(o,kind,channel,{s}),attrs:{revision:rev}});
   }
   const prior=await one(db,`SELECT user_id FROM msg_outbox WHERE order_id=$1 AND kind='ready'
     AND recipient='other' AND attrs->>'revision'=$2 AND attrs->>'phone'=$3
     AND status IN ('sent','review') LIMIT 1`,[o.id,String(rev),normPhone(d.recipientPhone)]);
   if(prior)await other(db,o,kind,e.event_key,at,rev,{buyer,prior});
   return true;
 }
 if(kind==='changed'&&info.after?.revision!=null&&info.after.revision!==rev)return true;
 if(kind==='delivery_failed'&&(o.delivery_status!=='failed'||e.event_key!==o.id+':delivery_failed:'+rev))return true;
 if(kind==='shipped'&&o.delivery_status==='failed')return true;
 if(!['refund','cancelled'].includes(kind)&&(!s?.posted||s.issue||s.revision!==rev))return false;
 if(['shipped','ready','pickup_reminder'].includes(kind)){
   if(e.event_key!==o.id+':'+kind+':'+rev)return true;
   if(!s.covered||s.last_snapshot&&!await currentSnapshot(db,o,s))return false;
   if(kind==='shipped'&&(!s.shipped||d.method!=='delivery'))return false;
   if(kind!=='shipped'&&await require('./pointHold').held(db,d))return true;
   if(kind!=='shipped'&&(!handoff({},{pickup:d.method==='pickup',fullyReady:s.ready}).invite||s.shipped))return false;
 }
 if(kind==='accepted'&&!confirmation({},{accepted:s.posted}).messages)return false;
 const bank=d.payment==='online'?await pay.sync(db,o.id,{register:false,at}):null;
 const point=await pickup(db,d);
 let key=kind==='accepted'?o.id+':accepted:'+s.ref:e.event_key,attempt;
 if(kind==='payment_ready'){
   attempt=await one(db,`SELECT * FROM pay_attempts WHERE order_id=$1 AND revision=$2
     AND order_id||':payment_ready:'||id=$3 AND status IN ('pending','review') AND until_at>$4`,
     [o.id,rev,e.event_key,at]);
   if(!attempt)return true;
   if(!bank?.canPay)return bank?.state!=='review';
   if(attempt.status!=='pending')return true;
 }
 if(kind==='bank_paid'||kind==='settled'){
   if(bank?.returned)return true;
   if(bank?.state==='review'||!bank&&s.last_snapshot&&!await currentSnapshot(db,o,s))return false;
   const paid=bank?bank.paid:Number(s.paid);
   if(!paid||paid<Math.round(o.total*100))return true;
   info.paid=paid;
   kind='received';key=o.id+':payment:'+paid;
 }
 const to=destinations(await channels(db,o.user_id),kind);
 const change=kind==='changed'?changes(info):undefined;
 const attrs={revision:rev,attempt:attempt?.id,change};
 const context={info,s,bank,point,change};
 const hours=attempt?(await one(db,'SELECT hours FROM msg_schedule')).hours:[];
 for(const [channel,destination] of Object.entries(to)){
   const envelope={uid:o.user_id,order:o.id,channel,destination,key,kind,at,attrs,body:content(o,kind,channel,context)};
   await enqueue(db,envelope);
   for(const n of hours){
     const time=new Date(+(n>0?attempt.created_at:attempt.until_at)+hour*n);
     if(time<=attempt.created_at||time>=attempt.until_at)continue;
     await enqueue(db,{...envelope,kind:'payment_reminder',key:key+':due:'+time.toISOString(),at:time,body:content(o,'payment_reminder',channel,context)});
   }
 }
 if(['ready','shipped','delivery_failed'].includes(kind)||change?.deliveryDate&&d.method==='delivery')
   await other(db,o,kind,key,at,rev,{buyer:to,point});
 return true;
}
const reminders=require('./crmReminders');
async function tasks(db,at){
 const rows=await reminders.due(db,at);
 for(const r of rows){
   const dest=destinations(await channels(db,r.manager),'task').telegram;
   await enqueue(db,{uid:r.manager,channel:'telegram',destination:dest,kind:'task',at,attrs:r,
     recipient:'staff',key:reminders.key(r),body:reminders.body(r)});
 }
 const notices=await list(db,`SELECT 'approval:'||user_id||':'||kind AS key,user_id,channel,message FROM iam_approval_notices a
   WHERE NOT EXISTS(SELECT FROM msg_seen WHERE key='approval:'||a.user_id||':'||a.kind)
   UNION ALL SELECT 'application:'||n.item||':'||n.revision,a.user_id,n.channel,n.message FROM crm_notices n
    JOIN iam_applications a ON a.id=n.item JOIN iam_memberships m USING(user_id,kind)
    WHERE m.revision=n.revision AND NOT EXISTS(SELECT FROM msg_seen WHERE key='application:'||n.item||':'||n.revision) LIMIT 100`);
 for(const n of notices){
   const c=await channels(db,n.user_id);
   const targets=destinations(c,'application');
   const channel=targets.telegram?'telegram':n.key.startsWith('approval:')?'sms':'email';
   await enqueue(db,{uid:n.user_id,kind:'application',key:n.key,channel,at,
      destination:channel==='sms'?c.phone:targets[channel],body:n.message});
   await log(db,n.key);
 }
}
async function pickup(db,d){
 return d.method==='pickup'&&one(db,'SELECT city,address,hours FROM ship_points WHERE point=$1',[d.point]);
}
// A delayed notification can outlive the payment state printed on it. Rebuild
// only the unsent buyer's copy. Never attach amounts to logistics-only notices.
async function refresh(db,r,o,s,at){
 if(r.recipient!=='buyer')return true;
 const bank=o.details.payment==='online'?await pay.sync(db,o.id,{register:false,at}):null;
 const point=await pickup(db,o.details);
 const body=content(o,r.kind,r.channel,{s,bank,point,change:r.attrs.change});
 if(body!==r.body){
   await db.query('UPDATE msg_outbox SET body=$2 WHERE id=$1',[r.id,body]);
   r.body=body;
 }
 return true;
}
const defer=Symbol('waiting for the same 1C revision');
async function valid(db,r,at){
 const a=r.attrs;
 const c=await channels(db,r.user_id);
 if(r.kind==='verify')return c.email===r.destination&&!!c.challenge&&c.expires_at>at;
 if(r.channel!=='sms'){
   const live=destinations(c,r.kind)[r.channel];
   if(!live||r.destination&&r.destination!==live)return false;
   if(!r.destination){
     r.destination=live;
     await db.query('UPDATE msg_outbox SET destination=$1 WHERE id=$2',[live,r.id]);
   }
 }
 if(r.kind==='task')return reminders.valid(db,r,at);
 if(r.kind==='repeat'){
   // Temporary retries move due_at, but consent only covers the chosen local day.
   if((a.reminderDay??moscowDate(r.due_at))!==moscowDate(at)||await one(db,'SELECT FROM crm_clients WHERE uid=$1 AND stopped',[r.user_id]))return false;
   if(a.reminder)return !!await one(db,`SELECT FROM rep_reminders p JOIN iam_memberships m USING(user_id,kind)
     WHERE p.id=$1 AND p.user_id=$2 AND m.status='approved' AND p.closed_by_order IS NULL
       AND p.pid=$3 AND p.day=$4 AND $5=ANY(p.channels) AND 'repeat:'||p.id||':'||p.revision=$6`,
     [a.reminder,r.user_id,a.pid,moscowDate(at),r.channel,r.event_key]);
 }
 if(r.kind==='care'&&a.event)return !!await one(db,`SELECT FROM home_events e JOIN iam_pets p ON e.pet_id=p.id
   JOIN iam_memberships m ON m.user_id=p.owner_id AND m.kind='owner'
   WHERE e.id=$1 AND e.pet_id=$2 AND p.owner_id=$3 AND m.status='approved' AND p.archived IS NULL
     AND NOT e.done AND e.day-e.lead_days=$4 AND $5=ANY(e.channels) AND 'care:'||e.id||':'||e.revision=$6`,
   [a.event,a.pet,r.user_id,moscowDate(at),r.channel,r.event_key]);
 if(!r.order_id)return r.channel!=='sms'||r.destination===c.phone;
 const o=await load(db,r.order_id);
 if(!o||!['buyer','other'].includes(r.recipient)||r.recipient==='buyer'&&r.user_id!==o.user_id)return false;
 if(r.recipient==='other'&&!['ready','shipped','changed','delivery_failed','withdraw_recipient','pickup_paused'].includes(r.kind))return false;
 if(r.recipient==='other'&&r.channel==='sms'&&(r.destination!==a.phone||await phoneBlocked(db,a.phone)))return false;
 if(r.kind==='cancelled'||r.kind==='refund')return r.recipient==='buyer'&&r.user_id===o.user_id;
 if(r.kind==='withdraw_recipient'){
   if(o.status==='confirmed'&&o.edit_revision!==a.revision&&normPhone(o.details.recipientPhone)===a.phone)return false;
   const prior=await one(db,'SELECT uid FROM verified_phones WHERE phone=$1',[a.phone]);
   return (prior?.uid??null)===r.user_id&&r.user_id!==o.user_id;
 }
 if(o.edit_revision!==a.revision||o.status!=='confirmed'||await superseded(db,o.id,r.kind))return false;
 const s=await state(db,o.id);
 if(r.recipient==='other'){
   if(!o.details.recipientOther||normPhone(o.details.recipientPhone)!==a.phone||a.phone===normPhone(o.details.buyer_phone))return false;
   const verified=await one(db,'SELECT uid FROM verified_phones WHERE phone=$1',[a.phone]);
   if((verified?.uid??null)!==r.user_id||r.user_id===o.user_id)return false;
 }
 // Cancelling a previous invitation must not wait for a billing discrepancy to clear.
 if(r.kind==='pickup_paused')return s?.revision===o.edit_revision&&!s.shipped&&o.details.method==='pickup'&&
   require('./pointHold').held(db,o.details);
 if(s?.issue&&s.revision===o.edit_revision&&r.kind!=='manual')return defer;
 if(!s?.posted||s.issue||s.revision!==o.edit_revision)return false;
 if(r.kind==='delivery_failed')return o.details.method==='delivery'&&o.delivery_status==='failed';
 if(['ready','pickup_reminder','shipped'].includes(r.kind)){
   if(s.last_snapshot&&!await currentSnapshot(db,o,s))return defer;
   if(!s.covered)return false;
 }
 if(r.kind==='ready'||r.kind==='pickup_reminder')return o.details.method==='pickup'&&s.ready&&!s.shipped&&
   !await require('./pointHold').held(db,o.details)&&refresh(db,r,o,s,at);
 if(r.kind==='shipped')return o.details.method==='delivery'&&s.shipped&&o.delivery_status!=='failed'&&refresh(db,r,o,s,at);
 if(r.kind==='changed'&&r.recipient==='other')return o.details.method==='delivery';
 if(r.kind==='accepted'||r.kind==='changed')return refresh(db,r,o,s,at);
 if(r.kind==='received'){
   const bank=o.details.payment==='online'?await pay.sync(db,o.id,{register:false,at}):null;
   const paid=bank?bank.paid:Number(s.paid);
   if(bank?.returned)return false;
   if(bank?.state==='review'||!bank&&s.last_snapshot&&!await currentSnapshot(db,o,s))return defer;
   return paid>=Math.round(o.total*100)&&r.event_key===o.id+':payment:'+paid;
 }
 if(paymentKinds.includes(r.kind)){
   const bank=await pay.sync(db,o.id,{register:false,at});
   if(r.kind!=='manual'&&bank?.state==='review'&&await one(db,`SELECT FROM pay_attempts WHERE id=$1
     AND order_id=$2 AND revision=$3 AND status IN ('pending','review') AND until_at>$4`,
     [a.attempt,o.id,a.revision,at]))return defer;
   if(!bank?.canPay||!await one(db,"SELECT FROM pay_attempts WHERE id=$1 AND order_id=$2 AND status='pending' AND until_at>$3",[a.attempt,o.id,at]))return false;
   if(r.kind==='manual')return r.recipient==='buyer'&&r.channel==='sms'&&!!r.destination&&
     r.destination===await buyerPhone(db,o.user_id);
   if(r.kind==='payment_reminder')return !!paymentNotice({},{due:bank.due,dispatched:s.shipped}).reminders;
 }
 return true;
}
// The optional callback belongs to the local or preview simulator only.
// A lost acknowledgement is quarantined, never retried blindly.
async function processQueue(db,{at=new Date(),send=async()=> 'sent'}={}){
 if(!await pay.allowed(db,'notifications'))return;
 const candidates=await list(db,`SELECT o.id FROM orders o JOIN ut_state s ON s.order_id=o.id
    WHERE o.details->>'method'='pickup' AND o.details->>'version'='2'
      AND (s.ready AND NOT s.shipped OR EXISTS(SELECT FROM ops_pickup p WHERE p.order_id=o.id AND p.ended_at IS NULL))
      ORDER BY o.id FOR UPDATE OF o SKIP LOCKED`);
 for(const r of candidates)await ops.remind(db,r.id,at);
 await tasks(db,at);
 // Rotate events waiting for a matching revision behind unexamined events.
 // Using the database clock also works when a test advances the business date.
 const events=await list(db,`SELECT e.*,w.checked_at FROM v2_events e
   LEFT JOIN msg_waiting w ON w.event_id=e.id WHERE kind IN
   ('accepted','changed','cancelled','payment_ready','settled','bank_paid','refund','ready','shipped','withdraw_recipient','delivery_failed','pickup_reminder','pickup_paused')
   AND NOT EXISTS(SELECT FROM msg_seen WHERE key=e.event_key)
   ORDER BY coalesce(w.checked_at,e.created_at),e.id LIMIT 300 FOR UPDATE OF e SKIP LOCKED`);
 const waiting=[],finished=[];
 for(const e of events){
   if(!await schedule(db,e,at)){waiting.push(e.id);continue;}
   await log(db,e.event_key);
   if(e.checked_at)finished.push(e.id);
 }
 if(waiting.length)await db.query(`INSERT INTO msg_waiting(event_id) SELECT unnest($1::bigint[])
   ON CONFLICT (event_id) DO UPDATE SET checked_at=clock_timestamp()`,[waiting]);
 if(finished.length)await db.query('DELETE FROM msg_waiting WHERE event_id=ANY($1::bigint[])',[finished]);
 // A temporary sync problem must not consume a retry, revoke a future
 // reminder, or fill up the whole batch. Cancellation and revision changes
 // still invalidate the old rows immediately. Never postpone a manual SMS.
 const queue=await list(db,`SELECT q.* FROM msg_outbox q WHERE q.status='queued' AND
    (q.due_at<=$1 OR q.kind='payment_reminder') AND NOT EXISTS(
      SELECT FROM orders o JOIN ut_state s ON s.order_id=o.id AND s.revision=o.edit_revision
      WHERE o.id=q.order_id AND o.status='confirmed' AND s.issue IS NOT NULL AND s.issue<>''
       AND q.attrs->>'revision'=o.edit_revision::text
       AND q.kind NOT IN ('cancelled','refund','withdraw_recipient','pickup_paused','manual'))
    ORDER BY q.due_at>$1,q.attrs->>'deferredAt' NULLS FIRST,q.due_at,q.id LIMIT 300 FOR UPDATE OF q SKIP LOCKED`,[at]);
 for(const r of queue){
   const resultCheck=await valid(db,r,at);
   if(resultCheck===defer){
     // Let unrelated envelopes through even during a long bank outage.
     await db.query(`UPDATE msg_outbox SET attrs=attrs||jsonb_build_object('deferredAt',clock_timestamp()) WHERE id=$1`,[r.id]);
     continue;
   }
   if(!resultCheck){
     await db.query("UPDATE msg_outbox SET status='cancelled' WHERE id=$1",[r.id]);continue;
   }
   if(r.due_at>at)continue;
   const receipt=await one(db,'SELECT FROM msg_receipts WHERE envelope=$1',[r.id]);
   let result;
   try{result=receipt?'sent':await send(r);}
   catch{result='unknown';} // A thrown transport error does not prove non-delivery.
   const status=result==='sent'?'sent':result==='temporary'&&r.attempts<2?'queued':
     ['failed','permanent','temporary'].includes(result)?'failed':'review';
   if(status==='queued'&&r.kind==='repeat'&&!r.attrs.reminderDay)
     await db.query('UPDATE msg_outbox SET attrs=$1 WHERE id=$2',[{...r.attrs,reminderDay:moscowDate(r.due_at)},r.id]);
   if(status==='sent')await db.query('INSERT INTO msg_receipts(envelope,accepted_at) VALUES($1,$2) ON CONFLICT DO NOTHING',[r.id,at]);
   if(result==='permanent'&&r.user_id&&r.channel!=='sms')await db.query(`
     INSERT INTO msg_contacts(user_id,errors) VALUES($1,jsonb_build_object($2::text,true))
     ON CONFLICT(user_id) DO UPDATE SET errors=msg_contacts.errors||EXCLUDED.errors`,[r.user_id,r.channel]);
   await db.query(`UPDATE msg_outbox SET status=$2,attempts=attempts+1,sent_at=CASE WHEN $2='sent' THEN $3::timestamptz END,
     due_at=CASE WHEN $2='queued' THEN $3::timestamptz + make_interval(mins=>CASE WHEN attempts=0 THEN 5 ELSE 30 END) ELSE due_at END WHERE id=$1`,
     [r.id,status,at]);
 }
}
async function panel(db,req,o,{staff}){
 if(!staff||o.status!=='confirmed'||o.details.payment!=='online'||!await buyerPhone(db,o.user_id))return '';
 const row=await one(db,"SELECT id FROM pay_attempts WHERE order_id=$1 AND status='pending' AND until_at>now() AND revision=$2",[o.id,o.edit_revision]);
 if(!row)return '';
 const queued=!await manualKey(db,o.id,row.id);
 return html`<section class="panel"><h3>СМС покупателю</h3><p>№${o.id} ${url(o.id)}</p>
   ${queued?html`<small>Записано на стенде</small>`:html`<form method="post" action="/manager/v2-orders/${o.id}/sms">
     <button name="recipient" value="buyer" class="btn">Отправить в имитатор СМС</button></form>`}</section>`;
}
module.exports={preferences,outbox,confirmation,recipient,paymentNotice,handoff,path,flags,settings,policy,manual,channels,destinations,enqueue,processQueue,panel};
