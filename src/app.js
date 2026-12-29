const { sessionSecret, isPreview, iamEnabled } = require('./config');
const express = require('express');
const compression = require('compression');
const path = require('path');
const images = require('./catalogImages');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const TGA = require('./tgapp');
const { pool } = require('./db');
const { loadUser } = require('./http/access');
const { originGuard } = require('./http/origin');

function createApp({ store, app = express() } = {}) {
  const PROD = process.env.NODE_ENV === 'production' || !!process.env.RAILWAY_ENVIRONMENT_ID;
  app.set('trust proxy', 1);
  const preview = isPreview(process.env);
  if (preview) app.use(require('./http/preview').previewAccess(process.env));
  // Один основной адрес (PUBLIC_URL, сейчас https://www.ligalap.ru): второй вариант домена (с www или без)
  // и технический *.up.railway.app отправляем туда же. Вебхук Telegram и POST-запросы не трогаем.
  app.use((req, res, next) => {
    let main;
    try { main = new URL(process.env.PUBLIC_URL || '').host.toLowerCase(); } catch { return next(); }
    const host = String(req.get('host') || '').toLowerCase();
    if (!main || host === main || !['GET', 'HEAD'].includes(req.method) || req.path === '/health' || req.path.startsWith('/tg/hook/')) return next();
    const alias = main.startsWith('www.') ? host === main.slice(4) : host === 'www.' + main; // ligalap.ru ⇄ www.ligalap.ru
    if (alias || host.endsWith('.up.railway.app')) return res.redirect(301, `https://${main}${req.originalUrl}`);
    next();
  });
  app.use(require('./site').subdomainRouter);
  require('./payments/routes').callback(app);
  app.use(originGuard(process.env));
  // Сжимаем только каталог и общую статику. Правила доступа и no-store у страниц не меняются.
  const compressShop = compression({ threshold: 1024, level: 4 });
  app.use((req, res, next) => {
    if (req.method === 'GET' && /^(?:\/app\/(?:shop(?:\/(?:count|suggest))?|product\/\d+)\/?|\/(?:style\.css|shop\.js|brand\/[\w.-]+\.svg))$/.test(req.path)) {
      return compressShop(req, res, next);
    }
    next();
  });
  const form = express.urlencoded({ extended: false });
  const v2 = iamEnabled();
  app.use((req, res, next) => {
    // Read large UT forms in their own routes, after the administrator check.
    if (v2 && req.method === 'POST' && /^\/admin\/sku\/(check|import|sample)\/?$/i.test(req.path)) return next();
    form(req, res, next);
  });
  app.use((req, res, next) => { if (!req.body) req.body = {}; next(); }); // пустой POST без формы — не падать
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.get('/favicon.ico', (req, res) => res.sendFile(path.join(__dirname, '..', 'public/icons/favicon-32.png')));
  app.get('/catalog-img/:id/:size.webp', images.serve);
  const clubSession = session({
    store: store || new PgSession({ pool, createTableIfMissing: true }),
    // Хостовая cookie. Общий COOKIE_DOMAIN дал бы доступ к ней на сайтах питомников.
    name: preview ? '__Host-ll-preview' : PROD ? '__Host-club' : 'connect.sid',
    secret: sessionSecret(process.env),
    resave: false, saveUninitialized: false,
    cookie: { maxAge: 30 * 864e5, httpOnly: true, sameSite: 'lax', secure: PROD, path: '/' },
  });
  app.use((req, res, next) => {
    if (!req.kennelSub) return clubSession(req, res, next);
    // На поддомене даже переданная вручную cookie не открывает черновик.
    req.session = {};
    next();
  });
  app.use(TGA.originGuard);

  app.use(loadUser);
  require('./routes')(app);

  app.use((err, req, res, next) => {
    console.error(err);
    res.status(500).send('Ошибка сервера. Попробуйте ещё раз.');
  });
  return app;
}

module.exports = { createApp };
