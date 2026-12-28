const { pool } = require('../db');
const { isStaff } = require('../department');
const { wrap } = require('./access');
const iam = require('../services/v2/iam');
const { html } = require('../html');

const memberLabel = kind => kind==='breeder' ? 'Для питомника' : 'Для себя';
const titles = {pending:'Заявка на проверке',clarify:'Менеджер просит уточнить данные',
  approved:'Вы в клубе! Цены открыты',denied:'Вступление пока не подтверждено'};

function telegramOffer(m,connected,back){
  if(!m?.application_id||!['pending','clarify'].includes(m.status))return '';
  if(connected)return html`<p>Для ответа по заявке подключён тестовый Telegram.</p>`;
  return html`<form method="post" action="/app/application/${m.kind}/telegram">
    <input type="hidden" name="application" value="${m.application_id}">
    <input type="hidden" name="epoch" value="${m.epoch}">
    <input type="hidden" name="revision" value="${m.revision}">
    <input type="hidden" name="returnTo" value="${back}">
    <button class="link">Подключить тестовый Telegram</button> для ответа по заявке
  </form>`;
}
function status(m,path,connected,welcome) {
  if(!m || m.status==='approved'&&path!=='/app/profile'&&!welcome) return '';
  const back=iam.safeTarget(path) ? '?returnTo='+encodeURIComponent(path) : '';
  return html`<section class="iam-status">
    <b>${memberLabel(m.kind)} · ${titles[m.status]}</b>
    ${m.status==='pending' && 'Корзину уже можно собрать. Цены откроются после одобрения.'}
    ${m.status==='pending'&&m.due_at&&html`<p>Ответ до ${m.due_at.toLocaleString('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'short',timeStyle:'short'})} МСК</p>`}
    ${m.reason && html`<p>${m.reason}</p>`}
    <div class="iam-actions">
    ${m.application_id && html`<a href="/app/application/${m.kind}${back}">${m.status==='clarify'?'Ответить':'Моя заявка'}</a>`}
    ${m.status==='approved' && html`<a href="/app/cart">Проверить корзину</a>`}
    <a href="/app/profile">Выбрать условия</a></div>
    ${telegramOffer(m,connected,path)}
  </section>`;
}

const clubAccess=wrap(async (req,res,next)=>{
  if(req.kennelSub) return next();
  res.set('Cache-Control','private, no-store');
  const path=req.path.toLowerCase().replace(/\/+$/,'');
  req.club = true;
  // Private previews also live outside /app. Public pages and payment links keep
  // their existing access checks, independently of the active group.
  if(req.user && (/^\/k\//.test(path) || /^\/p\/[^/]+\.webp$/.test(path)) &&
      !req.user.is_admin && !isStaff(req.user)){
    const active=await iam.resolve(pool,req.user.id);
    if(active?.kind==='breeder' && active.status==='approved') req.kennelOwnerId=req.user.id;
  }
  if (!/^\/app(?:\/|$)/.test(path)) {
    if (/^\/(?:admin|manager)(?:\/|$)/.test(path) && !(req.user && (req.user.is_admin || isStaff(req.user)))) return res.sendStatus(403);
    return next();
  }
  if(!req.user){
    if(!['GET','HEAD'].includes(req.method)) return res.sendStatus(403);
    const {target} = await iam.landing({}, {signedIn:false,target:req.path});
    if(target) req.session.iamTarget = target;
    return res.redirect('/');
  }
  if(isStaff(req.user) || req.user.is_admin){
    if(path==='/app') return res.redirect(req.user.is_admin?'/admin/iam-sms':'/manager/applications');
    if(req.user.staff_login && (path==='/app/password'||path==='/app/profile')) return next();
    return res.sendStatus(403);
  }
  const m=req.iam=await iam.resolve(pool,req.user.id);
  const inShop=req.method==='GET'&&(path==='/app/shop'||path==='/app/cart'||iam.safeTarget(path));
  const welcome=inShop&&m?.application_id&&m.status==='approved'&&req.session.iamWelcome!==m.application_id;
  if(welcome)req.session.iamWelcome=m.application_id;
  if(m?.application_id&&['pending','clarify'].includes(m.status)){
    const msg=require('../services/v2/msg');
    req.applicationTelegram=!!msg.destinations(await msg.channels(pool,req.user.id),'application').telegram;
  }
  req.clubStatus=status(m,path,req.applicationTelegram,welcome);
  if(req.method==='GET'&&m?.status==='approved'&&(path==='/app/shop'||path==='/app/home/kennels')){
    const home=require('../services/v2/home');
    req.clubStatus=html`${req.clubStatus}${home.orderLine(await home.activeOrders(pool,req),true)}`;
  }
  const section=path.split('/')[2];
  if(!section || ['application','profile','change-phone','membership','invitation'].includes(section)) return next();
  if(['pets','invitations','site'].includes(section)){
    if(m?.status!=='approved'|| m.kind!==(section==='pets'?'owner':'breeder')) return res.sendStatus(403);
    return next();
  }
  const permission=await iam.access({}, {membership:m?.status,path:section});
  if(!permission.allowed) return res.sendStatus(403);
  next();
});

// Never fall through to a v1 account, cart, registration or alternative login.
function closeLegacy(req,res,next) {
  if(req.kennelSub) return next();
  const path=req.path.toLowerCase();
  if(/^\/app(?:\/|$)/.test(path)){
    if(/^\/app\/site(?:\/|$)/.test(path) && req.iam?.kind==='breeder' && req.iam.status==='approved') return next();
    if(req.user?.staff_login && /^\/app\/(profile|password)\/?$/.test(path)) return next();
    return res.sendStatus(403);
  }
  if(/^\/(?:register|recover|tg)(?:\/|$)/.test(path)) return res.sendStatus(403);
  next();
}
module.exports={clubAccess,closeLegacy,memberLabel,titles,telegramOffer};
