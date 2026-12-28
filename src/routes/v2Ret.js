'use strict';

const {inTx}=require('../db/transaction');
const {wrap}=require('../http/access');
const {page}=require('../http/pages');
const {html,rub}=require('../html');
const {isLead}=require('../department');
const crm=require('../services/v2/crm');
const {stop,number}=require('../services/v2/crmCalendar');
const ret=require('../services/v2/ret');
const {desk}=ret;

const date=d=>new Date(d).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})+' МСК';
const money=n=>rub(Number(n)/100);
const form=(action,label,claim,fields='',unit=null)=>html`<form method="post" class="form">
  <input type="hidden" name="operation" value="${action}"><input type="hidden" name="claim" value="${claim}">
  ${unit&&html`<input type="hidden" name="unit" value="${unit}">`}
  ${fields}<button class="btn">${label}</button></form>`;
const reason=html`<label>Причина или новые сведения<textarea required name="reason" maxlength="500"></textarea></label>`;
const names={pending:'Решение главного менеджера',denied:'Отказ',approved:'Одобрено',closed:'Закрыто'};
const giftLabels={kept:'Покупатель оставляет подарок',returned:'Покупатель возвращает подарок'};
const labels={gift:'Решение по подарку',retryPoints:'Баллы сверены повторно',request:'Заявка',reject:'Отказ',approve:'Одобрено',resubmit:'Пересмотр',keep:'Товар оставлен',
  receipt:'Ручной приём',warehouse:'Приём в 1С',refund:'Подтверждён возврат',resolve:'Проверено',dispute:'Нужна сверка',
  unmatched:'Нет пары идентификаторов',conflict:'Расхождение источников',excess:'Превышение суммы',shortfall:'Расхождение приёмки'};

function queue(items,hours){
  return html`<h1>Возвраты</h1>
    ${hours&&html`<details class="panel"><summary>Срок контроля · ${hours} ч.</summary>
      ${form('settings','Сохранить',null,html`<label>Часов с передачи каждой части на выплату
      <input type="number" min="1" max="2160" name="hours" value="${hours}" required></label>`)}</details>`}
    <h2>Подтверждённые покупки</h2>
    ${!items.length&&html`<p>Нет заказов для возврата.</p>`}
    ${items.map(o=>html`<article class="panel"><a href="${desk}/${o.id}">Заказ № ${o.id}</a>
      ${Number(o.pending)>0&&html`<p>Ждут одобрения · ${o.pending}</p>`}
      ${Number(o.issues)>0&&html`<p>Нужна сверка · ${o.issues}</p>`}
      ${Number(o.overdue)>0&&html`<p>Срок наступил · ${money(o.overdue)}</p>`}</article>`)}`;
}
function unit(u,c,lead){
  const open=c.status==='approved'&&!u.kept;
  return html`<details><summary>${u.title} · ${money(u.cash)} ${u.issue?'· '+labels[u.issue]:''}</summary>
    <p>Скидка · ${money(u.discount)}. Доля списанных баллов · ${Number(u.points_share)/100}.</p>
    ${u.kept?html`<p>Товар оставлен · ${u.kept}</p>`:html`
    ${u.accepted_at&&html`<p>Передано на выплату ${date(u.accepted_at)}. Возвращено ${money(u.paid)}.</p>
      ${Number(u.due)>0&&html`<p>Осталось ${money(u.due)} · контроль ${date(u.due_at)}</p>`}`}
    ${u.manual&&html`<p>Принял ${u.manual.receiver} · ${u.manual.place} · ${date(u.manual.at)}</p>`}
    ${u.external&&html`<p>Принято в 1С · ${u.external.place} · ${date(u.external.at)}</p>`}
    ${u.corrected_at&&html`<p>Баллы сверены ${date(u.corrected_at)}</p>`}
    ${open&&!Number(u.paid)&&!u.corrected_at&&form('keep','Покупатель оставил товар',c.id,reason,u.id)}
    ${u.accepted_at&&!u.issue&&form('dispute','Проверить выплату',c.id,reason,u.id)}
    ${open&&u.issue&&lead&&Number(u.paid)<=Number(u.cash)&&form('resolve','Сверка выполнена',c.id,reason,u.id)}`}
  </details>`;
}
function giftReview(c){
  const g=c.gift;
  if(!g)return '';
  const previous=g.event?.info;
  return html`<section class="ret-review"><h3>Подарок по акции</h3>
    <p>${g.legacy?'В старом заказе нет условий акции. Проверьте их с покупателем.':
      'После возврата заказ уже не даёт права на все подарки.'}</p>
    <ul>${g.gifts.map(p=>html`<li>${p.title} · в подарок ${p.gift} шт.</li>`)}</ul>
    <p>За подарок к возврату 0 ₽. Автоматической доплаты нет.</p>
    ${previous&&html`<p><b>${giftLabels[previous.decision]}</b> · ${previous.reason}</p>`}
    <details ${!previous&&html`open`}><summary>${previous?'Изменить решение':'Согласуйте с покупателем'}</summary>
      ${form('gift','Сохранить решение',c.id,html`<label>Договорённость<select name="decision" required>
        <option value="">Выберите решение</option><option value="kept">Оставляет у себя</option>
        <option value="returned">Возвращает</option></select></label>
        <label>Что согласовали<textarea name="reason" required maxlength="500"></textarea></label>`)}
    </details></section>`;
}
function claim(c,items,actions,lead,canRetry){
  const remaining=items.filter(u=>!u.accepted_at&&!u.kept&&!u.voided);
  return html`<article class="panel iam-copy ret-claim"><h2>Заявка № ${c.id} · ${money(c.total)}</h2>
    <p>${names[c.status]} · ${c.reason}</p>
    ${c.place&&html`<p>${c.place} · ${c.hours||date(c.planned)}</p>`}
    ${c.status==='approved'&&items.filter(u=>u.awaiting_points).map(u=>html`
      <p>${u.title} · № ${u.ordinal} · ${money(u.paid)}. Выплата подтверждена. Баллы ждут сверки.</p>
      ${canRetry&&form('retryPoints','Повторить сверку баллов',c.id,'',u.id)}`)}
    ${items.map(u=>unit(u,c,lead))}
    ${giftReview(c)}
    ${c.status==='pending'&&lead&&html`
      ${(!c.gift||c.gift.event)&&form('approve','Одобрить всю сумму',c.id,c.gift?
        html`<input type="hidden" name="giftEvent" value="${c.gift.event.id}">`:'')}
      ${form('reject','Отклонить',c.id,reason)}`}
    ${c.status==='denied'&&form('resubmit','Передать на пересмотр',c.id,reason)}
    ${c.status==='approved'&&!!remaining.length&&form('receipt','Подтвердить приём',c.id,html`
      <label>Принятый товар<select name="product">${[...new Map(remaining.map(u=>[u.product,u.title]))].map(([id,n])=>html`<option value="${id}">${n}</option>`)}</select></label>
      <label>Количество<input type="number" name="qty" value="1" min="1" required></label>
      <label>Кто принял<input name="receiver" required></label><label>Где<input name="place" required></label>
      <label>Когда, МСК<input name="when" type="datetime-local" required></label>
      <label><input name="checked" type="checkbox" value="1" required> В 1С нет отметки о приёме этой части</label>`)}
    <details><summary>История</summary>${actions.map(a=>html`<p>${date(a.created_at)} · ${a.name||'Сверка'} · ${labels[a.action]}
      ${a.action==='gift'&&giftLabels[a.info.decision]} ${a.info.reason} ${a.info.amount&&money(a.info.amount)}</p>`)}</details></article>`;
}
function order(data,lead){
  return html`<link rel="stylesheet" href="/v2Ret.css">
    <a href="${desk}">← Возвраты</a><h1>Заказ № ${data.id}</h1>
    ${data.claims.map(c=>claim(c,data.items.filter(u=>u.claim_id===c.id),data.actions.filter(a=>a.claim_id===c.id),lead,data.canRetry))}
    <section class="panel ret-new"><h2>Новая заявка</h2>
    <p>Выберите количество. Деньги возвращают вне сайта после одобрения главным менеджером.</p>
    ${data.products.filter(p=>p.gift).map(p=>html`<p>${p.title} · в подарок ${p.gift} шт. · 0 ₽.
      В заявку включайте только платные упаковки.</p>`)}
    ${form('request','Передать на одобрение',null,html`
      ${data.products.filter(p=>p.units).map(p=>html`<label>${p.title} · ${p.units} шт. · ${money(p.cash)}
        <input type="number" name="qty${p.id}" min="0" max="${p.units}" value="0"></label>`)}
      ${reason}<label>Ситуация<select name="kind"><option value="physical">Покупатель возвращает товар</option>
      <option value="shortage">Недостача</option></select></label>
      <label><input type="checkbox" name="verified" value="1"> Недостача проверена</label>
      <fieldset><legend>Если товар нужно передать</legend>
      <label>Способ<select name="method"><option value="courier">Курьер</option><option value="warehouse">Склад</option></select></label>
      <label>Адрес<input name="place"></label><label>Курьер · дата и время, МСК<input type="datetime-local" name="when"></label>
      <label>Склад · проверенные часы приёма возвратов<input name="hours"></label>
      <label><input type="checkbox" name="accepting" value="1"> Подтверждаю, что склад принимает возвраты</label></fieldset>`)}
    </section>`;
}
function route(handler){
  return wrap(async(req,res)=>{
    res.set('Cache-Control','private, no-store');
    try{
      const content=await inTx(db=>handler(db,req));
      if(req.method==='POST')return res.redirect(303,req.path);
      page(req,res,'Возвраты',content);
    }catch(e){
      if(!e.iamStatus)throw e;
      res.status(e.iamStatus).type('text/plain').send(e.message);
    }
  });
}
module.exports=function routes(app){
  app.get(desk,route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    const hours=(u.is_admin||isLead(u))&&(await db.query('select hours from ret_policy')).rows[0].hours;
    return queue(await ret.list(db,u),hours);
  }));
  app.post(desk,route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    if(!u.is_admin&&!isLead(u))stop(403,'Нет доступа.');
    await db.query('UPDATE ret_policy SET hours=$1,actor=$2,changed_at=now()',[number(req.body.hours,1,2160),u.id]);
  }));
  app.get(desk+'/:id',route(async(db,req)=>{
    const u=await crm.actor(db,req.user);
    return order(await ret.card(db,u,req.params.id),isLead(u));
  }));
  app.post(desk+'/:id',route(async(db,req)=>{
    await ret.handle(db,await crm.actor(db,req.user),req.params.id,req.body);
  }));
  app.get('/app/profile/orders/:id/returns',route(async(db,req)=>{
    if(req.iam?.status!=='approved')stop(403,'Нет доступа.');
    const h=await ret.history(db,{userId:req.user.id,kind:req.iam.kind,orderId:req.params.id});
    return html`<section class="panel iam-copy"><h1>Возвраты по заказу № ${req.params.id}</h1>
      ${h.operations.map(p=>html`<p>${date(p.at)} · ${money(p.amount)}</p>`)}
      ${!h.operations.length&&html`<p>Подтверждённых возвратов пока нет.</p>`}
      <h2>Возвращено ${money(h.returned)}</h2><p>Осталось оплачено ${money(h.remaining)}</p></section>`;
  }));
};
