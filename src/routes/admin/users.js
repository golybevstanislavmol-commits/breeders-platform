const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const A = require('../../adminViews');
const staff = require('../../manager');
const { admin, wrap } = require('../../http/access');
const { clean, toInt, normPhone } = require('../../input');
const { mobile } = require('../../phones');
const { passwordError } = require('../../password');
const { pool } = require('../../db');
const { inTx } = require('../../db/transaction');
const { adminPage, counts } = require('../../http/admin');
const { html } = require('../../html');
const { balance, loyalty, award } = require('../../points');
const { flash } = require('../../http/pages');

// Кабинет с паролем. Только владелец подтверждает телефон по СМС.
async function createAccount(db, actor, { name, phone, role }, hash) {
  // Тот же порядок блокировок, что при создании администратора. У гостей
  // телефон хранится без «+», у подтверждённых дополнительных — отдельно.
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  await db.query('SELECT pg_advisory_xact_lock(915341)');
  const allowed = await db.query(
    'SELECT FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',
    [actor.id, actor.access_epoch]);
  if (!allowed.rowCount) return { denied: true };
  const { rows: [existing] } = await db.query(
    `SELECT id,desk_guest FROM users WHERE phone IN ($1,$2) OR id IN
       (SELECT uid FROM verified_phones WHERE phone=$1) ORDER BY desk_guest,id LIMIT 1`,
    [phone, phone.slice(1)]);
  if (existing) return { existing };
  for (let i = 0; i < 5; i++) {
    const ref = randomBytes(4).toString('hex').toUpperCase();
    const { rows } = await db.query(
      `INSERT INTO users (phone,password_hash,name,role,referral_code,source)
       VALUES ($1,$2,$3,$4,$5,'admin') ON CONFLICT (referral_code) DO NOTHING RETURNING id`,
      [phone, hash, name, role, ref]);
    if (rows.length) return rows[0];
  }
  throw Error('Не удалось создать код приглашения');
}

module.exports = function register(app) {
  app.get('/admin/users', admin, wrap(async (req, res) => {
    const q = clean(req.query.q, 100);
    const role = ['manager','breeder','admin','guest'].includes(req.query.role) ? req.query.role : '';
    const phone = q && /^[+\d ().-]+$/.test(q) ? normPhone(q)?.slice(1) : null;
    const page = Math.max(1, Math.min(100000, toInt(req.query.page) || 1));
    const size = 50;
    const list = (await pool.query(
      `SELECT u.id,u.name,u.phone,u.role,u.is_admin,u.desk_guest,u.city,u.kennel,u.breeds,
       u.source,u.created_at,r.name AS referrer,
       (SELECT COALESCE(sum(amount),0) FROM points p WHERE p.user_id=u.id)::int AS balance,
       (SELECT count(*) FROM orders o WHERE o.user_id=u.id)::int AS orders
     FROM users u LEFT JOIN users r ON r.id=u.referred_by
     WHERE ($1::text IS NULL OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%'
        OR u.kennel ILIKE '%'||$1||'%' OR u.city ILIKE '%'||$1||'%' OR u.phone IN ($2,'+'||$2))
        AND ($3='' OR $3=CASE WHEN u.is_admin THEN 'admin' WHEN u.desk_guest THEN 'guest' ELSE u.role END)
     ORDER BY u.id DESC LIMIT $4 OFFSET $5`, [q, phone, role, size+1, (page-1)*size])).rows;
    adminPage(req, res, 'Пользователи', A.users({ list: list.slice(0,size), counts: await counts(), q, role, page, more: list.length > size }));
  }));

  app.get('/admin/users/new', admin, wrap(async (req, res) => {
    res.set('X-Frame-Options', 'DENY');
    adminPage(req, res, 'Новый пользователь', A.newUser({ counts: await counts(), token: staff.token(req) }));
  }));

  app.post('/admin/users/new', admin, wrap(async (req, res) => {
    res.set('X-Frame-Options', 'DENY');
    const b = req.body;
    if (!req.session.staffToken || b.token !== req.session.staffToken) return res.sendStatus(403);
    if (!['manager','breeder'].includes(b.role) || b.is_admin != null ||
      !Object.values(b).every(v => typeof v === 'string' && !v.includes('\0'))) return res.sendStatus(400);
    const values = { name: clean(b.name,100), phone: clean(b.phone,30), role: b.role };
    const fail = async (error, field, existing, status = 400) => adminPage(req, res.status(status), 'Новый пользователь',
      A.newUser({ counts: await counts(), token: staff.token(req), values, error, field, existing }));
    if (!values.name || b.name.trim().length > 100) return fail('Укажите имя до 100 символов.', 'name');
    const phone = normPhone(b.phone);
    if (!mobile(phone) || !/^[+\d ().-]{10,30}$/.test(b.phone)) return fail('Укажите российский мобильный номер +7 9…', 'phone');
    const error = passwordError(b.password);
    if (error || b.password !== b.password2) return fail(error || 'Пароли не совпадают.', 'password');
    if (b.confirm !== 'yes') return fail('Проверьте владельца телефона и подтвердите согласие на создание кабинета.', 'confirm');
    const hash = await bcrypt.hash(b.password, 10);
    let result;
    try {
      result = await inTx(db => createAccount(db, req.user, { ...values, phone }, hash));
    } catch (e) {
      // Владелец мог закончить самостоятельную регистрацию одновременно.
      if (e.code !== '23505' || e.constraint !== 'users_phone_key') throw e;
      return fail('Номер уже зарегистрирован. Проверьте список пользователей.', 'phone', null, 409);
    }
    if (result.denied) return res.sendStatus(403);
    if (result.existing) return fail(result.existing.desk_guest
      ? 'Этот номер уже есть у клиента без кабинета. Владелец может самостоятельно зарегистрироваться по СМС.'
      : 'Этот номер уже привязан к пользователю. Пароль и роль сохранены без изменений.', 'phone', result.existing, 409);
    flash(req, 'ok', 'Пользователь создан. Передайте пароль лично и попросите сменить его в профиле. СМС не отправлялась.');
    res.redirect(303, '/admin/users/' + result.id);
  }));

  app.get('/admin/users/:id', admin, wrap(async (req, res) => {
    res.set('X-Frame-Options', 'DENY');
    const id = toInt(req.params.id);
    const u = (await pool.query('SELECT * FROM users WHERE id=$1', [id])).rows[0];
    if (!u) return res.status(404).send('Не найден');
    const history = (await pool.query(
      'SELECT p.*, a.name AS admin FROM points p LEFT JOIN users a ON a.id=p.created_by WHERE p.user_id=$1 ORDER BY p.id DESC', [id])).rows;
    const sites = (await pool.query('SELECT id, slug, title, published FROM kennel_sites WHERE user_id=$1 ORDER BY id', [id])).rows;
    adminPage(req, res, u.name, A.user({ u, staffPanel:html`${await staff.rolePanel(pool,req,u)}${!u.is_admin&&u.role==='breeder'?await staff.assignment(pool,u.desk_contact_id?'c'+u.desk_contact_id:'u'+u.id,staff.token(req)):''}`, balance: await balance(pool, id), history, counts: await counts(), sites, loy: await loyalty(pool, u) }));
  }));

  app.post('/admin/users/:id/points', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id), amount = toInt(req.body.amount), comment = clean(req.body.comment, 300);
    if (!amount || !comment) flash(req, 'error', 'Нужны сумма и комментарий');
    else {
      await award(pool, { userId: id, amount, reason: 'manual', comment, createdBy: req.user.id });
      flash(req, 'ok', 'Операция проведена');
    }
    res.redirect(`/admin/users/${id}`);
  }));

  app.post('/admin/users/:id/tier', admin, wrap(async (req, res) => {
    const id = toInt(req.params.id), tid = toInt(req.body.tier_id) || null;
    await pool.query('UPDATE users SET tier_id=(SELECT id FROM loyalty_tiers WHERE id=$2) WHERE id=$1', [id, tid]);
    flash(req, 'ok', tid ? 'Уровень закреплён' : 'Уровень снова считается автоматически');
    res.redirect(`/admin/users/${id}`);
  }));
};
