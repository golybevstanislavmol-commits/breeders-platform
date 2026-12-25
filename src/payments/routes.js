const { randomUUID, randomBytes } = require('node:crypto');
const express = require('express');
const { admin, wrap } = require('../http/access');
const { flash } = require('../http/pages');
const { counts, adminPage } = require('../http/admin');
const { tabs } = require('../adminViews');
const { html } = require('../html');
const { Invalid, uuid } = require('./model');
const { service } = require('./service');
const views = require('./views');
const tbank = require('./tbankService');
const demo = require('./tbankViews');
const root = '/admin/payments';
const testRoot = root + '/tbank';

// Внешний POST обрабатываем отдельно до сеансов и защиты браузерных форм.
// Только основной домен. В случае ошибки JSON не передаём тело запроса в логи.
function callback(app, payments = service(), test = tbank.service()) {
  const json = express.json({limit:'16kb',inflate:false});
  const form = express.urlencoded({limit:'16kb',inflate:false,extended:false,parameterLimit:60});
  app.post('/hooks/tbank/test',(req,res,next)=>{
    let host;
    try { host = new URL(process.env.PUBLIC_URL).host; } catch { return res.sendStatus(404); }
    if (!test.ready || req.kennelSub || req.get('host')?.toLowerCase()!==host) return res.sendStatus(404);
    const read=req.is('application/json') ? json : req.is('application/x-www-form-urlencoded') ? form : null;
    if (!read) return res.sendStatus(415);
    read(req,res,err=>err ? res.sendStatus(400) : next());
  },async(req,res)=>{
    try {
      if (!await test.notify(req.body)) return res.sendStatus(400);
      res.type('text/plain').send('OK');
    } catch { res.sendStatus(503); }
  });
  app.all('/api/sber/orders/:token',async(req,res)=>{
    let host;
    try { host=new URL(process.env.PUBLIC_URL).host; } catch { return res.sendStatus(404); }
    if (!['POST','GET'].includes(req.method) || req.kennelSub || req.get('host')?.toLowerCase()!==host)
      return res.sendStatus(404);
    try {
      const ok=await require('./managedLinks').callback(req.params.token,require('../db').pool);
      res.sendStatus(ok?200:404);
    } catch { res.sendStatus(503); }
  });
  const parse = express.json({ limit: '4kb', inflate: false });
  app.post('/hooks/sber/test/:token', (req,res,next) => {
    let host;
    try { host = new URL(process.env.PUBLIC_URL).host; } catch { return res.sendStatus(404); }
    if (!payments.ready || req.kennelSub || req.get('host')?.toLowerCase() !== host ||
        !/^[0-9a-f]{64}$/.test(req.params.token)) return res.sendStatus(404);
    if (!req.is('application/json')) return res.sendStatus(415);
    parse(req,res,err => err ? res.sendStatus(400) : next());
  }, async (req,res) => {
    try {
      await payments.notify(req.params.token,req.body);
      res.sendStatus(200);
    } catch { res.sendStatus(503); }
  });
}

function register(app, payments = service(), test = tbank.service()) {
  const handle = fn => wrap(async (req,res) => {
    if (req.kennelSub) return res.sendStatus(403);
    // При no-referrer браузер отправляет Origin: null даже у POST с этой же страницы.
    // Сохраняем Origin для своих форм, внешним сайтам адрес админки не передаём.
    res.set('Referrer-Policy','same-origin');
    res.set('X-Frame-Options','DENY');
    res.set('Cache-Control','no-store');
    req.session.paymentToken ||= randomBytes(32).toString('hex');
    const token = req.session.paymentToken;
    if (req.method === 'POST' && req.body.token !== token) return res.sendStatus(403);
    try { await fn(req,res,token); }
    catch (err) {
      if (!(err instanceof Invalid)) {
        console.error('Ошибка обработки тестового платежа');
        return res.status(500).send('Ошибка тестового контура. Сверьте операцию с банком.');
      }
      if (req.method !== 'POST') return res.status(404).send('Тестовый счёт не найден.');
      flash(req,'error',err.message);
      const prefix=req.path.startsWith(testRoot+'/') ? testRoot : root;
      res.redirect(303,uuid(req.params.id) ? prefix + '/' + req.params.id : root);
    }
  });
  const render = async (req,res,body) => adminPage(req,res,'Тестовые платежи',
    html`${tabs('payments',await counts())}${body}`);
  app.get(root,admin,handle(async (req,res,token) => {
    if (req.query.bank==='sber') {
      return render(req,res,views.dashboard({archive:true,ready:payments.ready,token,bills:await payments.list()}));
    }
    await render(req,res,demo.dashboard({ready:test.ready,token,bills:await test.list(),nonce:randomUUID()}));
  }));
  app.post(testRoot + '/new',admin,handle(async (req,res) => {
    const bill=await test.create(req.user.id,req.body);
    res.redirect(303,testRoot + '/' + bill.id);
  }));
  app.get(testRoot + '/:id',admin,handle(async (req,res,token) => {
    const bill=await test.detail(req.params.id);
    await render(req,res,demo.detail({ready:bill.ready,token,bill}));
  }));
  app.post(testRoot + '/:id/sync',admin,handle(async (req,res) => {
    const bill=await test.sync(req.params.id);
    res.redirect(303,testRoot + '/' + bill.id);
  }));
  // Старые закладки и открытые до обновления формы не могут начать оплату через Сбер.
  app.post(root + '/new',admin,handle(async (req,res) => res.sendStatus(410)));
  app.get(root + '/:id',admin,handle(async (req,res,token) => {
    const result = await payments.detail(req.params.id);
    await render(req,res,views.detail({...result,token,archive:true}));
  }));
  app.get(root + '/:id/pay',admin,handle(async (req,res) => {
    if (!uuid(req.params.id)) return res.sendStatus(404);
    res.redirect(303,root+'/'+req.params.id);
  }));
  app.post(root + '/:id/:action',admin,handle(async (req,res) => {
    if (!['sync','receipts'].includes(req.params.action)) return res.sendStatus(410);
    const result = await payments.execute(req.params.id,req.user,req.params.action,req.body);
    if (result.message) flash(req,result.failed ? 'error' : 'ok',result.message);
    res.redirect(303,result.redirect || root + '/' + result.bill.id);
  }));
}

function start() {
  const test=tbank.service();
  if (test.ready) {
    let busy=false;
    setInterval(async()=>{
      if (busy) return;
      busy=true;
      try { await test.tick(); }
      catch { console.error('Т-Банк · временно недоступна сверка тестовых платежей'); }
      finally { busy=false; }
    },5000).unref();
  }
  const payments = service();
  let running = false;
  const job = setInterval(async () => {
    if (running) return;
    running = true;
    try { await payments.tick(); }
    catch { console.error('sber-test: сверка недоступна'); }
    finally { running = false; }
  },15000);
  job.unref();
}
module.exports = { register, callback, start };
