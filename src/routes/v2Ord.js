'use strict';
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page,flash}=require('../http/pages');
const {html}=require('../html');
const ord=require('../services/v2/ord');
const view=require('../v2OrdViews');
const my='/app/orders',desk='/manager/v2-orders';

// Legacy links name a site account (uN) or an archive contact (cN). Never
// resolve a contact by phone or transfer an old form's prices and quantities.
async function legacyCreate(db,req){
  const picker=desk+'/create';
  await require('../services/v2/crm').actor(db,req.user);
  const {subject,repeat}=req.query;
  const {positiveInt}=require('../services/v2/iamShop');
  const uid=typeof subject==='string'&&subject.startsWith('u')&&positiveInt(subject.slice(1));
  if(!uid)return picker;
  let source;
  if(repeat!==undefined){
    const archived=typeof repeat==='string'&&repeat.startsWith('a');
    const id=positiveInt(archived?repeat.slice(1):repeat);
    if(!id)return picker;
    // Only a reconciled, allocated archive purchase can supply a V2 repeat.
    const sql=archived?
      `SELECT l.kind,l.ref FROM archive_orders a JOIN rep_lines l ON l.ref=a.ref::text
       WHERE a.id=$1 AND a.posted AND l.uid=$2 AND l.order_id IS NULL LIMIT 1`:
      `SELECT coalesce(details->>'kind','breeder') AS kind FROM orders
       WHERE id=$1 AND user_id=$2`;
    source=(await db.query(sql,[id,uid])).rows[0];
    if(!source)return picker;
  }
  let ctx;
  try{ctx=await ord.customer(db,req,String(uid),source?.kind);}
  catch(e){if(e.iamStatus===403)return picker;throw e;}
  const target=picker+'/'+uid;
  if(!source)return target;
  const rep=require('../services/v2/rep');
  const token=source.ref?(await rep.history(db,ctx)).orders.find(o=>!o.id&&o.lines[0].ref===source.ref)?.token:repeat;
  if(!token)return picker;
  // The normal checkout calls rep.prefill again with the current permissions,
  // product bindings and prices. No other parameters cross this redirect.
  return target+'?'+new URLSearchParams({kind:ctx.iam.kind,repeat:token,kennelId:'general'});
}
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
  // Match "new" before the old /:id alias. Never replay a V1 form as V2.
  const oldCreate=['/manager/orders/new','/admin/desk/new'];
  app.get('/admin/desk/new',require('../http/access').admin);
  route('get',oldCreate,async(req,res)=>res.redirect(await inTx(db=>legacyCreate(db,req))));
  app.post(oldCreate,(req,res)=>res.sendStatus(403));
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
