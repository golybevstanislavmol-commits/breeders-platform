import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';
import { Token } from './Login';

type Role = { role: string; title: string };
type Preview = { token: string; paths: Icons; choices: (Role & { icon: string })[] };
type Customer = {
  subject: string; name: string; info: string; role?: string; title?: string;
};

export function roleChooser({ working, roles }: {
  working: boolean; roles: (Role & { description: string })[];
}) {
  return renderToStaticMarkup(<>
    <h1>Кабинеты</h1>
    {working ? <p><a href="/login">Войти по телефону или логину сотрудника</a>. Ваш кабинет определится автоматически.</p> :
      <p>Для каждого кабинета нужен свой логин. Доступ выдаёт администратор.</p>}
    <div className="role-grid">{roles.map(({ role, title, description }) =>
      <a className="panel role-card" href={'/roles/' + role} key={role}>
        <b>{title}</b><small>{description}</small><span>Войти →</span>
      </a>)}</div>
  </>);
}

function RoleChoices({ preview: { choices, paths, token }, search }: { preview: Preview; search?: boolean }) {
  return <form className="ll-preview-roles" method="post" action="/preview">
    <Token value={token} /><input type="hidden" name="action" value="start" />
    {choices.map(({ role, title, icon }) => <button key={role} name="role" value={role}>
      <Icon name={icon} size={18} paths={paths} />{title}
    </button>)}
    {search && <a href="/preview"><Icon name="search" size={18} paths={paths} />Найти клиента</a>}
  </form>;
}

export function actingShortcut(preview: Preview) {
  return renderToStaticMarkup(<section className="ll-preview-choice">
    <div className="heading"><h2>Войти как</h2></div>
    <RoleChoices preview={preview} search />
  </section>);
}

export function actingPage({ q, results, error, selection, employees, ...preview }: Preview & {
  q: string; results?: Customer[]; error?: string;
  selection?: string; employees?: {id:number; name:string}[];
}) {
  const title=preview.choices.find(item=>item.role===selection)?.title;
  return renderToStaticMarkup(<div className="ll-dash">
    {selection ? <a href="/preview">← Все роли</a> : <a href="/account">← Мой кабинет</a>}
    <h1>{title || 'Войти как'}</h1>
    {employees ? <>
      <p>Выберите сотрудника, чтобы открыть его кабинет.</p>
      <ul aria-label="Сотрудники">{employees.map(({id,name})=>
        <li key={id} className="ll-preview-customer"><form method="post" action="/preview">
          <Token value={preview.token} /><input type="hidden" name="action" value="start" />
          <input type="hidden" name="role" value={selection} />
          <b>{name}</b><button className="quiet" name="employee" value={id}>Открыть кабинет <Icon name="chevron-right" size={16} paths={preview.paths} /></button>
        </form></li>)}</ul>
    </> : <>
    <p>{selection ? 'Найдите клиента, чтобы открыть его кабинет.' : 'Выберите роль или найдите клиента.'}</p>
    <form className="ll-preview-search" method="post" action="/preview" role="search" autoComplete="off">
      <Token value={preview.token} /><input type="hidden" name="action" value="search" />
      {selection && <input type="hidden" name="role" value={selection} />}
      <label htmlFor="ll-preview-q">Имя, телефон или № заказа</label>
      <input id="ll-preview-q" name="q" defaultValue={q} autoFocus={!!selection&&!q} type="search" maxLength={120} placeholder="Например, № 100" required />
      <button>Найти</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {results && !error && (results.length ? <ul aria-label="Найденные клиенты">
      {results.map(({ subject, name, info, role, title }) =>
        <li className="ll-preview-customer" key={subject}>
          <b>{name || 'Клиент'}</b><small>{info}</small>
          <form method="post" action="/preview">
            <Token value={preview.token} /><input type="hidden" name="action" value="start" />
            <input type="hidden" name="subject" value={subject} />
            {role ? <>
              <span>{title}</span>
              <button className="quiet" name="role" value={role}>Открыть кабинет <Icon name="chevron-right" size={16} paths={preview.paths} /></button>
            </> : <>
              <small>По заказам нельзя определить роль. Выберите вид кабинета.</small>
              <button className="quiet" name="role" value="breeder">Как заводчик</button>
              <button className="quiet" name="role" value="owner">Как владелец</button>
            </>}
          </form>
        </li>)}
    </ul> : <p className="ll-hint" role="status">В истории заказов совпадений нет. Проверьте имя, телефон или номер заказа.</p>)}
    {!selection && <section className="ll-preview-choice"><h2>Кабинеты по ролям</h2><RoleChoices preview={preview} /></section>}
    </>}
  </div>);
}

export function actingBanner({ label, token, paths }: { label: string; token: string; paths: Icons }) {
  return renderToStaticMarkup(<aside className="ll-preview-bar" aria-label="Смена роли"><div>
    <div><span title={label}>{label}</span></div>
    <a href="/preview" aria-label="Сменить роль или клиента">Сменить</a>
    <form method="post" action="/preview"><Token value={token} />
      <button name="action" value="exit" aria-label="Вернуться в кабинет администратора"><Icon name="arrow-left" size={16} paths={paths} />К админу</button>
    </form>
  </div></aside>);
}

export { privacyLink, legalPage, notificationField } from './Legal';
export { teamScreen } from './Team';
export * from './Applications';
export * from './AccountAccess';
export { staffAdmin, transferLinks } from './StaffAdmin';
export { orderProducts, orderPayment, orderCard, staffReceiptActions, orderPairs, orderControls, orderTimeline } from './OrderCard';
export { clubPage, profileSettings } from './Profile';
export { homeOrders, applicantHome } from './Home';
export * from './KennelPage';
