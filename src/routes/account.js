const V = require('../views');
const bcrypt = require('bcryptjs');
const QRCode = require('qrcode');
const { auth, wrap, renewSession } = require('../http/access');
const { passwordError } = require('../password');
const { markTg } = require('../tgapp');
const { page, flash, inviteLink } = require('../http/pages');
const { clean, EMAIL_RE, toInt } = require('../input');
const { pool } = require('../db');
const { loyalty, balance, promotionsFor } = require('../points');

module.exports = function register(app) {
  app.get('/app/profile', auth, (req, res) => page(req, res, 'Профиль', V.profilePage({ user: req.user })));

  app.post('/app/profile', auth, wrap(async (req, res) => {
    const b = req.body;
    const name = clean(b.name, 100);
    const email = clean(b.email, 200);
    const bad = !name ? 'Укажите имя' : email && !EMAIL_RE.test(email) ? 'Проверьте адрес почты' : null;
    if (bad) {
      flash(req, 'error', bad);
      return page(req, res, 'Профиль', V.profilePage({ user: req.user, values: { ...b, phone: req.user.phone } }));
    }
    const followers = toInt(b.followers);
    await pool.query(
      `UPDATE users SET name=$2, city=$3, kennel=$4, breeds=$5, address=$6,
       social_tg=$7, social_vk=$8, social_inst=$9, social_other=$10, followers=$11, email=$12 WHERE id=$1`,
      [req.user.id, name, clean(b.city, 100), clean(b.kennel, 150), clean(b.breeds, 200), clean(b.address, 500),
       clean(b.social_tg), clean(b.social_vk), clean(b.social_inst), clean(b.social_other),
       followers != null && followers >= 0 ? followers : null, email ? email.toLowerCase() : null]);
    flash(req, 'ok', 'Профиль сохранён');
    res.redirect('/app/profile');
  }));

  app.post('/app/password', auth, module.exports.password);

  app.get('/app', auth, wrap(async (req, res) => {
    const id = req.user.id;
    const q = async (sql) => (await pool.query(sql, [id])).rows[0].n;
    const loy = await loyalty(pool, req.user);
    page(req, res, 'Кабинет', V.dashboard({
      user: req.user, balance: await balance(pool, id), loy, promos: await promotionsFor(pool, id, loy.tier.id),
      orders: await q('SELECT count(*)::int n FROM orders WHERE user_id=$1'),
      litters: await q('SELECT count(*)::int n FROM litters WHERE user_id=$1'),
      reviews: await q('SELECT count(*)::int n FROM reviews WHERE user_id=$1'),
      invited: await q('SELECT count(*)::int n FROM users WHERE referred_by=$1'),
      recent: (await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC LIMIT 3', [id])).rows,
      link: inviteLink(req), qr: await QRCode.toDataURL(inviteLink(req), { width: 300, margin: 1 }),
    }));
  }));
};

module.exports.password=wrap(async (req,res)=>{
    const back=req.path==='/manager/password'?'/manager/profile':'/app/profile';
    const { current, password, password2 } = req.body;
    const valid = typeof current === 'string' && await bcrypt.compare(current, req.user.password_hash);
    const err = !valid ? 'Текущий пароль указан неверно'
      : passwordError(password) || (password !== password2 ? 'Новые пароли не совпадают' : null);
    if (err) { flash(req, 'error', err); return res.redirect(back); }
    const { rows: [changed] } = await pool.query(
      `UPDATE users SET password_hash=$2 WHERE id=$1 AND access_epoch=$3
       RETURNING id,role,staff_epoch,access_epoch`,
      [req.user.id, await bcrypt.hash(password, 10), req.user.access_epoch]);
    // Успешная проверка текущего пароля позволяет оставить только это устройство.
    const fromTelegram = req.session.tg;
    await renewSession(req);
    if (!changed) return res.redirect('/login');
    req.session.uid = changed.id;
    req.session.accessEpoch = changed.access_epoch;
    if (fromTelegram) markTg(req, null);
    if (require('../department').isStaff(changed)) req.session.staffEpoch = changed.staff_epoch;
    flash(req, 'ok', 'Пароль изменён. Другие сеансы завершены.' +
      (req.user.staff_login ? '' : ' Telegram нужно подключить заново.'));
    res.redirect(back);
});
