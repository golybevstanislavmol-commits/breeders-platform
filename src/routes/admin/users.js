const { randomBytes } = require('node:crypto');
const bcrypt = require('bcryptjs');
const A = require('../../adminViews');
const staff = require('../../manager');
const { roles, rolePanel } = require('../../staffRoles');
const { normalizeLogin } = require('../../department');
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
async function createAccount(db, actor, { name, phone, role, login }, hash) {
  // Тот же порядок блокировок, что при создании администратора. У гостей
  // телефон хранится без «+», у подтверждённых дополнительных — отдельно.
  await db.query('SELECT pg_advisory_xact_lock(915337)');
  await db.query('SELECT pg_advisory_xact_lock(915341)');
  const allowed = await db.query(
    'SELECT FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',
    [actor.id, actor.access_epoch]);
  if (!allowed.rowCount) return { denied: true };
  const { rows: [existing] } = await db.query(
    `SELECT id,desk_guest FROM users WHERE staff_login=$3 OR phone IN ($1,$2) OR id IN
       (SELECT uid FROM verified_phones WHERE phone=$1) ORDER BY desk_guest,id LIMIT 1`,
    [phone, phone?.slice(1), login]);
  if (existing) return { existing };
  for (let i = 0; i < 5; i++) {
    const ref = randomBytes(4).toString('hex').toUpperCase();
    const { rows } = await db.query(
      `INSERT INTO users (phone,password_hash,name,role,referral_code,staff_login,source)
       VALUES ($1,$2,$3,$4,$5,$6,'admin') ON CONFLICT (referral_code) DO NOTHING RETURNING id`,
      [phone, hash, name, role, ref, login]);
    if (rows.length) return rows[0];
  }
  throw Error('Не удалось создать код приглашения');
}

module.exports = function register(app) {
  app.get('/admin/users', admin, wrap(async (req, res) => {
    const q = clean(req.query.q, 100);
    const role = [...roles,'admin','guest','staff_disabled'].includes(req.query.role) ? req.query.role : '';
    const phone = q && /^[+\d ().-]+$/.test(q) ? normPhone(q)?.slice(1) : null;
    const page = Math.max(1, Math.min(100000, toInt(req.query.page) || 1));
    const size = 50;
    const list = (await pool.query(
      `SELECT u.id,u.name,u.phone,u.role,u.is_admin,u.desk_guest,u.city,u.kennel,u.breeds,
       u.source,u.created_at,r.name AS referrer,u.staff_login,u.password_hash='!' AS pending_password,
       (SELECT COALESCE(sum(amount),0) FROM points p WHERE p.user_id=u.id)::int AS balance,
       (SELECT count(*) FROM orders o WHERE o.user_id=u.id)::int AS orders
     FROM users u LEFT JOIN users r ON r.id=u.referred_by
     WHERE ($1::text IS NULL OR u.name ILIKE '%'||$1||'%' OR u.phone ILIKE '%'||$1||'%'
        OR strpos(u.staff_login,lower($1))>0 OR u.kennel ILIKE '%'||$1||'%' OR u.city ILIKE '%'||$1||'%' OR u.phone IN ($2,'+'||$2))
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
    if (!roles.includes(b.role) || b.is_admin != null ||
      !Object.values(b).every(v => typeof v === 'string' && !v.includes('\0'))) return res.sendStatus(400);
    const values = { name: clean(b.name,100), phone: clean(b.phone,30), login: clean(b.staff_login,40), role: b.role };
    const fail = async (error, field, existing, status = 400) => adminPage(req, res.status(status), 'Новый пользователь',
      A.newUser({ counts: await counts(), token: staff.token(req), values, error, field, existing }));
    if (!values.name || b.name.trim().length > 100) return fail('Укажите имя до 100 символов.', 'name');
    const login = values.login ? normalizeLogin(b.staff_login) : null;
    const phone = normPhone(b.phone);
    if (values.login) {
      if (b.role === 'breeder') return fail('Для заводчика укажите телефон. Вход по логину доступен только сотрудникам.', 'login');
      if (values.phone) return fail('Выберите один способ входа. Укажите телефон или логин сотрудника.', 'phone');
      if (!login) return fail('Логин должен начинаться с латинской буквы. Допустимы 4–40 латинских букв, цифр, точек, дефисов и подчёркиваний.', 'login');
    } else if (!mobile(phone) || !/^[+\d ().-]{10,30}$/.test(b.phone)) {
      return fail(b.role === 'breeder' ? 'Укажите российский мобильный номер +7 9…' : 'Укажите телефон +7 9… или логин сотрудника.', 'phone');
    }
    const error = passwordError(b.password);
    if (error || b.password !== b.password2) return fail(error || 'Пароли не совпадают.', 'password');
    if (b.confirm !== 'yes') return fail('Проверьте данные и подтвердите согласие на создание кабинета.', 'confirm');
    const hash = await bcrypt.hash(b.password, 10);
    let result;
    try {
      result = await inTx(db => createAccount(db, req.user, { ...values, phone, login }, hash));
    } catch (e) {
      // Владелец мог закончить самостоятельную регистрацию одновременно.
      if (login && e.code === '23505' && e.constraint?.includes('staff_login')) return fail('Этот логин уже занят.', 'login', null, 409);
      if (e.code !== '23505' || e.constraint !== 'users_phone_key') throw e;
      return fail('Номер уже зарегистрирован. Проверьте список пользователей.', 'phone', null, 409);
    }
    if (result.denied) return res.sendStatus(403);
    if (result.existing && login) return fail('Этот логин уже занят. Пароль и роль сохранены без изменений.', 'login', result.existing, 409);
    if (result.existing) return fail(result.existing.desk_guest
      ? 'Этот номер уже есть у клиента без кабинета. Владелец может самостоятельно зарегистрироваться по СМС.'
      : 'Этот номер уже привязан к пользователю. Пароль и роль сохранены без изменений.', 'phone', result.existing, 409);
    flash(req, 'ok', 'Пользователь создан. Передайте пароль лично и попросите сменить его в профиле. СМС не отправлялась.');
    res.redirect(303, '/admin/users/' + result.id);
  }));

  app.get('/admin/users/:id', admin, wrap(async (req, res) => {
    res.set('X-Frame-Options', 'DENY');
    const id = toInt(req.params.id);
    const u = (await pool.query(`SELECT u.*,
      (u.desk_contact_id IS NULL OR c.disposition='customer' OR
       (c.disposition='pending' AND NOT c.suspect)) AS order_client
      FROM users u LEFT JOIN archive_contacts c ON c.id=u.desk_contact_id WHERE u.id=$1`, [id])).rows[0];
    if (!u) return res.status(404).send('Не найден');
    const access = await rolePanel(pool,req,u,staff.token);
    if (u.staff_login) return adminPage(req, res, u.name, A.staffUser({ u, access, counts:await counts(), token:staff.token(req) }));
    const history = (await pool.query(
      'SELECT p.*, a.name AS admin FROM points p LEFT JOIN users a ON a.id=p.created_by WHERE p.user_id=$1 ORDER BY p.id DESC', [id])).rows;
    const sites = (await pool.query('SELECT id, slug, title, published FROM kennel_sites WHERE user_id=$1 ORDER BY id', [id])).rows;
    const subject = u.desk_contact_id ? 'c'+u.desk_contact_id : 'u'+u.id;
    const buyer = !u.is_admin && u.role==='breeder';
    const [addresses,shopOrders] = buyer ? await Promise.all([
      require('../../services/clientAddresses').list(pool,subject),
      u.order_client && require('../../adminClientOrders').clientOrders(pool,subject),
    ]) : [[], ''];
    const staffPanel=html`${access}${buyer && await staff.assignment(pool,subject,staff.token(req))}
      ${shopOrders}
      ${require('../../managerClients').addressBook(addresses,subject)}`;
    adminPage(req, res, u.name, A.user({ u, staffPanel, balance: await balance(pool, id), history, counts: await counts(), sites, loy: await loyalty(pool, u) }));
  }));

  app.post('/admin/users/:id/first-password', admin, wrap(async (req, res) => {
    res.set('X-Frame-Options', 'DENY');
    const b = req.body;
    if (!req.session.staffToken || req.session.staffToken !== b.token) return res.sendStatus(403);
    if (!/^\d{1,9}$/.test(req.params.id) || typeof b.epoch !== 'string' || !/^\d{1,10}$/.test(b.epoch) ||
        !Object.values(b).every(v=>typeof v==='string' && !v.includes('\0'))) return res.sendStatus(400);
    const id = Number(req.params.id);
    const fail = async (status, error) => adminPage(req,res.status(status),'Пароль не изменён',html`
      <section class="panel"><h1>Пароль не изменён</h1><p role="alert">${error}</p>
        <a href="/admin/users/${id}#first-password">Вернуться к сотруднику</a>
      </section>`);
    const error = passwordError(b.password);
    if (error || b.password !== b.password2) return fail(400,error || 'Пароли не совпадают.');
    const hash = await bcrypt.hash(b.password,10);
    const changed = await inTx(async db => {
      await db.query('SELECT pg_advisory_xact_lock(915341)');
      const actor = await db.query('SELECT FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',
        [req.user.id, req.user.access_epoch]);
      if (!actor.rowCount) return false;
      const result = await db.query(`UPDATE users SET password_hash=$3
        WHERE id=$1 AND access_epoch=$2::bigint AND role IN ('manager','lead_manager')
          AND NOT is_admin AND NOT desk_guest AND staff_login IS NOT NULL AND phone IS NULL AND password_hash='!'`,
        [id,b.epoch,hash]);
      return result.rowCount === 1;
    });
    if (!changed) return fail(409,'Пароль уже задан или доступ изменён. Проверьте карточку сотрудника.');
    flash(req,'ok','Пароль задан. Передайте его сотруднику лично и попросите сменить в профиле.');
    res.redirect(303,'/admin/users/'+id);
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
