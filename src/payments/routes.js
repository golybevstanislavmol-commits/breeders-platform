const { randomUUID, randomBytes } = require('node:crypto');
const express = require('express');
const { admin, wrap } = require('../http/access');
const { flash, page } = require('../http/pages');
const { counts, adminPage } = require('../http/admin');
const { tabs } = require('../adminViews');
const { html } = require('../html');
const { Invalid, uuid } = require('./model');
const { service } = require('./service');
const views = require('./views');
const root = '/admin/payments';

// Внешний POST обрабатываем отдельно до сеансов и защиты браузерных форм.
// Только основной домен. В случае ошибки JSON не передаём тело запроса в логи.
function callback(app, payments = service()) {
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

function register(app, payments = service()) {
  const handle = fn => wrap(async (req,res) => {
    if (req.kennelSub) return res.sendStatus(403);
    res.set('Referrer-Policy','no-referrer');
    res.set('X-Frame-Options','DENY');
    req.session.sberToken ||= randomBytes(32).toString('hex');
    const token = req.session.sberToken;
    if (req.method === 'POST' && req.body.token !== token) return res.sendStatus(403);
    try { await fn(req,res,token); }
    catch (err) {
      if (!(err instanceof Invalid)) {
        console.error('sber-test: ошибка обработки операции');
        return res.status(500).send('Ошибка тестового контура. Сверьте операцию со Сбером.');
      }
      if (req.method !== 'POST') return res.status(404).send('Тестовый счёт не найден.');
      flash(req,'error',err.message);
      res.redirect(303,uuid(req.params.id) ? root + '/' + req.params.id : root);
    }
  });
  const render = async (req,res,body) => adminPage(req,res,'Тестовые платежи',
    html`${tabs('payments',await counts())}${body}`);
  app.get(root,admin,handle(async (req,res,token) => {
    const bills = await payments.list();
    await render(req,res,views.dashboard({ready:payments.ready,token,bills,nonce:randomUUID()}));
  }));
  app.post(root + '/new',admin,handle(async (req,res) => {
    const b = await payments.create(req.user.id,req.body);
    res.redirect(303,root + '/' + b.id);
  }));
  app.get(root + '/:id',admin,handle(async (req,res,token) => {
    const result = await payments.detail(req.params.id);
    await render(req,res,views.detail({...result,token}));
  }));
  app.get(root + '/:id/pay',admin,handle(async (req,res,token) => {
    const result = await payments.detail(req.params.id);
    page(req,res,'Тестовая оплата',views.payPage({...result,token}));
  }));
  app.post(root + '/:id/:action',admin,handle(async (req,res) => {
    const result = await payments.execute(req.params.id,req.user,req.params.action,req.body);
    if (result.message) flash(req,result.failed ? 'error' : 'ok',result.message);
    res.redirect(303,result.redirect || root + '/' + result.bill.id);
  }));
}

function start() {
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
