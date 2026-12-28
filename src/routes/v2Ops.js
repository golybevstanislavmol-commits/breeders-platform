'use strict';
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page,flash}=require('../http/pages');
const {html}=require('../html');
const ops=require('../services/v2/ops');
const {path:contacts,settings}=require('../services/v2/opsContacts');
const guarded=fn=>wrap(async(req,res)=>{
 try{await fn(req,res);}catch(e){
   if(!e.iamStatus)throw e;
   const config=req.path===contacts;
   res.status(e.iamStatus);
   page(req,res,config?'Рабочие контакты':'Получение заказа',html`<p class="panel" role="alert">${e.message}</p>
     ${config&&e.iamStatus===422?html`<a href="${contacts}">Вернуться к контактам</a>`:html`<a href="/manager/v2-orders">К заказам</a>`}`);
 }
});
module.exports=function register(app){
 app.get(contacts,guarded(async(req,res)=>{
   const {rows,all}=await inTx(db=>settings(db,req.user));
   page(req,res,'Рабочие контакты',html`<link rel="stylesheet" href="/v2OpsContacts.css">
    <div class="ops-settings"><h1>${all?'Контакты для покупателей':'Мой рабочий контакт'}</h1>
    <p>Покупатель увидит рабочий номер и ссылку на чат. Если один из них не указан, используем соответствующий контакт отдела.</p>
    <p>Подойдут ссылки на Telegram, WhatsApp, VK или MAX. Оставьте поле пустым, чтобы убрать контакт.</p>
    ${rows.map(r=>html`<form method="post" class="form panel" id="contact-${r.id}">
     <h2>${r.name}</h2><input type="hidden" name="manager" value="${r.id}">
     ${r.id===0&&(!r.phone||!r.chat)&&html`<p class="hint">Заполните оба контакта отдела, чтобы клиент мог и позвонить, и написать до закрепления за менеджером.</p>`}
     <label>Рабочий телефон<input type="tel" name="phone" autocomplete="off" maxlength="48" value="${r.phone}" placeholder="+7 000 000-00-00"></label>
     <label>Рабочий чат<input type="url" name="chat" autocomplete="off" maxlength="240" value="${r.chat}" placeholder="https://t.me/…"></label>
     <button class="btn">Сохранить</button></form>`)}
    </div>`);
 }));
 app.post(contacts,guarded(async(req,res)=>{
   const id=await inTx(db=>ops.saveContacts(db,req));
   flash(req,'ok','Рабочие контакты сохранены.');
   res.redirect(303,contacts+'#contact-'+id);
 }));
 app.post('/manager/v2-orders/:id/ops',guarded(async(req,res)=>{
   await inTx(db=>ops.action(db,req));res.redirect(303,'/manager/v2-orders/'+req.params.id);
 }));
};
