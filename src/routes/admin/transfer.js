const { admin, wrap } = require('../../http/access');
const { toInt, normPhone } = require('../../input');
const { pool } = require('../../db');
const { flash } = require('../../http/pages');

module.exports = function register(app) {
  // Передать сайт питомника (со всем содержимым) другому пользователю.
  app.post('/admin/users/:id/transfer-site', admin, wrap(async (req, res) => {
    const from = toInt(req.params.id), kid = toInt(req.body.kennel_id), phone = normPhone(req.body.to_phone);
    const to = phone && (await pool.query('SELECT id, name FROM users WHERE phone=$1', [phone])).rows[0];
    let err = !to ? 'Пользователь с таким телефоном не найден' : to.id === from ? 'Это тот же пользователь' : null;
    if (!err && !(await pool.query('SELECT 1 FROM kennel_sites WHERE id=$1 AND user_id=$2', [kid, from])).rowCount) err = 'Питомник не найден';
    if (!err && (await pool.query('SELECT count(*)::int n FROM kennel_sites WHERE user_id=$1', [to.id])).rows[0].n >= 10) err = `У ${to.name} уже максимум питомников`;
    if (err) { flash(req, 'error', err); return res.redirect(`/admin/users/${from}`); }
    const c = await pool.connect();
    try {
      await c.query('BEGIN');
      await c.query('UPDATE kennel_sites SET user_id=$2 WHERE id=$1', [kid, to.id]);
      for (const t of ['animals', 'site_litters', 'offspring', 'photos', 'inquiries', 'events']) {
        await c.query(`UPDATE ${t} SET user_id=$2 WHERE kennel_id=$1`, [kid, to.id]);
      }
      await c.query('COMMIT');
    } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); }
    flash(req, 'ok', `Питомник передан: ${to.name}`);
    res.redirect(`/admin/users/${to.id}`);
  }));
};
