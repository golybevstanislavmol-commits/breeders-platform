'use strict';
import type { Row, Fields, Store, Snapshot, HistoryService, Request, Response } from './serverTypes.cts';
const crypto: typeof import('node:crypto')=require('node:crypto');
const http: typeof import('node:http')=require('node:http');
const {gzipSync}: typeof import('node:zlib')=require('node:zlib');
const compressed=new WeakMap();
const fs: typeof import('node:fs')=require('node:fs');
const views=require('./view.cts');
const acting=require('./acting.cts');
const roles=require('./roles.mts');
const {productionHost,rootHost}: typeof import('./publicHost.mts')=require('./publicHost.mts');
const {isProfilePath,profileSection}=require('./profilePages.mts');
const discountAdmin=require('./discountAdmin.cts');
const discountPrice=require('./discountPrice.mts');
const catalogPreferences=require('./catalogPreferences.cts');
const repeats=require('./deskRepeat.cts');
const changes=require('./orderChanges.cts');
const v2=require('./v2Checkout.cts');
const {css,purchases}=require('./styles.cts');
const ui = require('./uiAssets.mts');
const breedReview: typeof import('./breedReview.mts')=require('./breedReview.mts');
type Asset = {type: string; body: Buffer};
const brandAssets=new Map<string, Asset>([
  ['/workspace.js',{type:'text/javascript',body:ui.read('workspace')}],
  ['/catalogClient.js',{type:'text/javascript',body:ui.read('catalog')}],
  ['/discountAdminClient.js',{type:'text/javascript',body:discountAdmin.client}],
  ['/staffClient.js',{type:'text/javascript',body:ui.read('staff')}],
  ['/paymentClient.js',{type:'text/javascript',body:ui.read('sharing')}],
  ['/brand/ligalap.svg',{type:'image/svg+xml',body:fs.readFileSync(__dirname+'/brand/ligalap.svg')}],
  ['/favicon.ico',{type:'image/x-icon',body:fs.readFileSync(__dirname+'/brand/favicon.ico')}],
  ['/shopCheckout.js',{type:'text/javascript',body:ui.read('checkout')}],
  ['/cartClient.js',{type:'text/javascript',body:ui.read('cart')}],
  ['/filterAdminClient.js',{type:'text/javascript',body:ui.read('filters')}],
  ['/shopCityClient.js',{type:'text/javascript',body:ui.read('shopHeader')}],
  ['/brand/desktopPets.webp',{type:'image/webp',body:fs.readFileSync(__dirname+'/desktopPets.webp')}],
  ['/shadow-shell.css',{type:'text/css',body:fs.readFileSync(__dirname+'/shell.css')}],
  ['/brand/cat.svg',{type:'image/svg+xml',body:fs.readFileSync(__dirname+'/../public/brand/cat.svg')}],
  ...['latin','cyrillic'].map((name):[string, Asset]=>['/brand/'+name+'.woff2',{type:'font/woff2',
    body:fs.readFileSync(__dirname+'/../public/brand/montserrat/'+name+'.woff2')}])
]);
const {imgSrc}=require('./catalogPhotos.mts');
const token=()=>crypto.randomBytes(32).toString('base64url');
const digest=(s: string | Buffer)=>crypto.createHash('sha256').update(s).digest();
const equal=(a: string,b: string)=>crypto.timingSafeEqual(digest(a),digest(b));
const allowedStatuses=new Set(['new','confirmed','shipped','delivered','cancelled']);
type httpServer = import('node:http').Server & { checkChanges?: () => unknown; preflight?: (snapshot: Snapshot) => unknown };
const hostPattern=/^(?:localhost|127\.0\.0\.1|\[::1\]|ll-shadow\.railway\.internal)(?::\d{1,5})?$/i;
const privatePaths=new Set(['/ready','/cjm-summary','/cjm-evidence','/catalog-summary']);

async function form(req: Request,limit=8192,json=false){
  const media=json?'application/json':'application/x-www-form-urlencoded';
  if((req.headers['content-type']||'').split(';')[0]!.trim().toLowerCase()!==media)return null;
  const chunks=[];let size=0;
  for await(const chunk of req){
    size+=chunk.length;
    if(size>limit)return null;
    chunks.push(chunk);
  }
  const body=Buffer.concat(chunks).toString('utf8');
  if(json){
    try{
      const value=JSON.parse(body);
      return value&&typeof value==='object'&&!Array.isArray(value)?value:null;
    }catch{return null}
  }
  const params=new URLSearchParams(body);
  const result=Object.create(null);
  for(const [k,v]of params){
    if(Object.hasOwn(result,k)||v.includes('\0'))return null;
    result[k]=v;
  }
  return result;
}
function parseDraft(b: Fields & { status: string; total: string }){
  if(!allowedStatuses.has(b.status)||!/^\d{1,10}([.,]\d{1,2})?$/.test(b.total||'')||
    typeof b.note!=='string'||b.note.length>500)return null;
  return {status:b.status,total:Number(b.total.replace(',','.')).toFixed(2),note:b.note.trim()};
}
function web({store,desk,logistics,history,kennelReview=false,status,catalog=()=>null,photos,audit=()=>null,inspection=()=>null,reportAccess,access,liveAccess,orders,kennel,sites,suggest,training=false,publicHost,suspended=false,clock=Date.now,legacyCheckout}: { store: Store; desk: Row; logistics: Row; history: HistoryService; kennelReview?: boolean; status: () => Row; catalog?: () => Snapshot | null; photos: Row; audit?: () => Row | null; inspection?: (row?: Row) => Row | null; reportAccess: string; access: Row; liveAccess: Row; orders: Row; kennel: Row; sites: Row; suggest: typeof import('./addressHints.mts').suggest; training?: boolean; publicHost: string; suspended?: boolean; clock?: () => number; legacyCheckout: Row }){
  if(!access?.login||!access.current)throw Error('ACCESS');
  const production=publicHost===productionHost;
  if(production&&(training||!liveAccess))throw Error('LIVE_ACCESS');
  if(liveAccess&&(training||!liveAccess.login||!liveAccess.current))throw Error('LIVE_ACCESS');
  if(orders&&!liveAccess)throw Error('V2_ORDERS');
  const sessions=require('./sessions.mts').create({storage:training?null:store.sessions,training,clock});
  let warmed=false;
  function ready(){
    // Only gate initial traffic. Transient upstream failures after startup
    // must not evict the last usable catalog or trigger a restart loop.
    if(!warmed){
      const s=status?.();
      warmed=!s?.independent||!!(s.matched&&s.readOnly&&catalog()?.readOnly);
    }
    return warmed;
  }
  const maxAge=sessions.ttl/1000;
  // Only static code, styles and public directories are fingerprinted. Login, orders,
  // cart, catalog responses and session refreshes always remain private.
  const files=new Map<string, Asset>([...brandAssets,...v2.assets,...legacyCheckout?.assets||[],...logistics?.assets||[],
    ['/purchases.css',{body:purchases,type:'text/css'}],
    ['/style.css',{body:css,type:'text/css'}]]);
  const versions=new Map<string,string>();
  const versionOf=(body: Buffer | string)=>String(digest(body).readUIntBE(0,6));
  function publishBreeds(){
    for(const [name,file] of require('./applicationChoices.cts').assets(training?undefined:store.profiles)){
      files.set(name,file);
      versions.set(name,versionOf(file.body));
    }
  }
  for(const [name,file] of files){
    if(/\.(css|js)$/.test(name)||logistics?.assets.has(name))versions.set(name,versionOf(file.body));
  }
  publishBreeds();
  function versionAssets(body: string){
    return body.replace(/((?:href|src)=")(\/[\w.-]+\.(?:css|js))(?:\?v=\d+)?"/g,(original: string,prefix: string,name: string)=>
      versions.has(name)?prefix+name+'?v='+versions.get(name)+'"':original);
  }
  const attachCart=require('./savedCart.mts').create(store.profiles);
  const accounts=require('./accounts.mts').create({access,profiles:training||production?null:store.profiles,
    expire:(role: string)=>sessions.revoke(roles.loginName(role))
  });
  const members=!training&&!production&&history&&require('./historyAccess.cts').create({access,history,profiles:store.profiles});
  async function authenticate(name: string,password: string,network: string | undefined){
    // Local trial names stay in their own namespace, even after revocation.
    if(production&&/^(?:shadow|customer)\./i.test(name))return null;
    if(/^customer\./i.test(name))
      return members&&require('./historyAccess.cts').member.test(name)?members.login(name,password):null;
    if(/^shadow\./i.test(name))
      return roles.names.some((role: string)=>roles.loginName(role)===name)?accounts.login(name,password):null;
    if(!liveAccess||liveAccess.isOwner?.(name)!==false){
      const owner=await accounts.login(name,password);
      if(owner||!liveAccess||liveAccess.isOwner?.(name))return owner;
    }
    const user=await liveAccess.login(name,password,network);
    return user?.live===true&&roles.valid(user.role)&&user.role!=='admin'?user:null;
  }
  const checkout=training?null:v2.checkout();
  let failures: number[]=[],active=0;
  const intake=orders?.intake?.submit?orders.intake:null;
  const smsAccess=intake&&orders.smsAccess;
  const accessView=require('./smsAccessView.cts');
  const proofs=new Map();
  function validProof(binding: string | undefined){
    for(const [key,row] of proofs)if(row.until<=clock())proofs.delete(key);
    return proofs.get(binding);
  }
  const applicationKey=crypto.randomBytes(32);
  const applicationToken=(id: string)=>crypto.createHmac('sha256',applicationKey).update(id).digest('base64url');
  let recentApplications: {at:number; id:string}[]=[],submitting=0;
  const internal=require('./privateChecks.cts').create({status,store,history,catalog,checkout,access,liveAccess,orders,sites,photos,logistics,desk,training,
    suggest,audit,auditView,inspection,reportAccess,clock,equal});
  function auditView(){
    const report=audit(),s=status();
    if(!report?.integrations?.stockSample?.size||!s.matched||report.stamp!==s.syncedAt)return report;
    const snapshot=catalog();
    const available=snapshot&&!snapshot.stale?desk?.availability?.(snapshot):null;
    return require('./replay/integrations.cts').withAvailability(report,snapshot,available,desk?.warehouses);
  }
  async function handle(req: Request,res: Response){
    const applicationPage=req.method==='GET'&&req.url.match(/^\/applications\?page=([1-9]\d{0,6})$/)?.[1];
    const purchaseRef=req.method==='GET'&&require('./customerHistory.cts').refFromPath(req.url);
    const historyFilter=req.method==='GET'&&req.url.match(/^\/purchases\?source=(site|all|archive)$/)?.[1];
    const sourceFilter=history&&req.method==='GET'?req.url.match(/^\/history(?:\?source=(site|all|archive))?$/):null;
    const teamOrders=req.method==='GET'&&req.url==='/?scope=all';
    const invitePath='/application?kind=owner';
    const invited=!training&&req.method==='GET'&&req.url===invitePath;
    const staffFilter=req.method==='GET'?/^\/(clients|tasks)\?employee=([1-9]\d{0,9})$/.exec(req.url):null;
    const staffPath=/^\/admin\/staff(?:\/(?:new|[1-9]\d{0,9}))?(?:\?|$)/.test(req.url);
    const path=staffFilter?'/'+staffFilter[1]:applicationPage?'/applications':invited?'/application':historyFilter||purchaseRef?'/purchases':sourceFilter||teamOrders?'/':req.url,host=String(req.headers.host||'').toLowerCase();
    res.setHeader('Cache-Control','no-store, private');
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    // Authorise only the scripts rendered with this response. The catalogue
    // separately permits same-origin requests for its filtered fragments.
    function scriptNonce(){
      const nonce=token();
      res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; script-src 'nonce-"+nonce+"'");
      return nonce;
    }
    const loginPage=(error=false,catalogKind?: string | null,review?: string | null,resume?: string,identifier?: string)=>views.login({error,training,catalogKind,review,resume,identifier,working:!!liveAccess,
      intake:!!intake,smsAccess:!!smsAccess,phoneNonce:scriptNonce()});
    res.setHeader('X-Frame-Options','DENY');
    res.setHeader('Referrer-Policy','same-origin');
    res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('X-Content-Type-Options','nosniff');
    let preview: Row | undefined,renew: (() => void) | undefined,productPhotos=false;
    function send(code: number,body: string | Buffer='',type='text/html',receipt?: string){
      // All pages need the local logo and tab icon. Only product views need the external photo hosts.
      if(type==='text/html'&&!String(res.getHeader('Content-Security-Policy')||'').includes('img-src '))res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+
        "; img-src 'self'"+(productPhotos?' '+imgSrc:''));
      if(preview&&type==='text/html'&&typeof body==='string'&&body.includes('</header>'))
        body=acting.decorate(body,preview);
      if(type==='text/html'&&typeof body==='string'){
        if(body.startsWith('<!doctype html>')&&body.includes('<main ')&&!body.includes('data-view="legal"')&&(!training||body.includes('/deskPhone.js'))){
          const policy=String(res.getHeader('Content-Security-Policy')||'');
          const nonce=policy.match(/script-src 'nonce-([\w-]+)'/)?.[1]||
            (policy.includes("script-src 'self'")?null:scriptNonce());
          body=ui.workspace(body,nonce);
        }
        body=versionAssets(body as string);
      }
      // A late response must not overwrite a subsequent login/logout cookie.
      if(renew&&code>=200&&code<400&&!res.hasHeader('Set-Cookie'))renew();
      const finish=()=>{
        if(!res.destroyed&&!res.headersSent){
          res.writeHead(code,{'Content-Type':type+'; charset=utf-8'});res.end(body);
        }
      };
      // Never confirm a profile, address, cart, session or trial mutation
      // before its PostgreSQL transaction is durable.
      const offline=()=>{
        if(!res.destroyed&&!res.headersSent){
          res.removeHeader('Set-Cookie');
          // A durable ledger receipt is still valid if a subsequent local
          // preference or cart change could not be persisted.
          if(/^\/v2\/orders\/[a-f0-9-]{36}$/.test(code===303?String(res.getHeader('Location')):receipt||''))return finish();
          res.removeHeader('Location');
          res.writeHead(503,{'Content-Type':'text/plain; charset=utf-8'});
          res.end('Не удалось подтвердить сохранение. Проверьте данные перед повтором.');
        }
      };
      let pending;
      try{pending=store.drain?.()}catch{return offline()}
      return pending?pending.then(finish,offline):finish();
    }
    function redirect(to: string){
      res.setHeader('Location',to);return send(303);
    }
    if(req.method==='GET'&&path==='/live')return send(200,'ok','text/plain');
    if(req.method==='GET'&&path==='/health')return ready()?send(200,'ok','text/plain'):send(503,'starting','text/plain');
    const privateRequest=req.method==='GET'&&privatePaths.has(path)&&!req.headers['x-forwarded-host']&&
      /^ll-shadow\.railway\.internal(?::8080)?$/.test(host);
    if(production){
      // Use the exact configured host. The Railway endpoint and aliases
      // must never serve a second copy of an authenticated page.
      const forwarded=req.headers['x-forwarded-host'];
      if(forwarded!==undefined&&String(forwarded).toLowerCase()!==host)return send(403);
      if(!req.url.startsWith('/')||req.url.startsWith('//')||req.url.includes('\\'))return send(400);
      if(privatePaths.has(path)&&(!privateRequest||req.headers['x-forwarded-proto']))return send(403);
      if(/^\/(?:roles|history\/access)(?:\?|$)/.test(req.url))return send(403);
      if(host===rootHost){
        if(req.headers['x-forwarded-proto']!=='https'||!['GET','HEAD'].includes(req.method))return send(403);
        res.setHeader('Location','https://'+productionHost+req.url);
        return send(301);
      }
      if(!privateRequest&&host!==publicHost&&!host.endsWith('.'+rootHost))return send(403);
    }
    const sub=!!publicHost&&!!kennel?.subdomain?.(host);
    const secure=!!publicHost&&(host===publicHost||sub);
    if(secure){
      if(req.headers['x-forwarded-proto']!=='https')return send(403);
      res.setHeader('Strict-Transport-Security','max-age=31536000');
    }else if(!hostPattern.test(host))return send(403);
    if(!secure&&privateRequest)return internal(req,path,send);
    if(!secure&&publicHost)return send(403);
    if(production&&suspended&&!(req.method==='GET'&&path==='/login'&&host===productionHost))return send(503);
    const origin=(secure?'https://':'http://')+host;
    // Both the Railway edge and the V1 gateway overwrite this header.
    // Never treat a chain supplied in X-Forwarded-For as a customer.
    const address=secure&&req.headers['x-real-ip'];
    const ip=typeof address==='string'&&!address.includes('%')&&require('node:net').isIP(address)?
      address:req.socket.remoteAddress;
    const name=production?'__Host-ll_v2':secure?'__Host-ll_shadow':'ll_shadow';
    const cookie=(s: string | undefined,age: number)=>name+'='+s+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':'');
    if(req.method!=='GET'&&req.method!=='POST')return send(405);
    const post=req.method==='POST';
    if(!sub&&secure&&orders&&path.startsWith('/v2/')&&/^\/v2\/(?:pay|sber)\//.test(path)){
      const pay=path.startsWith('/v2/pay/');
      if(pay&&post&&(req.headers.origin!==origin||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return send(403);
      res.setHeader('Referrer-Policy',pay?'strict-origin':'no-referrer');
      if(pay)res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')
        .replace("form-action 'self'","form-action 'self' https://payeko.ru https://epay.sberbank.ru"));
      productPhotos=pay&&post&&path.endsWith('/items');
      return orders.payment({req,path,post,send,form,redirect,catalog,ip});
    }
    const assetPath=path.replace(/\?v=\d+$/,'');
    if(sub&&!['/brand/ligalap.svg','/brand/latin.woff2','/brand/cyrillic.woff2','/favicon.ico','/shadow-shell.css','/deskPhone.js','/uiRuntime.js'].includes(assetPath)){
      // Third-level sites have no access to cabinet cookies, APIs or order pages.
      return kennel.handle({req,res});
    }
    if(!post&&versions.has(assetPath)&&(checkout||!v2.assets.has(assetPath)||assetPath==='/deskPhone.js'||assetPath==='/uiRuntime.js')){
      const file=files.get(assetPath)!,version=versions.get(assetPath);
      const gzip=file.body.length>=1024&&(req.headers['accept-encoding']||'').split(',').some((part: string)=>
        /^gzip(?:\s*;\s*q=(?:1(?:\.0{0,3})?|0?\.(?=\d*[1-9])\d{1,3}))?$/i.test(part.trim()));
      const tag='"'+version+(gzip?'-gzip':'')+'"';
      res.setHeader('Vary','Accept-Encoding');
      res.setHeader('Cache-Control',path===assetPath+'?v='+version?
        'private, max-age=31536000, immutable':'private, no-cache');
      res.setHeader('ETag',tag);
      if(req.headers['if-none-match']===tag){res.writeHead(304);return res.end()}
      if(gzip){
        if(!compressed.has(file))compressed.set(file,gzipSync(file.body,{level:4}));
        res.setHeader('Content-Encoding','gzip');
        res.writeHead(200,{'Content-Type':file.type+'; charset=utf-8'});
        return res.end(compressed.get(file));
      }
      return send(200,file.body,file.type);
    }
    if(!post&&(brandAssets.has(assetPath)||assetPath.startsWith('/brand-logos/'))){
      const asset=brandAssets.get(assetPath)||require('./catalogBrandLogos.cts').asset(assetPath);
      if(!asset)return send(404);
      const {type,body}=asset;
      res.writeHead(200,{'Content-Type':type,'Cache-Control':'private, max-age=86400'});
      return res.end(body);
    }
    if(sub)return send(404);
    if(!post){
      const document=require('./privacy.cts').render(path);
      if(document)return send(200,document);
    }
    if(post&&(req.headers.origin!==origin||req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin'))return send(403);
    const now=clock();
    const sid=(req.headers.cookie||'').split(/;\s*/).find((s: string)=>s.startsWith(name+'='))?.slice(name.length+1);
    const session=sessions.resume(sid,origin,now);
    const authorized=()=>{
      const principal=session.admin||session.identity;
      if(production&&principal.role!=='admin'&&principal.live!==true)return false;
      return principal.live===true?liveAccess?.current(principal):
        principal.customerId?members?.current(principal):accounts.current(principal);
    };
    if(!post&&(path.startsWith('/catalog-photo/')||path.startsWith('/payment-photo/'))){
      const payment=path.startsWith('/payment-photo/');
      const match=payment?path.match(/^\/payment-photo\/([0-9a-f]{32})\.webp$/):
        path.match(/^\/catalog-photo\/([0-9a-f]{32})\/(\d{3})\.webp$/);
      if(!payment){
        if(!session||!roles.staff(session.role)&&!roles.shopper(session.role))return send(403);
        // Static traffic never renews a session. A restored cookie needs a
        // current access check even if the first request is a catalogue photo.
        if(!(session.verifiedUntil>now)){
          try{
            if(!await authorized()||session!==sessions.get(sid)||session.expires<=clock())return send(403);
            session.verifiedUntil=clock()+60000;
          }catch{return send(503)}
        }
      }
      if(!match)return send(404);
      const snapshot=require('./catalog.cts').orderable(catalog());
      const result=payment?await photos?.thumbnail?.(snapshot,match[1]):await photos?.get(snapshot,match[1],Number(match[2]));
      if(!result)return send(404);
      if(result.redirect){
        res.setHeader('Referrer-Policy','no-referrer');
        res.setHeader('Location',result.redirect);return send(302);
      }
      res.setHeader('Cache-Control',(payment?'public':'private')+', max-age=86400, stale-if-error=604800');
      res.setHeader('Server-Timing','photo;desc="'+(result.hit?'cache':'resize')+'"');
      if(payment){
        const tag='"'+crypto.createHash('sha256').update(result.bytes).digest('hex').slice(0,32)+'"';
        res.setHeader('ETag',tag);
        if(req.headers['if-none-match']===tag){res.writeHead(304);return res.end()}
      }
      res.writeHead(200,{'Content-Type':'image/webp','Content-Length':result.bytes.length});
      return res.end(result.bytes);
    }
    const site=!training&&kennel?.matches(path);
    const editor=site&&/^\/app\/site(?:[/?]|$)/.test(path);
    if(site&&!editor&&(session?.role!=='breeder'||path.startsWith('/kennel')))return kennel.handle({req,res});
    if(editor&&!session&&!post)return send(200,loginPage(false,null,null,'/app/site'));
    const adminFilters=path===catalogPreferences.path&&!training;
    const shipping=!training&&logistics?.matches(path,post);
    if(staffPath&&orders?.employees&&!post&&!session)return send(200,loginPage(false,null,'admin','/admin/staff'));
    if(shipping&&!post&&!session)return send(200,loginPage(false,null,'admin',path));
    if(shipping&&(session?.role!=='admin'||session.identity.role!=='admin'||session.admin))return send(403);
    const reviewNames=path==='/history/review/kennels';
    if(reviewNames&&(!kennelReview||training||session?.role!=='admin'||session.identity.role!=='admin'||
       session.admin||session.identity.temporary))return send(403);
    const isJson=shipping&&path!=='/admin/checkout';
    const b=post&&!site?await form(req,reviewNames?128*1024:shipping?(isJson?4*1024*1024:128*1024):adminFilters&&session?.role==='admin'?256*1024:
      desk&&(path===v2.base+'/new'||path===v2.base+'/edit-draft')?512*1024:checkout&&path.startsWith(v2.base+'/create/')?65536:
      path===discountAdmin.path?512*1024:(path==='/application'||path==='/profile')?24576:8192,isJson):null;
    if(post&&!site&&!b)return send(400);
    const catalogRole=(value: string | null)=>value==='breeder'||value==='owner'?value:null;
    const favoritesPage=!training&&!post&&path==='/favorites';
    const query=favoritesPage?new URLSearchParams():!post&&/^\/catalog(?:\?|$)/.test(path)?new URLSearchParams(path.slice(8)):null;
    const catalogMode=req.headers['x-ll-catalog'];
    if(query&&(path.length>3500||query.getAll('kind').length>1||(query.has('kind')&&!catalogRole(query.get('kind')))))return send(400);
    const manager=!!checkout&&(path===v2.base||!post&&path===v2.base+'/new'||post&&path==='/search'&&b.manager==='1');
    const link=!training&&!post&&path.match(/^\/roles\/([a-z]+)$/)?.[1];
    // Both entry points use the same SMS flow after their usual CSRF checks.
    // The opaque challenge ID is useless without the original browser binding.
    function registration(binding: string | undefined,csrf: string,current=()=>true,signin=false,principal=session?.identity){
      const key=(secure?'__Host-':'')+(signin?'ll_access':'ll_registration');
      const destination=signin?(session?'/password':'/access'):'/application';
      const id=(req.headers.cookie||'').split(/;\s*/).find((s: string)=>s.startsWith(key+'='))?.slice(key.length+1);
      const input=signin?{id,binding,purpose:'access'}:{id,binding,identity:session?.identity.version??null};
      const saveCookie=(value: string)=>res.appendHeader('Set-Cookie',key+'='+value+
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age='+(value?600:0)+(secure?'; Secure':''));
      function begin({id}: { id: string }){
        saveCookie(id);
        return redirect(destination);
      }
      function existing(){
        return send(200,views.frame('Вступление в клуб',views.helpers.reactScreen('applicationNotice',{})));
      }
      function failure(cause: unknown,status: number){
        const e=cause as Error & Row;
        if(signin){
          const error=e.public?e.message:'Не удалось проверить номер. Попробуйте ещё раз.';
          return send(e.public?e.status||status:503,session?accessView.password({session,error}):
            accessView.entry({token:csrf,nonce:scriptNonce(),phone:require('./phoneRules.mts').normalize(b?.phone),error}));
        }
        const message=e.public?e.message:'Не удалось обработать заявку. Попробуйте позже.';
        return send(e.public?e.status||status:503,views.frame('Заявка',views.helpers.reactScreen('applicationNotice',{error:message})));
      }
      async function submit(data: Row,notification: Row){
        const revision=notification?.revision();
        submitting++;
        try{
          const proof=!session&&validProof(binding);
          const verifiedPhone=proof?.state==='new'?proof.phone:null;
          const result=await intake.submit(data,session||null,{binding,ip,contactRevision:revision,verifiedPhone});
          if(result.identity)breedReview.propose(store.profiles,result.breeds,result.pet);
          if(!current())return send(403);
          if(result.challenge)return begin(result.challenge);
          if(!session&&verifiedPhone&&result.identity){
            proofs.delete(binding);
            return enter(result.identity,'/application',{smsUntil:proof.until});
          }
          if(!session)return existing();
          notification?.set(data.email,revision);
          return redirect('/application');
        }catch(e){return failure(e,session?409:422)}
        finally{submitting--}
      }
      async function handle(notification?: Row){
        const action=b?.action;
        if(signin&&post&&action==='sendSms'){
          if(Object.keys(b).some(k=>!['action','token',...(!session?['phone']:[])].includes(k)))return send(422);
          try{
            const phone=require('./phoneRules.mts').normalize(b.phone);
            const challenge=await smsAccess.issue({binding,ip,phone,identity:principal});
            proofs.delete(binding);
            return current()?begin(challenge):send(403);
          }catch(e){return failure(e,409)}
        }
        if(post&&action==='sendSms'){
          if(!session)return send(403);
          if(Object.keys(b).some(k=>!['action','token','consent','consentVersion'].includes(k)))return send(422);
          if(b.consent!=='yes'||b.consentVersion!==require('./privacy.cts').versions.club)
            return send(422,'Откройте анкету и подтвердите согласие на обработку персональных данных.','text/plain');
          try{
            const {challenge}=await intake.requestSms(session,{binding,ip,consent:b.consent,consentVersion:b.consentVersion});
            return current()?begin(challenge):send(403);
          }catch(e){return failure(e,409)}
        }
        if(post){
          if(!id||b.challenge!==id||!['verifySms','cancelSms','resendSms'].includes(action))
            return send(409,'Форма устарела. Обновите страницу.','text/plain');
          const allowed=['action','token','challenge'];
          if(action==='verifySms')allowed.push('code');
          if(Object.keys(b).some(k=>!allowed.includes(k)))return send(422);
        }
        let error;
        if(post)try{
          if(action==='resendSms'){
            const challenge=await orders.sms.resend({...input,ip});
            return current()?begin(challenge):send(403);
          }
          if(action==='cancelSms'){
            await orders.sms.cancel(input);
            saveCookie('');
            return redirect(signin&&session?'/account':destination);
          }
          if(signin){
            const result=await smsAccess.verify({...input,code:b.code});
            if(!current())return send(403);
            saveCookie('');
            const until=clock()+15*60000;
            if(session){
              if(!require('./liveAccess.cts').same(principal,result))return send(403);
              session.smsUntil=until;
              return redirect('/password');
            }
            if(result.identity)return enter(result.identity,null,{smsUntil:until});
            if(!['new','review'].includes(result.state))return send(403);
            proofs.set(binding,{phone:result.phone,state:result.state,subject:result.subject,until});
            if(result.state==='new'){
              res.appendHeader('Set-Cookie',(secure?'__Host-':'')+'ll_registration=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0'+(secure?'; Secure':''));
              return redirect('/application');
            }
            return send(200,accessView.review({token:csrf}));
          }
          const result=await intake.verifySms({id,binding,code:b.code},session||null);
          if(result.identity)breedReview.propose(store.profiles,result.breeds,result.pet);
          if(!current())return send(403);
          saveCookie('');
          if(session){
            if(result.contactRevision)notification?.set(result.email,result.contactRevision);
            return redirect('/application');
          }
          return result.identity?enter(result.identity,'/application'):existing();
        }catch(e){error=e as Error & {public?:boolean;status?:number}}
        try{
          const challenge=await orders.sms.read(input);
          if(!current())return send(403);
          if(challenge)return require('./cabinets.cts').smsChallenge({session,challenge,token:csrf,send,signin,
            status:error?(error.public?error.status||409:503):200,
            error:error&&(error.public?error.message:'Не удалось проверить код. Попробуйте ещё раз.')});
        }catch(cause){const e=cause as Error & Row;
          if(e.status!==409)return failure(error||e,409);
          error??=e;
        }
        saveCookie('');
        if(!post)return redirect(destination);
        return error?failure(error,409):send(409);
      }
      return {submit,handle,active:post?['verifySms','resendSms','cancelSms','sendSms'].includes(b.action):!!id};
    }
    if(intake&&!session&&(path==='/application'||smsAccess&&path==='/access')){
      // Public application challenges never grant an authenticated session.
      // An invitation only preselects a role.
      const key=secure?'__Host-ll_application':'ll_application';
      const prior=(req.headers.cookie||'').split(/;\s*/).find((s: string)=>s.startsWith(key+'='))?.slice(key.length+1);
      const fresh=!!prior&&/^\d{13}\.[\w-]{43}$/.test(prior)&&Number(prior.slice(0,13))>now;
      const challenge=fresh?prior:(now+3600000)+'.'+token();
      const signin=path==='/access';
      const csrf=applicationToken(signin?'access/'+challenge:challenge);
      if(post){
        if(!fresh||!b.token||!equal(b.token,csrf))return send(403,'Срок действия формы истёк. Откройте заявку заново.','text/plain');
        recentApplications=recentApplications.filter(a=>now-a.at<60000);
        if(submitting>=4||recentApplications.length>=40||recentApplications.filter(a=>a.id===csrf).length>=8)
          return send(429,'Подождите минуту и повторите отправку.','text/plain');
        recentApplications.push({at:now,id:csrf});
      }else if(!fresh){
        res.setHeader('Set-Cookie',key+'='+challenge+'; Path=/; HttpOnly; SameSite=Strict; Max-Age=3600'+(secure?'; Secure':''));
      }
      const proof=validProof(challenge);
      const {submit,active,handle}=registration(challenge,csrf,()=>true,signin);
      if(signin){
        if(post&&b.action==='review'){
          if(proof?.state!=='review'||Object.keys(b).length!==2)return send(403);
          await smsAccess.request(proof.phone,proof.subject);
          proofs.delete(challenge);
          return send(200,accessView.review({token:csrf,requested:true}));
        }
        if(active||post)return handle();
        return send(200,accessView.entry({token:csrf,nonce:scriptNonce()}));
      }
      if(active)return handle();
      return require('./cabinets.cts').application({session:{token:csrf,intended:invited?'owner':null},
        applicationBox:{anonymous:true,get:()=>null,submit,verifiedPhone:proof?.state==='new'&&proof.phone},
        post,b,send,redirect,phoneNonce:scriptNonce()});
    }
    if(invited&&!session)return send(200,loginPage(false,null,null,invitePath));
    if(!training&&!post&&!session&&path===discountAdmin.path)return send(200,loginPage(false,null,null,path));
    if(link&&!roles.valid(link))return send(404);
    if(!training&&!post&&!session&&path==='/roles')return send(200,views.chooser(!!liveAccess));
    if(history&&!training&&!post&&!session&&path.startsWith('/history/report?'))return send(200,loginPage(false,null,null,'/history/report'));
    if(history&&!training&&!post&&!session&&['/history/review','/history/report'].includes(path))
      return send(200,loginPage(false,null,path==='/history/review'?'admin':null,path));
    if(!training&&!post&&!session&&(path==='/preview'||adminFilters))return send(200,loginPage(false,null,'admin',path));
    if(!session&&link)return send(200,loginPage(false,null,link));
    if(!training&&!session&&!post&&(isProfilePath(path)||path==='/clients'||favoritesPage))return send(200,loginPage(false,null,null,path));
    if(!session&&desk&&!training&&!post&&(roles.shortcuts.test(path)||path.startsWith(v2.base+'/new?'))){
      const resume=repeats.oldPath(path);
      return resume?send(200,loginPage(false,'manager',null,resume)):send(400);
    }
    function enter(identity: Row,destination: string | null,flags: Row={}){
      const id=token(),role=identity.role,expires=clock()+sessions.ttl;
      sessions.set(id,{origin,identity,role,token:token(),expires,profile:{},...flags});
      res.appendHeader('Set-Cookie',cookie(id,maxAge));
      return redirect(destination||roles.home(role));
    }
    if(post&&path==='/login'){
      if(session)return send(403,'Сначала выйдите из открытого кабинета.','text/plain');
      if(b.role!==undefined&&(training||!roles.valid(b.role)))return send(400);
      const review=b.role;
      const dest=checkout&&b.catalog==='manager'?'manager':b.catalog==='auto'?'auto':catalogRole(b.catalog);
      const resume=!training&&review==='admin'&&(logistics?.matches(b.resume)||b.resume==='/admin/staff'||b.resume==='/preview'||b.resume===catalogPreferences.path||history&&b.resume==='/history/review')?b.resume:
        !training&&history&&b.resume==='/history/report'?b.resume:
        !dest&&!training&&b.resume===invitePath?invitePath:
        !dest&&!training&&(isProfilePath(b.resume)||['/favorites','/app/site','/clients',discountAdmin.path].includes(b.resume))?b.resume:
        dest==='manager'&&b.resume&&(b.resume===v2.base||b.resume.startsWith(v2.base+'/new?'))?repeats.oldPath(b.resume):null;
      const name=b.phone?.trim();
      // Keep the identifier in this no-store response only. Never pass the
      // submitted form or password to the page renderer.
      const retry=(code: number)=>send(code,loginPage(true,dest,review,resume,name));
      failures=failures.filter(t=>now-t<60000);
      if(failures.length+active>=12||active>=3)return retry(429);
      let identity;
      active++;
      try{
        identity=await authenticate(name,b.password,ip);
      }catch{return retry(503)}
      finally{active--}
      // A requested destination is never an authority for granting a role.
      const pendingShop=intake&&identity?.live&&identity.role==='applicant'&&dest!=='manager';
      if(!identity||review&&review!==identity.role||
         dest&&!pendingShop&&!roles.staff(identity.role)&&!(roles.shopper(identity.role)&&(dest==='auto'||dest===identity.role))){
        failures.push(now);return retry(401);
      }
      if(training)return enter(identity,'/');
      if(intake&&identity.live&&identity.role==='applicant')return enter(identity,resume===invitePath?invitePath:'/application');
      if(logistics?.matches(resume)||resume==='/admin/staff'||resume==='/preview'||resume==='/history/review'||resume===catalogPreferences.path)return enter(identity,resume);
      if(resume===invitePath)return enter(identity,identity.role==='applicant'?invitePath:roles.accountStart(identity.role));
      if(isProfilePath(resume)||['/history/report','/favorites','/app/site','/clients',discountAdmin.path].includes(resume))return enter(identity,roles.allowed(identity.role,resume,false)?resume:null);
      if(dest==='manager')return enter(identity,resume||v2.base);
      if(dest==='auto')return enter(identity,'/catalog');
      return enter(identity,dest?'/catalog?kind='+dest:b.start==='account'?roles.accountStart(identity.role):null);
    }
    if(!session&&!post&&manager)return send(200,loginPage(false,'manager'));
    if(!session&&query)return send(200,loginPage(false,query.get('kind')||'auto'));
    if(!session)return !post&&(path==='/'||path==='/login')?send(200,loginPage()):send(403);
    const t=session.token;
    if(post&&!site&&(session!==sessions.get(sid)||typeof b.token!=='string'||!equal(b.token,t)))return send(403);
    if(post&&path==='/logout'){
      sessions.delete(sid);res.setHeader('Set-Cookie',cookie('',0));return redirect('/');
    }
    let valid;
    try{valid=await authorized()}
    catch{return send(503,'Источник данных временно недоступен.','text/plain')}
    // An older in-flight request must not invalidate the new view.
    if(session!==sessions.get(sid))return send(403);
    if(!valid&&session.expires>clock()&&!session.admin&&session.role==='applicant'&&session.identity.live){
      let next;
      try{next=await liveAccess?.promoted?.(session.identity)}
      catch{return send(503,'Источник данных временно недоступен.','text/plain')}
      if(session!==sessions.get(sid))return send(403);
      if(next){
        sessions.delete(sid);
        return enter(next,'/catalog');
      }
    }
    if(!valid||session.expires<=clock()){
      sessions.delete(sid);
      res.setHeader('Set-Cookie',cookie('',0));return redirect('/');
    }
    session.verifiedUntil=clock()+60000;
    let activeSession=session;
    renew=()=>{
      if(activeSession===sessions.get(sid)&&activeSession.expires>clock()&&sessions.renew(sid,activeSession))
        res.setHeader('Set-Cookie',cookie(sid,maxAge));
    };
    const {role,profile}=session;
    const openSession=()=>session===sessions.get(sid)&&session.expires>clock();
    if(production&&post&&(session.admin||role==='admin'&&path==='/preview')){
      // Never log a query string, a payment URL, a phone or the submitted form.
      res.once('finish',()=>{
        const subject=activeSession.admin?activeSession:session;
        console.info('Acting action '+JSON.stringify({
          admin:(session.admin||session.identity).id,role:subject.role,
          customer:subject.customer?.subject,employee:subject.employee?.id,
          route:path.split('?')[0]!.split('/').slice(0,5).map((s:string)=>/^[a-z-]{1,24}$|^v2$/.test(s)?s:'').join('/'),
          action:/^[a-zA-Z-]{1,32}$/.test(b?.action||'')?b.action:undefined,status:res.statusCode
        }));
      });
    }
    if(invited&&role!=='applicant')return redirect(roles.accountStart(role));
    let currentDiscounts;
    const discounts=()=>currentDiscounts??=training?[]:discountPrice.active(store,now);
    const assortment=()=>require('./catalog.cts').orderable(catalog());
    const pricedCatalog=()=>roles.shopper(role)?discountPrice.project(assortment(),discounts(),role):catalog();
    let requestCatalog,orderAccess=null,customerData: Row | undefined;
    const customerProfile=()=>customerData?{...profile,...customerData}:profile;
    const catalogAction=post&&catalogMode==='action';
    const cartUpdate=post&&req.headers['x-ll-cart']==='update';
    if(site&&(cartUpdate||catalogAction))return send(400);
    if(cartUpdate&&(training||catalogAction||path!=='/cart'||!roles.shopper(role)||
       !['save','more','less','remove','undo','accept'].includes(b.action)||b.results!==undefined))return send(400);
    if(catalogAction&&(training||!roles.shopper(role)||!(
      path==='/cart/add'||path==='/cart'&&['more','less'].includes(b.action)||
      path==='/profile'&&b.action==='favorite'&&['0','1'].includes(b.favoriteState)
    )))return send(400);
    if(!post&&(path==='/login'||path==='/access'))return redirect(training?'/':roles.home(role));
    if(!training){
      if(session.admin)preview=session;
      if(path==='/preview')return acting.handle({session,store,history,post,b,send,redirect,trialAccess:!production,liveAccess,current:openSession,
        staffHistory:orders?.staffHistory,
        replace:(next: () => void)=>{sessions.set(sid,next);activeSession=next}});
      if(link)return role===link?redirect(roles.home(role)):send(403,'Сначала выйдите из открытого кабинета.','text/plain');
      if((!site||editor)&&!roles.allowed(role,path,post,query))return send(403,'Раздел недоступен в этом кабинете.','text/plain');
      // Authorize the administrator separately from the subject. Delegated
      // profile reads and writes use the same key and version as direct login.
      let selected:Row|undefined,principal=session.identity;
      if(session.employee){
        if(!session.admin||!roles.manager(role)||session.employee.role!==role||
           !await liveAccess?.current(session.employee)||!openSession())
          return send(409,require('./actingView.cts').page({token:t,role,error:'Данные сотрудника изменились. Выберите сотрудника заново.'}));
      }
      if(production&&session.admin&&roles.shopper(role)&&!session.customer)
        return send(post?409:200,require('./actingView.cts').page({token:t,role,selection:role}));
      if(session.customer){
        selected=acting.customer(store,session,history,!history&&catalogMode!=='suggest'?pricedCatalog():null,production);
        if(selected&&production){
          const buyer=selected.index?.users.get(Number(selected.subject.slice(1)));
          principal=buyer&&await liveAccess.customerIdentity(buyer);
          if(!openSession())return send(403);
          if(!principal||!selected.current())selected=undefined;
        }
        if(!selected)return send(409,require('./actingView.cts').page({
          token:t,role,error:'Данные клиента изменились. Выберите клиента заново.'}));
      }
      const isolated=!!session.customer&&!production;
      const personalSession=production&&session.customer?{identity:principal,role,profile}:session;
      const personalVersion=principal.temporary&&store.sessions?store.sessions.previewId(sid):principal.version;
      const personalKey=principal.live?'personal/live/'+principal.id+'/'+role:
        principal.temporary?'personal/'+principal.id+'/'+personalVersion:
        principal.customerId?'personal/member/'+principal.customerId:'personal/'+role;
      if(path===breedReview.path)return breedReview.handle({session,profiles:store.profiles,post,b,send,redirect,publish:publishBreeds});
      if(reviewNames){
        const {review,Changed}=require('./kennelReview.mts');
        const current=()=>{
          const state=status();
          return session===sessions.get(sid)&&session.expires>clock()&&state.readOnly&&state.matched;
        };
        if(!history||!store.withProfile||!current())return send(503);
        try{
          const result=await review(store,history,current,b||undefined);
          if(post)return redirect(path);
          return send(200,views.frame('Названия питомников',
            views.helpers.reactScreen('historyKennelReview',{token:t,...result}),t,false,role));
        }catch(e){
          return e instanceof Changed?send(409,'Данные изменились или выбор не прошёл проверку. Обновите список.','text/plain'):
            send(503,'Проверка временно недоступна.','text/plain');
        }
      }
      if(staffPath){
        if(!orders?.employees||role!=='admin'||session.identity.role!=='admin'||session.admin)return send(403);
        return orders.employees.handle({session,path,post,b,send,redirect,phoneNonce:scriptNonce(),
          warehouses:desk?.warehouses||[],current:()=>session===sessions.get(sid)&&session.expires>clock()});
      }
      if(path===discountAdmin.path||path.startsWith(discountAdmin.path+'/products?')){
        if(!['admin','lead'].includes(role)||session.identity.role!==role||
          role==='lead'&&!session.identity.live&&!session.admin)return send(403);
        if(path!==discountAdmin.path){
          if(post||path.length>12000)return send(400);
          return discountAdmin.products({session,params:new URL(path,origin).searchParams,snapshot:catalog(),send});
        }
        productPhotos=true;
        res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; connect-src 'self'");
        const authorName=session.identity.live&&history?.current()?.managers?.get(Number(session.identity.id))?.name;
        return discountAdmin.handle({post,session,store,b,send,redirect,snapshot:catalog(),nonce:scriptNonce(),now,authorName});
      }
      if(path==='/access/reviews'){
        if(!smsAccess||session.admin||session.identity.role!=='admin')return send(403);
        if(!post)return send(200,accessView.reviews({token:t,rows:await smsAccess.reviews()}));
        const {guid}=require('../src/onec/identity');
        if(guid(b.approve)&&roles.shopper(b.kind)&&Object.keys(b).length===3){
          try{await smsAccess.approve(b.approve,b.kind,session.identity)}
          catch(cause){const e=cause as Error & Row;
            if(e.public)return send(409,'Данные клиента изменились или истёк срок подтверждения. Проверьте обращение ещё раз.','text/plain');
            throw e;
          }
        }else if(guid(b.close)&&Object.keys(b).length===2)await smsAccess.close(b.close);
        else return send(422);
        return redirect(path);
      }
      if(path==='/password'){
        if(!smsAccess||!principal.live||!require('./smsAccess.cts').client(role))return send(403);
        const current=()=>openSession()&&(!selected||selected.current());
        const recent=session.smsUntil>clock();
        const flow=registration(sid,t,current,true,principal);
        if(flow.active&&!(recent&&!post))return flow.handle();
        if(!post)return send(200,accessView.password({session,recent}));
        if(!recent||b.action!=='save'||Object.keys(b).length!==3||session.resetting)return send(403);
        session.resetting=true;
        try{
          const {identity,phone}=await smsAccess.change(principal,b.password);
          liveAccess.resetFailures?.(phone);
          if(!current())return send(403);
          if(session.admin){
            delete session.smsUntil;
            session.passwordSaved=true;
            return redirect('/account');
          }
          sessions.delete(sid);
          return enter(identity,'/account',{passwordSaved:true});
        }catch(cause){const e=cause as Error & Row;
          return send(e.public?e.status||422:503,accessView.password({session,recent,
            error:e.public?e.message:'Не удалось изменить пароль. Попробуйте позже.'}));
        }finally{delete session.resetting}
      }
      if(shipping){
        const nonce=scriptNonce();
        res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; connect-src 'self'");
        return logistics.handle({post,path,b,session,nonce,send,redirect,suggest:suggest||require('./addressHints.mts').suggest,
          secure,current:()=>session===sessions.get(sid)&&session.expires>clock()});
      }
      if(logistics&&post&&(path===v2.base+'/quote'||path==='/checkout/quote')&&!logistics.allowed(session))
        return send(429,JSON.stringify({error:'Подождите минуту и повторите расчёт.'}),'application/json');
      if(checkout&&post&&[v2.base+'/addresses/suggest','/checkout/addresses/suggest'].includes(path)){
        if(Object.keys(b).some(k=>!['city','street','token'].includes(k))||
           b.city?.length>120||b.street?.length>300)return send(422);
        const result=await (suggest||require('./addressHints.mts').suggest)(b,{interactive:!!desk&&secure,session});
        if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
        return send(200,JSON.stringify(result),'application/json');
      }
      if(checkout&&post&&path==='/checkout/quote'){
        if(!desk?.terms||Object.keys(b).some(key=>!['token','city','street','goods'].includes(key)))return send(422);
        const {quote,error,ticket}=await desk.terms.quote(b,{pending:profile.shop?.quote?.pending===true});
        if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
        if(!quote)return send(200,JSON.stringify({error}),'application/json');
        const warehouse=profile.shop?.quote?.orderWarehouse||profile.orderWarehouse;
        if(warehouse&&quote.warehouse&&require('../src/warehouseLabel')(warehouse)!==quote.warehouse)
          return send(200,JSON.stringify({error:'Для этого адреса выберите город '+quote.warehouse+'.'}),'application/json');
        const {matched,price,min,freeFrom,belowMinimum,dates,reason}=quote;
        return send(200,JSON.stringify({ticket,quote:{matched,price,min,freeFrom,belowMinimum,dates,reason}}),'application/json');
      }
      if(adminFilters)return catalogPreferences.handle({session,snapshot:pricedCatalog(),profiles:store.profiles,post,b,nonce:scriptNonce(),send,redirect});
      if(/^\/(?:orders\/\d+|history\/[aduc]\d+(?:\/compare)?|manager\/v2-orders\/[0-9a-f-]{36})$/.test(path))productPhotos=true;
      const clientFor=desk&&checkout?(key: string)=>require('./deskLookup.cts').client(store,key,desk.buyers):null;
      const staffList=roles.staff(role)&&!manager&&(path==='/clients'||history&&(!post&&path==='/'||post&&path==='/search'));
      const customerHistory=roles.staff(role)&&!post&&history&&/^\/history\/[uc][1-9]\d{0,9}$/.test(path);
      let staffIndex=null,partial=false;
      const staffHome=roles.staff(role)&&!post&&(path==='/account'||path==='/team'||path==='/history/report'||path.startsWith('/history/report?'));
      let trialRows;
      const staffTrials=()=>trialRows??=(checkout&&(store.staffTrials?.(role)??store.trials?.().filter((r: Row)=>roles.visible(r,role))));
      if(staffList||customerHistory||staffHome){
        const base=history?.current();
        staffIndex=base;
        if(base&&orders?.staffHistory&&liveAccess){
          const scope=require('./liveAccess.cts').orderScope(session);
          if(scope){
            try{
              staffIndex=await changes.staffHistory(base,{session,orders,store,orderAccess:scope,staffTrials,
                includePricing:!path.startsWith('/history/report')});
            }catch{partial=true}
            if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
            if(history.current()!==base)return send(409,'Обновляем историю. Обновите страницу.','text/plain');
          }
        }
        if(staffList){
          const kind=path==='/clients'?'clients':'orders';
          const phoneNonce=scriptNonce();
          res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; connect-src 'self'");
          if(!staffIndex&&kind==='orders'){
            staffIndex=require('./history.cts').compile({orders:[],customers:[],contacts:[],managers:[]},store);
            partial=true;
          }
          return require('./staffList.cts').handle({employee:staffFilter?.[2],kind,index:staffIndex,store,session,post,b,send,phoneNonce,partial,
            teamOrders:teamOrders||!!sourceFilter?.[1],
            clientFor,orderCards:desk?.buyers?.orderCards,status:kind==='orders'?status():null,
            trials:kind==='orders'&&staffTrials(),
            current:()=>session===sessions.get(sid)&&session.expires>clock()&&history?.current()===base});
        }
      }
      if(history&&path.startsWith('/history/'))return require('./historyView.cts').handle({
        history,members,catalog,session,path,post,b,send,redirect,staffIndex,partial,phoneNonce:scriptNonce(),
        trials:customerHistory&&staffTrials(),
        clientFor,
        current:()=>session===sessions.get(sid)&&session.expires>clock()});
      if(path==='/roles')return accounts.manage({session,post,b,send,redirect});
      const activeApplicant=intake&&role==='applicant'&&session.identity.live;
      const activeReviewer=intake&&roles.staff(role)&&['/account','/applications'].includes(path)&&require('./liveAccess.cts').orderScope(session);
      if(activeReviewer&&role==='manager'&&path==='/applications')return send(403);
      const stillOpen=()=>session===sessions.get(sid)&&session.expires>clock();
      if(path==='/tasks'){
        if(!orders?.tasks||!require('./liveAccess.cts').orderScope(session))
          return !post?redirect('/account'):send(403);
        return orders.tasks.handle({employee:staffFilter?.[2],session,post,b,send,redirect,current:stillOpen,phoneNonce:scriptNonce()});
      }
      let applicationBox;
      if(activeApplicant&&['/application','/account','/club'].includes(path)){
        let contact;
        try{contact=await intake.profile(session)}
        catch(cause){const e=cause as Error & Row;return send(e.public?409:503,e.public?e.message:'Не удалось открыть заявку. Попробуйте позже.','text/plain')}
        if(!stillOpen()||!contact?.phone)return send(403);
        const {submit,active,handle}=registration(sid,session.token,stillOpen);
        applicationBox={get:()=>contact.application,profile:contact,submit,verification:active&&handle};
      }else if(!activeReviewer){
        applicationBox=accounts.applicationBox(session.identity,session.identity.live?(session.application??={}):session.application);
      }
      if(path==='/applications')return require('./cabinets.cts').reviewApplication({session,post,b,send,redirect,applicationBox,page:Number(applicationPage||1),
        intake:activeReviewer?intake:null,current:stillOpen});
      if(path==='/team')return require('./cabinets.cts').team({store,status:status(),session,send,index:staffIndex,partial,trials:staffTrials()});
      profile.hasArchive=!!history;
      profile.trialAccess=!production;
      profile.hasLogistics=!!logistics;
      profile.hasEmployees=!!orders?.employees;
      profile.hasSites=role==='breeder'&&!!kennel&&!!sites?.health().ready&&
        (!!session.identity.live||!!session.customer||['shadow.breeder','acting.breeder'].includes(session.identity.id));
      profile.role=role;
      profile.token=t;
      if(!isolated&&roles.shopper(role)){
        let own=store.profiles.get(personalKey);
        if(!own&&principal.temporary){
          // Carry over existing favourites only for the matching pre-update workspace.
          const oldKey='personal/'+session.identity.id;
          const old=store.profiles.get(oldKey);
          if(old&&old.version===session.identity.version){
            own={version:personalVersion,data:old.data};
            store.profiles.set(personalKey,own);
            store.profiles.set(oldKey,null);
          }
        }
        profile.personal=own&&own.version===personalVersion?own.data:{entries:[],favorites:[]};
        profile.favorites=profile.personal.favorites;
      }
      let registered: Row | undefined,customerOrders,addressOwner;
      if(history&&roles.shopper(role)&&(session.customer||session.identity.customerId)){
        const index=selected?selected.index:history.current();
        const uid=selected?Number(selected.subject.slice(1)):session.identity.customerId;
        registered=index?.users.get(uid);
        const buyer=selected?index.cards.get(uid):index?.users.get(uid);
        if(!buyer||buyer.id!==uid||buyer.role&&buyer.role!==role||
          session.identity.live&&String(buyer.epoch)!==session.identity.epoch)
          return send(409,'История недоступна. Обновите страницу.','text/plain');
        profile.readOnly=false;
        profile.customerName=buyer.name;
        if(session.customer||session.identity.live)addressOwner=buyer;
        if(path==='/purchases'||path==='/account'||path==='/cart'&&b?.action==='repeatPurchase')customerOrders={index,uid};
      }
      if(liveAccess){
        orderAccess=require('./liveAccess.cts').orderScope(session,registered);
        if(principal.live&&roles.shopper(role)&&!orderAccess)
          return send(409,'История недоступна. Обновите страницу.','text/plain');
      }
      const savePersonal=(data: Row)=>{
        if(!isolated)store.profiles.set(personalKey,{version:personalVersion,data});
      };
      const latestPersonal=()=>{
        const stored=isolated?undefined:store.profiles.get(personalKey);
        return stored&&stored.version===personalVersion?stored.data:profile.personal;
      };
      const section=profileSection(path,post?b?.action??'':undefined);
      if(isProfilePath(path)&&!section)return send(403);
      const addressPage=path==='/checkout'||section==='addresses';
      const notificationPage=path==='/checkout'||section==='notifications';
      const current=()=>session===sessions.get(sid)&&session.expires>clock()&&(!selected||selected.current());
      // Keep ownership and display state request-local. Concurrent catalogue
      // requests cannot replace the list used to authorise a repeat.
      let purchaseOffer: import('./v2Bank.cts').Offer | undefined;
      if(customerOrders){
        const {index,uid}=customerOrders;
        let visible=changes.prepared(orders)?changes.project(index,store):index;
        if(orderAccess&&orders?.buyerHistory){
          try{visible=await orders.buyerHistory(orderAccess,visible)}
          catch{partial=true}
          if(!current())return send(403);
          if(history.current()!==index)return send(409,'Обновляем историю. Обновите страницу.','text/plain');
        }
        // A link belongs only to this card response. Never put it in the
        // projected purchases, session, account summary or repeat payload.
        if(!training&&!partial&&purchaseRef&&/^[1-9]\d{0,9}$/.test(purchaseRef)&&
           orderAccess&&orders?.legacyBuyerPayment&&(orderAccess.identity.live||orderAccess.customer?.subject==='u'+uid)){
          const entry=index.byId.get(purchaseRef);
          if(entry?.origin==='site'&&entry.uid===uid&&entry.row?.order?.details?.payment==='online'&&
             visible.byId.get(purchaseRef)===entry&&visible.forUser(uid).includes(entry)){
            const valid=()=>{
              const source=store.get(purchaseRef);
              return source&&!source.removed&&source.revision===entry.row.revision&&!store.changes?.get(purchaseRef);
            };
            if(valid()){
              purchaseOffer=await orders.legacyBuyerPayment(orderAccess,entry);
              if(!current()||session.role!==role||!(session.identity.live&&session.identity.customerId===uid||
                 session.customer?.subject==='u'+uid&&orderAccess.customer?.subject==='u'+uid))return send(403);
              if(history.current()!==index||!valid())return send(409,'Обновляем историю. Обновите страницу.','text/plain');
            }
          }
        }
        requestCatalog=pricedCatalog();
        customerData={purchases:require('./history.cts').purchases(visible,uid,requestCatalog,isolated)};
        if(orderAccess)customerData.purchases.push(...require('./priceOrders.cts').purchases(store,registered,role,requestCatalog));
      }
      let notification;
      if(roles.shopper(role)&&notificationPage||role==='applicant'&&path==='/application'){
        try{
          notification=await require('./notificationContact.mts').open({
            session:personalSession,profiles:store.profiles,personalKey,personalVersion,liveAccess,current});
        }catch{return send(503,'Не удалось загрузить настройки уведомлений. Попробуйте ещё раз.','text/plain')}
        if(!current())return send(403);
        if(roles.shopper(role)){
          profile.personal=latestPersonal();
          profile.favorites=profile.personal.favorites;
        }
      }
      if(roles.shopper(role)&&addressPage){
        if(addressOwner&&!profile.personal.addresses&&!isolated&&orders?.addressSync){
          await orders.addressSync.firstBook(addressOwner);
          if(!current())return send(403);
          profile.personal=latestPersonal();
        }
        const fromBook=registered&&!registered.guest&&desk?.buyers?.personalAddresses;
        let imported=[];
        if(fromBook&&!profile.personal.addresses){
          try{imported=await fromBook(registered!.id,registered!.phone)}
          catch{return send(503,'Не удалось загрузить адреса. Попробуйте ещё раз.','text/plain')}
          if(!current())return send(403);
          profile.personal=latestPersonal();
          profile.favorites=profile.personal.favorites;
        }
        const initial=!profile.personal.addresses;
        if(initial)require('./shopAddresses.mts').seed(profile.personal,imported,!!(isolated&&fromBook));
        const filled=addressOwner&&require('./addressImport.mts').importBook(
          store.profiles,addressOwner,profile.personal,isolated);
        const synced=addressOwner&&require('./deskAddressBook.mts').consume(
          store.profiles,addressOwner,profile.personal,isolated);
        if(initial||filled||synced)savePersonal(profile.personal);
      }
      const rememberAddress=(version: string,fields: Row,id: string)=>{
        const data=latestPersonal();
        if(require('./shopAddresses.mts').remember(data,version,fields,id)){
          savePersonal(data);
          profile.personal=data;
        }
      };
      let storage;
      if(roles.shopper(role)&&(!site||editor)){
        const cities=require('./shopCity.mts');
        cities.prepare(profile,desk?.warehouses,registered);
        if(!['suggest','filters'].includes(catalogMode as string)||!query)storage=attachCart(personalSession,personalKey,personalVersion);
        if(path==='/shop-city'){
          if(storage?.busy())return send(409,'Дождитесь завершения оформления заказа.','text/plain');
          return cities.change({profile,b,send,redirect,save:savePersonal});
        }
      }
      if(site){
        if(!sites?.health().ready)return send(503,'Сайты питомников временно недоступны.','text/plain');
        let userId=orderAccess?.identity.live?orderAccess.identity.customerId:
          orderAccess?.customer?registered?.id:null;
        if(!userId&&!session.customer&&!session.identity.live&&
           ['shadow.breeder','acting.breeder'].includes(session.identity.id))
          userId=await sites.trial(personalKey+'/'+personalVersion);
        if(!userId)return editor?send(403):kennel.handle({req,res});
        if(session!==sessions.get(sid)||session.expires<=clock()||selected&&!selected.current())return send(403);
        return kennel.handle({req,res,session,role,token:t,userId,profile,send,
          current:()=>session===sessions.get(sid)&&session.expires>clock()&&(!selected||selected.current()),
          snapshot:editor?requestCatalog??pricedCatalog():undefined});
      }
      const detailAction=catalogAction&&req.headers['x-ll-detail']==='1';
      const changed=(to: string,snapshot: Snapshot,availability?: Row)=>catalogAction?send(200,require('./storefront.mts').action({
        snapshot,profile,role,token:t,id:b.id,detail:detailAction,
        availability:detailAction&&path==='/profile'?desk?.availability?.(snapshot):availability
      }).content):redirect(to);
      const approval=post&&/^\/v2\/orders\/([a-f0-9-]{36})\/confirm$/.exec(path);
      if(approval){
        if(!roles.staff(role)||!orderAccess||!orders?.confirm||session.customer)return send(403);
        if(!/^[a-f0-9]{64}$/.test(b.version)||Object.keys(b).some(k=>!['token','version'].includes(k)))return send(400);
        let message;
        try{message=await orders.confirm({scope:orderAccess,key:approval[1],version:b.version,current})}
        catch{message='Не удалось проверить результат подтверждения. Обновите карточку заказа.'}
        if(!current()||!message)return send(403);
        const back=path.slice(0,-8);
        profile.confirmationFlash={path:back,message};
        return redirect(back);
      }
      const payAction=post&&/^\/(orders|v2\/orders)\/([a-f0-9-]+)\/payment$/.exec(path);
      if(payAction){
        if(!orderAccess||!roles.staff(role)||!orders?.staffPayment||session.customer)return send(403);
        const key=payAction[2]!,siteOrder=payAction[1]==='orders';
        const index=history?.current(),entry=siteOrder&&index?.byId.get(key);
        const legacy=entry&&entry.origin==='site'&&{entry,row:store.get(key),total:entry.total};
        if(siteOrder&&(!legacy||!legacy.row)||!index)return send(404);
        const back=path.slice(0,-8);
        const valid=()=>current()&&index===history.current();
        if(b.action!=='sync'&&b.action!=='sms')return send(403);
        const show=(message:string)=>{
          profile.paymentFlash={path:back,message};
          return redirect(back+'#order-payment');
        };
        // A status check must not delay an explicit SMS confirmation. The
        // cross-session limits by order, phone and actor remain in sms.send.
        const sms=b.action==='sms',attempt=sms?'paymentSmsAttempt':'paymentAttempt';
        const previous=profile[attempt],now=clock();
        const html=req.headers.accept?.includes('text/html');
        if(typeof previous==='number'&&now-previous<4000){
          const pause=sms?'Повторная отправка СМС приостановлена. Проверьте результат предыдущей попытки.':
            'Повторите проверку через несколько секунд.';
          return html?show(pause):send(429,pause,'text/plain');
        }
        profile[attempt]=now;
        let message;
        try{
          message=await orders.staffPayment({scope:orderAccess,key,body:b,index,valid,...(legacy?{legacy}:{})});
        }catch(e){
          const err=e as {public?:boolean;message?:string};
          message=err.public===true&&err.message?err.message:'Не удалось подтвердить результат. Проверьте заказ перед повтором.';
        }
        if(!current())return send(403);
        if(!message){
          const unavailable='Действие недоступно. Обновите заказ.';
          return html?show(unavailable):send(403,unavailable,'text/plain');
        }
        return show(message);
      }
      if(!post&&path.startsWith('/v2/orders/')){
        if(!orderAccess||!orders)return send(404);
        res.setHeader('Referrer-Policy','no-referrer');
        const index=history?.current(),sessionView=roles.shopper(role)?profile:null;
        const paymentOnly=req.headers['x-ligalap-section']==='payment';
        if(paymentOnly&&!sessionView)return send(404);
        productPhotos=true;
        if(sessionView)res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; connect-src 'self'");
        const flash=profile.paymentFlash as {path:string;message:string}|undefined;
        const approval=profile.confirmationFlash as {path:string;message:string}|undefined;
        if(approval?.path===path)delete profile.confirmationFlash;
        if(flash?.path===path)delete profile.paymentFlash;
        const saved=await orders.receipt(orderAccess,path.slice(11),t,scriptNonce(),{
          confirmationMessage:approval?.path===path?approval.message:undefined,
          paymentMessage:flash?.path===path?flash.message:undefined,
          paymentOnly,index,session:sessionView,snapshot:paymentOnly?undefined:pricedCatalog()});
        if(!current())return send(403);
        if(index!==history?.current())return send(409);
        return saved?send(200,saved.rendered):send(404);
      }
      if(['/account','/club'].includes(path)||section||roles.shopPaths.has(path)){
        res.setHeader('Referrer-Policy','no-referrer');
        productPhotos=true;
      }
      if(path==='/application'&&applicationBox?.verification)return applicationBox.verification(notification);
      if(path==='/application')return require('./cabinets.cts').application({session:invited?{...profile,intended:'owner'}:profile,
        post,b,send,redirect,applicationBox,notification,phoneNonce:scriptNonce()});
      if(path==='/profile'&&roles.manager(role)){
        let options;
        try{options=await desk.options()}
        catch{return send(503,'Не удалось загрузить склады и менеджеров. Попробуйте ещё раз.','text/plain')}
        if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
        return require('./deskDefaults.mts').handle({session,options,store,post,b,send,redirect});
      }
      let cityNonce;
      if(roles.shopper(role)&&(path==='/account'||section||roles.shopPaths.has(path))){
        res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; connect-src 'self'");
        cityNonce=scriptNonce();
      }
      if(section||path==='/account'||path==='/club'){
        // Removing a destination from checkout uses the same profile action.
        // Keep the current order key and all unrelated fields in the browser.
        const inline=post&&path==='/profile'&&b.checkoutKey!==undefined;
        const review=inline&&profile.shop?.quote;
        if(inline&&(!roles.shopper(role)||profile.readOnly||b.action!=='address-delete'||!review||
            review.key!==b.checkoutKey||review.addressVersion!==b.addressVersion||
            b.addressVersion!==profile.personal?.addressVersion||profile.shop.busy||storage?.busy()))
          return send(409);
        const staffAccount=path==='/account'&&roles.staff(role);
        const snapshot=pricedCatalog();
        const staffTasks=orders?.tasks,extras: Row={};
        if(role==='lead')extras.allowDiscounts=!!(session.identity.live||session.admin);
        if(path==='/account'&&smsAccess){
          if(principal.live&&require('./smsAccess.cts').client(role)){
            extras.canSetPassword=true;
            extras.passwordSaved=!!session.passwordSaved;
            delete session.passwordSaved;
          }
        }
        if(activeReviewer&&staffAccount){
          extras.reviewAccess=role!=='manager';
          if(staffTasks?.counters){
            const counts=await staffTasks.counters(session,{applications:!!intake.count,access:!!smsAccess});
            if(!counts)return send(403);
            Object.assign(extras,counts);
          }else{
            if(extras.reviewAccess&&intake.count)extras.applicationCount=await intake.count(session);
            if(staffTasks)extras.taskCount=await staffTasks.count(session);
          }
        }
        if(staffAccount&&role==='admin'&&!session.admin)extras.breedReviews=breedReview.pending(store.profiles).length;
        if(staffAccount&&role==='admin'&&smsAccess&&!session.admin&&extras.accessReviews==null)
          extras.accessReviews=await smsAccess.count();
        if(path==='/account'&&staffTasks&&registered&&orderAccess&&roles.shopper(role))
          extras.contact=await staffTasks.contact('u'+registered.id);
        if(!stillOpen())return send(403);
        // Apply the verified directory title only to the breeder's empty field.
        // A pet owner stores the pet's name in this same form field.
        if(role==='breeder'&&addressOwner&&(path==='/account'||path==='/profile')){
          const data=profile.personal;
          if(!data.name&&addressOwner.kennel)
            data.name=require('./kennelName.mts').enteredNames({name:addressOwner.kennel},'name');
          if(!data.kennelBreeds&&!data.breed&&addressOwner.breeds){
            data.breed=addressOwner.breeds;
            data.kennelBreeds=addressOwner.kennelBreeds;
          }
        }
        const previousBreed=profile.personal?.breed;
        const saveProfile=(data: Row)=>{
          savePersonal(data);
          if(b.action==='save'&&(principal.live||!session.admin&&!session.customer&&!session.identity.temporary))
            breedReview.propose(store.profiles,data.breed,undefined,previousBreed);
        };
        const saveTitles=post&&path==='/profile'&&b.action==='save'&&role==='breeder'&&
          store.withProfile&&principal.live&&registered&&orderAccess;
        const display=saveTitles?{...profile,personal:{...profile.personal}}:customerProfile();
        const response=require('./dashboard.cts').show({path,profile:Object.keys(extras).length?{...display,...extras}:display,post,b,store,snapshot,applicationBox,send,cityNonce,notification,
          index:staffIndex,partial,trials:staffAccount&&staffTrials(),phoneNonce:staffAccount&&scriptNonce(),
          orderViewer:staffAccount&&require('./staffAssignment.mts').orderViewer(staffIndex,session,store),
          redirect:async (to: string)=>{
            if(saveTitles){
              const {name,breed,kennelBreeds,legacyBreedNote}=display.personal;
              try{
                const saved=await require('./kennelImport.mts').editTitles(store,history,principal,registered,
                  name,current,()=>saveProfile({...latestPersonal(),name,breed,kennelBreeds,legacyBreedNote}));
                if(!saved||!current())return send(403);
              }catch{return send(503,'Не удалось сохранить питомники и породы. Повторите попытку.','text/plain')}
            }else if(post&&section&&section!=='notifications')saveProfile(profile.personal);
            if(inline){
              review.addressVersion=profile.personal.addressVersion;
              return send(200,JSON.stringify({addressVersion:review.addressVersion}),'application/json');
            }
            return changed(to,snapshot);
          }});
        if(staffAccount)delete profile.defaultsSaved;
        return response;
      }
      if(!roles.staff(role)){
        if(path==='/')return redirect(roles.home(role));
        const kind=role;
        if(query){
          query.set('kind',kind);
        }else if(roles.shopPaths.has(path)){
          const snapshot=pricedCatalog(),availability=snapshot&&desk?.availability?.(snapshot);
          if(customerData)profile.shop??={kind,lines:new Map(),history:[],sequence:0};
          return require('./shop.cts').handle({session:customerProfile(),orderAccess,orders,role,kind,path,post,b,snapshot,cityNonce,purchaseRef,partial,
            availability,checkout,desk,sid,send,purchaseOffer,
            redirect:(to: string)=>changed(to,snapshot,availability),current,storage,cartUpdate,catalogAction,rememberAddress,notification})
            .catch(()=>send(503,'Не удалось проверить заказ. Обновите корзину и повторите попытку.','text/plain'));
        }else return send(403);
      }
    }
    if(checkout&&!post&&/^\/(?:manager\/orders\/new|admin\/desk\/new|manager\/v2-orders\/create)\/?(?:\?|$)/.test(path))
      return !desk?redirect(v2.base):repeats.oldPath(path)?redirect(repeats.oldPath(path)):send(400);
    if(desk&&checkout&&(path===v2.base||path.startsWith(v2.base+'/'))){
      const u=new URL(path,'http://localhost'),route=u.pathname.slice(v2.base.length);
      const lookup=require('./deskLookup.cts'),deskView=require('./desk.cts');
      const current=()=>session===sessions.get(sid)&&session.expires>clock();
      const json=(data: unknown,status=200,receipt?: string)=>current()?send(status,JSON.stringify(data),'application/json',receipt):send(403);
      try{
        if(post&&route==='/payment-method'&&!training)
          return await changes.payment({store,desk,orders,session,orderAccess,valid:current},b,send,redirect);
        if(post&&route==='/clients'){
          if(u.searchParams.get('info')==='points')return send(404);
          return json(await lookup.clients(store,b,desk.buyers,{session,orderAccess,orders,store}));
        }
        if(post&&route==='/addresses')return json(await lookup.addresses(store,b.subject,desk.buyers,orders&&orderAccess?null:role));
        if(post&&route==='/history'){
          const items=await repeats.history(store,desk,b.subject,history,{session,orderAccess,orders});
          return current()?json({items}):send(403);
        }
        if(post&&route==='/quote'&&desk.terms)return json(await desk.terms.quote(b));
      }catch{return json({error:'Не удалось прочитать данные. Повторите попытку.'},503)}
      if(!post&&/^\/[0-9a-f-]{36}$/.test(route)){
        const id=route.slice(1);
        const edit=!training&&await changes.load({store,desk,orders,session,orderAccess},id);
        if(!current())return send(403);
        const record=edit?.record||store.trial(id);
        return roles.visible(record,role)?send(200,v2.receipt(record,role,t,edit,history?.current(),pricedCatalog())):send(404);
      }
      const snapshot=pricedCatalog();
      if(!snapshot||snapshot.stale)return json({error:'Обновляем каталог. Попробуйте ещё раз.'},409);
      try{
        if(!post&&route==='/products')return json(await lookup.productPage(snapshot,u.searchParams,desk,discounts()));
        if(!post&&route==='/product-series'){
          const data=await desk.inventory(Object.fromEntries(u.searchParams));
          return data?json(data):json({error:'Проверьте склад и товары.'},400);
        }
        if(post&&route==='/edit-draft'){
          const data=deskView.editDraft(session,b);
          return json(data,data.error?409:200);
        }
        if(post&&route==='/new'){
          const ctx={session,orderAccess,orders,sid,store,desk,snapshot,b,discounts:discounts(),checkout,archiveService:history,valid:current};
          const data=await deskView.submit({...ctx,revise:(input: Row)=>changes.revise(ctx,input)});
          return json(data,data.error?409:200,!data.error&&data.url);
        }
        if(post)return json({error:'Откройте новую форму заказа.'},409);
        const match=route.match(/^\/create\/([1-9]\d{0,9})$/);
        let client=null,repeat=null;
        const key=u.searchParams.get('subject'),id=u.searchParams.get('repeat');
        if(u.searchParams.has('edit')){
          if(route!=='/new'||id!==null||key!==null||u.searchParams.getAll('edit').length!==1)return send(400);
          const ref=u.searchParams.get('edit');
          const state=!training&&await changes.load({store,desk,orders,session,orderAccess,editing:true},ref);
          if(state?.linked&&!state.canEdit&&state.block==='warehouse')
            return redirect('/v2/orders/'+state.id);
          const data=training?await repeats.edit({store,desk,snapshot,session,id:ref}):state?.canEdit&&
            await repeats.editRecord({store,desk,snapshot,session,record:state.record,change:changes.descriptor(state)});
          if(!data)return send(404,'Заказ недоступен для изменения. Проверьте состояние заказа, данные клиента и наличие товаров в каталоге.','text/plain');
          ({client,repeat}=data);
        }else if(match){
          const source=store.get(u.searchParams.get('from')!),buyer=v2.buyerOf(source);
          if(!buyer||buyer.id!==Number(match[1]))return send(403);
          client=await lookup.client(store,'u'+buyer.id,desk.buyers);
          if(!client)return send(403);
        }else if(route!==''&&route!=='/'&&route!=='/new')return send(404);
        else if(id!==null){
          const data=await repeats.load({store,desk,snapshot,session,id,key,archiveService:history,orderAccess,orders});
          if(!data)return send(404,'Заказ недоступен для повтора. Проверьте профиль покупателя.','text/plain');
          if(data.error)return send(409,data.error,'text/plain');
          ({client,repeat}=data);
        }else if(key!==null){
          client=await lookup.client(store,key,desk.buyers);
          if(!client)return send(404);
        }
        const options=await deskView.optionsFor(desk);
        options.filterHighlights=require('./catalogSearch.cts').settings(snapshot).filter((r: Row)=>r.enabled&&r.highlight).map((r: Row)=>r.key);
        options.prepared=changes.access({session,orders,orderAccess});
        options.working=!!(orders&&orderAccess&&!options.prepared);
        if(!current())return send(403);
        options.defaults=require('./deskDefaults.mts').resolve(store,session,options);
        res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+
          "; script-src 'self'; connect-src 'self'");
        productPhotos=true;
        return send(200,deskView.page(options,session,client,repeat,discounts()));
      }catch{
        if(!post&&['','/','/new'].includes(route))return send(503,'Данные заказа временно недоступны. Обновите страницу.','text/plain');
        return json({error:'Не удалось проверить заказ. Попробуйте ещё раз.'},503);
      }
    }
    if(legacyCheckout&&checkout&&path.startsWith(v2.base+'/')){
      if(orders&&orderAccess)return send(404);
      const match=path.match(/^\/manager\/v2-orders\/create\/([1-9]\d{0,9})\?from=([1-9]\d{0,14})(?:&attempt=([0-9a-f-]{36}))?$/);
      if(!match){
        const saved=!post&&path.match(/^\/manager\/v2-orders\/([0-9a-f-]{36})$/);
        const record=saved&&store.trial(saved[1]);
        return roles.visible(record,role)?send(200,v2.receipt(record,role,t,null,null,pricedCatalog())):send(404);
      }
      const source=store.get(match[2]!),buyer=v2.buyerOf(source);
      if(!buyer||buyer.id!==Number(match[1]))return send(403);
      buyer.priorAddresses=v2.priorAddresses(source,buyer);
      if(post&&!['recalc','submit','confirm','restore-gifts'].includes(b.action)&&!/^skip-gift-\d+$/.test(b.action))return send(422);
      const snapshot=pricedCatalog();
      if(!snapshot||snapshot.stale)return send(503,'Обновляем каталог. Попробуйте ещё раз.','text/plain');
      res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; script-src 'self'; connect-src 'self'");
      let result;
      try{
        result=await legacyCheckout.create({snapshot,buyer,orderAccess,token:t,sessionID:sid,body:b,attempt:match[3]});
      }catch{return send(503,'Оформление временно недоступно. Обновите страницу.','text/plain')}
      if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
      if(result.order){
        store.saveTrial({...result.order,reviewRole:role});
        return redirect(v2.base+'/'+result.order.id);
      }
      return send(result.status,result.body);
    }
    if(query){
      res.setHeader('Referrer-Policy','no-referrer');
      productPhotos=true;
      if(training&&catalogMode!==undefined)return send(403);
      const options={query,favoritesPage,profile:customerProfile(),token:t,canCreate:!!checkout&&roles.staff(role),role:training?null:role,
        readOnly:!!profile?.readOnly};
      // A staff catalogue compares customer prices, but never feeds a desk
      // order. The desk resolves its actual customer and channel separately.
      const snapshot=roles.staff(role)&&!training?
        discountPrice.project(assortment(),discounts(),role):requestCatalog??pricedCatalog();
      const availability=snapshot&&(catalogMode!=='suggest'||roles.shopper(role))&&desk?.availability?.(snapshot);
      if(catalogMode!==undefined)
        return require('./storefront.mts').handle({...options,snapshot,availability,send,mode:catalogMode});
      if(!training)res.setHeader('Content-Security-Policy',String(res.getHeader('Content-Security-Policy')||'')+"; connect-src 'self'");
      return send(200,views.catalog({...options,snapshot,availability,catalogNonce:!training&&scriptNonce()}));
    }
    if(!post&&path==='/cjm')return send(200,views.cjm({report:auditView(),status:status(),token:t,role:training?null:role,
      stock:role==='admin'&&desk?.health?.(),snapshot:role==='admin'&&catalog()}));
    if(!post&&path==='/state')return send(200,JSON.stringify(status()),'application/json');
    if((!post&&(path==='/'||manager))||(post&&path==='/search')){
      const q=b?.q?.trim()||'',page=Number(b?.page||1);
      if(q.length>120||!Number.isInteger(page)||page<1||page>1000000)return send(422);
      const index=!manager&&history?.current();
      const source=sourceFilter?.[1]||b?.source||'all';
      if(!['all','archive','site'].includes(source))return send(422);
      const result=index?index.list(q,page,'all'):store.list(q,page);
      if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
      return send(200,views.list({status:status(),...result,archiveWaiting:!!history&&!manager&&!index,q,page,token:t,manager,phoneNonce:scriptNonce(),
        role:training?null:role,trials:checkout&&store.trials?.().filter((r: Row)=>roles.visible(r,role))}));
    }
    const target=path.match(/^\/orders\/([1-9]\d{0,14})(\/draft)?$/);
    if(!target||post!==!!target[2]||post&&!training)return send(404);
    const id=target[1];
    const ctx={store,desk,orders,session,orderAccess};
    const edit=!training&&desk&&checkout&&changes.access(ctx)&&await changes.load(ctx,'site-'+id);
    if(session!==sessions.get(sid)||session.expires<=clock())return send(403);
    const original=store.get(id!);
    if(!original)return send(404);
    const row=changes.display(original,edit);
    row.training=training;
    const currentIndex=history?.current(),entry=currentIndex?.byId.get(id);
    const canReadInstructions=!training&&!!orderAccess&&!!await orders?.legacyInstructions?.(orderAccess,original,entry);
    const canCheckPayment=canReadInstructions||(!training&&!!orderAccess&&!!entry&&
      !!(require('./legacyBank.mts').existingAttempt(original,entry.total)||require('./legacyBank.mts').closedAttempt(original,entry.total))&&
      !!await orders?.legacyInstructions?.(orderAccess,original,entry,true));
    const paymentContext=canCheckPayment&&!edit?.local&&entry?
      await orders?.legacyPayment?.(orderAccess,original,entry):undefined;
    const shown=paymentContext?require('./legacySettlement.cts').project(row,paymentContext.data):row;
    const staffEntry=entry&&require('./staffOrder.mts').project(changes.projectEntry(
      paymentContext?{...entry,row:shown}:entry,edit),currentIndex);
    if(session!==sessions.get(sid)||session.expires<=clock()||currentIndex!==history?.current())return send(403);
    const flash=profile.paymentFlash as {path:string;message:string}|undefined;
    const paymentMessage=flash?.path===path?flash.message:undefined;
    if(paymentMessage)delete profile.paymentFlash;
    const card=(error?: string)=>views.detail({row:shown,original,paymentContext,paymentNonce:paymentContext?.data.url?scriptNonce():undefined,paymentMessage,bankEnabled:!!orders?.health?.().enabled,snapshot:catalog(),edit,uid:entry?.uid,staffEntry,canReadInstructions,canCheckPayment,diagnostic:role==='admin'&&inspection(original),token:t,history:role==='admin'?store.history(id):[],error,role:training?null:role});
    if(!post)return send(200,card());
    const value=b.action==='clear'?null:b.action==='save'?parseDraft(b):false;
    if(!value&&b.action!=='clear')return send(422,card('Проверьте сумму, статус и примечание.'));
    if(!store.draft(id,Number(b.revision),value))return send(409,card('Данные изменились. Обновите карточку.'));
    return redirect('/orders/'+id);
  }
  const server: httpServer=http.createServer({requestTimeout:15000,headersTimeout:10000},(req,res)=>{
    if(store.available&&!store.available()){res.writeHead(503);return res.end()}
    handle(req as Request,res).catch(()=>{
      if(!res.headersSent){
        res.removeHeader('Set-Cookie');res.removeHeader('Location');
        res.writeHead(500);
      }
      res.end();
    });
  });
  // Prepared mode alone may exercise the existing private order check.
  // The acceptance case cannot reach the ledger or impersonate a real user.
  if(desk&&checkout&&orders)server.checkChanges=()=>{
    const snapshot=catalog();
    const stock=desk.health?.();
    if(!snapshot?.readOnly||snapshot.stale||!(stock?.fresh||stock?.at)||!changes.prepared(orders))return null;
    if(['waiting','catalog','registers'].includes(stock.stage))return null;
    return require('./deskCheck.cts').check({desk,store,snapshot,checkout,editOnly:true});
  };
  if(checkout?.preflight)server.preflight=(snapshot: Snapshot)=>checkout.preflight(snapshot);
  server.on('close',()=>{checkout?.close();legacyCheckout?.close()});
  return server;
}
module.exports={web};
