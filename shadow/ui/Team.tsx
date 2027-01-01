import { Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';

type Order = { number: string; path: string; amount: string; label: string };
type Issue = Order & { cancelled: boolean };
type Team = {
  paths: Icons; title: string; syncedAt?: string; error: boolean; partial: boolean;
  total: number; active: number; delivered: number; lead: boolean;
  issues: Issue[]; recent: (Order & { at: string })[]; counts: { label: string; count: number }[];
  trials: { total: number; groups: { role: string; orders: number; drafts: number }[] };
};

function Warnings({ issues, paths, cancelled }: Pick<Team, 'issues' | 'paths'> & { cancelled: boolean }) {
  const group = issues.filter(item => item.cancelled === cancelled);
  if (!group.length) return null;
  return <section className="panel"><h2>{cancelled ? 'После отмены' : 'Требуют проверки'} · {group.length}</h2>
    {cancelled && <p>Проверьте закрытие документов. Оплату не запрашивайте.</p>}
    <ul className="cab-issues">{group.map(item => <li key={item.path}><a href={item.path}>
      <strong>Заказ № {item.number}</strong><b>{item.amount}</b><span>{item.label}</span>
      <Icon paths={paths} name="chevron-right" size={18} />
    </a></li>)}</ul>
  </section>;
}

export function teamScreen({ title, syncedAt, error, partial, total, active, delivered, lead,
  issues, recent, counts, trials, paths }: Team) {
  return renderToStaticMarkup(<div className="cab-team">
    <div className="heading"><div><h1>Заказы отдела</h1>
      <p>{title} · {syncedAt ? 'Обновлено ' + syncedAt : 'Ожидаем первую загрузку'}</p></div>
      <a className="cab-create" href="/manager/v2-orders">Создать заказ</a></div>
    {error && <p role="alert">Не удалось обновить заказы. {total ? 'Показана последняя копия.' : 'Повторите проверку позже.'}</p>}
    {partial && <p role="status">Часть заказов временно недоступна.</p>}
    <section className="stats" aria-label="Заказы">
      <div>Всего<strong>{total}</strong></div><div>В работе<strong>{active}</strong></div>
      <div>Доставлены<strong>{delivered}</strong></div>
    </section>
    <Warnings issues={issues} cancelled={false} paths={paths} />
    <Warnings issues={issues} cancelled paths={paths} />
    <div className="cab-columns"><section className="panel"><h2>Заказы по статусам</h2>
      <dl>{counts.map(({ label, count }) => <Fragment key={label}><dt>{label}</dt><dd>{count}</dd></Fragment>)}</dl>
    </section>
      <section className="panel"><h2>Черновики заказов и заявок</h2>
        {trials.total ? <><p>Последние записи · {trials.total}. Не учитываются в продажах.</p>
          <table className="cab-table"><thead><tr><th>Роль</th><th>Заказы</th><th>Заявки</th></tr></thead>
            <tbody>{trials.groups.map(({ role, orders, drafts }) =>
              <tr key={role}><th scope="row">{role}</th><td>{orders}</td><td>{drafts}</td></tr>)}</tbody>
          </table></> : <p>Черновиков пока нет.</p>}
      </section>
    </div>
    <section className="panel"><div className="heading"><h2>Последние заказы</h2>{lead && <a href="/?scope=all">Все заказы</a>}</div>
      {recent.length ? <ul className="cab-orders">{recent.map(r => <li key={r.path}><a href={r.path}>
        <strong>{r.number ? '№ ' + r.number : 'Без номера'}</strong><span>{r.at}</span><span>{r.label}</span><b>{r.amount}</b>
      </a></li>)}</ul> : <p>Пока нет заказов для показа.</p>}
    </section>
  </div>);
}
