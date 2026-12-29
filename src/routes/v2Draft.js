'use strict';
const {randomUUID}=require('node:crypto');
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page,flash}=require('../http/pages');
const {html,dateTime}=require('../html');
const {memberLabel}=require('../http/clubAccess');
const crm=require('../services/v2/crm');
const draft=require('../services/v2/callDraft');
const {managerPicker,pickerScripts,deskStyles}=require('../v2OrdViews');
const {clients}=require('./v2Crm');
const base='/manager/v2-orders/create',legacy='/manager/v2-drafts';
const phonePath=base+'?mode=draft',savedPath=base+'?mode=saved';
const tel=html`<label>Телефон покупателя<input required type="tel" maxlength="40" name="phone" autocomplete="off" placeholder="+7 9…"></label>`;
function start(path,content){
  const links=[[base,'Клиенты'],[phonePath,'Заявка по телефону'],[savedPath,'Мои заявки']];
  return html`${deskStyles}<div class="ord-start">
    <h1 class="h1">Создать заказ</h1>
    <nav aria-label="Выбор клиента и заявки">${links.map(([url,label])=>
      html`<a href="${url}" ${url===path&&html`aria-current="page"`}>${label}</a>`)}</nav>
    ${content}</div>`;
}
function form(products){
  return html`<form method="post" class="df ord-desk" action="${base}" data-call-draft>
    <div class="df-main">
      <input type="hidden" name="token" value="${randomUUID()}">
      <section class="df-box">
        <h2>Клиент до одобрения</h2>
        <p>Сохраним состав без цен и резерва. После одобрения откройте заявку и оформите заказ.</p>
        ${tel}<label>Для кого заказ<select name="kind" required>
          <option value="">Выберите условия</option>
          <option value="owner">Для себя</option><option value="breeder">Для питомника</option>
        </select></label>
      </section>
      <section class="df-box">
        <h2>Товары</h2>
        <ul class="ord-rows"></ul>
        ${managerPicker(products,{draft:true})}
        <p role="alert" data-empty hidden>Выберите хотя бы один товар.</p>
      </section>
      <button class="btn">Сохранить заявку</button>
    </div>
    </form>${pickerScripts(true)}<script src="/v2Ord.js" defer></script>`;
}
function saved(rows,index){
  return html`<h2>Мои заявки до оформления</h2>
    <p>После одобрения введите номер ещё раз. Мы сверим его с подтверждённым телефоном для входа.</p>
    ${!rows.length&&html`<p>Нет открытых заявок.</p>`}
    ${rows.slice(0,20).map(r=>html`<section class="panel"><h3>${dateTime(r.created_at)} · •• ${r.ending} · ${memberLabel(r.kind)}</h3>
      ${r.items.map(p=>html`<p>${p.label} × ${p.qty}</p>`)}
      <form method="post" action="${base}/open" class="form">
        <input type="hidden" name="draft" value="${r.token}">${tel}
        <button class="btn">Проверить и перейти к оформлению</button>
      </form></section>`)}
    ${index>1&&html`<a href="${savedPath}&page=${index-1}">Назад</a>`}
    ${rows.length>20&&html`<a href="${savedPath}&page=${index+1}">Дальше</a>`}`;
}
module.exports=function register(app){
  function route(method,path,run,back=base){
    app[method](path,wrap(async(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{
        const r=await inTx(async db=>run(db,req,await crm.actor(db,req.user)));
        if(typeof r==='string')return res.redirect(303,r);
        if(method==='get')return page(req,res,'Создать заказ',r);
        flash(req,'ok','Заявка сохранена. До оформления проверьте одобрение в CRM.');
        res.redirect(303,savedPath);
      }catch(e){
        if(!e.iamStatus)throw e;
        res.status(e.iamStatus);
        page(req,res,'Проверьте заявку',html`<section class="panel"><h1>${e.message}</h1><a href="${back}">Вернуться</a></section>`);
      }
    }));
  }
  route('get',legacy,(db,req)=>/^[1-9]\d{0,4}$/.test(req.query.page)?savedPath+'&page='+(+req.query.page):phonePath);
  route('get',base,async(db,req,actor)=>{
    const {mode,q,page}=req.query;
    if(mode==='draft')return start(phonePath,form(await draft.products(db)));
    if(mode!=='saved')return start(base,clients(await crm.search(db,actor,q,page),{order:true}));
    const index=/^[1-9]\d{0,4}$/.test(page)?+page:1;
    const {rows}=await db.query(`SELECT token,ending,kind,items,created_at FROM ord_call_drafts
      WHERE actor=$1 AND order_id IS NULL ORDER BY created_at DESC,token LIMIT 21 OFFSET $2`,[actor.id,(index-1)*20]);
    return start(savedPath,saved(rows,index));
  });
  // Accept a previously opened draft through the same identity checks.
  route('post',[base,legacy],(db,req,actor)=>draft.save(db,actor,req.body),phonePath);
  route('post',[base+'/open',legacy+'/open'],draft.open,savedPath);
};
