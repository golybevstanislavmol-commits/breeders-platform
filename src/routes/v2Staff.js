'use strict';
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html,rub}=require('../html');
const {inTx}=require('../db/transaction');
const {isStaff}=require('../department');
const crm=require('../services/v2/crm');
const shop=require('../services/v2/iamShop');
const path='/manager/catalog';
module.exports=app=>{
  const staff=(req,res,next)=>isStaff(req.user)?next():res.sendStatus(403);
  app.get('/manager/profile',staff,(req,res)=>page(req,res,'Рабочий профиль',
    require('../views').profilePage({user:req.user,staff:true})));
  app.post('/manager/password',staff,require('./account').password);
  app.get([path,path+'/:id'],wrap(async(req,res)=>{
    const kind=req.query.kind==='owner'?'owner':'breeder';
    const query=typeof req.query.q==='string'?req.query.q.trim().slice(0,100):'';
    const current=/^[1-9]\d{0,6}$/.test(req.query.page)?Number(req.query.page):1;
    const link=(page,id)=>path+(id?'/'+id:'')+'?'+new URLSearchParams({kind,q:query,page});
    const all=await inTx(async db=>{
      let actor;
      try{actor=await crm.actor(db,req.user);}catch(e){if(e.iamStatus===403)return null;throw e;}
      return shop.catalog(db,{kind,status:'approved',user_id:actor.id});
    });
    if(!all)return res.sendStatus(403);
    const title=p=>[p.brand,p.name,p.pack].filter(Boolean).join(' · ');
    const price=p=>html`<p>Артикул ${p.sku||'—'} · ${p.price?rub(p.price):'Цена не указана'} · ${p.stockLabel}</p>`;
    const label=kind==='owner'?'Владельцы':'Заводчики';
    if(req.params.id){
      const p=all.find(p=>p.id===shop.positiveInt(req.params.id));
      if(!p)return res.sendStatus(404);
      return page(req,res,p.name,html`<section class="panel"><a href="${link(current)}">← Каталог · ${label}</a>
        <h1>${title(p)}</h1>${price(p)}<p>${p.description}</p>
        ${p.features?.map(([k,v])=>html`<p><b>${k}</b> · ${v}</p>`)}</section>`);
    }
    const fold=x=>x.toLowerCase().replaceAll('ё','е');
    const words=fold(query).split(/\s+/u);
    const items=all.filter(p=>words.every(w=>fold([title(p),p.sku,p.barcode,p.category].join(' ')).includes(w)));
    page(req,res,'Каталог для консультаций',html`<section class="panel"><h1>Каталог для консультаций</h1>
      <form class="form"><label>Условия<select name="kind"><option value="breeder">Заводчики</option>
      <option value="owner" ${kind==='owner'&&'selected'}>Владельцы</option></select></label>
      <label>Товар, бренд или артикул<input type="search" name="q" value="${query}" maxlength="100"></label>
      <button class="btn">Найти</button></form><p>${label} · найдено ${items.length}</p>
      ${items.slice((current-1)*40,current*40).map(p=>html`<article><hr><h3><a href="${link(current,p.id)}">${title(p)}</a></h3>${price(p)}</article>`)}
      <nav class="iam-actions">${current>1&&html`<a href="${link(current-1)}">Назад</a>`}
      ${items.length>current*40&&html`<a href="${link(current+1)}">Далее</a>`}</nav></section>`);
  }));
};
