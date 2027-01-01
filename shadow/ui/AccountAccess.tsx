import { renderToStaticMarkup } from 'react-dom/server';
import { Token } from './Login';

type Account = { role: string; title: string };
type Access = { version: string; open: boolean };
type Credentials = { login: string; password: string };

function CredentialFields({ login, password }: Credentials) {
  return <>
    <label>Логин<input defaultValue={login} readOnly autoComplete="off" /></label>
    <label>Пароль<input defaultValue={password} readOnly autoComplete="off" spellCheck={false} /></label>
  </>;
}

function AccessActions({ version, open }: Access) {
  return <>
    <input type="hidden" name="version" value={version} />
    <div className="actions">
      <button name="action" value="issue">{open ? 'Заменить пароль' : 'Выдать пароль'}</button>
      {open && <button className="quiet" name="action" value="revoke" formNoValidate>Отозвать доступ</button>}
    </div>
  </>;
}

export function accountAccess({ token, accounts }: { token: string; accounts: (Account & Access & { login: string })[] }) {
  return renderToStaticMarkup(<>
    <h1>Управление доступом</h1>
    <p><a href="/preview">Войти в кабинет без смены пароля</a></p>
    <p>У каждого кабинета свой логин. Смена или отзыв пароля завершит все сеансы этого логина.</p>
    <p>У менеджеров есть доступ к заказам и контактам клиентов. Выдавайте пароли только доверенным сотрудникам.</p>
    <div className="role-grid">{accounts.map(({ role, title, login, version, open }) => <section key={role} className="panel">
      <h2>{title}</h2><p><code>{login}</code></p>
      <p>{open ? 'Доступ открыт' : 'Доступ закрыт'}</p>
      <form method="post" action="/roles">
        <Token value={token} /><input type="hidden" name="role" value={role} />
        <AccessActions version={version} open={open} />
      </form>
    </section>)}</div>
  </>);
}

type PersonalAccess = Access & {
  token: string; uid: number; stamp: string; stale: boolean;
  fixed?: Account; selected?: string; options: Account[];
};

export function personalAccess({ token, uid, stamp, stale, open, version, fixed, selected, options }: PersonalAccess) {
  return renderToStaticMarkup(<details className="panel ll-h-access">
    <summary>Личный вход в ЛигаЛап · {stale ? 'доступ устарел' : open ? 'выдан' : 'закрыт'}</summary>
    <p>Для зарегистрированного клиента после проверки личности. Покупатель увидит только заказы, связанные с его профилем. Пароль передайте лично.</p>
    <form action="/history/access" method="post">
      <Token value={token} /><input type="hidden" name="uid" value={uid} />
      <input type="hidden" name="stamp" value={stamp} />
      {fixed ? <><p>Кабинет · {fixed.title}</p><input type="hidden" name="role" value={fixed.role} /></> :
        <label>Кабинет<select name="role" required defaultValue={selected || ''}>
          <option value="">Выберите роль</option>
          {options.map(({ role, title }) => <option key={role} value={role}>{title}</option>)}
        </select></label>}
      <AccessActions version={version} open={open} />
    </form>
  </details>);
}

// This one-time response is server-only. No state is serialized for hydration.
export function issuedAccess({ title, account, ...fields }: Credentials & {
  title: string; account: { role: string } | { name: string; href: string };
}) {
  return renderToStaticMarkup('role' in account ? <section className="panel">
    <h1>{title}</h1>
    <p>Сохраните пароль сейчас. После закрытия страницы можно будет только выпустить новый.</p>
    <CredentialFields {...fields} />
    <p>Вход по адресу <code>/roles/{account.role}</code>. Откройте его в другом профиле браузера или выйдите из кабинета администратора.</p>
    <p><a href="/roles">К управлению доступом</a></p>
  </section> : <>
    <h1>Личный вход в ЛигаЛап</h1>
    <section className="panel"><h2>{account.name} · {title}</h2>
      <p>Пароль показываем один раз. Передайте его только этому покупателю. Старый пароль больше не действует.</p>
      <CredentialFields {...fields} />
      <p>Вход через <a href="/login">/login</a> в другом браузере.</p>
      <a href={account.href}>Вернуться к истории клиента</a>
    </section>
  </>);
}
