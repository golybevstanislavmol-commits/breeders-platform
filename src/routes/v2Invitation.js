'use strict';

const { randomBytes } = require('node:crypto');
const { html, date, dateTime } = require('../html');
const { wrap, renewSession } = require('../http/access');
const { page, flash, baseUrl } = require('../http/pages');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const { isLead } = require('../department');
const service = require('../services/v2/invitation');

// A browser may still be signed in to someone else's account. Do not render
// its header, flash, membership or application status alongside the link.
function invitationPage(req,res,title,body) {
  page({club:req.club,path:req.path,session:{}},res,title,body);
}
const name = p => p.pet || (p.species==='cat' ? 'Котёнок' : p.species==='dog' ? 'Щенок' : 'Питомец');
const petPath = id => '/app/pets?pet='+id;
const switchAccount = html`<form method="post" action="/invite/switch">
  <p><button class="btn ghost">Сменить аккаунт</button></p></form>`;

function unavailable(req,res,status) {
  return invitationPage(req,res.status(status),'Приглашение недоступно',html`
    <section class="panel"><h1 class="h3">Ссылка недоступна</h1>
      <p>Попросите у заводчика новую ссылку или вступите в клуб самостоятельно.</p>
      <a class="btn" href="${req.user ? '/app/application/owner' : '/join/owner'}">Подать заявку</a>
      ${req.user && switchAccount}</section>`);
}
function route(fn) {
  return wrap(async (req,res)=>{
    res.set({'Cache-Control':'private, no-store','Referrer-Policy':'strict-origin','X-Robots-Tag':'noindex'});
    try { await fn(req,res); }
    catch(error) {
      if (![403,404,409,422].includes(error.status)) throw error;
      if (error.status===409 && req.path==='/app/invitation') return unavailable(req,res,409);
      invitationPage(req,res.status(error.status),'Проверьте данные',html`
        <section class="panel"><p role="alert">${error.message}</p><a href="/app">В кабинет</a></section>`);
    }
  });
}
// Check access inside the same transaction that reads or changes the protected resource.
function authorized(kind,fn) {
  return route(async (req,res)=>{
    const send=await inTx(async db=>{
      if (kind==='lead') {
        if (!isLead(req.user) || req.session.staffEpoch!==req.user.staff_epoch ||
            !(await db.query(`SELECT FROM users WHERE id=$1 AND access_epoch=$2 AND role='lead_manager'
              AND NOT desk_guest AND NOT is_admin FOR SHARE`,[req.user.id,req.user.access_epoch])).rowCount) {
          throw Object.assign(new Error('Нет доступа.'),{status:403});
        }
      } else await service.member(db,req,kind);
      return fn(req,db);
    });
    send(res);
  });
}

async function openInvitation(req,res) {
  const token=req.params.token || req.session.iamInvite;
  const row=await service.preview(pool,token,req.user?.id);
  delete req.session.iamIntent;
  if (!row) {
    delete req.session.iamInvite;
    return unavailable(req,res,404);
  }
  req.session.iamInvite=token;
  if (row.pet_id) {
    if (row.kind==='owner') {
      delete req.session.iamInvite;
      return res.redirect(petPath(row.pet_id));
    }
    return invitationPage(req,res,'Приглашение принято',html`
      <section class="panel"><h1 class="h3">Приглашение уже принято в этом кабинете</h1>
        <p>Чтобы открыть карточку питомца, выберите условия «Для себя».</p>
        <form method="post" action="/app/membership">
          <input type="hidden" name="kind" value="owner">
          <input type="hidden" name="epoch" value="${row.epoch}">
          <button class="btn">Для себя</button>
        </form>
        <p><a href="/app/profile">Вернуться в профиль</a></p></section>`);
  }
  const verified=service.freshProof(req);
  if (verified) req.session.iamIntent=randomBytes(24).toString('base64url');
  invitationPage(req,res,'Приглашение',html`<section class="panel">
    <h1 class="h3">Вас пригласили в ЛигуЛап</h1>
    ${req.user?.phone && html`<p>Открыт кабинет с номером •••• ${req.user.phone.slice(-4)}. Это ваш номер?</p>`}
    ${verified ? html`<p>После принятия питомец появится в этом кабинете. Откроются условия для владельцев.</p>
      <form method="post" action="/app/invitation">
        <input type="hidden" name="intent" value="${req.session.iamIntent}">
        <button class="btn" name="confirm" value="yes">Принять приглашение</button>
      </form>` : html`<p>Подтвердите телефон, чтобы увидеть корм, который рекомендовал заводчик.</p>
      <a class="btn" href="/join/invite">Подтвердить телефон</a>`}
    ${req.user && switchAccount}
    ${req.user && html`<form method="post" action="/invite/dismiss">
      <button class="link">Вернуться в кабинет без принятия</button></form>`}
  </section>`);
}

async function invitations(req,db) {
  const uid=req.user.id;
  const kid=req.query.kid ? await service.kidDetails(db,uid,req.query.kid) : null;
  const issued=req.session.iamIssued;
  const search=typeof req.query.q==='string' ? req.query.q.trim().replaceAll('\0','').slice(0,60) : '';
  const products=search ? (await db.query(`SELECT id,brand,name,pack FROM products WHERE active AND
    concat_ws(' ',brand,name,pack,sku) ILIKE $1 ORDER BY brand,name,id LIMIT 30`,['%'+search+'%'])).rows : [];
  const {rows}=await db.query(`SELECT id,pet,species,offspring_id,expires_at,
    CASE WHEN accepted_at IS NOT NULL THEN 'Принято' WHEN expires_at<=now() THEN 'Срок истёк'
      WHEN revoked_at IS NOT NULL THEN 'Отозвано' END AS status
    FROM iam_invitations WHERE breeder_id=$1 ORDER BY id DESC`,[uid]);
  const link=issued?.uid===uid && rows.some(r=>r.id===issued.id && !r.status) &&
    baseUrl(req)+'/invite/'+issued.token;
  const hidden=kid && html`<input type="hidden" name="kid" value="${kid.id}">`;
  return res=>{
    delete req.session.iamIssued;
    page(req,res,'Пригласить владельца',html`<h1>Пригласить владельца</h1>
      ${link && html`<section class="panel form">
        <h2 class="h3">Ссылка готова</h2>
        <label>Скопируйте её сейчас и передайте одной семье лично<input readonly value="${link}"></label>
        <button class="btn" data-copy="${link}">Скопировать ссылку</button>
        <script src="/kennel.js" defer></script>
      </section>`}
      <section class="panel">
        <h2 class="h3">${kid ? [name(kid),kid.breed].filter(Boolean).join(' · ') : 'Новое приглашение'}</h2>
        <p>Ссылка действует 14 дней. Её примет один владелец после подтверждения номера по СМС.</p>
        <details ${search && 'open'}><summary>Подобрать корм из каталога</summary>
          <form class="form" method="get" action="/app/invitations">${hidden}
            <label>Марка, название или артикул<input name="q" value="${search}" maxlength="60"></label>
            <button class="btn ghost">Найти</button>
          </form>${search && !products.length && html`<p>Корм не найден. Уточните название.</p>`}
        </details>
        <form class="form" method="post" action="/app/invitations">${hidden}
          ${(!kid || kid.species==='both') && html`<label>Кто едет домой?
            <select name="species" required><option value="dog">Щенок</option><option value="cat">Котёнок</option></select></label>`}
          ${products.length>0 && html`<label>Выберите корм<select name="product">
            <option value="">Без товара</option>${products.map(p=>html`<option value="${p.id}">${p.brand} ${p.name} ${p.pack}</option>`)}
          </select></label>`}
          <label>Привычный корм или совет по кормлению, если хотите<input name="feed" maxlength="160"></label>
          <button class="btn">Создать ссылку</button>
        </form>
      </section>
      <h2>Мои приглашения</h2>
      <p>За регистрацию баллы не начисляются. Разовый бонус за первую подходящую покупку получает один подтверждённый заводчик.</p>
      ${!rows.length && html`<p>Здесь появится статус каждой ссылки.</p>`}
      ${rows.map(r=>html`<section class="panel">
        <h3 class="h3">${name(r)} · № ${r.id}</h3>
        <p>${r.status || 'Действует до '+dateTime(r.expires_at)}</p>
        ${!r.status ? html`<form method="post" action="/app/invitations/${r.id}/revoke">
          <button class="btn ghost">Отозвать ссылку</button></form>` :
          r.status!=='Принято' && html`<a href="/app/invitations${r.offspring_id ? '?kid='+r.offspring_id : ''}">Выдать новую ссылку</a>`}
      </section>`)}`);
  };
}

async function pets(req,db) {
  const {rows}=await db.query(`SELECT p.id,p.pet,p.species,p.breed,p.age,p.claimed_kennel,p.breeder_id,
      i.born_on,i.color,i.feed,pr.id AS product,pr.brand,pr.name,pr.pack,u.kennel,k.slug,k.title,
      EXISTS (SELECT FROM iam_attribution_cases c WHERE c.pet_id=p.id AND c.resolved_at IS NULL) AS reviewing
    FROM iam_pets p LEFT JOIN users u ON u.id=p.breeder_id
    LEFT JOIN iam_invitations i ON i.id=p.invitation_id AND i.breeder_id=p.breeder_id
    LEFT JOIN products pr ON pr.id=i.product_id AND pr.active
    LEFT JOIN LATERAL (
      SELECT slug,title FROM kennel_sites
      WHERE user_id=p.breeder_id AND published AND (i.kennel_id IS NULL OR id=i.kennel_id)
      ORDER BY id LIMIT 1
    ) k ON true
    WHERE p.owner_id=$1 AND p.archived IS NULL ORDER BY p.id`,[req.user.id]);
  const selected=req.query.pet;
  if (selected!==undefined && !rows.some(r=>String(r.id)===selected)) {
    throw Object.assign(new Error('Питомец не найден.'),{status:404});
  }
  return res=>page(req,res,'Мои питомцы',html`<h1>Мои питомцы</h1>
    ${rows.length>1 && html`<nav class="btn-row" aria-label="Выбрать питомца"><a href="/app/pets">Все</a>
      ${rows.map(p=>html`<a href="${petPath(p.id)}">${name(p)} · № ${p.id}</a>`)}</nav>`}
    ${!rows.length && html`<p>Откройте приглашение от заводчика, чтобы добавить питомца.</p>`}
    ${rows.filter(p=>!selected || selected===String(p.id)).map(p=>html`<section class="panel" style="overflow-wrap:anywhere">
      <h2 class="h3">${name(p)}</h2>
      <p>${[p.breed,p.color,p.born_on ? date(p.born_on) : p.age].filter(Boolean).join(' · ')}</p>
      ${p.breeder_id ? html`<p>Питомник · ${p.title || p.kennel || 'Подтверждён'}</p>
        ${p.slug && html`<p><a href="/k/${encodeURIComponent(p.slug)}">Сайт и контакты питомника</a></p>`}` :
        p.claimed_kennel && html`<p>${p.claimed_kennel} · Связь пока не подтверждена</p>`}
      ${p.feed && html`<p>Совет заводчика · ${p.feed}</p>`}
      ${p.product && html`<p>Рекомендованный корм</p><a href="/app/shop?recommended=${p.product}">${p.brand} ${p.name} ${p.pack}</a>`}
      ${p.reviewing ? html`<p>Главный менеджер проверяет связь. Вы можете продолжать покупки.</p>` :
        html`<details><summary>Сообщить об ошибке в привязке</summary>
          <form class="form" method="post" action="/app/pets/${p.id}/report">
            <label>Что нужно исправить?<textarea name="reason" required maxlength="500"></textarea></label>
            <button class="btn">Отправить менеджеру</button>
          </form></details>`}
    </section>`)}
    <p><a href="/app/application/breeder">Подать заявку заводчика</a></p>`);
}

async function cases(req,db) {
  const {rows}=await db.query(`SELECT c.id,c.reason,c.created_at,p.pet,p.species,p.owner_id,p.breeder_id,
      p.claimed_kennel,i.id AS invitation_id,i.accepted_at,i.breeder_id AS issuer
    FROM iam_attribution_cases c JOIN iam_pets p ON p.id=c.pet_id
    LEFT JOIN iam_invitations i ON i.id=p.invitation_id
    WHERE c.resolved_at IS NULL ORDER BY c.id`);
  const breeders=rows.length ? (await db.query(`SELECT u.id,u.kennel FROM iam_memberships m JOIN users u ON u.id=m.user_id
    WHERE m.kind='breeder' AND m.status='approved' AND u.home_closed_at IS NULL
      AND u.role='breeder' AND NOT u.desk_guest AND NOT u.is_admin ORDER BY u.kennel,u.id`)).rows : [];
  return res=>page(req,res,'Проверка питомников',html`<h1>Проверка питомников</h1>
    ${!rows.length && html`<p>Нет открытых обращений.</p>`}
    ${rows.map(c=>html`<section class="panel" style="overflow-wrap:anywhere"><h2 class="h3">${name(c)} · Семья № ${c.owner_id}</h2>
      <p>${c.invitation_id ? 'Приглашение № '+c.invitation_id+' от заводчика № '+c.issuer+' принято '+dateTime(c.accepted_at)
        : 'По заявке · '+(c.claimed_kennel || 'Питомник не указан')}</p>
      <p>${dateTime(c.created_at)} · ${c.reason}</p>
      <form method="post" class="form" action="/manager/attribution/${c.id}">
        <label>Проверенный заводчик<select name="breeder" required>
          <option value="">Выберите решение</option>
          ${breeders.filter(b=>b.id!==c.owner_id).map(b=>html`<option value="${b.id}">${b.kennel} № ${b.id}${b.id===c.breeder_id && ' · текущий'}</option>`)}
          <option value="none">Снять ошибочную привязку</option>
        </select></label>
        <label>Основание решения<textarea name="reason" required maxlength="500"></textarea></label>
        <button class="btn">Сохранить решение</button>
      </form></section>`)}`);
}

module.exports=function register(app) {
  app.get('/invite/:token',route(openInvitation));
  app.get('/app/invitation',route(openInvitation));
  app.post('/invite/dismiss',route(async(req,res)=>{
    delete req.session.iamInvite;
    delete req.session.iamIntent;
    res.redirect(303,'/app');
  }));
  app.post('/invite/switch',route(async(req,res)=>{
    const {iamInvite}=req.session;
    await renewSession(req);
    req.session.iamInvite=iamInvite;
    res.redirect(303,iamInvite ? '/join/invite' : '/login');
  }));
  app.post('/app/invitation',route(async(req,res)=>{
    const {pet,first,product}=await inTx(db=>service.accept(db,req));
    delete req.session.iamInvite;
    delete req.session.iamIntent;
    delete req.session.iamProof;
    req.session.iamKind='owner';
    flash(req,'ok','Приглашение принято. Теперь вы покупаете для себя.');
    delete req.session.iamTarget;
    res.redirect(303,first ? '/app/shop'+(product?'?recommended='+product:'') : petPath(pet));
  }));
  app.get('/app/invitations',authorized('breeder',invitations));
  app.post('/app/invitations',authorized('breeder',async(req,db)=>{
    const issued=await service.issue(db,req.user.id,req.body);
    return res=>{
      req.session.iamIssued=issued;
      res.redirect(303,'/app/invitations');
    };
  }));
  app.post('/app/invitations/:id/revoke',authorized('breeder',async(req,db)=>{
    await service.revoke(db,req.user.id,req.params.id);
    return res=>res.redirect(303,'/app/invitations');
  }));
  app.get('/app/pets',authorized('owner',pets));
  app.post('/app/pets/:id/report',authorized('owner',async(req,db)=>{
    await service.report(db,req.user.id,req.params.id,req.body);
    return res=>res.redirect(303,petPath(req.params.id));
  }));
  app.get('/manager/attribution',authorized('lead',cases));
  app.post('/manager/attribution/:id',authorized('lead',async(req,db)=>{
    await service.resolve(db,req.user,req.params.id,req.body);
    return res=>res.redirect(303,'/manager/attribution');
  }));
};
