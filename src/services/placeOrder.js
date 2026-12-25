const CO = require('../checkout');
const { applyDelivery } = require('../delivery/ticket');
const { requiresSms } = require('../authSecurity');
const { inTx } = require('../db/transaction');
const { balance, loyalty, maxRedeem, award } = require('../points');
const { addressBook, saveAddress } = require('./addresses');
const { checkoutConfig, checkoutRevision, cartRevision } = require('./checkoutConfig');
const offers = require('../productOffers');
const redemption = require('../../public/deskRedemption');

// Вся покупка, включая баллы и адрес, фиксируется одной транзакцией.
function placeOrder({ user, key, revision, expectedCart, body, wantPts }) {
  return inTx(async (db) => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [user.id]);
    if (key) {
      const previous = await db.query('SELECT id FROM orders WHERE user_id=$1 AND checkout_key=$2', [user.id, key]);
      if (previous.rowCount) return { previousId: previous.rows[0].id };
    }
    // У старых форм нет снимка условий. Повтор уже созданного заказа обработан выше.
    if (!key || !revision || !expectedCart) return { refresh: true };
    if (requiresSms() && !(await db.query('SELECT FROM verified_phones WHERE uid=$1 AND phone=$2 FOR SHARE', [user.id, user.phone])).rowCount) {
      return { verify: true };
    }
    const { rows: cart } = await db.query(
      `SELECT p.*, c.qty FROM cart_items c JOIN products p ON p.id=c.product_id
       WHERE c.user_id=$1 AND c.selected AND p.active AND p.price>0 ORDER BY p.id FOR UPDATE OF c FOR SHARE OF p`, [user.id]);
    if (!cart.length) return { cartError: 'Корзина пуста' };
    const { tier } = await loyalty(db, user);
    const rules = await offers.active(db, { channel: 'shop', userId: user.id, tierId: tier.id, lock: true });
    const pricing = offers.calculate(cart, rules);
    if (expectedCart !== cartRevision(cart, key, user.id, pricing)) {
      return { cartError: 'Состав корзины или цены изменились. Проверьте товары и акции перед оформлением.' };
    }
    const items = offers.orderItems(pricing.items);
    const cfg = await checkoutConfig(db);
    const saved = await addressBook(user, db);
    const expectedGoods = body.expected_goods;
    if (revision !== checkoutRevision(cfg, key, saved)) return { refresh: true };
    const { details, addrOp, comment, errors } = CO.parseCheckout(body, cfg, user, saved);
    if (errors.length) return { invalid: true, errors };
    if (pricing.offer) details.offer = pricing.offer;
    // Остаток носит справочный характер. Количество подтверждает менеджер.
    const total = require('../money').totalFor(items);
    if (expectedGoods != null && Number(expectedGoods) !== require('../money').cents(total)) return { cartError: "Стоимость товаров изменилась. Проверьте корзину." };
    const deliveryError = applyDelivery(cfg, details, body, total, user.id);
    if (deliveryError) return { invalid: true, errors: [deliveryError] };
    const bal = await balance(db, user.id);
    const used = Math.max(0, Math.min(wantPts, bal, maxRedeem(total, tier)));
    if (pricing.offer && used && !redemption.fits(items, total, used)) {
      const alternative = redemption.suggest(items, total, used - 1);
      return { invalid: true, errors: [alternative
        ? `Не удалось распределить баллы между товарами акции. Укажите ${alternative} баллов или меньше.`
        : 'Для этого набора оформите заказ без списания баллов.'] };
    }
    if (details.payment==='online' && process.env.SBER_ORDER_LINKS==='1') details.sberLink=true;
    const { rows } = await db.query(
      `INSERT INTO orders (user_id, items, address, comment, total, points_used, details, checkout_key) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [user.id, JSON.stringify(items), details.address, comment, total, used, JSON.stringify(details), key]);
    await require('../onec/intake').record(db,rows[0]);
    if (used) await award(db, { userId: user.id, amount: -used, reason: 'redeem', refType: 'order', refId: rows[0].id, comment: `Заказ №${rows[0].id}` });
    // из корзины убираем только заказанное, неотмеченные товары остаются
    await db.query('DELETE FROM cart_items WHERE user_id=$1 AND product_id = ANY($2::int[])', [user.id, cart.map(i => i.id)]);
    // первый указанный адрес запоминаем в профиле, чтобы не вводить его снова
    if (details.method === 'courier') await db.query('UPDATE users SET address=$2 WHERE id=$1 AND address IS NULL', [user.id, details.address]);
    await saveAddress(db, user.id, addrOp);
    await require('../adminOrderAlerts').enqueue(db,rows[0].id,{kind:'new',source:'С сайта'});
    return { order: rows[0], items, total };
  });
}

module.exports = { placeOrder };
