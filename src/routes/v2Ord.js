'use strict';
const {inTx}=require('../db/transaction');
const {pool}=require('../db');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html}=require('../html');
const ord=require('../services/v2/ord');
const view=require('../v2OrdViews');
const my='/app/orders',desk='/manager/v2-orders';
module.exports=function register(app){
  function route(method,path,fn){
    app[method](path,wrap(async(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{await fn(req,res);}
      catch(e){
        const code=e.iamStatus||e.levelStatus||e.shipStatus;
        if(!code)throw e;
        res.status(code);
        page(req,res,'Проверьте заказ',html`<section class="panel"><h1>${e.message}</h1>
          <p><a href="${req.path.startsWith('/manager/')?desk:my}">К заказам</a></p></section>`);
      }
    }));
  }
  function form(path,opts={}){
    for(const method of ['get','post'])route(method,path,async(req,res)=>{
      const model=await inTx(db=>ord.checkout(db,req,opts));
      if(model.result)return res.redirect(303,(opts.staff?desk:my)+'/'+model.result);
      res.status(model.status);
      page(req,res,'Оформление заказа',view.checkout(model));
    });
  }
  form('/app/checkout');
  form(my+'/:id/edit',{edit:true});
  form(desk+'/create/:id',{staff:true});
  route('post',my+'/:id/cancel',async(req,res)=>{
    if(req.body.action!=='cancel')return res.sendStatus(422);
    await inTx(db=>ord.withdraw(db,req));
    res.redirect(303,my+'/'+req.params.id);
  });
  for(const [prefix,staff] of [[my,false],[desk,true]]){
    route('get',prefix,async(req,res)=>{
      const rows=await inTx(db=>ord.list(db,req,staff));
      page(req,res,'Заказы',view.list(rows,staff));
    });
    route('get',prefix+'/:id',async(req,res)=>{
      const model=await inTx(db=>ord.show(db,req,staff));
      const panels=await require('../services/v2/orderPanels')(pool,req,model.order,{staff});
      page(req,res,'Заказ № '+model.order.id,view.card(model,panels));
    });
  }
  route('post',desk+'/:id',async(req,res)=>{
    const order=await inTx(db=>ord.decide(db,req));
    res.redirect(303,desk+'/'+order.id);
  });
};
