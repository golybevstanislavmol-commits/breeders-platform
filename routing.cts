'use strict';
// Public Railway edge terminates TLS. This process owns no sessions, jobs,
// migrations or checkout handlers. Upstream authority is never configurable.
import type { IncomingMessage as Request, ServerResponse as Response, RequestOptions, ClientRequest } from 'node:http';

const http: typeof import('node:http') = require('node:http');
const {isIP}: typeof import('node:net') = require('node:net');
const www = 'www.ligalap.ru';
const upstream = 'll-shadow.railway.internal';
const domain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)?ligalap\.ru$/;
const session = /^__Host-ll_(?:v2|application|access|registration)=/;
const requestFields = ['accept','accept-encoding','accept-language','content-type','content-length',
  'if-none-match','if-modified-since','origin','sec-fetch-site','x-ll-cart','x-ll-catalog','x-ll-detail'];
const responseFields = ['cache-control','content-type','content-length','content-disposition','content-encoding',
  'content-security-policy','etag','last-modified','location','referrer-policy','retry-after','strict-transport-security',
  'vary','x-content-type-options','x-frame-options','x-robots-tag','allow'];
const assets = new Set(['/style.css','/openPayment.js','/paymentPage.css','/paymentItems.js',
  '/brand/logo.svg','/brand/cat.svg','/brand/wave-white.svg','/brand/wave-sky.svg',
  '/icons/favicon-32.png','/icons/apple-touch-icon.png']);
const callback = /^\/api\/sber\/orders\/[\w-]{2,144}\.[\w-]{43}$/;
const pages = /^\/(?:pay(?:\/result)?|p\/[1-9]\d{0,9})$/;
const actions = /^\/(?:pay\/(?:open|confirm)|p\/[1-9]\d{0,9}\/items)$/;

// Both V1 and V2 ship style.css and cat.svg under the same pathname.
// Only the pinned versions in the V1 payment templates belong to V1.
function legacyAsset(path: string, url: string) {
  if (path === '/style.css') return url === '/style.css?v=88';
  if (path === '/brand/cat.svg') return url === path || url === path + '?v=2';
  return assets.has(path);
}

type Handler = (req: Request, res: Response) => void;
type Next = (error?: unknown) => void;
type Dial = (options: RequestOptions, reply: (response: Request) => void) => ClientRequest;

function finish(res: Response, code: number, text = '') {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) return res.destroy();
  res.writeHead(code, {'content-type':'text/plain; charset=utf-8','cache-control':'no-store'});
  res.end(text);
}

// Old callbacks mark a signed attempt due in PostgreSQL. Consume that queue
// even when the browser never returns, without starting the V1 jobs module.
function existingPayments() {
  const bank = require('./src/payments/gateway').createOrderGateway({...process.env,SBER_ORDER_LINKS:'0'});
  return require('./src/payments/orderLinks').service({bank,existingOnly:true});
}

function monitor(payments: {tick(): Promise<void>}) {
  let busy=false;
  async function check() {
    if (busy) return;
    busy=true;
    try { await payments.tick(); }
    catch { console.warn('Existing payment queue unavailable'); }
    finally { busy=false; }
  }
  void check();
  return setInterval(check,15000).unref();
}

function paymentApp(payments = existingPayments()) {
  const express = require('express');
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('case sensitive routing', true);
  app.set('strict routing', true);
  // The outer allow-list admits only the original signed Sber callback.
  // No admin routes, registration of new links, notification worker or tests.
  require('./src/payments/routes').callback(app, {ready:false}, {ready:false});
  app.use(require('./src/http/origin').originGuard(process.env));
  app.use(express.urlencoded({extended:false,limit:'8kb',parameterLimit:16,inflate:false}));
  app.use((req: Request & {body?: unknown}, _res: Response, next: Next) => { req.body ??= {}; next(); });
  for (const path of assets) app.get(path, (_req: Request, res: Response & {sendFile(path: string): void}) =>
    res.sendFile(__dirname + '/public' + path));
  require('./src/payments/orderLinkView').publicRoutes(app,payments);
  app.use((_req: Request,res: Response) => finish(res,404));
  app.use((_err: unknown,_req: Request,res: Response,_next: Next) => finish(res,400));
  return Object.assign(app as Handler,{settlement:payments.settlement});
}

function forward(req: Request,res: Response,host: string,health: boolean,dial: Dial) {
  const headers: Record<string,string> = {
    host, 'x-forwarded-host':host, 'x-forwarded-proto':'https'
  };
  if (!health) {
    for (const field of requestFields) {
      const value = req.headers[field];
      if (typeof value === 'string') headers[field] = value;
    }
    const ip = req.headers['x-real-ip'];
    if (typeof ip === 'string') headers['x-real-ip'] = headers['x-forwarded-for'] = ip;
    const cookies = req.headers.cookie?.split(/;\s*/).filter(c=>session.test(c));
    if (host === www && cookies?.length) headers.cookie = cookies.join('; ');
  }
  // A failed POST may already have committed. Never retry, follow a redirect
  // or fall back to the legacy application, even on a stale socket.
  const failed = () => finish(res,502,'Соединение прервалось. Проверьте результат в кабинете.');
  let out: ClientRequest;
  try {
    out = dial({hostname:upstream,port:8080,method:req.method,path:req.url,headers,agent:false,
      signal:AbortSignal.timeout(health ? 4500 : 90000)}, response => {
      if (res.destroyed) return response.destroy();
      response.on('error',failed);
      response.on('aborted',failed);
      for (const field of responseFields) {
        const value = response.headers[field];
        if (value !== undefined) res.setHeader(field,value);
      }
      const cookies = response.headers['set-cookie']?.filter(c=>session.test(c));
      if (host === www && !health && cookies?.length) res.setHeader('set-cookie',cookies);
      res.writeHead(response.statusCode || 502);
      response.pipe(res);
    });
  } catch { failed(); return; }
  out.on('error',failed);
  res.once('close',()=>{if(!res.writableFinished) out.destroy();});
  req.once('aborted',()=>out.destroy());
  req.once('error',()=>out.destroy());
  req.pipe(out);
}

function gateway(mode: string | undefined, dial: Dial = http.request, legacy?: Handler) {
  if (mode !== 'maintenance' && mode !== 'live') throw Error('V2_ROUTING');
  const payments = legacy ?? paymentApp();
  return http.createServer({requireHostHeader:true}, (req,res)=>{
    const url = req.url || '';
    const host = req.headers.host?.toLowerCase() || '';
    if(url.startsWith('/internal/settlement/')){
      const check=(payments as Handler & {settlement?:unknown}).settlement;
      if(mode!=='live'||!check)return finish(res,404);
      return require('./src/payments/legacyRead.cts').handle(req,res,check,process.env.LL_PAYMENT_BRIDGE);
    }
    const get = req.method==='GET', post = req.method==='POST';
    if (!get && !post && req.method!=='HEAD') return finish(res,405);
    if (!/^\/(?!\/)/.test(url) || /[\\#]/.test(url) || req.headers.upgrade ||
        req.headers['content-encoding'] || req.headersDistinct.host?.length!==1 ||
        (!post && (req.headers['transfer-encoding'] || Number(req.headers['content-length'] || '0')!==0)))
      return finish(res,400);
    // Railway probes use a technical host. Only the literal GET health check
    // is exempt, and it cannot choose the host, cookies, path or headers.
    if (get && url==='/health')
      return mode==='maintenance' ? finish(res,200,'ok') : forward(req,res,www,true,dial);
    if (!domain.test(host) || req.headers['x-forwarded-proto']!=='https') return finish(res,403);
    const forwarded = req.headers['x-forwarded-host'];
    if (forwarded !== undefined && String(forwarded).toLowerCase()!==host) return finish(res,403);
    // Railway sets X-Real-IP at its edge. Do not trust a client-supplied chain.
    const ip = req.headers['x-real-ip'];
    if (typeof ip!=='string' || !isIP(ip) || ip.includes('%')) return finish(res,403);
    req.headers['x-forwarded-for']=ip;
    req.headers['x-forwarded-host']=host;
    req.headers['x-forwarded-proto']='https';
    res.setHeader('strict-transport-security','max-age=31536000');
    const path = url.split('?',1)[0]!;
    const publicLink = post ? actions.test(path) : pages.test(path) || legacyAsset(path,url);
    if (host===www && (publicLink || ((get || post) && callback.test(path)))) {
      delete req.headers.cookie;
      delete req.headers.authorization;
      return payments(req,res);
    }
    // Do not pass a malformed legacy bank secret or the body of a V1
    // payment form to the replacement service under any alias.
    if (/^\/api\/sber\/orders(?:\/|$)/i.test(path) ||
        (post && (pages.test(path) || actions.test(path)))) return finish(res,404);
    if (mode==='maintenance') {
      res.setHeader('retry-after','120');
      return finish(res,503,'Обновляем ЛигаЛап. Приём заказов временно приостановлен.');
    }
    if (/^\/(?:ready|cjm-summary|cjm-evidence|catalog-summary)(?:[/?]|$)/.test(url)) return finish(res,403);
    forward(req,res,host,false,dial);
  });
}

if (require.main===module) {
  const env=process.env;
  if (env.PUBLIC_URL!=='https://'+www && env.PUBLIC_URL!=='https://'+www+'/') throw Error('PUBLIC_URL');
  if (!env.DATABASE_URL || !env.SESSION_SECRET?.trim() || env.SESSION_SECRET==='dev-secret-change-me') throw Error('PAYMENT_CONFIG');
  const port=Number(env.PORT || '3000');
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('PORT');
  const payments = existingPayments();
  const server = gateway(env.V2_ROUTING,http.request,paymentApp(payments));
  server.listen(port,()=>{
    const timer = monitor(payments);
    server.once('close',()=>clearInterval(timer));
  });
}
module.exports={gateway};
