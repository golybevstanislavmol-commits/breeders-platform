'use strict';
const {page,flash}=require('../http/pages');
const notices=require('../v2NoticeViews');
const center=require('../services/v2/noticeCenter');
const {wrap}=require('../http/access');
const {inTx}=require('../db/transaction');
const {html}=require('../html');
const msg=require('../services/v2/msg');
const desk=require('../services/v2/noticeDesk');
const journal=require('../v2NoticeDeskViews');
const {path}=msg;
const admin='/manager/v2-notifications';
const guarded=fn=>wrap(async(req,res)=>{
 res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer'});
 try{await fn(req,res);}catch(e){
   if(!e.iamStatus)throw e;
   res.status(e.iamStatus);
   page(req,res,'Уведомления',html`<section class="panel"><p>${e.message}</p><a href="${req.path}">Вернуться</a></section>`);
 }
});
module.exports=function register(app){
 app.get(path,guarded(async(req,res)=>{
   const model=await inTx(db=>center.read(db,req));
   const token=typeof req.query.token==='string'&&/^[a-f0-9]{48}$/.test(req.query.token)?req.query.token:null;
   page(req,res,'Уведомления',notices.view(model,token));
 }));
 app.post(path,guarded(async(req,res)=>{
   const action=req.body.action;
   await inTx(db=>msg.settings(db,req));
   flash(req,'ok',action==='preferences'?'Настройки сохранены.':action==='email'?'Письмо создано на стенде.':'Настройки уведомлений обновлены.');
   res.redirect(303,path);
 }));
 app.get(admin,guarded(async(req,res)=>{
   page(req,res,'Оповещения',journal(await inTx(db=>desk.read(db,req))));
 }));
 app.post(admin,guarded(async(req,res)=>{
   if(!req.body.action||req.body.action==='policy'){
     await inTx(db=>msg.policy(db,req));
     flash(req,'ok','Сроки сохранены для новых ссылок.');
     return res.redirect(303,admin);
   }
   const {order,info}=await inTx(db=>desk.change(db,req));
   flash(req,'ok',info);
   res.redirect(303,admin+'?order='+order);
 }));
 app.post(['/admin/desk/:id/payment','/manager/orders/:id/payment'],(req,res)=>res.sendStatus(403));
 app.post('/manager/v2-orders/:id/sms',guarded(async(req,res)=>{
   await inTx(db=>msg.manual(db,req));res.redirect(303,'/manager/v2-orders/'+req.params.id);
 }));
};
