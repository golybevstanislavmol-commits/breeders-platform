const CO = require('../checkout');
const { orderStatus } = require('../orderStatus');
const phones = require('../phones');
const { requiresSms } = require('../authSecurity');

function verifyLoginPhone(req, res) {
  const enabled = phones.enabled();
  if (enabled) req.session.checkoutAfterPhone = Date.now() + 30 * 60 * 1000;
  flash(req, 'error', enabled ? 'Перед оформлением подтвердите номер входа по СМС. Товары останутся в корзине.'
    : 'Подтверждение телефона временно недоступно. Товары останутся в корзине.');
  return res.redirect(enabled ? '/app/phones' : '/app/cart');
}
const { cartRows } = require('../services/cart');
const { flash, page } = require('../http/pages');
const { loyalty, balance } = require('../points');
const { pool } = require('../db');
const { earnFor } = require('../services/storefront');
const { checkoutConfig, checkoutKey, readCheckoutKey } = require('../services/checkoutConfig');
const { addressBook } = require('../services/addresses');
const { auth, wrap } = require('../http/access');
const { toInt } = require('../input');
const { placeOrder } = require('../services/placeOrder');
const orderLinks = require('../payments/orderLinks');
const { notifyManagers } = require('../notify');
const offers = require('../productOffers');

module.exports = function register(app) {
  async function renderCheckout(req, res, v = {}, errors = []) {
    if (requiresSms() && !(await pool.query('SELECT FROM verified_phones WHERE uid=$1 AND phone=$2', [req.user.id, req.user.phone])).rowCount) {
      return verifyLoginPhone(req, res);
    }
    const { items } = await cartRows(req.user.id);
    const sel = items.filter(i => i.selected).sort((a,b) => a.id-b.id);
    if (!sel.length) {
      flash(req, 'error', items.length ? 'Отметьте товары, которые хотите заказать' : 'Корзина пуста');
      return res.redirect('/app/cart');
    }
    const { tier } = await loyalty(pool, req.user);
    const rules = await offers.active(pool, { channel: 'shop', userId: req.user.id, tierId: tier.id });
    const pricing = offers.calculate(sel, rules);
    const cfg = await checkoutConfig(), saved = await addressBook(req.user);
    page(req, res, 'Оформление заказа', CO.checkoutPage({ checkoutKey: checkoutKey(cfg, saved, sel, req.user.id, pricing),
      items: pricing.items, offer: pricing.offer, balance: await balance(pool, req.user.id), tier, earn: await earnFor(req.user),
      cfg, saved, user: req.user, v, errors }));
  }
  app.get('/app/checkout', auth, wrap((req, res) => renderCheckout(req, res)));

  app.get('/app/orders', auth, wrap(async (req, res) => {
    const orders = (await pool.query('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC', [req.user.id])).rows;
    page(req, res, 'Мои заказы', CO.ordersPage({ orders }));
  }));
  app.get('/app/orders/:id', auth, wrap(async (req, res, next) => {
    const o = (await pool.query('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [toInt(req.params.id), req.user.id])).rows[0];
    if (!o) return next();
    const [{rows:products}, checkoutLink] = await Promise.all([
      pool.query('SELECT id, image, active, price, sku FROM products WHERE id = ANY($1::int[])', [o.items.map(i => i.product_id)]),
      !req.user.desk_guest && o.details?.payment==='online' ? orderLinks.customerPanel(pool,o) : null,
    ]);
    o.checkoutLink = checkoutLink;
    page(req, res, `Заказ №${o.id}`, CO.orderPage({ o, products, isNew: req.query.new === '1' && orderStatus(o) === 'new' }));
  }));
  // Берём актуальную цену. Недоступные и заменённые позиции пропускаем.
  app.post('/app/orders/:id/repeat', auth, wrap(async (req, res) => {
    const o = (await pool.query('SELECT * FROM orders WHERE id=$1 AND user_id=$2', [toInt(req.params.id), req.user.id])).rows[0];
    if (!o) return res.redirect('/app/orders');
    let added = 0;
    const original = o.items.filter(i => i.qty > (i.offerGiftQty || 0));
    for (const i of original) {
      const [p] = (await pool.query('SELECT id,sku FROM products WHERE id=$1 AND active AND price>0', [i.product_id])).rows;
      if (!p || (i.sku && i.sku !== p.sku)) continue;
      const max = 999;
      await pool.query(`INSERT INTO cart_items (user_id, product_id, qty) VALUES ($1,$2,$3)
      ON CONFLICT (user_id, product_id) DO UPDATE SET qty=GREATEST(cart_items.qty, EXCLUDED.qty), selected=true`, [req.user.id, i.product_id, Math.min(i.qty - (i.offerGiftQty || 0), max)]);
      added++;
    }
    flash(req, added ? 'ok' : 'error', added ? (added < original.length ? `Добавили в корзину ${added} из ${original.length} — остальные позиции недоступны для повтора` : 'Товары из заказа в корзине') : 'Товаров из этого заказа сейчас нет в наличии');
    res.redirect('/app/cart');
  }));
  app.get('/app/order', auth, (req, res) => res.redirect('/app/checkout'));

  app.post('/app/order', auth, wrap(async (req, res) => {
    const snapshot = readCheckoutKey(req.body.checkout_key);
    if (!snapshot) return res.redirect('/app/checkout');

    const wantPts = req.body.use_points ? toInt(req.body.points) || 0 : 0;
    const result = await placeOrder({ user: req.user, ...snapshot, body: req.body, wantPts });
    if (result.previousId) return res.redirect(`/app/orders/${result.previousId}?new=1`);
    if (result.verify) return verifyLoginPhone(req, res);
    if (result.refresh) {
      // Не переносим индекс пункта на другой адрес после перестановки списка.
      return renderCheckout(req, res, { ...req.body, point: '' },
        ['Условия заказа изменились. Проверьте способ получения, адрес, дату, оплату и итоговую сумму. Подтвердите заказ ещё раз.']);
    }
    if (result.invalid) return renderCheckout(req, res, req.body, result.errors);
    if (result.cartError) {
      flash(req, 'error', result.cartError);
      return res.redirect('/app/cart');
    }
    const { order, items, total } = result;
    const { comment } = order;
    notifyManagers(`Новый заказ №${order.id} от ${req.user.name} (${req.user.phone}), ${req.user.city || ''}\n` +
      items.map(i => `${i.name} × ${i.qty}`).join('\n') + `\nСумма ${total} ₽, баллами ${order.points_used}\n` + CO.detailsText(order) +
      (comment ? `\nКомментарий: ${comment}` : ''), order);
    res.redirect(`/app/orders/${order.id}?new=1`);
  }));
};
