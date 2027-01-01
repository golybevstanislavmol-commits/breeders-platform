'use strict';
import type { Row, Db, Connect, Fields, Request as Incoming, Response as Outgoing } from './serverTypes.cts';

// Reuse the kennel routes, validation and photo visibility rules.
// Every query runs on the independent sites connection supplied by V2.
const {AsyncLocalStorage}: typeof import('node:async_hooks')=require('node:async_hooks');
const {readFileSync}: typeof import('node:fs')=require('node:fs');
const {createHmac,randomBytes,timingSafeEqual}: typeof import('node:crypto')=require('node:crypto');
type Request = Incoming & Row;
type Response = Outgoing & Row;
const express=require('express');
const {date}=require('../src/html');
const {kennelViews}=require('./dist/server.cjs');
const {header,favicon,reactScreen}=require('./view.cts').helpers;
const ui=require('./uiAssets.mts');
const site=require('../src/site');
const photos=require('../src/photos');
const assets=new Map([
  ['/kennel.css',['text/css','../public/kennel.css']],
  ['/kennel-cabinet.css',['text/css','kennel.css']]
].map(([url,[type,path]])=>[url,{type,body:readFileSync(__dirname+'/'+path)}]));
const client={type:'text/javascript',body:ui.read('kennel')};
assets.set('/kennel.js',client);
assets.set('/kennel-cabinet.js',client);
const editor=/^\/app\/site(?:\/|$)/;
const matches=(url: string)=>{
  const path=url.split('?')[0]!;
  return editor.test(path)||path.startsWith('/k/')||/^\/p\/[\w-]+\.webp$/.test(path)||assets.has(path);
};
function validToken(token: string,value: unknown){
  if(!token||typeof value!=='string')return false;
  const a=Buffer.from(token),b=Buffer.from(value);
  return a.length===b.length&&timingSafeEqual(a,b);
}
function page(req: Request,res: Response,title: string,body: Row){
  const {token,counts,nonce,userId}=req.kennel;
  const message=req.session.flash;
  delete req.session.flash;
  const content=reactScreen('kennelContent',{
    access:{token,siteId:req.site?.id,preview:userId<0},body,message,origin:req.kennel.origin,
    prefilled:!!(req.kennel.profileName&&req.method==='GET'&&req.path==='/app/site'&&!req.site)
  });
  const head=favicon.content+reactScreen('kennelStyles',{}).content+
    ui.entry('/deskPhone.js',nonce).content+ui.entry('/kennel-cabinet.js',nonce).content;
  res.send(reactScreen('layout',{
    title,active:'account',pageClass:'ll-page ll-kennel',mainClass:'wrap page',
    head:{content:head},header:header('breeder','account',counts),
    content,footer:{content:''}
  }).content);
}
function create({connect,base,domain}: { connect: Connect; base: string; domain: string }){
  if(typeof connect!=='function')throw Error('SITE_DATABASE');
  const app=express(),context=new AsyncLocalStorage<{db: Db; nonce: string}>();
  const pool={query:(...args: Parameters<Db["query"]>)=>context.getStore()!.db.query(...args)};
  const origin=new URL(base).origin;
  const {kidName,rubles}=require('../src/breedingViews');
  const views=kennelViews({date,photos,kidName,rubles,helpers:require('../src/siteViews').helpers,
    data:require('../src/kennelData')},origin,()=>context.getStore()!.nonce);
  // A slug and even its visible title can be reused. Bind the form to the
  // exact recipient shown to the visitor without exposing any account ID.
  const formKey=randomBytes(32);
  function inquiryConsent(s: Row){
    const version=require('./privacy.cts').versions.kennel;
    const proof=createHmac('sha256',formKey)
      .update(JSON.stringify([version,s.id,s.user_id,s.slug,s.title])).digest('base64url');
    return {
      version,
      matches:(b: Fields)=>b.consentVersion===version&&validToken(proof,b.consentRecipient),
      proof
    };
  }
  if(domain&&!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(domain))throw Error('SITE_DOMAIN');
  const slugFor=(host: string)=>site.subdomain(host,domain,origin);
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy',1);
  app.set('case sensitive routing',true);
  app.use(express.urlencoded({extended:false,limit:'128kb',parameterLimit:1100}));
  // File handlers have completed before wrap runs. Do not hold a database
  // client while receiving images. Delay the reply until writes commit.
  const wrap=(fn: (...args: unknown[]) => Row)=>async(req: Request,res: Response,next: (err?: unknown) => void)=>{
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
    let code=200,reply: (() => void) | undefined;
    const target={
      req,
      set(name: string,value: Row){res.set(name,value);return target},
      status(status: number){code=status;return target},
      sendStatus(status: number){reply=()=>res.sendStatus(status)},
      send(body: Row){
        reply=()=>privatePage&&send?send(code,body):res.status(code).send(body);
      },
      redirect(a: Row,b: Row){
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
    await connect((db: Db)=>context.run({db,nonce},async()=>{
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
  const auth=(req: Request,res: Response,next: (err?: unknown) => void)=>req.user?next():res.sendStatus(403);
  const flash=(req: Request,type: Row,text: string)=>{req.session.flash={type,text}};
  site(app,{...require('../src/input'),...views,wrap,auth,pool,flash,page,base:(req: Request)=>req.kennelSub?'https://'+req.kennelSub+'.'+domain:origin,
    pathOnly:true,domain,clubUrl:origin,telegram:null,notifyManagers:null,inquiryConsent});
  // A photo request owns exactly one visibility-checked SQL query.
  photos.photoRoutes(app,{query:(...args: Parameters<Db["query"]>)=>connect((db: Db)=>db.query(...args))});
  app.use((_req: Request,res: Response)=>res.sendStatus(404));
  app.use((err: Row,_req: Request,res: Response,next: (err?: unknown) => void)=>{
    if(res.headersSent)return next(err);
    if(err.code==='23505')return res.status(409).send('Этот адрес занят. Выберите другой.');
    if(err.code==='22008'||err.code==='22007')return res.status(422).send('Проверьте дату.');
    res.sendStatus(err.status>=400&&err.status<500?err.status:503);
  });
  function handle(options: Row){
    const {req,res,session,profile,role,userId,token}=options;
    const path=req.url.split('?')[0]!;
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
      require('./shop.cts').navigation(profile,snapshot,'/app/site',nonce):options.counts;
    const profileName=breeder&&typeof local.personal?.name==='string'?local.personal.name.trim().slice(0,80):'';
    req.kennel={userId,token,counts,role,send,current,nonce,profileName,origin};
    res.setHeader('Cache-Control','private, no-store');
    res.setHeader('Content-Security-Policy',`default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; img-src 'self'; font-src 'self'; style-src 'self' 'nonce-${nonce}'; style-src-attr 'unsafe-inline'; script-src 'nonce-${nonce}'${breeder&&editor.test(path)?"; connect-src 'self'":''}`);
    return new Promise(resolve=>{
      res.once('finish',resolve);
      res.once('close',resolve);
      app(req,res);
    });
  }
  return {matches,handle,subdomain:(host: string)=>!!slugFor(host)};
}
module.exports={create,matches};
