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
const { isStaff, normalizeLogin } = require('../department');
const { requiresSms, loginAttempt, clearAttempts, issueCode, consumeCode,
  consumeRegistration, registrationWindowMs } = require('../authSecurity');

const invalidCode = 'Проверьте код. После пяти попыток или через 5 минут понадобится новый код.';
const confirmAgain = 'Срок подтверждения истёк. Подтвердите номер ещё раз.';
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
  if (isStaff(user)) req.session.staffEpoch = user.staff_epoch;
  if (user.staff_login) return;
  if (tg) TGA.markTg(req, tgId);
  if (tgPending) await TGA.linkLogin(user.id, tgPending, user.access_epoch)
    .catch(() => console.error('Не удалось привязать вход через Telegram'));
}

async function createMember(req, phone, sms) {
  const b = req.body;
  const ref = clean(b.ref || req.session.ref, 20)?.toUpperCase();
  return inTx(async db => {
    if (sms && !await consumeRegistration(db, req)) return null;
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
    V.authForm({ mode: 'login', token: req.session.authToken,
      review:req.club&&require('../config').iamEnabled()?require('../services/v2/reviewLogin').hint(req.query.review):null })));
  app.post('/login', protect, wrap(async (req, res) => {
    // У сотрудников без телефона отдельный идентификатор. Цифры в логине
    // никогда не подставляются в поиск по номеру, лимит общий для всех регистров.
    const input = typeof req.body.phone === 'string' ? req.body.phone.trim() : '';
    const login = normalizeLogin(input);
    const phone = /^[+\d\s().-]+$/.test(input) ? normPhone(input) : null;
    const attempt = await loginAttempt(login ? 'staff:' + login : phone, req.ip);
    if (!attempt) {
      flash(req, 'error', 'Слишком много попыток входа. Попробуйте через 15 минут.');
      return res.redirect('/login');
    }
    const { rows: [user] } = login
      ? await pool.query('SELECT * FROM users WHERE staff_login=$1 AND phone IS NULL', [login])
      : await pool.query('SELECT * FROM users WHERE phone=$1 AND staff_login IS NULL', [phone]);
    const allowed = user && !user.home_closed_at && !user.desk_guest && user.password_hash !== '!' &&
      (login ? isStaff(user) : user.role !== 'staff_disabled');
    const valid = await bcrypt.compare(typeof req.body.password === 'string' ? req.body.password : '',
      allowed ? user.password_hash : dummyHash);
    if (!allowed || !valid || (req.club && phone && await require('../services/v2/identity').phoneBlocked(pool,phone))) {
      flash(req, 'error', 'Неверный телефон, логин или пароль');
      return res.redirect('/login');
    }
    await pool.query('DELETE FROM login_attempts WHERE id=$1', [attempt]);
    const to = req.session.tgTo === '/admin' && !user.is_admin ? '/app' : req.session.tgTo;
    const order = req.session.afterLoginOrder;
    const club = req.club && require('../services/v2/iam');
    const context = club && club.loginContext(req.session, user);
    if (club && !isStaff(user) && !user.is_admin) {
      await inTx(async db=>{
        if (!await require('../services/v2/identity').afterPassword(db,user,context.iamProof)) delete context.iamProof;
        await club.restoreLegacy(db,user);
      });
    }
    await signIn(req, user);
    if (club) Object.assign(req.session, context);
    if (order?.until > Date.now()) {
      if (order.admin && user.is_admin) return res.redirect(order.id ? '/admin/desk/' + order.id : '/admin/desk');
      if (!order.admin && isStaff(user)) return res.redirect('/manager/orders/' + order.id);
    }
    if (club && user.is_admin) return res.redirect('/admin/iam-sms');
    if (club && isStaff(user)) return res.redirect(await require('../services/v2/crm').startPath(pool,user.id));
    if (isStaff(user)) return res.redirect('/manager/orders');
    res.redirect(to || (user.is_admin ? '/admin' : '/app'));
  }));
  app.post('/logout', wrap(async (req, res) => {
    const fromTg = req.session.tg;
    if (fromTg && req.user) await pool.query('UPDATE users SET tg_user_id=NULL, tg_auto=false WHERE id=$1', [req.user.id]);
    req.session.destroy(() => res.redirect(fromTg ? '/tg' : '/'));
  }));

  if (require('../config').iamEnabled()) return;
  for (const mode of ['register', 'recover']) {
    const url = '/' + mode;
    const registration = mode === 'register';
    const pending = req => req.session.authSMS?.purpose === mode ? req.session.authSMS : null;
    function render(req, res, values = {}, error) {
      const sms = !registration || requiresSms();
      if (error) flash(req, 'error', error);
      const challenge = !registration && req.method === 'GET' && req.query.change ? null : pending(req);
      page(req, res, titles[mode], V.authForm({ mode, sms, values, unavailable: sms && !phones.enabled(),
        challengeId: challenge?.id, verified: !!challenge?.verifiedAt,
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
      const challenge = pending(req);
      if (registration && sms && b.action === 'change') {
        if (challenge && b.challengeId === String(challenge.id)) {
          await pool.query(`UPDATE phone_challenges SET digest=NULL, registration_verified_at=NULL
            WHERE id=$1 AND sid=$2 AND purpose='register'`, [challenge.id, phones.hash(req.sessionID)]);
          delete req.session.authSMS;
        }
        return res.redirect(url);
      }
      if (sms && (b.action === 'send' || b.action === 'resend')) {
        if (challenge?.verifiedAt) return res.redirect(url);
        const phone = b.action === 'resend' ? challenge?.phone : normPhone(b.phone);
        if (!phones.mobile(phone)) return fail('Укажите российский мобильный номер +7 9…');
        if (b.action === 'send' && !b.consent) return fail('Нужно согласие на обработку персональных данных');
        const result = await issueCode({ purpose: mode, phone, ip: req.ip, sessionId: req.sessionID, deliver });
        if (result.error) return fail(result.error);
        req.session.authSMS = result.challenge;
        return res.redirect(url);
      }
      const phone = sms ? challenge?.phone : normPhone(b.phone);
      if (sms && (!phone || (b.phone && phone !== normPhone(b.phone)))) {
        return fail(b.action === 'complete' ? confirmAgain : 'Сначала запросите код на ваш номер.');
      }
      if (!phone) return fail('Проверьте номер телефона');
      if (sms && registration) {
        if (b.action === 'verify') {
          if (challenge.verifiedAt) return res.redirect(url);
          const proof = await inTx(db => consumeCode(db, mode, req));
          if (!proof) return fail(invalidCode);
          const verifiedAt = proof.registration_verified_at.getTime();
          req.session.authSMS = { ...challenge, verifiedAt, until: verifiedAt + registrationWindowMs };
          return res.redirect(url);
        }
        if (b.action !== 'complete' || !challenge.verifiedAt || b.registrationId !== String(challenge.id)) {
          return render(req, res, {}, 'Продолжите регистрацию с текущего шага.');
        }
      }
      if (!registration && b.action !== 'verify') return fail('Сначала запросите код на ваш номер.');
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
      if (!user) {
        if (sms) delete req.session.authSMS;
        return fail(user === null ? confirmAgain : 'Этот телефон уже зарегистрирован — войдите');
      }
      await signIn(req, user);
      if (sms && challenge.verifiedAt + 1800000 > Date.now()) {
        req.session.proven = [phone];
        req.session.phoneProof = user.id;
        req.session.phoneUntil = challenge.verifiedAt + 1800000;
      }
      flash(req, 'ok', 'Добро пожаловать! Ваш кабинет готов.');
      res.redirect('/app');
    }));
  }
};
