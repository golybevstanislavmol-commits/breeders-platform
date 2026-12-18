const crypto = require('node:crypto');
const V = require('../views');
const bcrypt = require('bcryptjs');
const TGA = require('../tgapp');
const { page, flash } = require('../http/pages');
const { wrap, renewSession } = require('../http/access');
const { normPhone, clean, EMAIL_RE, toInt } = require('../input');
const { pool } = require('../db');
const { inTx } = require('../db/transaction');
const { award, RULES } = require('../points');
const phones = require('../phones');
const { passwordError } = require('../password');
const { requiresSms, loginAttempt, clearAttempts, issueCode, consumeCode } = require('../authSecurity');

const invalidCode = 'Проверьте код. После пяти попыток или через 5 минут понадобится новый код.';
const unavailable = 'Сейчас отправка СМС недоступна. Попробуйте позже.';
const titles = { login: 'Вход', register: 'Регистрация', recover: 'Восстановление пароля' };

// Не выдаём наличие учётной записи по быстрому ответу без bcrypt.
const dummyHash = '$2b$10$gB1nGrHNjsLVYBSlDJSZuO4d.CKVDmOjFuoI0qVQkPq2znZ3NizSC';

function protect(req, res, next) {
  res.set('Cache-Control', 'no-store');
  if (req.session.authSMS?.until <= Date.now()) delete req.session.authSMS;
  if (requiresSms()) {
    req.session.authToken ||= crypto.randomBytes(24).toString('hex');
    if (req.method === 'POST' && req.body.token !== req.session.authToken) {
      return res.status(403).send('Форма устарела. Обновите страницу и попробуйте снова.');
    }
  }
  next();
}

async function signIn(req, user) {
  const { tg, tgId, tgPending } = req.session;
  await renewSession(req);
  req.session.uid = user.id;
  req.session.accessEpoch = user.access_epoch;
  if (user.role === 'manager') req.session.staffEpoch = user.staff_epoch;
  if (tg) TGA.markTg(req, tgId);
  if (tgPending) await TGA.linkLogin(user.id, tgPending, user.access_epoch)
    .catch(() => console.error('Не удалось привязать вход через Telegram'));
}

async function createMember(req, phone, sms) {
  const b = req.body;
  const ref = clean(b.ref || req.session.ref, 20)?.toUpperCase();
  return inTx(async db => {
    if (sms && !await consumeCode(db, 'register', req)) return null;
    if ((await db.query(`SELECT FROM users WHERE phone=$1
      UNION ALL SELECT FROM verified_phones WHERE phone=$1`, [phone])).rowCount) return false;
    const inviter = ref && (await db.query('SELECT id FROM users WHERE referral_code=$1', [ref])).rows[0];
    const hash = await bcrypt.hash(b.password, 10);
    const source = clean(b.src || req.session.src, 60) || (inviter ? 'referral' : null);
    let user;
    for (let i = 0; i < 5 && !user; i++) {
      const code = crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 7);
      const r = await db.query(
        `INSERT INTO users (phone,password_hash,name,city,kennel,breeds,social_tg,social_vk,social_inst,social_other,followers,referral_code,referred_by,source,email)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) ON CONFLICT (referral_code) DO NOTHING
        RETURNING id,access_epoch,role`,
        [phone, hash, clean(b.name, 100), clean(b.city, 100), clean(b.kennel, 150), clean(b.breeds, 200),
          clean(b.social_tg), clean(b.social_vk), clean(b.social_inst), clean(b.social_other), toInt(b.followers),
          code, inviter?.id, source, clean(b.email, 200)?.toLowerCase()]);
      user = r.rows[0];
    }
    if (!user) throw Error('Не удалось создать код приглашения');
    if (sms) {
      await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,true)', [phone, user.id]);
      await clearAttempts(db, phone);
    }
    if (inviter) await award(db, { userId: user.id, amount: RULES.referralWelcome, reason: 'referral_welcome', refType: 'user', refId: inviter.id });
    return user;
  });
}

module.exports = function register(app, { deliver = phones.send } = {}) {
  app.get('/login', protect, (req, res) => page(req, res, titles.login,
    V.authForm({ mode: 'login', token: req.session.authToken })));
  app.post('/login', protect, wrap(async (req, res) => {
    const phone = normPhone(req.body.phone);
    const attempt = await loginAttempt(phone, req.ip);
    if (!attempt) {
      flash(req, 'error', 'Слишком много попыток входа. Попробуйте через 15 минут.');
      return res.redirect('/login');
    }
    const { rows: [user] } = await pool.query('SELECT * FROM users WHERE phone=$1', [phone]);
    const valid = await bcrypt.compare(String(req.body.password || ''), user && !user.desk_guest ? user.password_hash : dummyHash);
    if (!user || user.desk_guest || !valid) {
      flash(req, 'error', 'Неверный телефон или пароль');
      return res.redirect('/login');
    }
    await pool.query('DELETE FROM login_attempts WHERE id=$1', [attempt]);
    const to = req.session.tgTo === '/admin' && !user.is_admin ? '/app' : req.session.tgTo;
    await signIn(req, user);
    res.redirect(user.role === 'manager' && !user.is_admin ? '/manager' : to || (user.is_admin ? '/admin' : '/app'));
  }));
  app.post('/logout', wrap(async (req, res) => {
    const fromTg = req.session.tg;
    if (fromTg && req.user) await pool.query('UPDATE users SET tg_user_id=NULL, tg_auto=false WHERE id=$1', [req.user.id]);
    req.session.destroy(() => res.redirect(fromTg ? '/tg' : '/'));
  }));

  for (const mode of ['register', 'recover']) {
    const url = '/' + mode;
    const registration = mode === 'register';
    const pending = req => req.session.authSMS?.purpose === mode ? req.session.authSMS : null;
    function render(req, res, values = {}, error) {
      const sms = !registration || requiresSms();
      if (error) flash(req, 'error', error);
      const challenge = req.method === 'GET' && req.query.change ? null : pending(req);
      page(req, res, titles[mode], V.authForm({ mode, sms, values, unavailable: sms && !phones.enabled(),
        token: req.session.authToken, ref: req.session.ref, source: req.session.src, ending: challenge?.phone.slice(-4) }));
    }
    app.get(url, protect, (req, res) => {
      if (req.user) return res.redirect('/app');
      if (registration) {
        const ref = clean(req.query.ref, 20);
        if (ref) req.session.ref = ref;
        const src = clean(req.query.src || req.query.utm_source, 60);
        if (src) req.session.src = src;
      }
      render(req, res);
    });
    app.post(url, protect, wrap(async (req, res) => {
      if (req.user) return res.redirect('/app');
      const b = req.body;
      const fail = msg => render(req, res, b, msg);
      const sms = !registration || requiresSms();
      if (sms && !phones.enabled()) return fail(unavailable);
      if (sms && (b.action === 'send' || b.action === 'resend')) {
        const phone = b.action === 'resend' ? pending(req)?.phone : normPhone(b.phone);
        if (!phones.mobile(phone)) return fail('Укажите российский мобильный номер +7 9…');
        if (b.action === 'send' && !b.consent) return fail('Нужно согласие на обработку персональных данных');
        const result = await issueCode({ purpose: mode, phone, ip: req.ip, sessionId: req.sessionID, deliver });
        if (result.error) return fail(result.error);
        req.session.authSMS = result.challenge;
        return res.redirect(url);
      }
      const phone = sms ? pending(req)?.phone : normPhone(b.phone);
      if (sms && (!phone || b.action !== 'verify' || (b.phone && phone !== normPhone(b.phone)))) return fail('Сначала запросите код на ваш номер.');
      if (!phone) return fail('Проверьте номер телефона');
      const error = passwordError(b.password);
      if (error) return fail(error);
      if (!registration) {
        if (b.password !== b.password2) return fail('Пароли не совпадают');
        const updated = await inTx(async db => {
          const proof = await consumeCode(db, mode, req);
          if (!proof) return false;
          // Триггер смены пароля одновременно отзывает все сеансы и привязки Telegram.
          await db.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(b.password, 10), proof.uid]);
          await clearAttempts(db, proof.phone);
          return true;
        });
        if (!updated) return fail(invalidCode);
        const { tg, tgId } = req.session;
        await renewSession(req);
        if (tg) TGA.markTg(req, tgId);
        flash(req, 'ok', 'Пароль изменён. Войдите с новым паролем.');
        return res.redirect('/login');
      }
      if (!clean(b.name, 100)) return fail('Укажите имя');
      const email = clean(b.email, 200);
      if (email && !EMAIL_RE.test(email)) return fail('Проверьте адрес почты');
      if (!b.consent) return fail('Нужно согласие на обработку персональных данных');
      let user;
      try { user = await createMember(req, phone, sms); }
      catch (e) {
        if (e.code !== '23505' || !['users_phone_key','verified_phones_pkey'].includes(e.constraint)) throw e;
        user = false;
      }
      if (user === null) return fail(invalidCode);
      if (!user) return fail('Этот телефон уже зарегистрирован — войдите');
      await signIn(req, user);
      if (sms) {
        req.session.proven = [phone];
        req.session.phoneProof = user.id;
        req.session.phoneUntil = Date.now() + 1800000;
      }
      flash(req, 'ok', 'Добро пожаловать! Ваш кабинет готов.');
      res.redirect('/app');
    }));
  }
};
