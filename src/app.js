const { sessionSecret } = require('./config');
const express = require('express');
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
  app.use(originGuard(process.env));
  app.use(express.urlencoded({ extended: false }));
  app.use((req, res, next) => { if (!req.body) req.body = {}; next(); }); // пустой POST без формы — не падать
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/vendor/leaflet', express.static(path.dirname(require.resolve('leaflet'))));
  app.get('/catalog-img/:id/:size.webp', images.serve);
  const clubSession = session({
    store: store || new PgSession({ pool, createTableIfMissing: true }),
    // Хостовая cookie. Общий COOKIE_DOMAIN дал бы доступ к ней на сайтах питомников.
    name: PROD ? '__Host-club' : 'connect.sid',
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
