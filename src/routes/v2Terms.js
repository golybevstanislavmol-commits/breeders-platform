const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {isLead}=require('../department');
const campaigns=require('../services/v2/campaigns');
const path='/manager/terms';
const permit=(req,res,next)=>req.user?.is_admin || isLead(req.user) ? next() : res.sendStatus(403);
module.exports=app=>{
 app.get('/manager/offers',permit,(req,res)=>res.redirect(path));
 app.get(path,permit,wrap(async(req,res)=>page(req,res,'Акции',await campaigns.view(pool,req.query))));
 app.post(path,permit,wrap(async(req,res)=>{
   const code=await inTx(db=>campaigns.save(db,req.user,req.body));
   if(code===303)return res.redirect(303,path);
   res.status(code).send(code===409?'Откройте акцию заново. Проверьте версию, артикулы, фасовки и лимит 12 одновременных предложений.':'Проверьте параметры акции.');
 }));
};
