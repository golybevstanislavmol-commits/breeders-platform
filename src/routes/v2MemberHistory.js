'use strict';

const {html,date,dateTime,pts}=require('../html');
const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {auth}=require('../http/access');
const {page}=require('../http/pages');
const {one,list,check,clean,text}=require('../services/v2/home');
const {REASON_LABELS}=require('../points');
const {history,verifyNumber}=require('../services/v2/archiveHistory');
const base='/app/home/archive';

// Old club records belong to the original breeder. Keep each row separate
// without crediting anything or importing untrusted free-form staff notes.
const sources={
  points:['Прежние операции с баллами','SELECT id,created_at,amount,reason FROM points WHERE user_id=$1'],
  reviews:['Прежние отзывы','SELECT id,created_at,network,kind,url,status,erid,reject_reason FROM reviews WHERE user_id=$1'],
  litters:['Прежние заявки на наборы',require('../services/v2/kitHistory').member]
};
function safeLink(raw){
  try{
    const link=new URL(raw);
    if(['https:','http:'].includes(link.protocol)&&!link.username&&!link.password)return link.href;
  }catch{}
}
function entry(type,r){
  const status={confirmed:'Подтверждено',accepted:'Принято',rejected:'Отклонено',pending:'На проверке'};
  if(type==='points')return html`<p>${dateTime(r.created_at)} · ${Object.hasOwn(REASON_LABELS,r.reason)?REASON_LABELS[r.reason]:'Операция'}
    · ${r.amount>0?'+':''}${pts(r.amount)} баллов</p>`;
  if(type==='litters')return html`<article><h3>Заявка № ${r.id} · ${r.breed}</h3>
    <p>${date(r.birth_date)} · малышей ${r.puppies} · ${status[r.status]}
    ${r.handover_date&&html` · Плановая передача ${date(r.handover_date)}`}
    ${r.order_id&&html` · Привязано к заказу № ${r.order_id}`}</p>
    ${require('../services/v2/kitHistory').receipt(r)}</article>`;
  const href=safeLink(r.url);
  return html`<p>${date(r.created_at)} · ${href?html`<a href="${href}" rel="noopener noreferrer" target="_blank">${r.network}</a>`:r.network}
    · ${r.kind==='video'?'Видео':'Текст или фото'} · ${status[r.status]}
    ${r.erid&&html` · erid ${r.erid}`}${r.status==='rejected'&&r.reject_reason&&html` · ${r.reject_reason}`}</p>`;
}
async function archive(db,req,type){
  if(req.iam?.kind!=='breeder'||req.iam.status!=='approved')return '';
  const [title,query]=sources[type];
  const before=typeof req.query.earlier==='string'&&/^[1-9]\d{0,8}$/.test(req.query.earlier)?+req.query.earlier:null;
  const rows=await list(db,query+' AND ($2::bigint IS NULL OR id<$2) ORDER BY id DESC LIMIT 21',[req.user.id,before]);
  if(!rows.length&&!before)return '';
  return html`<section class="panel" id="earlier"><h2>${title}</h2>
    ${type==='points'&&html`<p>Эти операции уже учтены в прежнем балансе.</p>`}
    ${rows.slice(0,20).map(r=>entry(type,r))}
    ${before&&html`<a href="?earlier=0#earlier">К началу истории</a> `}
    ${rows.length>20&&html`<a href="?earlier=${rows[19].id}#earlier">Более ранние записи</a>`}</section>`;
}

const profileFields=[['name','Имя',100],['city','Город',100],['kennel','Питомник',150],['breeds','Породы',200],
  ['social_tg','Telegram',200],['social_vk','ВКонтакте',200],['social_inst','Instagram',200],
  ['social_other','Другие страницы',200],['followers','Количество подписчиков',9]];
const fields=req=>profileFields.slice(0,req.iam.kind==='breeder'?profileFields.length:2);
async function profile(req){
  const row=await one(pool,'SELECT name,city,kennel,breeds,social_tg,social_vk,social_inst,social_other,followers FROM users WHERE id=$1',[req.user.id]);
  return html`<section class="panel"><h1>Данные профиля</h1>
    <p>Имя и город общие для обеих ролей. Изменения не публикуются на странице питомника.</p>
    <form method="post" class="form"><input type="hidden" name="epoch" value="${req.iam.epoch}">
      ${fields(req).map(([name,label,max])=>html`<label>${label}<input name="${name}" maxlength="${max}" value="${row[name]}" ${name==='name'&&'required'}></label>`)}
      <button class="btn">Сохранить</button></form>
    <p><a href="/app/checkout/addresses">Адреса доставки</a> · <a href="/app/orders/notifications">Почта и уведомления</a> ·
    <a href="/app/home/privacy">Исправить данные заявки</a></p></section>`;
}
async function editProfile(db,req){
  check(req.body.epoch===String(req.iam.epoch),'Обновите страницу.',409);
  const values=fields(req).map(([name,,max])=>{
    const value=clean(req.body[name]);
    check((name!=='name'&&!value)||text(value,max));
    if(name==='followers'&&value)check(/^\d+$/.test(value));
    return value||null;
  });
  // All column names come from the fixed profileFields allow-list.
  const columns=fields(req).map(([k],i)=>k+'=$'+(i+2));
  await db.query('UPDATE users SET '+columns.join(',')+' WHERE id=$1',[req.user.id,...values]);
  return '/app/profile';
}

async function purchases(req){
  const {numbers,challenge,unlocked,canLink,pending,after,next,rows}=await history(pool,req);
  return html`<section class="panel"><h1>Архив покупок</h1>
    <p>Выберите телефон и подтвердите его кодом. Покупки откроются на 15 минут. Номер входа останется прежним.</p>
    ${pending&&html`<p>Заявка № ${pending.id} отправлена главному менеджеру. После одобрения выберите дополнительный телефон и запросите новый код.</p>`}
    ${!numbers.length&&html`<a href="/help">Подтвердить привязку с менеджером</a>`}
    ${numbers.map((r,i)=>html`<form method="post" action="${base}"><input name="index" type="hidden" value="${i}">
      <button class="link" name="action" value="send">Получить код для •• ${r.phone.slice(-4)}${r.login?' · номер входа':''}</button></form>`)}
    ${challenge&&html`<form class="form" method="post" action="${base}">
      <input type="hidden" name="challenge" value="${challenge.id}">
      <label>Код для •• ${challenge.phone.slice(-4)}<input name="code" inputmode="numeric" maxlength="6" required></label>
      <button class="btn" name="action" value="verify">${challenge.adding?'Подтвердить и отправить заявку':'Подтвердить'}</button></form>`}
    ${canLink?html`<details><summary>Запросить привязку через менеджера</summary>
      <form class="form" method="post" action="${base}">
        <p>Доступно для ваших номеров из одного проверенного архивного заказа. На дополнительный номер придёт отдельный код. Решение принимает главный менеджер.</p>
        <label>Дополнительный телефон<input type="tel" name="phone" required maxlength="40" placeholder="+7 9…"></label>
        <label><input type="checkbox" required name="consent" value="yes">Это мой телефон. Прошу открыть доступ к архиву после проверки.</label>
        <button class="btn" name="action" value="link">Получить код</button>
      </form></details>`:!pending&&!challenge&&numbers.some(r=>r.login)&&html`<p>Для заявки на привязку через менеджера подтвердите номер входа.</p>`}
    ${unlocked&&html`<h2>Покупки по подтверждённому номеру</h2>
      ${!rows.length&&'Нет проверенных покупок.'}
      ${rows.map(r=>html`<details><summary>${date(r.ordered)} · № ${r.num} · ${r.total}</summary>
        ${r.items?.map(l=>html`<p>${l.name} × ${l.qty}</p>`)}</details>`)}
      <nav>${after&&html`<a href="${base}">К началу истории</a> `}
        ${next&&html`<a href="${base}?after=${next}">Более ранние покупки</a>`}</nav>`}</section>`;
}
module.exports=function memberHistory(app,{get,post,role,handle}){
  get('/profile','Данные профиля',profile);
  app.post('/app/home/profile',auth,role(),post(editProfile));
  get('/archive','Архив покупок',purchases,'breeder');
  app.post(base,auth,role('breeder'),handle(async(req,res)=>{
    const result=await inTx(db=>verifyNumber(db,req));
    if(result.error)return page(req,res.status(result.status),'Архив покупок',html`<p>${result.error}</p><a href="${base}">Вернуться</a>`);
    req.session.clubArchive=result.step;
    res.redirect(303,base);
  }));
};
module.exports.archive=archive;
