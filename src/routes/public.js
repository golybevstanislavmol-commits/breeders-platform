const V = require('../views');
const { wrap } = require('../http/access');
const { page } = require('../http/pages');
const { listTiers } = require('../points');
const { pool } = require('../db');

module.exports = function register(app) {
  app.get('/', wrap(async (req, res) => req.user ? res.redirect('/app') : page(req, res, null, V.landing({ tiers: await listTiers(pool) }), { bare: true })));
  app.get('/rules', wrap(async (req, res) => page(req, res, 'Правила', V.rulesPage({ tiers: await listTiers(pool) }))));
  app.get('/health', (req, res) => res.send('ok'));
  // Описание приложения для установки на рабочий стол телефона (PWA).
  app.get('/manifest.webmanifest', (req, res) => {
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('application/manifest+json').send(JSON.stringify(V.manifest()));
  });
};
