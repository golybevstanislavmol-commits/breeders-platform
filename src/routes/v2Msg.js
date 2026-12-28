'use strict';
const {page}=require('../http/pages');
const {pool}=require('../db');
const {wrap}=require('../http/access');
const {inTx}=require('../db/transaction');
const {html}=require('../html');
const msg=require('../services/v2/msg');
const crm=require('../services/v2/crm');
const {path}=msg;
const admin='/manager/v2-notifications';
const guarded=fn=>wrap(async(req,res)=>{
 try{await fn(req,res);}catch(e){
   if(!e.iamStatus)throw e;
   res.status(e.iamStatus);
   page(req,res,'Уведомления',html`<section class="panel"><p>${e.message}</p><a href="${req.path}">Вернуться</a></section>`);
 }
});
module.exports=function register(app){
 app.get(path,guarded(async(req,res)=>{
   const c=await msg.channels(pool,req.user.id);
   const token=req.query.token;
   res.set('Referrer-Policy','no-referrer');
   const box=(f,label)=>html`<label><input type="checkbox" name="${f}" value="1" ${(c[f]??['telegram','orders_email'].includes(f))&&'checked'}> ${label}</label>`;
   page(req,res,'Уведомления',html`<h1 class="h1">Уведомления</h1>
    ${token&&html`<form method="post" class="panel"><input type="hidden" name="token" value="${token}">
     <button class="btn" name="action" value="verify">Подтвердить адрес</button></form>`}
    <section class="panel"><h2>Каналы</h2>
    <p>Это тестовый стенд. Сообщения остаются в имитаторе.</p>
    <p>${c.email_verified_at?'Почта подтверждена':c.email?'Откройте ссылку из письма для подтверждения':'Добавьте почту'}</p>
    ${Object.keys(c.errors||{}).length>0&&html`<p role="alert">Не удалось доставить сообщение. Обновите контакт.</p>`}
    <form class="form" method="post"><label>Электронная почта<input name="email" type="email" value="${c.email}" maxlength="254" required></label>
    <button class="btn" name="action" value="email">Запросить подтверждение</button></form>
    ${c.sandbox_tg||c.tg_chat_id?html`<p>Telegram подключён</p>`:
      html`<form method="post"><button class="link" name="action" value="sandbox">Подключить тестовый Telegram</button></form>`}
    </section><form method="post" class="form panel">
    <h2>По заказам</h2>${box('telegram','Telegram')}${box('orders_email','Почта')}
    ${[['repeat','Напоминания о корме'],['care','Забота о питомце'],['marketing','Предложения клуба']].map(([f,name])=>html`
      <h2>${name}</h2>${box(f+'_tg','Telegram')}${box(f+'_email','Почта')}`)}
    <button class="btn" name="action" value="preferences">Сохранить</button></form>`);
 }));
 app.post(path,guarded(async(req,res)=>{
   await inTx(db=>msg.settings(db,req));res.redirect(303,path);
 }));
 app.get(admin,guarded(async(req,res)=>{
   const model=await inTx(async db=>{
     const actor=await crm.actor(db,req.user);
     if(!crm.elevated(actor))return null;
     const {rows:[policy]}=await db.query('SELECT * FROM msg_schedule');
     const {rows}=await db.query('SELECT kind,status,count(*)::integer AS n FROM msg_outbox GROUP BY kind,status ORDER BY kind,status');
     return {policy,rows};
   });
   if(!model)return res.sendStatus(403);
   page(req,res,'Оповещения',html`<h1>Напоминания об оплате</h1><form method="post" class="form panel">
    <label>Сроки в часах через запятую<input name="offsets" value="${model.policy.hours.join(',')}"></label>
    <p>24 — через сутки после выставления. −24 — за сутки до конца срока. Чтобы отключить напоминания, оставьте поле пустым.</p>
    <button class="btn">Сохранить для новых ссылок</button></form>
    <section class="panel"><h2>Журнал имитатора</h2>${model.rows.map(r=>html`<p>${r.kind} · ${r.status} · ${r.n}</p>`)}</section>`);
 }));
 app.post(admin,guarded(async(req,res)=>{
   await inTx(db=>msg.policy(db,req));res.redirect(303,admin);
 }));
 app.post(['/admin/desk/:id/payment','/manager/orders/:id/payment'],(req,res)=>res.sendStatus(403));
 app.post('/manager/v2-orders/:id/sms',guarded(async(req,res)=>{
   await inTx(db=>msg.manual(db,req));res.redirect(303,'/manager/v2-orders/'+req.params.id);
 }));
};
