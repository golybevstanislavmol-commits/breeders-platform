'use strict';
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {html}=require('../html');
const {page}=require('../http/pages');
const {check}=require('../services/v2/home');
const cart=require('../services/v2/cart');
const crm=require('../services/v2/crm');
const rep=require('../services/v2/rep');
const views=require('../v2RepViews');

module.exports=function register(app){
 function route(method,url,title,fn){
   app[method](url,wrap(async(req,res)=>{
     try{
       if(req.iam)req.iam.context=require("../phones").hash("iam-cart:"+req.sessionID);
       const result=await inTx(db=>fn(db,req));
       if(result.redirect)return res.redirect(303,result.redirect);
       page(req,res,title,result);
     }catch(e){
       const status=e.homeStatus||e.iamStatus||e.levelStatus;
       if(!status)throw e;
       res.status(status);
       page(req,res,'Проверьте данные',html`<section class="panel"><p>${e.message}</p><a href="${req.path}">Вернуться</a></section>`);
     }
   }));
 }
 const path='/app/repeat',staff='/manager/repeat';
 route('get',path,'Повторить покупку',async(db,req)=>{
   check(req.iam?.status==='approved','Войдите в клуб.',403);
   return views.customer(await rep.prepare(db,req,{token:req.query.id}));
 });
 route('post',path,'Повторить покупку',async(db,req)=>{
   check(req.iam?.status==='approved','Войдите в клуб.',403);
   await crm.lock(db);
   const status=await cart.permission(db,req,req.body);
   check(status===200,'Выбранные условия изменились. Обновите страницу.',status);
   if(req.body.action==='merge'){
     await rep.merge(db,req);
     return {redirect:'/app/cart'};
   }
   check(['remind','off'].includes(req.body.action));
   await rep.remind(db,req);
   return {redirect:path+'#calendar'};
 });
 route('get',staff,'Повторные покупки',async(db,req)=>views.queue(await rep.queue(db,await crm.actor(db,req.user),req.query)));
 route('get',staff+'/:subject','Покупки клиента',async(db,req)=>
   views.profile(await rep.panel(db,await crm.actor(db,req.user),req.params.subject,req.query.kind)));
 route('post',staff+'/:subject','Покупки клиента',async(db,req)=>{
   await rep.action(db,await crm.actor(db,req.user),req.params.subject,req.body);
   return {redirect:staff+'/'+req.params.subject+'?kind='+encodeURIComponent(req.body.kind)};
 });
};
