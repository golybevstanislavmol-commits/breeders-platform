const A = require('../../adminViews');
const staff = require('../../manager');
const { admin, wrap } = require('../../http/access');
const { clean, toInt } = require('../../input');
const { pool } = require('../../db');
const { adminPage, counts } = require('../../http/admin');
const { html } = require('../../html');
const { balance, loyalty, award } = require('../../points');
const { flash } = require('../../http/pages');

module.exports = function register(app) {
  app.get('/admin/users', admin, wrap(async (req, res) => {
    const q = clean(req.query.q, 100);
    const list = (await pool.query(
      `SELECT u.*, r.name AS referrer,
       (SELECT COALESCE(sum(amount),0) FROM points p WHERE p.user_id=u.id)::int AS balance,
       (SELECT count(*) FROM orders o WHERE o.user_id=u.id)::int AS orders
     FROM users u LEFT JOIN users r ON r.id=u.referred_by
     WHERE $1::text IS NULL OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%' OR u.kennel ILIKE '%'||$1||'%' OR u.city ILIKE '%'||$1||'%'
     ORDER BY u.id DESC LIMIT 500`, [q])).rows;
    adminPage(req, res, 'Пользователи', A.users({ list, counts: await counts(), q }));
  }));

  app.get('/admin/users/:id', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id);
    const u = (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
    if (!u) return res.status(404).send('Не найден');
    const history = (await pool.query(
      'SELECT p.*, a.name AS admin FROM points p LEFT JOIN users a ON a.id=p.created_by WHERE p.user_id=$1 ORDER BY p.id DESC', [id])).rows;
    const sites = (await pool.query('SELECT id, slug, title, published FROM kennel_sites WHERE user_id=$1 ORDER BY id', [id])).rows;
    adminPage(req, res, u.name, A.user({ u, staffPanel:html`${await staff.rolePanel(pool,req,u)}${!u.is_admin&&u.role==='breeder'?await staff.assignment(pool,u.desk_contact_id?'c'+u.desk_contact_id:'u'+u.id,staff.token(req)):''}`, balance: await balance(pool, id), history, counts: await counts(), sites, loy: await loyalty(pool, u) }));
  }));

  app.post('/admin/users/:id/points', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id), amount = toInt(req.body.amount), comment = clean(req.body.comment, 300);
    if (!amount || !comment) flash(req, 'error', 'Нужны сумма и комментарий');
    else {
      await award(pool, { userId: id, amount, reason: 'manual', comment, createdBy: req.user.id });
      flash(req, 'ok', 'Операция проведена');
    }
    res.redirect(`/admin/users/${id}`);
  }));

  app.post('/admin/users/:id/tier', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id), tid = toInt(req.body.tier_id) || null;
    await pool.query('UPDATE users SET tier_id=(SELECT id FROM loyalty_tiers WHERE id=$2) WHERE id=$1', [id, tid]);
    flash(req, 'ok', tid ? 'Уровень закреплён' : 'Уровень снова считается автоматически');
    res.redirect(`/admin/users/${id}`);
  }));
};
