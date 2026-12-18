const { inTx } = require('../db/transaction');
const { pool } = require('../db');

// Адресная книга: последние использованные сверху. При первом обращении переносим адреса
// из прошлых заказов и профиля (одной строкой — их можно поправить кнопкой «Изменить»).
async function addressBook(user, transaction) {
  if (!transaction && !user.addr_seeded) {
    await inTx(async (db) => {
      const u = (await db.query('SELECT addr_seeded FROM users WHERE id=$1 FOR UPDATE', [user.id])).rows[0];
      if (u.addr_seeded) return;
      const { rows } = await db.query(
        `SELECT address FROM orders WHERE user_id=$1 AND coalesce(details->>'method','courier')='courier'
         GROUP BY address ORDER BY max(id) ASC LIMIT 5`, [user.id]);
      const list = rows.map(r => r.address);
      if (user.address && !list.includes(user.address)) list.unshift(user.address);
      for (const [i, addr] of list.entries()) {
        await db.query(`INSERT INTO user_addresses (user_id, street, used_at) VALUES ($1,$2, now() - make_interval(mins => $3))`, [user.id, addr, list.length - i]);
      }
      await db.query('UPDATE users SET addr_seeded=true WHERE id=$1', [user.id]);
    });
    user.addr_seeded = true;
  }
  const sql = 'SELECT * FROM user_addresses WHERE user_id=$1 ORDER BY used_at DESC, id DESC LIMIT 10';
  return (await (transaction || pool).query(sql + (transaction ? ' FOR SHARE' : ''), [user.id])).rows;
}
const ADDR_COLS = ['city', 'street', 'flat', 'entrance', 'floor', 'intercom', 'note', 'label'];
async function saveAddress(db, userId, op) {
  if (!op) return;
  if (op.type === 'use') return db.query('UPDATE user_addresses SET used_at=now() WHERE id=$1 AND user_id=$2', [op.id, userId]);
  const vals = ADDR_COLS.map(k => op.a[k] || '');
  if (op.type === 'update') {
    return db.query(`UPDATE user_addresses SET ${ADDR_COLS.map((k, i) => `${k}=$${i + 3}`).join(', ')}, used_at=now() WHERE id=$1 AND user_id=$2`, [op.id, userId, ...vals]);
  }
  // новый адрес: если такой уже есть в книге — обновим его, а не задвоим
  const same = (await db.query(`SELECT id FROM user_addresses WHERE user_id=$1 AND ${ADDR_COLS.slice(0, 6).map((k, i) => `lower(${k})=lower($${i + 2})`).join(' AND ')}`, [userId, ...vals.slice(0, 6)])).rows[0];
  if (same) return db.query("UPDATE user_addresses SET note=$3, label=coalesce(nullif($4,''), label), used_at=now() WHERE id=$1 AND user_id=$2", [same.id, userId, op.a.note || '', op.a.label || '']);
  return db.query(`INSERT INTO user_addresses (user_id, ${ADDR_COLS.join(', ')}) VALUES ($1, ${ADDR_COLS.map((k, i) => `$${i + 2}`).join(', ')})`, [userId, ...vals]);
}

module.exports = { addressBook, saveAddress };
