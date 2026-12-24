const V = require('../views');
const { pool } = require('../db');
const { page } = require('./pages');
const { raw } = require('../html');
const { orderStatusSql } = require('../orderStatus');

async function counts() {
  const { rows } = await pool.query(`SELECT
    (SELECT count(*) FROM orders o WHERE ${orderStatusSql('o')}='new')::int AS orders,
    (SELECT count(*) FROM reviews WHERE status='pending')::int AS reviews,
    (SELECT count(*) FROM litters WHERE status='pending')::int AS litters`);
  return rows[0];
}
const adminPage = (req, res, title, body) => page(req, res, title, raw(String(V.tgCard(req.user, { compact: true })) + String(body)), { wide: true });

module.exports = { counts, adminPage };
