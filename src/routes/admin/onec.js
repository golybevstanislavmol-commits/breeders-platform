const A = require('../../adminViews');
const FEED = require('../../feed');
const KLATZ = require('../../onec/klatz');
const ONECProducts = require('../../onec/products');
const ONEC = require('../../onec/probe');
const { pool } = require('../../db');
const { admin, wrap } = require('../../http/access');
const { flash } = require('../../http/pages');
const { inTx } = require('../../db/transaction');
const { adminPage, counts } = require('../../http/admin');
const { html } = require('../../html');

module.exports = function register(app) {
  const utOrders=require('../../onec/exchangeAdmin');
  utOrders.register({app,pool,admin,wrap,flash,inTx,render:async(req,res,body)=>
    adminPage(req,res,'Обмен заказами с 1С',html`${A.tabs('onec',await counts())}<p><a href="/admin/onec/orders">Журнал обмена</a></p>${body}`)});
  const simulator=require('../../onec/simulator');
  app.get(simulator.base,admin,wrap(async(req,res)=>{
    res.set('Referrer-Policy','no-referrer');
    res.set('X-Frame-Options','DENY');
    const rawId=req.query.id;
    if(rawId!==undefined&&(typeof rawId!=='string'||!/^[1-9]\d{0,9}$/.test(rawId)||+rawId>2147483647))return res.status(400).send('Проверьте номер заказа');
    const id=rawId?Number(rawId):null;
    const s=await simulator.load(pool,id);
    if(id&&!s)return res.status(404).send('Заказ не найден');
    const recent=(await pool.query('SELECT id,created_at,total FROM orders ORDER BY id DESC LIMIT 50')).rows;
    if(s&&!recent.some(r=>r.id===s.o.id))recent.unshift(s.o);
    adminPage(req,res,'Симулятор заказа 1С',html`${A.tabs('onec',await counts())}${simulator.view(s,recent)}`);
  }));
  app.get('/admin/onec', admin, wrap(async (req, res) => {
    adminPage(req, res, '1С', A.onec(await counts()));
  }));
  app.get('/admin/onec/offers', admin, wrap(async (req,res)=>{
    res.set('Cache-Control','private, no-store');
    const data=await FEED.getSetting('onec_offers');
    adminPage(req,res,'Скидки и акции 1С',A.offers(await counts(),JSON.parse(data),req.query));
  }));
  app.get('/admin/onec/klatz/table', admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const [data, totals] = await Promise.all([require('../../onec/table').load(pool), counts()]);
    adminPage(req, res, 'Сверка KLATZ', A.klatzTable(totals, ...data, req.query));
  }));
  app.get('/admin/onec/klatz', admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    adminPage(req, res, 'KLATZ!', A.klatz(await counts(), await KLATZ.snapshot(pool), req.query.scope, q));
  }));
  app.get('/admin/onec/klatz-audit.json', admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const audit = await FEED.getSetting('klatz_audit');
    if (!audit) return res.sendStatus(404);
    res.attachment('klatz-audit.json').json(JSON.parse(audit));
  }));
  app.get('/admin/onec/klatz.csv', admin, wrap(async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const report = await KLATZ.snapshot(pool);
    if (!report) return res.sendStatus(404);
    res.attachment('klatz.csv').type('text/csv').send(KLATZ.csv(report.items));
  }));
  app.post('/admin/onec/products', admin, wrap(async (req, res) => {
    const sample = req.body.scope === 'sku' ? await ONECProducts.bySku(pool) : await ONECProducts.preview(pool);
    adminPage(req, res, 'Товары 1С', A.onec(await counts(), null, sample));
  }));
  app.post('/admin/onec/check', admin, wrap(async (req, res) => {
    const report = await ONEC.check();
    if (report.ok && req.body.download === '1') {
      return res.attachment('onec-schema.json').json(report);
    }
    adminPage(req, res, '1С', A.onec(await counts(), report));
  }));
};
