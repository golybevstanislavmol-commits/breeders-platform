const { html } = require('./html');
const { actionResult } = require('./analytics');

const roleNames = {
  breeder: 'Заводчик',
  manager: 'Менеджер',
  lead_manager: 'Главный менеджер',
  staff_disabled: 'Доступ отключён',
};
const roles = ['breeder','manager','lead_manager'];
const latest = `WITH latest AS (
  SELECT DISTINCT ON(subject) a.*,${actionResult} AS state FROM analytics_actions a ORDER BY subject,id DESC
)`;

function roleChoices({ from, selected, staffLogin }) {
  const options = staffLogin ? ['manager','lead_manager','staff_disabled'] : roles;
  const hints = {
    breeder: from ? 'Доступ к работе отдела закроется. Закреплённые клиенты и сроки задач перейдут к вам.'
      : 'Личный кабинет, свой питомник и покупки.',
    staff_disabled: 'Вход по логину закроется. Клиенты и сроки задач перейдут к вам. Чтобы восстановить доступ, назначьте сотруднику рабочую роль.',
    manager: 'Работает со своими клиентами и их заказами.',
    lead_manager: 'Сам оформляет заказы, видит клиентов и заказы отдела, назначает ответственных. Возвраты и управление пользователями доступны только администратору.',
  };
  return html`<fieldset class="au-choices"><legend>${from ? 'Новая роль' : 'Роль'}</legend>
    ${options.filter(role => role !== from).map(role => html`<label class="check">
      <input type="radio" name="role" value="${role}" ${role === selected && 'checked'} required>
      <span><b>${role === 'staff_disabled' ? 'Отключить доступ' : roleNames[role]}</b>${hints[role]}</span>
    </label>`)}
  </fieldset>`;
}

async function rolePanel(db, req, u, token) {
  if (u.desk_guest || u.is_admin || !Object.hasOwn(roleNames,u.role)) return '';
  const count = ['breeder','staff_disabled'].includes(u.role) ? 0 :
    (await db.query(latest + ' SELECT count(*)::int AS n FROM latest WHERE manager=$1', [u.id])).rows[0].n;
  return html`<details class="panel" id="access" ${req.query.access==='1'?'open':''}>
    <summary>Права доступа · ${roleNames[u.role]} <span>Изменить роль</span></summary>
    ${count > 0 && html`<p>Закреплено клиентов · ${count}. При смене должности внутри отдела клиенты и задачи сохраняются.</p>`}
    <form class="form" method="post" action="/admin/users/${u.id}/staff">
      <input type="hidden" name="token" value="${token(req)}">
      <input type="hidden" name="from" value="${u.role}">
      <input type="hidden" name="epoch" value="${u.access_epoch}">
      ${roleChoices({from:u.role,staffLogin:u.staff_login})}
      <small>Все сеансы будут завершены. При следующем входе потребуется пароль. Привязка Telegram сбросится.</small>
      <label class="check"><input type="checkbox" name="confirm" value="yes" required> Подтверждаю смену прав для ${u.staff_login || u.phone}</label>
      <button class="btn">Сохранить роль</button>
    </form>
  </details>
  ${await require('./onec/managerLinks').panel(db,req,u,token)}`;
}

function registerRoles({ app, admin, wrap, flash, inTx }) {
  require('./onec/managerLinks').register({app,admin,wrap,flash,inTx});
  app.post('/admin/users/:id/staff', admin, wrap(async (req, res) => {
    const b = req.body;
    if (!b.token || b.token !== req.session.staffToken) return res.sendStatus(403);
    // В прежней форме доступны только переходы заводчик ↔ менеджер.
    const from = b.from ?? (b.role === 'manager' ? 'breeder' : b.role === 'breeder' ? 'manager' : null);
    if (!/^\d{1,9}$/.test(req.params.id) || typeof b.role !== 'string' || typeof from !== 'string' ||
        !Object.hasOwn(roleNames,b.role) || !Object.hasOwn(roleNames,from) ||
        (from === 'staff_disabled' && b.role === 'breeder') ||
        from === b.role || b.confirm !== 'yes' || b.is_admin != null ||
        (b.epoch != null && (typeof b.epoch !== 'string' || !/^\d{1,10}$/.test(b.epoch)))) return res.sendStatus(400);
    const id = Number(req.params.id);
    const ok = await inTx(async db => {
      await db.query('SELECT pg_advisory_xact_lock(915341)');
      const allowed = await db.query('SELECT FROM users WHERE id=$1 AND is_admin AND access_epoch=$2 FOR SHARE',
        [req.user.id, req.user.access_epoch]);
      if (!allowed.rowCount) return false;
      // users_revoke_changed_access отзывает сеансы, привязки и увеличивает staff_epoch.
      const changed = await db.query(`UPDATE users
        SET role=CASE WHEN $1::text='breeder' AND staff_login IS NOT NULL THEN 'staff_disabled' ELSE $1 END
        WHERE id=$2 AND NOT is_admin AND NOT desk_guest AND ($1<>'staff_disabled' OR staff_login IS NOT NULL)
        AND role=$3 AND ($4::bigint IS NULL OR access_epoch=$4)`, [b.role,id,from,b.epoch ?? null]);
      if (!changed.rowCount) return false;
      if (['breeder','staff_disabled'].includes(b.role)) await db.query(`UPDATE ut_managers
        SET manager_ref=NULL,label=NULL,revision=revision+1,changed_by=$2,updated_at=now() WHERE uid=$1`,[id,req.user.id]);
      if (['breeder','staff_disabled'].includes(b.role)) await db.query(latest + ` INSERT INTO analytics_actions(subject,manager,result,note,due,actor,owner_change)
        SELECT subject,$2,state,CASE WHEN state='owner' THEN '' ELSE note END,due,$2,true
        FROM latest WHERE manager=$1`, [id,req.user.id]);
      return true;
    });
    if (!ok) return res.status(409).send('Права уже изменены или назначение недоступно. Откройте карточку заново.');
    flash(req, 'ok', ['breeder','staff_disabled'].includes(b.role) ? 'Роль снята. Контакты переданы вам.'
      : `Роль «${roleNames[b.role]}» назначена. Сотруднику нужно войти заново по паролю.`);
    res.redirect(303, '/admin/users/' + id);
  }));
}

module.exports = { rolePanel, registerRoles, roles, roleNames, roleChoices };
