'use strict';
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html}=require('../html');
const ops=require('../services/v2/ops');
const crm=require('../services/v2/crm');
const guarded=fn=>wrap(async(req,res)=>{
 try{await fn(req,res);}catch(e){
   if(!e.iamStatus)throw e;
   res.status(e.iamStatus);page(req,res,'Получение заказа',html`<p class="panel">${e.message}</p><a href="/manager/v2-orders">К заказам</a>`);
 }
});
module.exports=function register(app){
 const contacts='/manager/v2-contacts';
 app.get(contacts,guarded(async(req,res)=>{
   const rows=await inTx(async db=>{
     const actor=await crm.actor(db,req.user);
     if(!crm.elevated(actor))return null;
     return (await db.query(`SELECT s.*,c.phone,c.chat FROM (SELECT 0 AS id,'Отдел' AS name UNION ALL
        SELECT id,name FROM crm_staff) s LEFT JOIN ops_contacts c ON c.manager=s.id ORDER BY s.id`)).rows;
   });
   if(!rows)return res.sendStatus(403);
   page(req,res,'Рабочие контакты',html`<h1>Контакты для покупателей</h1>${rows.map(r=>html`
     <form method="post" class="form panel"><h2>${r.name}</h2><input type="hidden" name="manager" value="${r.id}">
     <label>Рабочий телефон<input type="tel" name="phone" value="${r.phone}"></label>
     <label>Рабочий чат<input type="url" name="chat" value="${r.chat}"></label><button class="btn">Сохранить</button></form>`)}`);
 }));
 app.post(contacts,guarded(async(req,res)=>{await inTx(db=>ops.saveContacts(db,req));res.redirect(303,contacts);}));
 app.post('/manager/v2-orders/:id/ops',guarded(async(req,res)=>{
   await inTx(db=>ops.action(db,req));res.redirect(303,'/manager/v2-orders/'+req.params.id);
 }));
};
