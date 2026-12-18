const V = require('../../views');
const A = require('../../adminViews');
const CO = require('../../checkout');
const FEED = require('../../feed');
const { admin, wrap } = require('../../http/access');
const { pool } = require('../../db');
const { adminPage, counts } = require('../../http/admin');
const { html } = require('../../html');
const { clean } = require('../../input');
const { token } = require('../../manager');
const { change } = require('../../orderFlow');
const { inTx } = require('../../db/transaction');
const { flash } = require('../../http/pages');
const { checkoutConfig } = require('../../services/checkoutConfig');

module.exports = function register(app) {
  app.get('/admin/orders', admin, wrap(async (req, res) => {
    const status = typeof req.query.status === 'string' && Object.hasOwn(V.ORDER_STATUS, req.query.status) ? req.query.status : null;
    const list = (await pool.query(
      `SELECT o.*, u.name, u.phone, u.city, ut.state AS exchange,
       (SELECT sum(puppies) FROM litters l WHERE l.order_id=o.id)::int AS litters
     FROM orders o JOIN users u ON u.id=o.user_id
     LEFT JOIN ut_orders ut ON ut.order_id=o.id
     WHERE ($1::text IS NULL OR o.status=$1) ORDER BY o.id DESC LIMIT 300`, [status])).rows;
    adminPage(req, res, 'Заказы', A.orders({ list, counts: await counts(), status, token:token(req) }));
  }));

  app.post('/admin/orders/:id', admin, wrap(async (req, res) => {
    const { status, from, token: submitted } = req.body || {};
    if (!submitted || submitted !== req.session.staffToken) return res.sendStatus(403);
    if (!/^[1-9]\d{0,9}$/.test(req.params.id) || +req.params.id > 2147483647) return res.sendStatus(404);
    if (typeof status !== 'string' || !Object.hasOwn(V.ORDER_STATUS, status) ||
        typeof from !== 'string' || req.body.total != null ||
        ['note','manager_note'].some(k => req.body[k] != null &&
          (typeof req.body[k] !== 'string' || req.body[k].includes('\0')))) {
      return res.status(400).send('Проверьте поля и обновите форму заказа.');
    }
    const id = +req.params.id;
    const result = await inTx(async (db) => {
      const { rows } = await db.query('SELECT * FROM orders WHERE id=$1 FOR UPDATE', [id]);
      const o = rows[0];
      if (!o) return { error:'Заказ не найден.', code:404 };
      if (from !== o.status) return { error:'Статус изменился. Откройте заказ заново.' };
      if ((req.body.edit_revision ?? '0') !== String(o.edit_revision)) return { error:'Заказ изменён. Сверьте данные перед сменой статуса.' };
      const cancelReason = status === 'cancelled' ? clean(req.body.note,1000) : null;
      const { error, queued } = await change(db, o, {
        status, actor: req.user.id, cancelReason,
        managerNote: req.body.manager_note == null ? o.manager_note : clean(req.body.manager_note, 500),
      });
      if (error) return { error };
      if (queued || o.status !== status) {
        await db.query(
          'INSERT INTO order_events(order_id,actor,from_status,status,note) VALUES($1,$2,$3,$4,$5)',
          [id, req.user.id, o.status, queued ? o.status : status, queued ? queued + '\n' + cancelReason : cancelReason]);
      }
      return { queued };
    });
    if (result.error) {
      res.status(result.code || 409);
      return adminPage(req, res, 'Заказ не изменён', html`<section class="panel">
        <h1>Заказ № ${id} не изменён</h1><p>${result.error}</p>
        ${!result.code && html`<a class="btn small" href="/admin/desk/${id}">Открыть заказ</a>`}
        <a class="btn small ghost" href="/admin/orders">К списку заказов</a>
      </section>`);
    }
    flash(req, result.queued ? 'info' : 'ok', result.queued || `Заказ №${id} обновлён`);
    res.redirect(303, result.queued ? '/admin/onec/orders/' + id : '/admin/orders');
  }));

  app.get('/admin/checkout', admin, wrap(async (req, res) => {
    adminPage(req, res, 'Доставка и оплата', CO.adminSettings({ cfg: await checkoutConfig() }));
  }));
  app.post('/admin/checkout', admin, wrap(async (req, res) => {
    await FEED.setSetting('checkout', JSON.stringify(CO.configFromForm(req.body)));
    flash(req, 'ok', 'Настройки оформления сохранены');
    res.redirect('/admin/checkout');
  }));
};
