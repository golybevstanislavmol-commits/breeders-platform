const { pool } = require('../db');

async function cartMap(userId) {
  const { rows } = await pool.query(`SELECT c.product_id, c.qty FROM cart_items c JOIN products p ON p.id=c.product_id
    WHERE c.user_id=$1 AND p.active AND p.price>0`, [userId]); // в счётчике — только то, что можно заказать
  return new Map(rows.map(r => [r.product_id, r.qty]));
}

async function cartRows(userId) {
  const { rows } = await pool.query(
    `SELECT p.*, c.qty, c.selected FROM cart_items c JOIN products p ON p.id=c.product_id
     WHERE c.user_id=$1 ORDER BY c.added_at, p.id`, [userId]);
  return { items: rows.filter(p => p.active && p.price > 0), out: rows.filter(p => !(p.active && p.price > 0)) };
}

module.exports = { cartMap, cartRows };
