const { randomInt, createHmac, timingSafeEqual } = require('node:crypto');
const { pool } = require('./db');
const { inTx } = require('./db/transaction');
const { sessionSecret } = require('./config');
const { hash, smsAllowed, enabled } = require('./phones');

// Незащищённая регистрация остаётся только для локального стенда без SMSC.
function requiresSms(env = process.env) {
  return env.NODE_ENV === 'production' || !!(env.RAILWAY_ENVIRONMENT_ID || env.SMSC_LOGIN || env.SMSC_PASSWORD);
}

const loginKey = v => createHmac('sha256', sessionSecret(process.env)).update('login:' + v).digest('hex');

// Резервируем попытку до bcrypt, чтобы параллельные запросы учитывались сразу.
// До 10 ошибок на номер и 40 с адреса за скользящие 15 минут.
function loginAttempt(phone, ip) {
  const account = loginKey(phone || 'invalid:' + ip);
  const network = loginKey(ip);
  return inTx(async db => {
    await db.query('SELECT pg_advisory_xact_lock(915338)');
    await db.query("DELETE FROM login_attempts WHERE created < now()-interval '15 minutes'");
    const { rows } = await db.query(`INSERT INTO login_attempts(account,network)
      SELECT $1,$2 WHERE (SELECT count(*) FROM login_attempts WHERE account=$1)<10
        AND (SELECT count(*) FROM login_attempts WHERE network=$2)<40
      RETURNING id`, [account, network]);
    return rows[0]?.id;
  });
}

// Владелец уже подтвердил входной номер. Ошибки до смены пароля не должны
// блокировать первый вход с новым паролем.
function clearAttempts(db, phone) {
  return db.query('DELETE FROM login_attempts WHERE account=$1', [loginKey(phone)]);
}

// Восстановление только по подтверждённому номеру входа. Дополнительные телефоны
// могут принадлежать другим людям даже в одной группе старых заказов.
const eligible = `SELECT u.id,u.access_epoch FROM users u
  JOIN verified_phones v ON v.uid=u.id AND v.phone=u.phone
  WHERE u.phone=$1 AND NOT u.desk_guest AND NOT u.is_admin AND u.role='breeder'`;
const digest = (id, sid, purpose, phone, code) => hash([id, sid, purpose, phone, code].join(':'));

async function issueCode({ purpose, phone, ip, sessionId, deliver }) {
  if (!enabled()) return { error: 'Сейчас отправка СМС недоступна. Попробуйте позже.' };
  const code = String(randomInt(100000, 1000000));
  const sid = hash(sessionId);
  const result = await inTx(async db => {
    if (!await smsAllowed(db, phone, null, ip)) return null;
    const owner = purpose === 'recover' ? (await db.query(eligible, [phone])).rows[0] : null;
    const allowed = purpose === 'recover' ? !!owner : !(await db.query(`SELECT FROM users WHERE phone=$1
      UNION ALL SELECT FROM verified_phones WHERE phone=$1`, [phone])).rowCount;
    await db.query('UPDATE phone_challenges SET digest=NULL WHERE phone=$1 AND purpose=$2', [phone, purpose]);
    const { rows: [challenge] } = await db.query(`INSERT INTO phone_challenges(uid,phone,sid,ip,purpose,access_epoch)
      VALUES($1,$2,$3,$4,$5,$6) RETURNING id`, [owner?.id, phone, sid, hash(ip), purpose, owner?.access_epoch]);
    if (allowed) {
      await db.query('UPDATE phone_challenges SET digest=$1 WHERE id=$2',
        [digest(challenge.id, sid, purpose, phone, code), challenge.id]);
    }
    return { id: challenge.id, allowed };
  });
  if (!result) return { error: 'Подождите минуту между отправками. Если исчерпан дневной лимит, попробуйте завтра.' };
  // Одинаковая форма и лимиты для существующих и неизвестных номеров.
  if (result.allowed && !await deliver(phone, code, purpose).catch(() => false)) {
    await pool.query('UPDATE phone_challenges SET digest=NULL WHERE id=$1', [result.id]);
    return { error: 'Не удалось отправить СМС. Попробуйте позже.' };
  }
  return { challenge: { id: result.id, purpose, phone, until: Date.now() + 300_000 } };
}

const registrationWindowMs = 60 * 60 * 1000;

// Код гасим при проверке. Для регистрации дальше действует только подтверждение
// номера, для восстановления пароль меняется в той же транзакции.
// Неверный код возвращает null без исключения, чтобы попытка не откатилась.
async function consumeCode(db, purpose, req) {
  const challenge = req.session.authSMS;
  if (!challenge || challenge.purpose !== purpose || !enabled()) return null;
  const sid = hash(req.sessionID);
  const { rows: [r] } = await db.query(`UPDATE phone_challenges SET attempts=attempts+1
    WHERE id=$1 AND sid=$2 AND purpose=$3 AND phone=$4 AND digest IS NOT NULL AND attempts<5
    AND created>now()-interval '5 minutes' RETURNING *`, [challenge.id, sid, purpose, challenge.phone]);
  const code = req.body.code;
  if (!r || typeof code !== 'string' || !/^\d{6}$/.test(code) ||
      !timingSafeEqual(Buffer.from(r.digest), Buffer.from(digest(r.id, sid, purpose, r.phone, code)))) return null;
  if (purpose === 'register') {
    const { rows: [proof] } = await db.query(`UPDATE phone_challenges
      SET digest=NULL, registration_verified_at=now() WHERE id=$1 RETURNING registration_verified_at`, [r.id]);
    return proof;
  }
  await db.query('UPDATE phone_challenges SET digest=NULL WHERE id=$1', [r.id]);
  if (purpose === 'recover') {
    const current = (await db.query(eligible + ' FOR UPDATE OF u,v', [r.phone])).rows[0];
    if (!current || current.id !== r.uid || current.access_epoch !== r.access_epoch) return null;
  }
  return r;
}

// Привязка анкеты к конкретному подтверждению защищает от отправки из старой
// вкладки после смены номера. Гасим подтверждение при создании пользователя.
async function consumeRegistration(db, req) {
  const c = req.session.authSMS;
  if (c?.purpose !== 'register' || !c.verifiedAt || req.body.registrationId !== String(c.id)) return false;
  const result = await db.query(`UPDATE phone_challenges SET registration_verified_at=NULL
    WHERE id=$1 AND sid=$2 AND phone=$3 AND purpose='register' AND digest IS NULL
      AND registration_verified_at > now() - $4 * interval '1 millisecond'`,
    [c.id, hash(req.sessionID), c.phone, registrationWindowMs]);
  return result.rowCount === 1;
}

module.exports = { requiresSms, loginAttempt, clearAttempts, issueCode, consumeCode, consumeRegistration, registrationWindowMs };
