const { pool } = require('../db');
const { isStaff } = require('../department');

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const loadUser = wrap(async (req, res, next) => {
  if (req.session.uid) {
    const { rows } = await pool.query('SELECT * FROM users WHERE id=$1', [req.session.uid]);
    const user = rows[0];
    if (!user || user.home_closed_at || user.desk_guest || req.session.accessEpoch !== user.access_epoch ||
        user.role === 'staff_disabled' || (user.staff_login && (!isStaff(user) || req.session.staffEpoch !== user.staff_epoch))) {
      // Не оставляем в прежней сессии проверенные телефоны, коды и привязки.
      const lostManagerRole = req.session.staffEpoch != null && !isStaff(user);
      await renewSession(req);
      if (lostManagerRole && /^\/manager(?:\/|$)/.test(req.path)) return res.sendStatus(403);
      return next();
    }
    req.user = user;
    if (user.staff_login) {
      // Рабочий логин не создаёт кабинет покупателя и не подтверждает номер.
      const path = req.path.toLowerCase().replace(/\/$/, '');
      if (path === '/app' && req.method === 'GET') return res.redirect(require('../config').iamEnabled()?'/manager/crm':'/manager/orders');
      // Общая витрина для просмотра. Рабочий логин не получает корзину и оформление покупателя.
      if (req.method === 'GET' && /^\/app\/(?:shop(?:\/(?:count|suggest))?|product\/[1-9]\d{0,9})$/.test(path)) return next();
      // Подсказки адреса и расчёт доставки используются и в рабочем месте.
      if (req.method === 'POST' && ['/app/delivery/suggest','/app/delivery/quote'].includes(path)) return next();
      // У рабочего логина только подключение и отключение уведомлений о заказах.
      if (process.env.TELEGRAM_BOT_TOKEN && (
        (req.method === 'GET' && path === '/app/telegram/link') ||
        (req.method === 'POST' && path === '/app/telegram/unlink')
      )) return next();
      if (/^\/app(?:\/|$)/.test(path) && !(path === '/app/profile' && req.method === 'GET') &&
          !(path === '/app/password' && req.method === 'POST')) return res.sendStatus(403);
      return next();
    }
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
  if (!req.user) {
    // Telegram может открыть карточку в новом браузере. Запоминаем только номер заказа.
    const order = req.method === 'GET' && /^\/manager\/orders\/([1-9]\d{0,9})$/.exec(req.originalUrl);
    if (order) req.session.afterLoginOrder = { id: order[1], until: Date.now() + 10 * 60_000 };
    return res.redirect('/login');
  }
  res.set('Cache-Control', 'no-store');
  next();
};
const admin = (req, res, next) => {
  // Две ссылки из Telegram. Не сохраняем произвольные адреса или параметры запроса.
  if (!req.user && req.method === 'GET') {
    const desk = /^\/admin\/desk(?:\/([1-9]\d{0,9}))?$/.exec(req.originalUrl);
    if (desk && (!desk[1] || Number(desk[1]) <= 2147483647)) {
      req.session.afterLoginOrder = { admin: true, id: desk[1] || null, until: Date.now() + 10 * 60_000 };
      return res.set('Cache-Control', 'no-store').redirect('/login');
    }
  }
  if (!req.user?.is_admin) return res.status(403).send('Нет доступа');
  res.set('Cache-Control', 'no-store');
  next();
};

function renewSession(req) {
  return new Promise((resolve, reject) => {
    req.session.regenerate(err => err ? reject(err) : resolve());
  });
}

module.exports = { wrap, loadUser, auth, admin, renewSession };
