'use strict';

// Reuse the complete kennel editor, public views and photo visibility rules.
// Every query runs on the independent sites connection supplied by V2.
const {AsyncLocalStorage}=require('node:async_hooks');
const {readFileSync}=require('node:fs');
const {createHmac,randomBytes,timingSafeEqual}=require('node:crypto');
const express=require('express');
const {html,raw}=require('../src/html');
const {brandIcons}=require('../src/brandIcons');
const {header,favicon}=require('./view').helpers;
const site=require('../src/site');
const photos=require('../src/photos');
const assets=new Map([
  ['/kennel.css',['text/css','../public/kennel.css']],
  ['/kennel-cabinet.css',['text/css','kennel.css']]
].map(([url,[type,path]])=>[url,{type,body:readFileSync(__dirname+'/'+path)}]));
const client={type:'text/javascript',body:require('./uiAssets').read('kennel')};
assets.set('/kennel.js',client);
assets.set('/kennel-cabinet.js',client);
const editor=/^\/app\/site(?:\/|$)/;
const matches=url=>{
  const path=url.split('?')[0];
  return editor.test(path)||path.startsWith('/k/')||/^\/p\/[\w-]+\.webp$/.test(path)||assets.has(path);
};
function validToken(token,value){
  if(!token||typeof value!=='string')return false;
  const a=Buffer.from(token),b=Buffer.from(value);
  return a.length===b.length&&timingSafeEqual(a,b);
}
function script(nonce,src){
  return html`<script src="${src}" nonce="${nonce}" defer></script>`;
}
function publicPage(body,nonce){
  // Use the same local fonts, icon and phone mask as the rest of the club.
  return body.replace(String(brandIcons),favicon.content)
    .replace(/<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com"[\s\S]*?rel="stylesheet">/,'<link rel="stylesheet" href="/shadow-shell.css?v=4">')
    .replace('<style>',`<style nonce="${nonce}">`)
    .replace('<img src="/brand/logo.svg" alt="КОТМАТРОС" width="96" height="28">','<img src="/brand/ligalap.svg?v=2" alt="ЛигаЛап" width="134" height="25">')
    .replace('<script src="/kennel.js?v=2" defer></script>',String(html`${script(nonce,'/uiRuntime.js')}${script(nonce,'/kennel.js?v=2')}${script(nonce,'/deskPhone.js')}`));
}
function page(req,res,title,body){
  const {token,counts,nonce,userId}=req.kennel;
  const message=req.session.flash;
  delete req.session.flash;
  const fields=html`<input type="hidden" name="token" value="${token}">
    ${req.site&&html`<input type="hidden" name="kennelContext" value="${req.site.id}">`}`;
  // These shared templates already escape all input. Bind the legacy
  // interactions through a nonce-authorised script instead of inline events.
  let content=String(body)
    .replace(/<form\b[^>]*\bmethod="post"[^>]*>/gi,tag=>tag+fields)
    .replace(/ on(?:click|submit)="return confirm\('([^']+)'\)"/g,' data-confirm="$1"')
    .replace(/ on(?:click|change)="[^"]*"/g,'')
    .replace(/<script>[\s\S]*?<\/script>/g,'')
    .replace(/<p class="muted small">[^<]*<a href="\/app\/litters">[^<]*<\/a>\.<\/p>/g,'')
    .replace(/<a [^>]*href="\/app\/invitations\?[^"]+"[^>]*>[^<]*<\/a>/g,'');
  if(userId<0)content=content.replace(/<form method="post" action="\/app\/site\/publish">[\s\S]*?<\/form>/,
    '<p>Для этого кабинета доступен только предпросмотр.</p>');
  res.send(String(html`<!doctype html><html lang="ru"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <title>${title} · ЛигаЛап</title>${raw(favicon.content)}
    <link rel="stylesheet" href="/v2Base.css"><link rel="stylesheet" href="/style.css">
    <link rel="stylesheet" href="/kennel-cabinet.css">
    ${script(nonce,'/deskPhone.js')}${script(nonce,'/kennel-cabinet.js')}
    </head><body class="ll-page ll-kennel" data-view="account">
    ${raw(header('breeder','account',counts).content)}
    <main id="content" class="wrap page">
      ${message&&html`<p class="kennel-note" role="${message.type==='error'?'alert':'status'}">${message.text}</p>`}
      ${req.kennel.profileName&&req.path==='/app/site'&&!req.site&&content.includes('action="/app/site"')&&html`<p class="kennel-note">Название подставлено из профиля. Его можно изменить для сайта.</p>`}
      ${raw(content)}
      <p class="muted small">${req.kennel.policy}</p>
    </main></body></html>`));
}
function create({connect,base,domain}){
  if(typeof connect!=='function')throw Error('SITE_DATABASE');
  const app=express(),context=new AsyncLocalStorage();
  const pool={query:(...args)=>context.getStore().query(...args)};
  const origin=new URL(base).origin;
  const policy=html`<a href="${origin}/privacy" target="_blank" rel="noopener noreferrer"><u>Политика обработки персональных данных</u></a>`;
  // A slug and even its visible title can be reused. Bind the form to the
  // exact recipient shown to the visitor without exposing any account ID.
  const formKey=randomBytes(32);
  function inquiryConsent(s){
    const version=require('./privacy').versions.kennel;
    const proof=createHmac('sha256',formKey)
      .update(JSON.stringify([version,s.id,s.user_id,s.slug,s.title])).digest('base64url');
    return {
      version,
      matches:b=>b.consentVersion===version&&validToken(proof,b.consentRecipient),
      fields:html`<input type="hidden" name="consentVersion" value="${version}">
        <input type="hidden" name="consentRecipient" value="${proof}">`,
      text:html`Даю <a href="${origin}/consent/kennel" target="_blank" rel="noopener noreferrer"><u>согласие на обработку персональных данных</u></a>
        и передачу данных заявки владельцу питомника «${s.title}», чтобы он мог ответить мне.`,
      policy
    };
  }
  if(domain&&!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain))throw Error('SITE_DOMAIN');
  const slugFor=host=>site.subdomain(host,domain,origin);
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy',1);
  app.set('case sensitive routing',true);
  app.use(express.urlencoded({extended:false,limit:'128kb',parameterLimit:1100}));
  // File handlers have completed before wrap runs. Do not hold a database
  // client while receiving images. Delay the reply until writes commit.
  const wrap=fn=>async(req,res,next)=>{
    const {role,token,userId,send,nonce,current}=req.kennel;
    if(current&&!current())return res.sendStatus(403);
    const privatePage=editor.test(req.path),post=req.method==='POST';
    if(post){
      if(!req.body)return res.sendStatus(400);
      if(privatePage&&!validToken(token,req.body.token))return res.sendStatus(403);
      if(privatePage&&req.body.kennelContext&&String(req.session.kennel)!==req.body.kennelContext)
        return res.status(409).send('Выбран другой питомник. Обновите страницу.');
      if(req.path.replace(/\/$/,'')==='/app/site/publish'&&userId<0)return res.sendStatus(403);
    }
    let code=200,reply;
    const target={
      req,
      set(name,value){res.set(name,value);return target},
      status(status){code=status;return target},
      sendStatus(status){reply=()=>res.sendStatus(status)},
      send(body){
        reply=()=>privatePage&&send?send(code,body):res.status(code).send(privatePage?body:publicPage(body,nonce));
      },
      redirect(a,b){
        const url=new URL(b||a,origin);
        if(url.origin!==origin)throw Error('SITE_REDIRECT');
        const path=url.pathname+url.search+url.hash;
        if(path.startsWith('//'))throw Error('SITE_REDIRECT');
        reply=()=>{
          res.set('Location',path);
          const status=post?303:b?a:302;
          return privatePage&&send?send(status):res.status(status).end();
        };
      }
    };
    await connect(db=>context.run(db,async()=>{
      if(post)await db.query('BEGIN');
      try{
        if(privatePage){
          // No implicit publication of profile contacts. Breeders explicitly
          // select what to display on the site settings page.
          const user=(await db.query('SELECT id,name,kennel,city,breeds FROM users WHERE id=$1'+(post?' FOR UPDATE':''),[userId])).rows[0];
          if(!user||role!=='breeder'||current&&!current())target.sendStatus(403);
          else {
            // Prefill only the initial, private site form. Existing sites and
            // profile data stay independent until the breeder saves a title.
            const name=req.kennel.profileName;
            req.user=!post&&req.path==='/app/site'&&name?{...user,kennel:name}:user;
          }
        }
        if(!reply)await fn(req,target,next);
        if(post)await db.query('COMMIT');
      }catch(error){
        if(post)await db.query('ROLLBACK');
        throw error;
      }
    }));
    if(reply)return reply();
    return res.sendStatus(404);
  };
  const auth=(req,res,next)=>req.user?next():res.sendStatus(403);
  const flash=(req,type,text)=>{req.session.flash={type,text}};
  site(app,{...require('../src/input'),wrap,auth,pool,flash,page,base:req=>req.kennelSub?'https://'+req.kennelSub+'.'+domain:origin,
    pathOnly:true,domain,clubUrl:origin,telegram:null,notifyManagers:null,inquiryConsent});
  // A photo request owns exactly one visibility-checked SQL query.
  photos.photoRoutes(app,{query:(...args)=>connect(db=>db.query(...args))});
  app.use((req,res)=>res.sendStatus(404));
  app.use((err,req,res,next)=>{
    if(res.headersSent)return next(err);
    if(err.code==='23505')return res.status(409).send('Этот адрес занят. Выберите другой.');
    if(err.code==='22008'||err.code==='22007')return res.status(422).send('Проверьте дату.');
    res.sendStatus(err.status>=400&&err.status<500?err.status:503);
  });
  function handle(options){
    const {req,res,session,profile,role,userId,token}=options;
    const path=req.url.split('?')[0];
    const child=slugFor(req.headers.host);
    const publicAsset=path==='/kennel.css'||path==='/kennel.js';
    if(child){
      const route=site.subdomainPath(child,req.url);
      if(req.method==='POST'&&path!=='/apply')return res.writeHead(403).end();
      if(!route&&!publicAsset&&!/^\/p\/[\w-]+\.webp$/.test(path))return res.writeHead(404).end();
      req.kennelSub=child;
      if(route)req.url=route;
      delete req.headers.cookie;
    }else if(!matches(path))return res.writeHead(404).end();
    if(!['GET','HEAD','POST'].includes(req.method))return res.writeHead(405).end();
    const asset=assets.get(path);
    if(asset&&req.method!=='POST'){
      res.writeHead(200,{'Content-Type':asset.type,'Cache-Control':asset===client?'private, no-cache':'private, max-age=3600'});
      return res.end(asset.body);
    }
    const expected=child?'https://'+child+'.'+domain:origin;
    if(req.method==='POST'&&(req.headers.origin!==expected||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))
      return res.writeHead(403).end();
    const breeder=!child&&role==='breeder'&&Number.isSafeInteger(userId)&&userId!==0&&token&&session;
    if(editor.test(path)&&!breeder)return res.writeHead(403).end();
    if(breeder)req.user={id:userId};
    const local=profile||session;
    req.session=breeder?(local.kennelSession??={}):{};
    const nonce=randomBytes(20).toString('base64url');
    const {send,current,snapshot}=options;
    const counts=breeder&&editor.test(path)&&profile?
      require('./shop').navigation(profile,snapshot,'/app/site',nonce):options.counts;
    const profileName=breeder&&typeof local.personal?.name==='string'?local.personal.name.trim().slice(0,80):'';
    req.kennel={userId,token,counts,role,send,current,nonce,profileName,policy};
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Content-Security-Policy',`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self'; font-src 'self'; style-src 'self' 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'${breeder&&editor.test(path)?"; connect-src 'self'":''}`);
    return new Promise(resolve=>{
      res.once('finish',resolve);
      res.once('close',resolve);
      app(req,res);
    });
  }
  return {matches,handle,subdomain:host=>!!slugFor(host)};
}
module.exports={create,matches};
