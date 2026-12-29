const { wrap } = require('../http/access');
const { page } = require('../http/pages');
const { html } = require('../html');
const views = require('../clubViews');
const iam = require('../services/v2/iam');

module.exports = function register(app) {
  const {clubAccess,closeLegacy} = require('../http/clubAccess');
  const {inTx}=require('../db/transaction');
  app.use(clubAccess);
  const {pool}=require('../db');
  app.get('/app', wrap(async (req,res)=>{
    if(req.session.iamInvite) return res.redirect('/app/invitation');
    if(!iam.safeTarget(req.session.iamTarget)&&req.session.iamTarget){
      const requested=req.session.iamTarget;
      delete req.session.iamTarget;
      const order=await iam.ownOrder(pool,req.user,req.iam,requested);
      if(order)return res.redirect(order);
    }
    if(!req.iam) return res.redirect('/app/profile');
    if(req.iam.status==='denied') return res.redirect('/app/application/'+req.iam.kind);
    const target=iam.safeTarget(req.session.iamTarget) || iam.safeTarget(req.iam.target);
    delete req.session.iamTarget;
    const approved=req.iam.status==='approved';
    if(approved && req.iam.target) {
      await pool.query('UPDATE iam_applications SET target=NULL WHERE user_id=$1 AND kind=$2 AND target=$3',
        [req.user.id,req.iam.kind,req.iam.target]);
    }
    if(target && (!target.includes('/promo/')||approved))return res.redirect(target);
    res.redirect(approved?await require('../services/v2/home').start(pool,req):'/app/shop');
  }));
  app.get('/app/promo/:id',wrap(async(req,res)=>{
    const {loyalty,promotionsFor}=require('../points');
    const promos=req.iam.kind==='breeder' ? await promotionsFor(pool,req.user.id,(await loyalty(pool,req.user)).tier?.id) : [];
    const promo=promos.find(p=>String(p.id)===req.params.id);
    page(req,res,'Акции',html`<section class="panel iam-copy">
      ${promo ? html`<h1>${promo.title}</h1><p>${promo.body}</p>` : html`<h1>Акция завершилась или недоступна</h1>
      ${promos.map(p=>html`<p><a href="/app/promo/${p.id}">${p.title}</a></p>`)}`}
      <a href="/app/shop">Перейти в каталог</a></section>`);
  }));
  app.post('/app/membership',wrap(async (req,res)=>{
    const code=await inTx(db=>iam.activate(db,req.user.id,req.body.kind,req.body.epoch||'',req.user.access_epoch));
    if(code!==200) return res.sendStatus(code);
    delete req.session.iamTarget;
    res.redirect('/app');
  }));
  require('./v2Applications')(app);
  require('./v2Identity')(app);
  require('./v2Home')(app);
  require('./v2Invitation')(app);
  require('./v2Ops')(app);
  require('./v2Msg')(app);
  require('./v2Kit')(app);
  require('./v2Ret')(app);
  require('./v2Rep')(app);
  require('./v2Draft')(app);
  require('./v2Ord')(app);
  require('./v2Ship')(app);
  require('./v2Exchange')(app);
  require('./v2Cut')(app);
  require('./v2Sku')(app);
  require('./v2Level')(app);
  require('./v2Terms')(app);
  require('./v2Shop')(app);
  app.get('/register',require('./v2Home').registerLegacy);
  require('./v2Crm')(app);
  // Old Telegram buttons open the normal club login. No Telegram identity is trusted here.
  app.get('/tg',(req,res)=>{
    const targets=new Map([['orders','/app/orders'],['shop','/app/shop'],['cart','/app/cart'],
      ['points','/app/home/points'],['litters','/app/profile/litters'],['reviews','/app/reviews'],
      ['invite','/app/invitations'],['profile','/app/profile'],['site','/app/site'],
      ['calendar','/app/site/calendar'],['inquiries','/app/site/inquiries']]);
    res.redirect(req.user?targets.get(req.query.to)||'/app':'/login');
  });
  app.use(closeLegacy);
  app.get('/',wrap(async(req,res)=>{
    const content=await require('../v2Landing').landing(pool,!!req.user);
    page(req,res,'Клуб для заводчиков и владельцев',content);
  }));
  app.get('/family',(req,res)=>page(req,res,'Владельцам',views.family()));
  app.get('/rules',(req,res)=>page(req,res,'Как вступить',views.rules()));
  app.get('/help',wrap(async(req,res)=>page(req,res,'Помощь',html`
    ${await require('../services/v2/opsContacts').help(pool,req.user)}<section class="panel"><h1>Помощь со входом</h1>
    <p><a href="/recover">Восстановить доступ</a></p><p><a href="/recover/help">У меня сменился номер</a></p>
    <p><a href="/recover/dispute">Я получил номер другого человека</a></p>
    <form class="form" method="post"><h2>Задать вопрос</h2>
      ${!req.user && html`<label>Как с вами связаться<input required name="contact" maxlength="120"></label>`}
      <label>Ваш вопрос<textarea name="question" maxlength="1000" required></textarea></label>
      <button class="btn">Отправить</button></form></section>`)));
};
