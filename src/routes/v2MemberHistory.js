'use strict';

const {html,date,dateTime,pts}=require('../html');
const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {auth}=require('../http/access');
const {page}=require('../http/pages');
const {one,list,check,clean,text}=require('../services/v2/home');
const {REASON_LABELS}=require('../points');
const otp=require('../services/v2/identityOtp');
const {activeStatusSql}=require('../services/archiveStatus');
const {phoneBlocked}=require('../services/v2/identity');
const base='/app/home/archive';

// Old club records belong to the original breeder. Keep each row separate
// without crediting anything or importing untrusted free-form staff notes.
const sources={
  points:['Прежние операции с баллами','SELECT id,created_at,amount,reason FROM points WHERE user_id=$1'],
  reviews:['Прежние отзывы','SELECT id,created_at,network,kind,url,status,erid,reject_reason FROM reviews WHERE user_id=$1'],
  litters:['Прежние заявки на наборы',`SELECT id,breed,birth_date,puppies,handover_date,status,order_id
    FROM litters l WHERE user_id=$1 AND NOT EXISTS(SELECT FROM kit_litters k WHERE k.legacy_id=l.id)`]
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
  if(type==='litters')return html`<p>${r.breed} · ${date(r.birth_date)} · ${r.puppies} шт. · ${status[r.status]}
    ${r.handover_date&&html` · Передача ${date(r.handover_date)}`}
    ${r.order_id&&html` · Привязано к заказу № ${r.order_id}`}</p>`;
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

// Prove control of an already bound phone again in this browser. No changes
// to login, primary phone, membership or the archive are made by this flow.
const binding=`SELECT v.phone FROM verified_phones v JOIN users u ON u.id=v.uid
  JOIN iam_active a ON a.user_id=u.id AND a.kind='breeder'
  JOIN iam_memberships m ON m.user_id=a.user_id AND m.kind=a.kind AND m.status='approved'
  WHERE v.uid=$1 AND u.access_epoch=$2 AND u.home_closed_at IS NULL AND a.epoch=$3
  AND NOT EXISTS(SELECT FROM users x WHERE x.id<>u.id AND x.phone IN (v.phone,substr(v.phone,2)))
  AND NOT EXISTS(SELECT FROM iam_retired_phones p WHERE p.phone=v.phone)
  AND NOT EXISTS(SELECT FROM iam_identity_cases c WHERE c.phone=v.phone AND c.decision IS NULL)
  ORDER BY v.main DESC,v.phone`;
const params=req=>[req.user.id,req.user.access_epoch,req.iam.epoch];
const same=(req,step)=>step&&step.uid===req.user.id&&step.epoch===req.user.access_epoch&&step.role===req.iam.epoch;
async function purchases(req){
  const numbers=await list(pool,binding,params(req));
  const step=req.session.clubArchive;
  const bound=same(req,step)&&numbers.some(r=>r.phone===step.phone);
  const unlocked=bound&&step.until>Date.now();
  const rows=unlocked?await list(pool,`SELECT o.num,o.ordered,o.total,
    (SELECT jsonb_agg(jsonb_build_object('name',l->>'name','qty',l->>'qty'))
      FROM jsonb_array_elements(o.data->'lines') l WHERE l->>'cancelled'='false') AS items
    FROM archive_orders o JOIN archive_contacts c ON c.phone=$1 AND c.disposition='customer' AND NOT c.suspect
    LEFT JOIN archive_groups g ON g.id=o.group_id
    WHERE o.phones @> ARRAY[$1] AND o.posted AND o.total>0 AND ${activeStatusSql('o.status')}
      AND NOT (o.data ? 'redacted') AND NOT coalesce((o.data->'service') ? $1,false)
      AND ((o.group_id IS NULL AND cardinality(o.phones)=1) OR (g.reviewed_at IS NOT NULL AND g.phones=o.phones
        AND g.roles->>$1='primary' AND (SELECT count(*) FROM unnest(o.phones) n WHERE g.roles->>n='primary')=1))
      AND NOT EXISTS(SELECT FROM ut_orders ut WHERE lower(ut.job->>'ref')=o.ref::text)
      AND EXISTS(SELECT FROM verified_phones v WHERE v.phone=$1 AND v.uid=$2)
    ORDER BY o.ordered DESC,o.id DESC LIMIT 100`,[step.phone,req.user.id]):[];
  return html`<section class="panel"><h1>Архив покупок</h1>
    <p>Выберите привязанный телефон и подтвердите его кодом. Номер входа останется прежним.</p>
    ${!numbers.length&&html`<a href="/help">Подтвердить привязку с менеджером</a>`}
    ${numbers.map((r,i)=>html`<form method="post"><input name="index" type="hidden" value="${i}">
      <button class="link" name="action" value="send">Получить код для •• ${r.phone.slice(-4)}</button></form>`)}
    ${bound&&!step.until&&html`<form class="form" method="post">
      <input type="hidden" name="challenge" value="${step.id}">
      <label>Код для •• ${step.phone.slice(-4)}<input name="code" inputmode="numeric" maxlength="6" required></label>
      <button class="btn" name="action" value="verify">Подтвердить</button></form>`}
    ${unlocked&&html`<h2>Последние покупки по подтверждённому номеру</h2>
      ${!rows.length&&'Нет проверенных покупок.'}
      ${rows.map(r=>html`<details><summary>${date(r.ordered)} · № ${r.num} · ${r.total}</summary>
        ${r.items?.map(l=>html`<p>${l.name} × ${l.qty}</p>`)}</details>`)}`}</section>`;
}
async function verifyNumber(db,req){
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  const numbers=await list(db,binding,params(req));
  const ctx={sid:req.sessionID,ip:req.ip},b=req.body;
  if(b.action==='send'){
    const phone=numbers.find((_,i)=>String(i)===b.index)?.phone;
    check(phone&&!await phoneBlocked(db,phone),'Проверьте номер.',403);
    const result=await otp.issue(db,ctx,phone,'history',req.user);
    if(result.step)Object.assign(result.step,{uid:req.user.id,epoch:req.user.access_epoch,role:req.iam.epoch});
    return result;
  }
  const step=req.session.clubArchive;
  check(b.action==='verify'&&same(req,step)&&!step.until&&String(step.id)===b.challenge&&
    numbers.some(r=>r.phone===step.phone)&&!await phoneBlocked(db,step.phone),'Запрос устарел.',409);
  const result=await otp.verify(db,ctx,step,b.code);
  if(!result.challenge)return result;
  const proof=await otp.consume(db,ctx,step);
  check(proof&&proof.uid===req.user.id&&proof.access_epoch===req.user.access_epoch,'Запрос устарел.',409);
  return {step:{...step,until:Date.now()+15*60000}};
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
