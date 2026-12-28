'use strict';
const {html}=require('../../html');
const {stop}=require('./crmCalendar');
const {one}=require('./ut');
const crm=require('./crm');
const {phoneSearch,normPhone}=require('../../input');

const path='/manager/v2-contacts';
const issue=(_,{managerChat,departmentChat})=>({chat:managerChat||departmentChat});
const link=/^https:\/\/(?:t\.me|wa\.me|m\.vk\.com|vk\.me|web\.max\.ru|max\.ru)\/(?!\.{1,2}\/?$)[\w+.-]+\/?$/i;

async function saveContacts(db,req){
 const actor=await crm.actor(db,req.user),b=req.body;
 if(typeof b.manager!=='string'||!/^(?:0|[1-9]\d{0,9})$/.test(b.manager)||+b.manager>2147483647)
   stop(422,'Укажите сотрудника.');
 const id=+b.manager;
 if(!crm.elevated(actor)&&actor.id!==id)stop(403,'Можно менять только свои рабочие контакты.');
 if(id&&!await one(db,'SELECT FROM crm_staff WHERE id=$1',[id]))stop(422,'Укажите сотрудника.');
 const phone=typeof b.phone==='string'?b.phone.trim():'';
 const chat=typeof b.chat==='string'?b.chat.trim():'';
 const tel=phone&&phoneSearch(phone)&&normPhone(phone);
 if((b.phone!=null&&typeof b.phone!=='string')||(b.chat!=null&&typeof b.chat!=='string')||
    phone.length>48||chat.length>240||(phone&&!tel)||(chat&&!link.test(chat)))
   stop(422,'Проверьте рабочий телефон и ссылку на чат.');
 await db.query(`INSERT INTO ops_contacts(manager,phone,chat,actor) VALUES($1,$2,$3,$4) ON CONFLICT(manager)
    DO UPDATE SET phone=$2,chat=$3,actor=$4,changed_at=now()`,[id,tel||null,chat||null,actor.id]);
 return id;
}

async function settings(db,user){
 const actor=await crm.actor(db,user),all=crm.elevated(actor);
 const {rows}=await db.query(`SELECT s.id,s.name,c.phone,c.chat FROM (SELECT 0 AS id,'Отдел' AS name UNION ALL
     SELECT id,name FROM crm_staff) s LEFT JOIN ops_contacts c ON c.manager=s.id
     WHERE $1 OR s.id=$2 ORDER BY s.id`,[all,actor.id]);
 return {rows,all};
}

// Orders are authorized by ORD. Only an active, order-specific substitution may
// override the department while the permanent manager is away.
async function panel(db,uid,id=null,departmentOnly=false){
 const c=await one(db,`SELECT own.phone,own.chat,dept.phone AS backup,dept.chat AS fallback
   FROM crm_clients c LEFT JOIN crm_open_orders w ON w.uid=c.uid AND w.order_id=$2
   LEFT JOIN ops_contacts own ON NOT $3 AND own.manager=CASE WHEN c.lease IS NULL THEN c.manager ELSE w.worker END
   LEFT JOIN ops_contacts dept ON dept.manager=0
   WHERE c.uid=$1`,[uid,id,departmentOnly]);
 if(!c)return '';
 const ownChat=link.test(c.chat)?c.chat:null;
 const chat=issue({},{managerChat:ownChat,departmentChat:link.test(c.fallback)?c.fallback:null}).chat;
 const tel=c.phone||c.backup;
 if(!tel&&!chat)return '';
 const body=html`<div class="ops-options">
   ${tel&&html`<a href="tel:${tel}"><strong>Позвонить</strong>
     <span>${c.phone?'Менеджер':'Отдел'} · ${tel}</span></a>`}
   ${chat&&html`<a href="${chat}${id?'?text='+encodeURIComponent('Заказ № '+id):''}" rel="noreferrer">
     <strong>Написать</strong><span>${ownChat?'Менеджер':'Отдел'}${id&&' · Заказ № '+id}</span></a>`}
 </div>`;
 return html`<link rel="stylesheet" href="/v2OpsContacts.css">
   <section class="panel ops-contact">${id?html`<details><summary>Связаться с менеджером</summary>
     ${body}
     <p>Если с товаром что-то не так, назовите артикул и количество. По возможности пришлите фото повреждения, упаковки целиком и маркировки, где видны номер партии и срок годности. Можно обратиться и без фото.</p>
     <p>Если сомневаетесь в безопасности корма, не используйте его.</p>
   </details>`:html`<h2>${c.phone||ownChat?'Связаться с менеджером':'Связаться с отделом'}</h2>${body}`}</section>`;
}
async function help(db,user){
 if(!user||user.is_admin||user.role!=='breeder'||user.desk_guest)return '';
 const active=await one(db,`SELECT m.status FROM iam_active a JOIN iam_memberships m USING(user_id,kind)
   JOIN users u ON u.id=a.user_id WHERE a.user_id=$1 AND u.access_epoch=$2 AND u.home_closed_at IS NULL
   AND m.status IN ('approved','pending','clarify')`,[user.id,user.access_epoch]);
 return active?panel(db,user.id,null,active.status!=='approved'):'';
}

module.exports={path,saveContacts,settings,panel,help,issue};
