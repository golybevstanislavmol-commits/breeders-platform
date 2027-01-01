import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';
import { Token } from './Login';

const base = '/admin/staff';
const entry = (id: number) => base + '/' + id;
type Options = Record<string, string>;
type Identity = { name: string; role: string; credential: string };
type Employee = Identity & {
  id: number; enabled: boolean; hasPassword: boolean; roleTitle: string;
  version: string; label?: string; ref?: string;
};
type Totals = { clients: number; tasks: number; covers: number };
type Roster = {
  screen: 'list'; q: string; filter: string; options: Options; rows: Employee[];
  issues: { employee: number; name?: string; note: string }[];
};
type Editor = { token: string; roles: Options; values: Identity };
type Creation = Editor & { screen: 'new' };
type Card = Editor & {
  screen: 'card'; user: Employee; q: string; totals: Totals; canSet: boolean;
  recipients: { id: number; name: string; credential: string }[];
  warehouses: { id: string; name: string }[]; warehouse?: string;
  events: { action: string; at: string; author?: string }[];
  results?: { ref: string; label: string; related?: { id: number; name: string } }[];
};
type Context = Creation | Card;

function Status({ user }: { user: Employee }) {
  if (!user.enabled) return <span className="sa-badge">Отключён</span>;
  if (!user.hasPassword) return <span className="sa-badge sa-warn">Нужен пароль</span>;
  return user.ref ? <span className="sa-badge sa-on">Активен</span> : <span className="sa-badge sa-warn">Нет привязки</span>;
}

function RoleOptions({ labels }: { labels: Options }) {
  return <>{Object.entries(labels).map(([role, title]) => <option key={role} value={role}>{title}</option>)}</>;
}

function StaffList({ data: { q, filter, options, rows, issues }, paths }: { data: Roster; paths: Icons }) {
  return <>
    <a href="/account">← Кабинет</a>
    <div className="heading"><h1>Сотрудники</h1><a className="sa-add" href={base + '/new'}>
      <Icon name="plus" size={19} paths={paths} /> Добавить сотрудника</a></div>
    <form className="sa-search" method="get" action={base}>
      <input type="search" name="q" defaultValue={q} placeholder="Имя, логин, телефон или имя в 1С" aria-label="Поиск сотрудников" maxLength={90} />
      <select aria-label="Роль и доступ" name="role" defaultValue={filter}><RoleOptions labels={options} /></select>
      <button>Найти</button>{(q || filter !== 'all') && <a href={base}>Сбросить</a>}
    </form>
    {issues.length > 0 && <details className="panel"><summary>Замечания при переносе · {issues.length}</summary>
      {issues.map(({ employee, name, note }) => <p key={employee}>
        {name ? <a href={entry(employee)}>{name}</a> : 'Сотрудник № ' + employee} · {note}</p>)}</details>}
    <section className="panel sa-roster" aria-label="Список сотрудников">
      {!rows.length && <p>Сотрудники не найдены.</p>}
      {rows.map(user => <a key={user.id} className="sa-row" href={entry(user.id)}>
        <span><strong>{user.name}</strong><small>{user.credential}</small></span>
        <span>{user.roleTitle}</span>
        <span><small>Пользователь 1С</small>{user.label || user.ref || '—'}</span>
        <Status user={user} /><Icon name="chevron-right" size={18} paths={paths} />
      </a>)}
    </section>
  </>;
}

function RoleField({ roles, selected }: { roles: Options; selected: string }) {
  return <label>Роль<select name="role" required defaultValue={selected}><RoleOptions labels={roles} /></select></label>;
}

function Passwords() {
  return <><div className="sa-fields">
    <label>Новый пароль<input name="password" type="password" minLength={8} maxLength={72} required autoComplete="new-password" /></label>
    <label>Повторите пароль<input name="repeat" type="password" minLength={8} maxLength={72} required autoComplete="new-password" /></label>
  </div><small>Минимум 8 символов. Передайте пароль сотруднику лично.</small></>;
}

type Action = 'create' | 'update' | 'password' | 'unbind' | 'bind' | 'warehouse' | 'disable' | 'restore' | 'handover';

function StaffForm({ data, action, panel, children }: { data: Context; action: Action; panel?: boolean; children: ReactNode }) {
  const user = data.screen === 'card' ? data.user : undefined;
  return <form className={panel ? 'panel' : undefined} method="post" action={user ? entry(user.id) : base + '/new'} autoComplete="off">
    <Token value={data.token} /><input type="hidden" name="action" value={action} />
    {user && <input type="hidden" name="version" value={user.version} />}{children}
  </form>;
}

function Details({ data }: { data: Context }) {
  const creating = data.screen === 'new';
  const { values } = data;
  return <StaffForm data={data} action={creating ? 'create' : 'update'} panel>
    <h2>Данные сотрудника</h2>
    <label>Имя и фамилия<input name="name" maxLength={100} defaultValue={values.name} required autoComplete="off" /></label>
    <RoleField roles={data.roles} selected={values.role} />
    <label>Телефон или логин<input data-phone="login" name="credential" defaultValue={values.credential}
      required placeholder="+7 или manager.01" autoCapitalize="none" spellCheck={false} autoComplete="off" /></label>
    <small>Для входа по логину используйте 4–40 символов. Начните с латинской буквы.</small>
    {creating ? <Passwords /> : <p>При смене роли или данных для входа сотруднику потребуется войти заново.</p>}
    <div className="actions"><button>{creating ? 'Создать сотрудника' : 'Сохранить изменения'}</button></div>
  </StaffForm>;
}

function Directory({ data }: { data: Card }) {
  const { user, results, q } = data;
  return <section className="panel" id="onec"><h2>Менеджер в 1С</h2>
    {user.ref ? <div className="sa-match"><div><strong>{user.label || 'Текущая привязка'}</strong><small>{user.ref}</small></div>
      <StaffForm data={data} action="unbind"><button className="quiet">Снять привязку</button></StaffForm></div> :
      <p>Сотрудник не привязан. Найдите его в справочнике 1С и проверьте ФИО.</p>}
    <form method="get" action={entry(user.id) + '#onec'} className="sa-search">
      <input type="search" name="q" maxLength={90} defaultValue={q} placeholder="Имя, фамилия или GUID" aria-label="Пользователь 1С" required />
      <button>Найти в 1С</button>
    </form>
    {results && (results.length > 20 ? <p>Слишком много совпадений. Уточните имя или укажите GUID.</p> :
      !results.length ? <p>Действующих пользователей не найдено.</p> :
      results.map(({ ref, label, related }) => <div className="sa-match" key={ref}>
        <span><strong>{label}</strong><small>{ref}</small></span>
        {related ? <small>{related.id === user.id ? 'Уже привязан' : 'Занято · ' + related.name}</small> :
          <StaffForm data={data} action="bind"><input type="hidden" name="ref" value={ref} />
            <button>{user.ref ? 'Заменить привязку' : 'Привязать'}</button></StaffForm>}
      </div>))}
  </section>;
}

type Transfer = { id: number; totals: Totals };
function TransferLinks({ id, totals }: Transfer) {
  return <nav className="actions" aria-label="Клиенты и задачи сотрудника">
    <a href={'/clients?employee=' + id}>Закреплённые клиенты · {totals.clients}</a>
    <a href={'/tasks?employee=' + id + '#contacts'}>Открытые задачи · {totals.tasks}</a>
    <a href={'/tasks?employee=' + id + '#coverage'}>Замещения · {totals.covers}</a>
  </nav>;
}

export function transferLinks(props: Transfer) {
  return renderToStaticMarkup(<TransferLinks {...props} />);
}

function StaffCard({ data }: { data: Card }) {
  const { user, totals, warehouse, events } = data;
  const recipient = totals.clients > 0 && <label>Кому передать клиентов ({totals.clients}) и открытые задачи ({totals.tasks})
    <select name="to" required><option value="">Выберите менеджера</option>
      {data.recipients.map(r => <option key={r.id} value={r.id}>{r.name} · {r.credential}</option>)}
    </select></label>;
  return <>
    <a href={base}>← Сотрудники</a><div className="heading"><h1>{user.name}</h1><Status user={user} /></div>
    {user.enabled ? <>
      <TransferLinks id={user.id} totals={totals} />
      <div className="sa-cols"><div><Details data={data} />
        <details className="panel" open={!user.hasPassword}><summary>{user.hasPassword ? 'Сменить пароль' : 'Задать пароль'}</summary>
          <StaffForm data={data} action="password"><Passwords /><p>Текущие сеансы сотрудника завершатся.</p>
            <div className="actions"><button>Сохранить пароль</button></div></StaffForm></details></div>
        <div><Directory data={data} />
          {data.canSet && <StaffForm data={data} action="warehouse" panel><h2>Настройки заказов</h2>
            <input type="hidden" name="before" value={warehouse || ''} />
            <label>Склад по умолчанию<select name="warehouse" defaultValue={warehouse || ''}>
              <option value="">Выберет сотрудник</option>
              {data.warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
            </select></label><div className="actions"><button>Сохранить склад</button></div>
          </StaffForm>}
        </div>
      </div>
      <details className="panel"><summary>Отключить доступ</summary>
        <StaffForm data={data} action="disable">
          <p>Сеансы завершатся, привязка к 1С снимется. Текущие и будущие замещения с участием сотрудника завершатся.</p>
          {recipient}
          <label className="sa-confirm"><input type="checkbox" name="confirm" value="yes" required /> Отключить доступ сотруднику {user.name}</label>
          <div className="actions"><button className="sa-danger">Подтвердить отключение</button></div>
        </StaffForm>
      </details>
    </> : <>
      <StaffForm data={data} action="restore" panel><h2>Восстановить доступ</h2><p>Вход · {user.credential}</p>
        <RoleField roles={data.roles} selected="manager" /><Passwords /><p>После восстановления проверьте привязку к 1С.</p>
        <div className="actions"><button>Восстановить доступ</button></div>
      </StaffForm>
      {totals.clients > 0 && <StaffForm data={data} action="handover" panel>
        <h2>Передача клиентов</h2>{recipient}
        <input type="hidden" name="confirm" value="yes" /><div className="actions"><button>Передать клиентов и задачи</button></div>
      </StaffForm>}
    </>}
    <section className="panel"><h2>История изменений</h2>
      {!events.length && <p>Изменений пока нет.</p>}
      {events.map((e, i) => <div className="sa-event" key={i}>{e.action}<small>{e.at} · {e.author || 'Перенос данных'}</small></div>)}
    </section>
  </>;
}

export function staffAdmin({ error, notice, data, paths }: {
  error?: string; notice?: { created: boolean }; data: Context | Roster; paths: Icons;
}) {
  return renderToStaticMarkup(<div className="sa-admin">
    {error && <p role="alert">{error}</p>}
    {notice && <p className="result" role="status">{notice.created ? 'Сотрудник создан. Выберите пользователя 1С.' : 'Изменения сохранены.'}</p>}
    {data.screen === 'new' ? <div className="sa-new">
      <a href={base}>← Сотрудники</a><h1>Новый сотрудник</h1><Details data={data} /></div> :
      data.screen === 'card' ? <StaffCard data={data} /> : <StaffList data={data} paths={paths} />}
  </div>);
}
