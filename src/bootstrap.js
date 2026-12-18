const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { normPhone } = require('./input');
const { passwordError } = require('./password');
const { pool } = require('./db');
const { inTx } = require('./db/transaction');

// Настройки запуска нужны только для создания учётной записи. Существующий
// пароль и права пользователя нельзя переопределять при перезапуске.
async function ensureAdmin(env = process.env) {
  const phone = normPhone(env.ADMIN_PHONE);
  const password = env.ADMIN_PASSWORD;
  if (!env.ADMIN_PHONE && !password) return;
  if (!phone || !password) throw Error('Проверьте ADMIN_PHONE и ADMIN_PASSWORD');
  const existing = async db => {
    const { rows } = await db.query(
      `SELECT is_admin, desk_guest, phone FROM users
       WHERE phone IN ($1,$2) OR id IN (SELECT uid FROM verified_phones WHERE phone=$1)`,
      [phone, phone.slice(1)]);
    if (!rows.length) return false;
    if (rows.length === 1 && rows[0].is_admin && !rows[0].desk_guest && rows[0].phone === phone) return true;
    throw Error('ADMIN_PHONE уже занят. Автоматическое назначение прав администратора запрещено.');
  };
  if (await existing(pool)) return;
  const invalid = passwordError(password);
  if (invalid) throw Error('ADMIN_PASSWORD. ' + invalid);
  const hash = await bcrypt.hash(password, 10);
  await inTx(async db => {
    // В другом экземпляре могли подтвердить дополнительный телефон или завести
    // гостя без плюса. Берём те же блокировки, что phones.js и deskData.js.
    await db.query('SELECT pg_advisory_xact_lock(915337)');
    await db.query('SELECT pg_advisory_xact_lock(915341)');
    if (await existing(db)) return;
    const result = await db.query(
      `INSERT INTO users (phone, password_hash, name, is_admin, role, referral_code)
       VALUES ($1,$2,'Администратор',true,'admin',$3)
       ON CONFLICT (phone) DO NOTHING`,
      [phone, hash, 'ADM' + crypto.randomBytes(3).toString('hex').toUpperCase()]);
    if (!result.rowCount && !await existing(db)) throw Error('Не удалось создать администратора');
  });
}

module.exports = { ensureAdmin };
