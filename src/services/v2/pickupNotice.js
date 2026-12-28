'use strict';

const {html}=require('../../html');
const {normPhone}=require('../../input');
const {one}=require('./ut');
const {stop}=require('./crmCalendar');
const {short}=require('./msgContent');
const msg=require('./msg');

// Only the buyer can withdraw a delivered invitation for their current
// recipient. Never accept a phone, channel or destination from the form.
async function invitation(db,o){
 const d=o.details;
 if(o.status!=='cancelled'||d.method!=='pickup'||!d.recipientOther)return null;
 const phone=normPhone(d.recipientPhone);
 if(!phone||phone===normPhone(d.buyer_phone))return null;
 const user=await one(db,'SELECT uid FROM verified_phones WHERE phone=$1',[phone]);
 if(user?.uid===o.user_id)return null;
 const uid=user?.uid??null;
 const key=o.id+':withdraw_recipient:'+o.edit_revision+':other';
 const {rows}=await db.query(`SELECT channel,destination FROM msg_outbox WHERE order_id=$1
   AND recipient='other' AND kind='ready' AND status='sent'
   AND user_id IS NOT DISTINCT FROM $2 AND attrs->>'phone'=$3 AND attrs->>'revision'=$4
   ORDER BY id`,[o.id,uid,phone,String(o.edit_revision)]);
 if(!rows.length)return null;
 const existing=await one(db,`SELECT bool_or(status='sent') AS sent,bool_or(status='queued') AS queued
    FROM msg_outbox WHERE event_key=$1 HAVING count(*)>0`,[key]);
 if(existing)return {existing};
 const live=msg.destinations(await msg.channels(db,uid),'withdraw_recipient');
 const targets=rows.filter(r=>r.channel==='sms'?r.destination===phone:live[r.channel]===r.destination);
 return {phone,uid,key,targets};
}

async function panel(db,o){
 const choice=await invitation(db,o);
 if(!choice)return '';
 const {existing,targets}=choice;
 const note=existing?.sent?'Получателю сообщили об отмене самовывоза.':
   existing?.queued?'Предупреждение об отмене самовывоза в очереди.':
   !targets?.length?'Доставку сообщения об отмене подтвердить не удалось. Свяжитесь с получателем лично.':'';
 return html`<section class="panel"><h2>Самовывоз отменён</h2>
   ${note?html`<p>${note}</p>`:html`<p>Получателю уже приходило приглашение. Можно сообщить, что ехать не нужно.</p>
   <form method="post" action="/app/orders/${o.id}/notify-stop">
     <input type="hidden" name="revision" value="${o.edit_revision}">
     <button name="action" value="notifyStop" class="btn">Предупредить получателя</button>
   </form>`}</section>`;
}

async function request(db,req){
 const {order:o}=await require('./ord').get(db,req,req.params.id,false);
 const choice=await invitation(db,o);
 if(req.body.action!=='notifyStop'||req.body.revision!==String(o.edit_revision)||!choice?.targets?.length)
   stop(409,'Предупреждение недоступно или уже создано. Откройте заказ заново.');
 const {phone,uid,key,targets}=choice;
 for(const {channel,destination} of targets){
   await msg.enqueue(db,{uid,order:o.id,channel,destination,kind:'withdraw_recipient',recipient:'other',
     key,body:short(o,'withdraw_recipient'),attrs:{phone,revision:o.edit_revision}});
 }
}
module.exports={panel,request};
