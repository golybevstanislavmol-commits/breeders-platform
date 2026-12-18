const V = require('../views');
const QRCode = require('qrcode');
const { auth, wrap } = require('../http/access');
const { pool } = require('../db');
const { page, flash, inviteLink } = require('../http/pages');
const { clean, toInt, isUrl } = require('../input');
const { notifyManagers } = require('../notify');
const { shopProducts } = require('../services/storefront');
const { loyalty, balance, promotionsFor } = require('../points');

module.exports = function register(app) {
  app.get('/app/litters', auth, wrap(async (req, res) => {
    const litters = (await pool.query('SELECT * FROM litters WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
    page(req, res, 'Помёты', V.littersPage({ litters, user: req.user }));
  }));
  app.post('/app/litters', auth, wrap(async (req, res) => {
    const breed = clean(req.body.breed, 100), birth = clean(req.body.birth_date, 10), puppies = toInt(req.body.puppies);
    if (!breed || !/^\d{4}-\d{2}-\d{2}$/.test(birth || '') || !puppies || puppies < 1 || puppies > 30) {
      flash(req, 'error', 'Проверьте породу, дату рождения и количество щенков');
      return res.redirect('/app/litters');
    }
    const handover = /^\d{4}-\d{2}-\d{2}$/.test(req.body.handover_date || '') ? req.body.handover_date : null;
    await pool.query('INSERT INTO litters (user_id, breed, birth_date, puppies, handover_date) VALUES ($1,$2,$3,$4,$5)',
      [req.user.id, breed, birth, puppies, handover]);
    notifyManagers(`Новый помёт: ${req.user.name}, ${breed}, ${puppies} щенков`);
    flash(req, 'ok', 'Помёт отправлен на проверку. После подтверждения наборы приедут с ближайшим заказом.');
    res.redirect('/app/litters');
  }));

  app.get('/app/reviews', auth, wrap(async (req, res) => {
    const reviews = (await pool.query('SELECT * FROM reviews WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
    // В списке — товары из заказов участника (из тысяч позиций выбирать неудобно); без заказов — популярные.
    let products = (await pool.query(`SELECT p.id, p.brand, p.name, p.pack FROM products p
    WHERE p.active AND p.id IN (SELECT (i->>'product_id')::int FROM orders o, jsonb_array_elements(o.items) i WHERE o.user_id=$1)
    ORDER BY p.brand, p.name`, [req.user.id])).rows;
    if (!products.length) products = [...(await shopProducts())].sort((x, y) => y.sold - x.sold).slice(0, 30);
    page(req, res, 'Отзывы', V.reviewsPage({ reviews, products }));
  }));
  app.post('/app/reviews', auth, wrap(async (req, res) => {
    const url = clean(req.body.url, 500);
    if (!url || !isUrl(url)) { flash(req, 'error', 'Нужна ссылка на публикацию (https://…)'); return res.redirect('/app/reviews'); }
    const dup = await pool.query('SELECT 1 FROM reviews WHERE url=$1', [url]);
    if (dup.rowCount) { flash(req, 'error', 'Эта ссылка уже отправлялась'); return res.redirect('/app/reviews'); }
    const kind = req.body.kind === 'text' ? 'text' : 'video';
    await pool.query('INSERT INTO reviews (user_id, product_id, network, url, kind) VALUES ($1,$2,$3,$4,$5)',
      [req.user.id, toInt(req.body.product_id), clean(req.body.network, 30) || 'Другое', url, kind]);
    notifyManagers(`Новый отзыв на проверку от ${req.user.name}: ${url}`);
    flash(req, 'ok', 'Отзыв отправлен на проверку.');
    res.redirect('/app/reviews');
  }));

  app.get('/app/invite', auth, wrap(async (req, res) => {
    const link = inviteLink(req);
    const qr = await QRCode.toDataURL(link, { width: 400, margin: 1 });
    const invited = (await pool.query(
      `SELECT u.name, u.kennel, u.created_at,
       EXISTS (SELECT 1 FROM orders o WHERE o.user_id=u.id AND o.status='delivered') AS has_order
     FROM users u WHERE referred_by=$1 ORDER BY u.id DESC`, [req.user.id])).rows;
    page(req, res, 'Пригласить', V.invitePage({ link, qr, invited }));
  }));

  app.get('/app/points', auth, wrap(async (req, res) => {
    const history = (await pool.query('SELECT * FROM points WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
    const loy = await loyalty(pool, req.user);
    page(req, res, 'Баллы', V.pointsPage({ balance: await balance(pool, req.user.id), history, loy,
      promos: await promotionsFor(pool, req.user.id, loy.tier.id) }));
  }));
};
