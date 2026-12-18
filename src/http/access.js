const { pool } = require('../db');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const loadUser = wrap(async (req, res, next) => {
  if (req.session.uid) {
    const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [req.session.uid]);
    const user = rows[0];
    if (!user || user.desk_guest || req.session.accessEpoch !== user.access_epoch) {
      // Не оставляем в прежней сессии проверенные телефоны, коды и привязки.
      const lostManagerRole = req.session.staffEpoch != null && user?.role !== 'manager';
      await renewSession(req);
      if (lostManagerRole && /^\/manager(?:\/|$)/.test(req.path)) return res.sendStatus(403);
      return next();
    }
    req.user = user;
    const c = (await pool.query(
      `SELECT (SELECT COALESCE(sum(qty),0) FROM cart_items WHERE user_id=$1)::int AS cart,
              (SELECT count(*) FROM inquiries WHERE user_id=$1 AND status='new')::int AS inq`, [req.user.id])).rows[0];
    req.user.cart_count = c.cart;
    req.user.new_inquiries = c.inq;
  }
  next();
});

// Страницы кабинета не кэшируем: после «Назад» браузер должен показать актуальную корзину и баланс.
const auth = (req, res, next) => {
  if (!req.user) return res.redirect('/login');
  res.set('Cache-Control', 'no-store');
  next();
};
const admin = (req, res, next) => { if (!(req.user && req.user.is_admin)) return res.status(403).send('Нет доступа'); res.set('Cache-Control', 'no-store'); next(); };

function renewSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => err ? reject(err) : resolve());
  });
}

module.exports = { wrap, loadUser, auth, admin, renewSession };
