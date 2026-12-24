const A = require('../../adminViews');
const { orderStatusSql } = require('../../orderStatus');
const { admin, wrap } = require('../../http/access');
const { adminPage, counts } = require('../../http/admin');
const { pool } = require('../../db');

module.exports = function register(app) {
  app.get('/admin/export', admin, wrap(async (req, res) => adminPage(req, res, 'Выгрузка', A.exportPage({ counts: await counts() }))));

  function csv(res, name, rows) {
    const cell = (v) => {
      if (v === null || v === undefined) return '';
      let s = v instanceof Date ? v.toISOString().slice(0, 19).replace('T', ' ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
      if (/^[=+\-@]/.test(s)) s = "'" + s; // защита от формул в Excel
      return /[";\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const cols = rows[0] ? Object.keys(rows[0]) : [];
    const body = [cols.join(';'), ...rows.map(r => cols.map(c => cell(r[c])).join(';'))].join('\r\n');
    res.set('Content-Type', 'text/csv; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="${name}"`);
    res.send('﻿' + body);
  }
  app.get('/admin/export/users.csv', admin, wrap(async (req, res) => csv(res, 'users.csv', (await pool.query(
    `SELECT u.id, u.name, u.phone, u.email, u.city, u.kennel, u.breeds, u.social_tg, u.social_vk, u.social_inst, u.social_other, u.followers,
     u.source, u.referred_by, u.created_at, (SELECT COALESCE(sum(amount),0) FROM points p WHERE p.user_id=u.id)::int AS balance
   FROM users u ORDER BY u.id`)).rows)));
  app.get('/admin/export/orders.csv', admin, wrap(async (req, res) => csv(res, 'orders.csv', (await pool.query(
    `SELECT o.id, o.created_at, u.name, u.phone, o.items, o.address, o.total, o.points_used, ${orderStatusSql('o')} AS status, o.comment, o.manager_note
   FROM orders o JOIN users u ON u.id=o.user_id ORDER BY o.id`)).rows)));
  app.get('/admin/export/points.csv', admin, wrap(async (req, res) => csv(res, 'points.csv', (await pool.query(
    `SELECT p.id, p.created_at, u.name, u.phone, p.amount, p.reason, p.ref_type, p.ref_id, p.comment
   FROM points p JOIN users u ON u.id=p.user_id ORDER BY p.id`)).rows)));
};
