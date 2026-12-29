'use strict';
const multer=require('multer');
const {pool}=require('../db');
const {inTx}=require('../db/transaction');
const {wrap,auth,admin}=require('../http/access');
const {page,flash}=require('../http/pages');
const {html}=require('../html');
const H=require('../services/v2/home');
const V=require('../v2HomeViews');
const R=require('../services/v2/homeReviews');
const privacy=require('../services/v2/homePrivacy');
const {check,found,one,list,positiveInt,clean,text}=H;
const file=multer({storage:multer.memoryStorage(),limits:{fileSize:12000000,files:1,fields:32,fieldSize:15000}}).single('file');
const upload=(req,res,next)=>file(req,res,e=>e?res.status(422).send('Проверьте файл, до 12 МБ.'):next());
function handle(fn){
  return wrap(async(req,res)=>{
    try{await fn(req,res);}
    catch(e){
      if(!e.homeStatus&&!e.levelStatus)throw e;
      res.status(e.homeStatus||e.levelStatus);
      const pet=req.path==='/app/home/pets'&&positiveInt(req.body?.petId);
      const back=pet&&e.homeStatus===409?req.path+'?id='+pet+'#care':req.path;
      page(req,res,'Проверьте данные',html`<section class="panel"><p>${e.message}</p><a href="${back}">Вернуться</a></section>`);
    }
  });
}
function role(kind){
  return (req,res,next)=>req.iam?.status==='approved'&&(!kind||req.iam.kind===kind)?next():res.sendStatus(403);
}
function post(fn,media=false){
  return handle(async(req,res)=>{
    const file=req.file?await R.media(req.file,media==='video'):{};
    const url=await inTx(async db=>{
      const u=found(await one(db,`SELECT id,is_admin FROM users WHERE id=$1 AND access_epoch=$2 AND home_closed_at IS NULL FOR UPDATE`,
        [req.user.id,req.user.access_epoch]));
      if(req.iam){
        check(await one(db,`SELECT FROM iam_active a JOIN iam_memberships m USING(user_id,kind)
          WHERE a.user_id=$1 AND a.kind=$2 AND a.epoch=$3 AND m.status='approved' AND m.revision=$4 FOR SHARE`,
        [u.id,req.iam.kind,req.iam.epoch,req.iam.revision]),'Обновите страницу.',409);
      }else check(u.is_admin,'Доступ закрыт.',403);
      const url=await fn(db,req,file);
      await db.query('INSERT INTO home_history(user_id,actor,action) VALUES($1,$1,$2)',[u.id,req.path]);
      return url;
    });
    flash(req,'ok','Изменения сохранены.');
    res.redirect(303,url||req.path);
  });
}
function serve(res,data,type='image/webp'){
  found(data);
  res.set({'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store'}).type(type).send(data);
}
async function referrer(req,code){
  delete req.session.homeReferrer;
  if(typeof code!=='string'||!code.trim()||code.length>80)return false;
  const r=await one(pool,`SELECT u.id FROM users u JOIN iam_memberships m ON m.user_id=u.id
    WHERE u.referral_code=$1 AND NOT u.desk_guest AND u.home_closed_at IS NULL AND m.kind='breeder' AND m.status='approved'`,[code]);
  if(!r)return false;
  req.session.homeReferrer={id:r.id,until:Date.now()+86400000};
  return true;
}

module.exports=function register(app){
  const path='/app/home';
  const get=(suffix,title,build,kind)=>app.get(path+suffix,auth,role(kind),handle(async(req,res)=>{
    page(req,res,title,await build(req));
  }));
  app.use('/app',wrap(async(req,res,next)=>{
    if(req.user?.home_closed_at)return res.sendStatus(403);
    if(req.method==='GET'&&req.iam?.status==='approved'&&/^\/(?:shop\/(?!media\/|(?:suggest|count|status)\/?$).+|site(?:\/|$))/i.test(req.path)){
      req.clubStatus=html`${req.clubStatus}${H.orderLine(await H.activeOrders(pool,req),true)}`;
    }
    next();
  }));
  get('','Мой кабинет',async req=>V.dashboard(req,await H.preference(pool,req),await H.activeOrders(pool,req),await H.loyalty(pool,req)));
  require('./v2MemberHistory')(app,{get,post,role,handle});
  get('/settings','Настроить кабинет',async req=>V.settings(req.iam.kind,await H.preference(pool,req)));
  get('/promotions','Акции клуба',async req=>{
    const {loyalty,promotionsFor}=require('../points');
    const promos=await promotionsFor(pool,req.user.id,(await loyalty(pool,req.user)).tier?.id);
    return html`<section class="panel"><h1>Акции клуба</h1>
      ${!promos.length&&html`<p>Сейчас нет персональных акций.</p>`}
      ${promos.map(p=>html`<article><h2><a href="/app/promo/${p.id}">${p.title}</a></h2><p>${p.body}</p></article>`)}
      <a href="/app/shop">Акции на товары в каталоге</a></section>`;
  },'breeder');
  app.post(path+'/settings',auth,role(),post(async(db,req)=>{await H.settings(db,req);return path;}));

  get('/families','Приглашения',async req=>V.families(await H.loyalty(pool,req),await H.families(pool,req.user.id),req.user),'breeder');
  get('/colleague','Пригласить коллегу',async req=>{
    const url=process.env.PUBLIC_URL+'/colleague/'+encodeURIComponent(req.user.referral_code);
    const qr=await require('qrcode').toDataURL(url,{width:240,margin:2});
    return html`<section class="panel"><h1>Пригласить коллегу</h1>
      <p>Передайте ссылку новому заводчику. Заявку проверит менеджер.</p>
      <input readonly value="${url}"><p><img src="${qr}" alt="QR-код приглашения коллеги"></p></section>`;
  },'breeder');
  app.get('/colleague/:code',handle(async(req,res)=>{
    if(req.user)return res.redirect('/app');
    found(await referrer(req,req.params.code));
    res.redirect(303,'/join/breeder');
  }));
  get('/pets','Мои питомцы',async req=>{
    const token=req.session.homeTransfer;
    delete req.session.homeTransfer;
    return V.pets(await H.petList(pool,req.user.id,req.query.id),token);
  },'owner');
  app.get(path+'/pets/:id/photo',auth,role('owner'),handle(async(req,res)=>{
    const r=found(await one(pool,'SELECT photo FROM iam_pets WHERE owner_id=$1 AND id=$2 AND archived IS NULL',
      [req.user.id,positiveInt(req.params.id)]));
    serve(res,r.photo);
  }));
  app.post(path+'/pets',auth,role('owner'),upload,post(async(db,req,file)=>{
    const token=await H.editPet(db,req,file.media);
    if(token)req.session.homeTransfer=token;
    if(req.body.petId&&req.body.action!=='archive'){
      const anchor=['event','done','mute','remove'].includes(req.body.action)?'#care':'';
      return path+'/pets?id='+positiveInt(req.body.petId)+anchor;
    }
  },true));
  get('/kennels','Мои питомники',async req=>V.kennels(await H.kennels(pool,req.user.id,req.query.id)),'breeder');
  app.post(path+'/kennels',auth,role('breeder'),upload,post(async(db,req,file)=>{
    const created=await H.editKennel(db,req,file.media);
    const id=created||positiveInt(req.body.kennelId);
    if(id)return path+'/kennels?id='+id;
  },true));
  get('/kennels/:id/preview','Предпросмотр питомника',async req=>{
    const id=positiveInt(req.params.id);
    return V.nursery(await H.preview(pool,req.user,id),null,id);
  },'breeder');
  app.get(path+'/kennels/:id/preview/photo',auth,role('breeder'),handle(async(req,res)=>{
    serve(res,await H.preview(pool,req.user,positiveInt(req.params.id),true));
  }));
  app.get('/nurseries/:slug',handle(async(req,res)=>{
    const data=await H.nursery(pool,req.params.slug);
    page(req,res,data.published.title,V.nursery(data,req.params.slug));
  }));
  app.get('/nurseries/:slug/photo',handle(async(req,res)=>{
    const p=await H.nursery(pool,req.params.slug);
    serve(res,(await one(pool,'SELECT published_image FROM home_pages WHERE kennel_id=$1 AND published IS NOT NULL',[p.kennel_id]))?.published_image);
  }));
  app.post('/nurseries/:slug',handle(async(req,res)=>{
    const {slug}=req.params;
    const contact=clean(req.body.contact),message=clean(req.body.message);
    check(text(contact,120)&&text(message,500));
    await inTx(async db=>{
      const n=await H.nursery(db,slug,true);
      const id=positiveInt(req.body.babyId);
      check(n.babies.some(o=>o.id===id),'Объявление больше не доступно. '+(n.published.phone||''),409);
      await db.query(`WITH h AS (
        INSERT INTO home_inquiries(kennel_id,baby_id,contact,message) VALUES($1,$2,$3,$4) RETURNING *
      ) INSERT INTO inquiries(home_id,kennel_id,user_id,offspring_id,litter_id,name,message,source)
        SELECT h.id,k.id,k.user_id,o.id,o.litter_id,h.contact,h.message,'club'
        FROM h JOIN kennel_sites k ON k.id=h.kennel_id
        JOIN offspring o ON o.id=h.baby_id AND o.kennel_id=k.id AND o.user_id=k.user_id`,[n.kennel_id,id,contact,message]);
    });
    flash(req,'ok','Вопрос отправлен в питомник.');
    res.redirect(303,req.path);
  }));
  app.get('/app/reviews',auth,role(),handle(async(req,res)=>page(req,res,'Отзывы',html`
    ${await R.form(pool,req)}${await require('./v2MemberHistory').archive(pool,req,'reviews')}`)));
  app.post('/app/reviews',auth,role(),upload,post(R.send,'video'));
  const serveReview=handle(async(req,res)=>{
    const r=found(await one(pool,`SELECT r.mime,r.media FROM home_reviews r JOIN users u ON u.id=r.user_id
      WHERE r.id=$1 AND u.home_closed_at IS NULL AND ($2::boolean OR (r.user_id=$3 AND r.kind=$4) OR r.status='approved')`,
      [positiveInt(req.params.id),req.user.is_admin,req.user.id,req.iam?.kind]));
    serve(res,r.media,r.mime);
  });
  app.get('/app/reviews/:id/media',auth,role(),serveReview);
  app.get('/admin/home/reviews/:id/media',admin,serveReview);
  get('/privacy','Мои данные',async req=>privacy.form(pool,req,await H.activeOrders(pool,req),await H.loyalty(pool,req)));
  app.post(path+'/privacy',auth,role(),post(privacy.request));
  app.get(path+'/privacy/:id',auth,role(),handle(async(req,res)=>{
    const data=await inTx(db=>privacy.download(db,positiveInt(req.params.id),req.user));
    res.attachment('ligalap.json').json(data);
  }));
  app.get('/admin/home',admin,handle(async(req,res)=>{
    const rows=await list(pool,`SELECT r.id,r.rating,r.body,r.mime,r.purchased,r.revision,u.name AS author,p.name,p.pack,p.features,
      (SELECT reason FROM home_reports h WHERE h.review_id=r.id AND h.closed_at IS NULL LIMIT 1) AS report
      FROM home_reviews r JOIN users u ON u.id=r.user_id JOIN products p ON p.id=r.product_id
      WHERE r.status IN ('reported','pending') ORDER BY r.updated_at`);
    const requests=await list(pool,`SELECT r.id,r.action,r.note,r.status,u.name,u.phone FROM home_requests r JOIN users u ON u.id=r.user_id
      WHERE r.status='pending' OR r.action='close' AND r.status='verified' ORDER BY r.id`);
    page(req,res,'Кабинеты и отзывы',V.admin(rows,requests));
  }));
  app.post('/admin/home',admin,post((db,req)=>['verify','restore'].includes(req.body.action)?
    privacy.verify(db,req.user,req.body):R.moderate(db,req.user,req.body)));
};

module.exports.registerLegacy=handle(async(req,res)=>{
  if(req.user)return res.redirect('/app');
  if(req.query.ref!=null){
    const code=typeof req.query.ref==='string'?req.query.ref.trim():'';
    if(!await referrer(req,code)&&code!==code.toUpperCase())await referrer(req,code.toUpperCase());
  }
  res.redirect('/join/breeder');
});
