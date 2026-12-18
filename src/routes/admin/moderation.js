const V = require('../../views');
const A = require('../../adminViews');
const { admin, wrap } = require('../../http/access');
const { pool } = require('../../db');
const { adminPage, counts } = require('../../http/admin');
const { toInt, clean } = require('../../input');
const { inTx } = require('../../db/transaction');
const { award, RULES } = require('../../points');
const { flash } = require('../../http/pages');

module.exports = function register(app) {
  app.get('/admin/reviews', admin, wrap(async (req, res) => {
    const status = V.REVIEW_STATUS[req.query.status] ? req.query.status : null;
    const list = (await pool.query(
      `SELECT r.*, u.name, u.kennel, p.brand || ' ' || p.name AS product
     FROM reviews r JOIN users u ON u.id=r.user_id LEFT JOIN products p ON p.id=r.product_id
     WHERE ($1::text IS NULL OR r.status=$1) ORDER BY (r.status='pending') DESC, r.id DESC LIMIT 300`, [status])).rows;
    adminPage(req, res, 'Отзывы', A.reviews({ list, counts: await counts(), status }));
  }));

  app.post('/admin/reviews/:id', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id);
    await inTx(async (db) => {
      const r = (await db.query('SELECT * FROM reviews WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!r) return;
      if (req.body.action === 'reopen') {
        // Отменить решение: вернуть отзыв на проверку и снять начисленные за него баллы.
        if (r.status === 'pending') return;
        await db.query(`DELETE FROM points WHERE reason='review' AND ref_type='review' AND ref_id=$1`, [id]);
        await db.query(`UPDATE reviews SET status='pending', reject_reason=NULL, reviewed_at=NULL WHERE id=$1`, [id]);
        return;
      }
      if (r.status !== 'pending') return;
      if (req.body.action === 'accept') {
        await db.query(`UPDATE reviews SET status='accepted', erid=$2, reviewed_at=now() WHERE id=$1`, [id, clean(req.body.erid, 100)]);
        await award(db, {
          userId: r.user_id, amount: r.kind === 'video' ? RULES.reviewVideo : RULES.reviewText,
          reason: 'review', refType: 'review', refId: id, comment: r.url, createdBy: req.user.id,
        });
      } else if (req.body.action === 'reject') {
        await db.query(`UPDATE reviews SET status='rejected', reject_reason=$2, reviewed_at=now() WHERE id=$1`, [id, clean(req.body.reason, 300)]);
      }
    });
    res.redirect(req.get('Referer') || '/admin');
  }));

  app.get('/admin/litters', admin, wrap(async (req, res) => {
    const status = V.LITTER_STATUS[req.query.status] ? req.query.status : null;
    const list = (await pool.query(
      `SELECT l.*, u.name, u.kennel FROM litters l JOIN users u ON u.id=l.user_id
     WHERE ($1::text IS NULL OR l.status=$1) ORDER BY (l.status='pending') DESC, l.id DESC LIMIT 300`, [status])).rows;
    adminPage(req, res, 'Помёты', A.litters({ list, counts: await counts(), status }));
  }));

  app.post('/admin/litters/:id', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id);
    const a = req.body.action;
    if (a === 'confirm') await pool.query(`UPDATE litters SET status='confirmed' WHERE id=$1 AND status='pending'`, [id]);
    if (a === 'reject') await pool.query(`UPDATE litters SET status='rejected', note=$2 WHERE id=$1 AND status='pending'`, [id, clean(req.body.note, 300)]);
    if (a === 'attach') {
      const orderId = toInt(req.body.order_id);
      const ok = orderId && (await pool.query(
        'SELECT 1 FROM orders o JOIN litters l ON l.user_id=o.user_id WHERE o.id=$1 AND l.id=$2', [orderId, id])).rowCount;
      if (!ok) flash(req, 'error', 'Заказ не найден или принадлежит другому заводчику');
      else await pool.query('UPDATE litters SET order_id=$2 WHERE id=$1', [id, orderId]);
    }
    res.redirect(req.get('Referer') || '/admin');
  }));
};
