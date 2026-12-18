const V = require('../views');
const { pool } = require('../db');
const { page } = require('./pages');
const { raw } = require('../html');

async function counts() {
  const { rows } = await pool.query(`SELECT
    (SELECT count(*) FROM orders WHERE status='new')::int AS orders,
    (SELECT count(*) FROM reviews WHERE status='pending')::int AS reviews,
    (SELECT count(*) FROM litters WHERE status='pending')::int AS litters`);
  return rows[0];
}
const adminPage = (req, res, title, body) => page(req, res, title, raw(String(V.tgCard(req.user, { compact: true })) + String(body)), { wide: true });

module.exports = { counts, adminPage };
