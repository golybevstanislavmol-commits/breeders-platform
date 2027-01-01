import { renderToStaticMarkup } from 'react-dom/server';
import { StaffHeaders, StaffOrderRow, type OrderRow } from './CustomerHistory';
import { Token } from './Login';
import type { Icons } from './Icon';

export type Person = { id?: number; name: string; phone?: string; guest?: boolean; details: string; verified: string };
export type Entry = { href: string; number: string; date: string; status: string; details: string; total: string };
export type Paging = { page: number; pages: number; previous: string; next: string };
type Table = { rows: OrderRow[]; paths: Icons };
type PurchaseStats = { metrics: [string, string | number][]; favorites: { name: string; qty: number }[] };
type Profile = Table & {
  partial: boolean; person: Person; manager: string; stats: PurchaseStats | null;
  create?: { href: string; pending: boolean }; conflict: string;
  admin?: {
    token: string; subject: string; roles: { role: string; title: string }[]; hints: Entry[];
    access?: { content: string };
  };
};

export function Identity({ person }: { person: Person }) {
  return <div className="ll-h-id"><b>{person.name}{person.id ? ' · № ' + person.id : ''}</b>
    <small>{person.guest ? 'Гостевая карточка · личный вход закрыт' : 'Зарегистрированный клиент'}</small>
    <span>{person.phone}</span><span>{person.details}</span>
    {person.verified && <small>Подтверждённые номера · {person.verified}</small>}
  </div>;
}

export function Timeline({ rows }: { rows: Entry[] }) {
  return <div className="ll-h-list">{rows.map(row => <a key={row.href} href={row.href}>
    <span>№ {row.number} · {row.date}<small>{row.status}</small><small>{row.details}</small></span>
    <b>{row.total}</b>
  </a>)}</div>;
}

export function Pager({ page, pages, previous, next }: Paging) {
  if (pages < 2) return null;
  return <nav className="pager">{page > 1 && <a href={previous}>Назад</a>} {page} из {pages} {page < pages && <a href={next}>Далее</a>}</nav>;
}

function Orders({ rows, paths, personal = false, pager }: Table & { personal?: boolean; pager?: Paging }) {
  if (!rows.length) return <p>{personal ? 'Заказов пока нет.' : 'Заказов без менеджера нет.'}</p>;
  const content = <div className="sl-panel">
    <StaffHeaders kind="orders" personal={personal}/>
    <ul>{rows.map(row => <StaffOrderRow key={row.path} {...{ paths, row }}/>)}</ul>
    {pager && <Pager {...pager}/>}
  </div>;
  return personal ? <div className="sl sl-personal">{content}</div> : content;
}

function Statistics({ metrics, favorites }: PurchaseStats) {
  return <section className="panel ll-h-summary"><h2>Покупки</h2>
    <div>{metrics.map(([title, value]) => <div key={title}><small>{title}</small><b>{value}</b></div>)}</div>
    {!!favorites.length && <><h3>Любимые товары</h3>
      {favorites.map(({ name, qty }, i) => <p key={i}>{name} · {qty} шт.</p>)}</>}
    <details><summary>Как считаем</summary>
      <p>Учитываем подтверждённые и проведённые заказы в рублях. Отмены и дубли исключаем. Дата следующей покупки приблизительная. Берём медиану интервалов между днями покупок.</p>
    </details>
  </section>;
}

export function historyProfile({ partial, person, create, conflict, manager, admin, stats, rows, paths }: Profile) {
  return renderToStaticMarkup(<>
    {partial && <p role="status">Часть заказов временно недоступна.</p>}
    <a className="back" href="/clients">← К клиентам</a>
    <div className="heading"><h1>История клиента</h1>
      {create && <a className="new-order" href={create.href}>{create.pending ? 'Создать заявку' : 'Создать заказ для клиента'}</a>}
    </div>
    <Identity person={person}/>
    {conflict && <p className="alert">Проверьте роль клиента. В истории есть покупки владельца и заводчика. Сейчас для входа используется роль «{conflict}».</p>}
    <p>Ответственный за клиента · <b>{manager}</b></p>
    {admin && <>
      <form method="post" action="/preview" className="ll-h-buttons">
        <Token value={admin.token}/>
        <input type="hidden" name="action" value="start"/>
        <input type="hidden" name="subject" value={admin.subject}/>
        {admin.roles.map(({ role, title }) => <button key={role} className="quiet" name="role" value={role}>Посмотреть кабинет · {title}</button>)}
      </form>
      {person.guest ? <p>Пароль гостю выдать нельзя. После регистрации сравните карточки и перенесите заказы в подтверждённый профиль.</p> :
        admin.access && <div dangerouslySetInnerHTML={{ __html: admin.access.content }}/>}
      {!!admin.hints.length && <details className="panel"><summary>Проверить совпадения · {admin.hints.length}</summary>
        <Timeline rows={admin.hints}/></details>}
    </>}
    {stats && <Statistics {...stats}/>}
    <h2>Заказы · {rows.length}</h2>
    <Orders {...{ paths, rows }} personal/>
  </>);
}

type Report = {
  paths: Icons; partial: boolean; from?: string; to?: string;
  periods: { name: string; href: string; selected: boolean }[];
  orders: string; total: string; metrics: { label: string; value: string; href?: string; count: number }[];
  missing?: { count: number; hide: string; rows: OrderRow[]; pager: Paging };
  rows: { name: string; orders: string; sales: string; total: string }[];
};

export function historyReport({ paths, partial, periods, from, to, orders, metrics, total, missing, rows }: Report) {
  return renderToStaticMarkup(<>
    <a href="/">← Все заказы</a><h1>Продажи по менеджерам</h1>
    {partial && <p role="status">Часть заказов временно недоступна. В отчёте учтены только загруженные заказы.</p>}
    <div className="ll-h-bar"><nav aria-label="Период отчёта">{periods.map(p =>
      <a key={p.href} href={p.href} aria-current={p.selected ? 'page' : 'false'}>{p.name}</a>)}</nav></div>
    <form className="ll-h-range" action="/history/report" method="get">
      <label>С<input type="date" name="from" defaultValue={from || ''} required/></label>
      <label>По<input type="date" name="to" defaultValue={to || ''} required/></label>
      <button>Показать</button>
    </form>
    <p>По дате заказа, обе даты включительно. Время московское.</p>
    <div className="ll-h-report">
      <section className="panel"><div className="heading"><h2>Заказы</h2><strong>Всего · {orders}</strong></div>
        <dl>{metrics.map(({ label, value, href, count }) => <div key={label}><dt>{label}</dt><dd>{href ?
          <a className="ll-h-missing" href={href} aria-label={'Заказы без менеджера · ' + count}>{value}</a> : value}</dd></div>)}</dl>
      </section>
      <section className="panel"><div className="heading"><h2>Оборот {from ? 'за период' : 'за всё время'}</h2><strong>{total}</strong></div>
        <p>Учитываем подтверждённые, отгруженные, доставленные и проведённые заказы в рублях. Отмены и дубли исключаем.</p>
      </section>
    </div>
    {missing && <section id="without" className="sl"><div className="heading">
      <h2>Без менеджера 1С · {missing.count}</h2><a href={missing.hide}>Скрыть заказы</a></div>
      <Orders paths={paths} rows={missing.rows} pager={missing.pager}/>
    </section>}
    <section className="panel ll-h-managers">
      <h2>Менеджеры 1С</h2>
      <p>Менеджера берём из заказа. В число заказов входят и те, которые не вошли в оборот.</p>
      {rows.length ? <table aria-label="Заказы и продажи по менеджерам">
        <thead><tr><th scope="col">Менеджер 1С</th><th scope="col">Заказы</th>
          <th scope="col">Продажи</th><th scope="col">Оборот</th></tr></thead>
        <tbody>{rows.map((m, i) => <tr key={i}>
          <th scope="row">{m.name}</th>
          <td><small aria-hidden="true">Заказы</small>{m.orders}</td>
          <td><small aria-hidden="true">Продажи</small>{m.sales}</td>
          <td><small aria-hidden="true">Оборот</small><strong>{m.total}</strong></td>
        </tr>)}</tbody>
      </table> : <p>Заказов пока нет.</p>}
    </section>
  </>);
}
