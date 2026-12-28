const { pool } = require('../db');
const { isStaff } = require('../department');
const { wrap } = require('./access');
const iam = require('../services/v2/iam');
const { html } = require('../html');

const memberLabel = kind => kind==='breeder' ? 'Для питомника' : 'Для себя';
const titles = {pending:'Заявка на проверке',clarify:'Менеджер просит уточнить данные',
  approved:'Вы в клубе! Цены открыты',denied:'Вступление пока не подтверждено'};

function status(m,path) {
  if(!m || m.status==='approved'&&path!=='/app/profile') return '';
  const back=iam.safeTarget(path) ? '?returnTo='+encodeURIComponent(path) : '';
  return html`<section class="iam-status">
    <b>${memberLabel(m.kind)} · ${titles[m.status]}</b>
    ${m.status==='pending' && 'Корзину уже можно собрать. Цены откроются после одобрения.'}
    ${m.reason && html`<p>${m.reason}</p>`}
    <div class="iam-actions">
    ${m.application_id && html`<a href="/app/application/${m.kind}${back}">${m.status==='clarify'?'Ответить':'Моя заявка'}</a>`}
    ${m.status==='approved' && html`<a href="/app/cart">Проверить корзину</a>`}
    <a href="/app/profile">Выбрать условия</a></div>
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
  req.clubStatus=status(m,path);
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
module.exports={clubAccess,closeLegacy,memberLabel,titles};
