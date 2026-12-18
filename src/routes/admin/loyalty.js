const A = require('../../adminViews');
const { admin, wrap } = require('../../http/access');
const { pool } = require('../../db');
const { adminPage, counts } = require('../../http/admin');
const { listTiers } = require('../../points');
const { clean, toInt, normPhone } = require('../../input');
const { flash } = require('../../http/pages');

module.exports = function register(app) {
  // --- Лояльность: уровни и акции -------------------------------------------
  app.get('/admin/loyalty', admin, wrap(async (req, res) => {
    const promos = (await pool.query(
      `SELECT p.*, u.name AS user_name, u.phone AS user_phone FROM promotions p LEFT JOIN users u ON u.id=p.user_id
     ORDER BY p.active DESC, p.id DESC LIMIT 200`)).rows;
    const tierCounts = (await pool.query('SELECT tier_id, count(*)::int n FROM users WHERE tier_id IS NOT NULL GROUP BY 1')).rows;
    adminPage(req, res, 'Лояльность', A.loyalty({ tiers: await listTiers(pool), promos, counts: await counts(), tierCounts }));
  }));

  const num = (v, min, max) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min; };
  function tierFields(b) {
    return [clean(b.name, 60), Math.round(num(b.sort, -1000, 1000)), Math.round(num(b.min_orders, 0, 1e6)), Math.round(num(b.min_turnover, 0, 1e9)),
      Math.round(num(b.min_referrals, 0, 1e6)), Math.round(num(b.min_profile, 0, 100)), Math.round(num(b.order_pct, 0, 100) * 100) / 100,
      Math.round(num(b.max_redeem_pct, 0, 100)), clean(b.perks, 300)];
  }
  app.post('/admin/loyalty/tiers', admin, wrap(async (req, res) => {
    const f = tierFields(req.body);
    if (!f[0]) flash(req, 'error', 'Укажите название уровня');
    else {
      await pool.query(`INSERT INTO loyalty_tiers (name, sort, min_orders, min_turnover, min_referrals, min_profile, order_pct, max_redeem_pct, perks)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, f);
      flash(req, 'ok', `Уровень «${f[0]}» добавлен`);
    }
    res.redirect('/admin/loyalty');
  }));
  app.post('/admin/loyalty/tiers/:id', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id);
    if (req.body.delete) {
      const n = (await pool.query('SELECT count(*)::int n FROM loyalty_tiers')).rows[0].n;
      if (n <= 1) flash(req, 'error', 'Нужен хотя бы один уровень');
      else { await pool.query('DELETE FROM loyalty_tiers WHERE id=$1', [id]); flash(req, 'ok', 'Уровень удалён'); }
      return res.redirect('/admin/loyalty');
    }
    const f = tierFields(req.body);
    if (!f[0]) flash(req, 'error', 'Укажите название уровня');
    else {
      await pool.query(`UPDATE loyalty_tiers SET name=$2, sort=$3, min_orders=$4, min_turnover=$5, min_referrals=$6, min_profile=$7,
      order_pct=$8, max_redeem_pct=$9, perks=$10 WHERE id=$1`, [id, ...f]);
      flash(req, 'ok', `Уровень «${f[0]}» сохранён`);
    }
    res.redirect('/admin/loyalty');
  }));

  const dateOrNull = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : null;
  app.post('/admin/loyalty/promos', admin, wrap(async (req, res) => {
    const b = req.body, title = clean(b.title, 150);
    const tierIds = [].concat(b.tier_ids || []).map(toInt).filter(Boolean);
    let userId = null;
    if (b.phone) {
      const phone = normPhone(b.phone);
      userId = phone && (await pool.query('SELECT id FROM users WHERE phone=$1', [phone])).rows[0]?.id;
      if (!userId) { flash(req, 'error', 'Участник с таким телефоном не найден'); return res.redirect('/admin/loyalty'); }
    }
    if (!title) { flash(req, 'error', 'Укажите заголовок акции'); return res.redirect('/admin/loyalty'); }
    await pool.query(`INSERT INTO promotions (title, body, tier_ids, user_id, starts_on, ends_on) VALUES ($1,$2,$3,$4,$5,$6)`,
      [title, clean(b.body, 2000), userId ? [] : tierIds, userId, dateOrNull(b.starts_on), dateOrNull(b.ends_on)]);
    flash(req, 'ok', 'Акция добавлена');
    res.redirect('/admin/loyalty');
  }));
  app.post('/admin/loyalty/promos/:id', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id);
    if (req.body.delete) await pool.query('DELETE FROM promotions WHERE id=$1', [id]);
    else await pool.query('UPDATE promotions SET active=NOT active WHERE id=$1', [id]);
    res.redirect('/admin/loyalty');
  }));
};
