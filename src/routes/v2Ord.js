'use strict';
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page,flash}=require('../http/pages');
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
          ${/^\/manager\/v2-orders\/\d+$/.test(req.path)&&[409,422].includes(code)&&html`<p><a href="${req.path}">Открыть заказ заново</a></p>`}
          <p><a href="${req.path.startsWith('/manager/')?desk:my}">К заказам</a></p></section>`);
      }
    }));
  }
  function form(path,opts={}){
    for(const method of ['get','post'])route(method,path,async(req,res)=>{
      const model=await inTx(db=>ord.checkout(db,req,opts));
      if(model.result){
        if(!opts.staff&&!opts.edit)flash(req,'ok','Заказ № '+model.result+' оформлен. Следить за его статусом можно в разделе «Заказы».');
        return res.redirect(303,(opts.staff?desk:my)+'/'+model.result);
      }
      if(!opts.staff&&!opts.edit)req.basket=model.inv;
      res.status(model.status);
      page(req,res,'Оформление заказа',view.checkout(model));
    });
  }
  // Preserve archived links from staff messages without exposing the former desk forms.
  route('get','/manager/orders/archive',async(req,res)=>{
    await inTx(db=>require('../services/v2/crm').actor(db,req.user));
    res.redirect(desk+'?history=1');
  });
  route('get','/manager/orders/:id',async(req,res)=>{
    const prior=await inTx(db=>require('../services/v2/priorOrders').card(db,req,true));
    if(!prior)return res.sendStatus(403);
    res.redirect(desk+'/'+req.params.id+'?history=1');
  });
  form('/app/checkout');
  form(my+'/:id/edit',{edit:true});
  form(desk+'/create/:id',{staff:true});
  form(desk+'/:id/edit',{staff:true,edit:true});
  route('post',my+'/:id/notify-stop',async(req,res)=>{
    await inTx(db=>require('../services/v2/pickupNotice').request(db,req));
    res.redirect(303,my+'/'+req.params.id);
  });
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
      const {model,panels,prior}=await inTx(async db=>{
        const prior=await require('../services/v2/priorOrders').card(db,req,staff);
        if(prior)return {prior};
        const model=await ord.show(db,req,staff);
        const panels=await require('../services/v2/orderPanels')(db,req,model.order,{staff});
        return {model,panels};
      });
      if(prior)return page(req,res,'Заказ № '+req.params.id,prior);
      page(req,res,'Заказ № '+model.order.id,view.card(model,panels));
    });
  }
  route('post',desk+'/:id/cancel',async(req,res)=>{
    const id=await inTx(db=>ord.cancelByManager(db,req));
    flash(req,'ok','Заказ № '+id+' отменён.');
    res.redirect(303,desk);
  });
  route('post',desk+'/:id',async(req,res)=>{
    const order=await inTx(db=>ord.decide(db,req));
    res.redirect(303,desk+'/'+order.id);
  });
};
