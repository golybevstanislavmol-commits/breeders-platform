const { randomBytes } = require('node:crypto');
const express = require('express');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const { auth, admin, wrap } = require('../http/access');
const { adminPage, counts } = require('../http/admin');
const { tabs } = require('../adminViews');
const { html } = require('../html');
const { adminView } = require('./adminView');
const { runs } = require('./runs');
const settings = require('./config');
const geo = require('./geo');
const { quote, needsFias } = require('./engine');
const { mapKey } = require('./mapKey');
const { compare } = require('./compare');
const { issueTicket } = require('./ticket');

const fail = (res, code, error) => res.status(code).json({ error });
function json(limit) {
  const parse = express.json({ limit, inflate: false });
  return (req, res, next) => {
    if (!req.is('application/json')) return fail(res, 415, 'Ожидался JSON.');
    parse(req, res, err => {
      // Стандартная ошибка разбора может содержать адрес или токен.
      if (err?.status === 413) return fail(res, 413, 'Превышен размер данных. Сократите список адресов или точек.');
      if (err || !req.body || Array.isArray(req.body)) return fail(res, 400, 'Проверьте данные запроса.');
      next();
    });
  };
}

function checkToken(req, res, next) {
  if (!req.session.deliveryToken || req.session.deliveryToken !== req.body.token) {
    return fail(res, 403, 'Обновите страницу для проверки прав.');
  }
  next();
}

// Ограничение запросов к платным сервисам. Ключи содержат только ID и IP,
// адреса в памяти и в журнале не накапливаются.
const counters = new Map();
let minute = 0;
function limit(req, res, next) {
  const now = Math.floor(Date.now() / 60000);
  if (minute !== now) { counters.clear(); minute = now; }
  for (const [k, max] of [['u'+req.user.id, 80], ['ip'+req.ip, 350]]) {
    const n = (counters.get(k) || 0) + 1;
    if (n > max || counters.size > 20000) return fail(res, 429, 'Слишком много запросов. Повторите через минуту.');
    counters.set(k, n);
  }
  next();
}

function total(value) {
  if (!['string','number'].includes(typeof value) || !/^\d{1,12}([.,]\d{1,2})?$/.test(String(value))) return null;
  return Number(String(value).replace(',', '.'));
}

function input(value, max = 300) {
  return typeof value === 'string' && value.length <= max ? value.trim() : '';
}

async function checkAddress(query, config) {
  const point = /^(-?\d{1,2}(?:\.\d+)?)\s*[,;]\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(query);
  if (!point) return geo.resolve({ city: '', street: query }, { needFias: needsFias(config) });
  const [, lat, lon] = point.map(Number);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { label: query, source: 'manual', lat, lon, exact: true };
}

module.exports = function register(app) {
  const small = json('4kb'), draft = json('3mb');
  app.get('/admin/delivery', admin, wrap(async (req, res) => {
    const token = req.session.deliveryToken ||= randomBytes(32).toString('hex');
    const data = await settings.load(pool);
    adminPage(req, res, 'Логистика', html`${tabs('delivery', await counts())}
      ${adminView({ ...data, token, status: geo.status(), mapKey: mapKey() })}`);
  }));

  app.get('/admin/delivery/runs', admin, wrap(async (req, res) => {
    const report = await runs(pool, req.query.day);
    adminPage(req, res, 'Заказы по рейсам', html`${tabs('delivery', await counts())}${report}`);
  }));

  app.post('/admin/delivery', admin, draft, checkToken, wrap(async (req, res) => {
    let config;
    try { config = settings.normalize(req.body.config); }
    catch (e) { return fail(res, 400, e.message); }
    const result = await inTx(async db => {
      if (!await settings.save(db, config, req.body.revision)) return null;
      return settings.load(db);
    });
    if (!result) return fail(res, 409, 'Настройки уже изменены. Сохраните копию черновика и обновите страницу.');
    res.json({ ok: true, ...result });
  }));

  app.post('/admin/delivery/check', admin, draft, checkToken, limit, wrap(async (req, res) => {
    const query = input(req.body.query), goods = total(req.body.goods ?? 0);
    if (!query || goods == null) return fail(res, 400, 'Проверьте адрес и сумму товаров.');
    let config;
    if (req.body.config === undefined) config = (await settings.load(pool)).config;
    else {
      try { config = settings.normalize(req.body.config); }
      catch (e) { return fail(res, 400, e.message); }
    }
    if (req.body.compare === true) {
      const { dadata, yandex, suggestYandex } = geo.status();
      if (!dadata || !(yandex || suggestYandex)) return fail(res, 409, 'Для сравнения нужны ключи Яндекса и DaData.');
      if (geo.toHouse(query).length < 3 || !/[а-яёa-z]/i.test(query))
        return fail(res, 400, 'Для сравнения введите адрес текстом.');
      return res.json({ comparison: await compare(query, config, goods) });
    }
    const address = await checkAddress(query, config);
    if (!address) return fail(res, 400, 'Проверьте широту и долготу.');
    res.json({ quote: quote(config, address, goods), address });
  }));

  app.post('/app/delivery/suggest', auth, small, limit, wrap(async (req, res) => {
    const query = input(req.body.query);
    const status = geo.status();
    if (query.length < 3 || !(status.suggestYandex || status.dadata) ||
        (!req.user.is_admin && !(await settings.load(pool)).config.enabled)) return res.json({ suggestions: [] });
    const suggestions = (await geo.suggest(query)).map(({ label, city, street }) => ({ label, city, street }));
    res.json({ suggestions });
  }));

  app.post('/app/delivery/quote', auth, small, limit, wrap(async (req, res) => {
    const { city = '', street, goods } = req.body;
    const value = total(goods);
    if (typeof city !== 'string' || city.length > 80 || !input(street, 500) || value == null) {
      return fail(res, 400, 'Проверьте адрес и сумму товаров.');
    }
    const { config, revision } = await settings.load(pool);
    if (!config.enabled) return fail(res, 409, 'Настройки доставки изменились. Обновите страницу.');
    const address = await geo.resolve({ city, street }, { needFias: needsFias(config) });
    const result = quote(config, address, value);
    const ticket = issueTicket(req.user.id, revision, { city, street }, value, result.zoneId);
    res.json({ quote: result, ticket });
  }));
};
