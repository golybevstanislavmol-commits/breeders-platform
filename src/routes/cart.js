const CO = require('../checkout');
const { auth, wrap } = require('../http/access');
const { toInt } = require('../input');
const { pool } = require('../db');
const { cartMap, cartRows } = require('../services/cart');
const { flash, page } = require('../http/pages');
const { loyalty, balance } = require('../points');
const { earnFor } = require('../services/storefront');
const offers = require('../productOffers');

module.exports = function register(app) {
  // Добавить в корзину (qty прибавляется) или задать количество (set=1). Отвечает JSON на fetch-запрос.
  app.post('/app/cart', auth, wrap(async (req, res) => {
    const pid = toInt(req.body.product_id);
    const prod = pid && (await pool.query('SELECT id FROM products WHERE id=$1 AND active AND price>0', [pid])).rows[0];
    const ok = !!prod;
    const max = 999; // предел поля количества в cart_items
    const qty = Math.min(Math.max(toInt(req.body.qty) || 0, 0), max);
    let capped = (toInt(req.body.qty) || 0) > max;
    if (req.body.set && !(toInt(req.body.qty) > 0)) {
      // удалить можно и закончившийся товар
      await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user.id, pid]);
    } else if (ok) {
      if (req.body.set) {
        if (qty) await pool.query(`INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1,$2,$3)
        ON CONFLICT (user_id, product_id) DO UPDATE SET qty=EXCLUDED.qty`, [req.user.id, pid, qty]);
        else await pool.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id=$2', [req.user.id, pid]);
      } else if (qty) {
        const r = await pool.query(`INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1,$2,$3)
        ON CONFLICT (user_id, product_id) DO UPDATE SET qty=LEAST(cart_items.qty + EXCLUDED.qty, $4), selected=true
        RETURNING qty, (xmax <> 0) AS upd`, [req.user.id, pid, qty, max]);
        if (r.rows[0] && r.rows[0].qty >= max && r.rows[0].upd) capped = true;
      }
    }
    if (req.get('Accept') === 'application/json') {
      const c = await cartMap(req.user.id);
      return res.json({ ok: !!ok, qty: c.get(pid) || 0, max, capped, count: [...c.values()].reduce((a, b) => a + b, 0) });
    }
    if (!ok && !(req.body.set && !(toInt(req.body.qty) > 0))) flash(req, 'error', 'Товар недоступен');
    else if (capped) flash(req, 'error', `В одной строке до ${max} шт. — больше добавить нельзя`);
    let back = '/app/cart';
    try { const u = new URL(req.get('Referer')); if (u.host === req.get('host')) back = u.pathname + u.search; } catch { /* нет Referer */ }
    res.redirect(back);
  }));

  // Отметить товары для заказа: один (product_id) или все (all=1).
  app.post('/app/cart/select', auth, wrap(async (req, res) => {
    const on = req.body.on === '1' || req.body.on === 'true';
    if (req.body.all) await pool.query('UPDATE cart_items SET selected=$2 WHERE user_id=$1', [req.user.id, on]);
    else await pool.query('UPDATE cart_items SET selected=$3 WHERE user_id=$1 AND product_id=$2', [req.user.id, toInt(req.body.product_id), on]);
    if (req.get('Accept') === 'application/json') return res.json({ ok: true });
    res.redirect('/app/cart');
  }));
  // Удалить отмеченные (или out=1 — все закончившиеся).
  app.post('/app/cart/remove', auth, wrap(async (req, res) => {
    if (req.body.out) await pool.query(`DELETE FROM cart_items c USING products p WHERE c.user_id=$1 AND p.id=c.product_id AND NOT (p.active AND p.price>0)`, [req.user.id]);
    else await pool.query(`DELETE FROM cart_items c USING products p WHERE c.user_id=$1 AND p.id=c.product_id AND c.selected AND p.active AND p.price>0`, [req.user.id]);
    res.redirect('/app/cart');
  }));

  app.post('/app/addresses/delete', auth, wrap(async (req, res) => {
    const r = await pool.query('DELETE FROM user_addresses WHERE id=$1 AND user_id=$2', [toInt(req.body.addr_del), req.user.id]);
    if (r.rowCount) flash(req, 'ok', 'Адрес удалён');
    res.redirect('/app/checkout');
  }));

  app.get('/app/cart', auth, wrap(async (req, res) => {
    const { items, out } = await cartRows(req.user.id);
    const { tier } = await loyalty(pool, req.user);
    const active = await offers.active(pool, { channel: 'shop', userId: req.user.id, tierId: tier.id });
    const rules = active.filter(rule => items.some(p => offers.applies(rule, p)));
    page(req, res, 'Корзина', CO.cartPage({ items, out, rules, balance: await balance(pool, req.user.id), tier, earn: await earnFor(req.user) }));
  }));
};
