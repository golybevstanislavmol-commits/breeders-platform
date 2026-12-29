'use strict';
const {randomUUID}=require('node:crypto');
const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page,flash}=require('../http/pages');
const {html,dateTime}=require('../html');
const {memberLabel}=require('../http/clubAccess');
const crm=require('../services/v2/crm');
const draft=require('../services/v2/callDraft');
const base='/manager/v2-drafts';
const tel=html`<label>Телефон покупателя<input required type="tel" maxlength="40" name="phone" autocomplete="off" placeholder="+7 9…"></label>`;
function form(rows,products,index){
  return html`<h1 class="h1">Первый заказ по телефону</h1>
    <p><a href="/manager/crm/orders">К заказам</a></p>
    <form method="post" class="form panel" action="${base}" data-call-draft>
      <h2>Новая заявка</h2>
      <p>Сохранится только состав. Заказ, резерв и закрепление клиента появятся при оформлении. Цены рассчитаем после одобрения.</p>
      <input type="hidden" name="token" value="${randomUUID()}">
      ${tel}<label>Для кого заказ<select name="kind" required>
        <option value="">Выберите условия</option>
        <option value="owner">Для себя</option><option value="breeder">Для питомника</option>
      </select></label>
      <fieldset data-position>
        <label>Товар и фасовка<select name="product" required>
          <option value="">Выберите товар</option>
          ${products.map(p=>html`<option value="${p.key}">${p.label}</option>`)}
        </select></label>
        <label>Упаковок<input type="number" required name="qty" min="1" max="999" value="1"></label>
      </fieldset>
      <button type="button" class="link" data-more hidden>Добавить товар</button>
      <button class="btn">Сохранить заявку</button>
    </form><script src="/callDraft.js" defer></script>
    <h2>Мои заявки до оформления</h2>
    <p>После одобрения введите номер ещё раз. Мы сверим его с подтверждённым телефоном для входа.</p>
    ${!rows.length&&html`<p>Нет открытых заявок.</p>`}
    ${rows.slice(0,20).map(r=>html`<section class="panel"><h3>${dateTime(r.created_at)} · •• ${r.ending} · ${memberLabel(r.kind)}</h3>
      ${r.items.map(p=>html`<p>${p.label} × ${p.qty}</p>`)}
      <form method="post" action="${base}/open" class="form">
        <input type="hidden" name="draft" value="${r.token}">${tel}
        <button class="btn">Проверить и перейти к оформлению</button>
      </form></section>`)}
    ${index>1&&html`<a href="${base}?page=${index-1}">Назад</a>`}
    ${rows.length>20&&html`<a href="${base}?page=${index+1}">Дальше</a>`}`;
}
module.exports=function register(app){
  function route(method,path,run){
    app[method](path,wrap(async(req,res)=>{
      res.set('Cache-Control','private, no-store');
      try{
        const r=await inTx(async db=>run(db,req,await crm.actor(db,req.user)));
        if(method==='get')return page(req,res,'Первый заказ по телефону',r);
        if(!r)flash(req,'ok','Заявка сохранена. До оформления проверьте одобрение в CRM.');
        res.redirect(303,r||base);
      }catch(e){
        if(!e.iamStatus)throw e;
        res.status(e.iamStatus);
        page(req,res,'Проверьте заявку',html`<section class="panel"><h1>${e.message}</h1><a href="${base}">К заявкам</a></section>`);
      }
    }));
  }
  route('get',base,async(db,req,actor)=>{
    const index=/^[1-9]\d{0,4}$/.test(req.query.page)?+req.query.page:1;
    const {rows}=await db.query(`SELECT token,ending,kind,items,created_at FROM ord_call_drafts
      WHERE actor=$1 AND order_id IS NULL ORDER BY created_at DESC,token LIMIT 21 OFFSET $2`,[actor.id,(index-1)*20]);
    return form(rows,await draft.products(db),index);
  });
  route('post',base,(db,req,actor)=>draft.save(db,actor,req.body));
  route('post',base+'/open',draft.open);
};
