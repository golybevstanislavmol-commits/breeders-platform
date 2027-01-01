import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Token } from './Login';
import { HistoryControls } from './StaffList';

type BadgeProps = { text: string; tone?: string };
type Row = {
  path?: string; name: string; phone: string; number: string; date: string;
  status: string; detail: string; amount: string; badge?: BadgeProps; manager?: string;
  changed?: string; revision?: number; buyer?: boolean; create?: string;
};
type Props = {
  title: string; manager: boolean; training: boolean; sync: string; create: boolean;
  sources?: BadgeProps[]; failed: number; stale: boolean;
  stats?: { count: number; changes: number; different: number };
  trials?: { href: string; label: string }[]; history?: ComponentProps<typeof HistoryControls>;
  waiting: boolean; page: number; pages: number; token: string; q: string; total: number;
  rows: Row[]; empty: string; phoneNonce?: string;
};

export function TrainingBadge() {
  return <span className="data-mode tag warn" data-mode="training">Данные для ознакомления</span>;
}

function Badge({ text, tone }: BadgeProps) {
  return <span className={tone ? 'tag ' + tone : 'tag'}>{text}</span>;
}
export function auditBadge(props: BadgeProps) {
  return renderToStaticMarkup(<Badge {...props} />);
}

function Entry({ row }: { row: Row }) {
  if (row.buyer) return <li className="buyer-row"><div><strong>{row.name}</strong><small>{row.phone}</small></div>
    {row.path && <a href={row.path}>Заказ № {row.number}<small>{row.date}</small></a>}
    {row.create ? <a className="manager-create" href={row.create}>Создать заказ для клиента</a> :
      <small>Нет доступного профиля покупателя</small>}</li>;
  return <li>{row.path && <a href={row.path} className="order-row">
    <span className="ref">Заказ № {row.number}<small>{row.date}</small></span>
    <span>{row.name}<small>{row.phone}</small></span>
    <span>{row.status}<small>{row.detail}</small></span>
    <span className="amount">{row.amount}</span>
    <span>{row.badge && <Badge {...row.badge} />}</span>
    {row.manager ? <span className="updated ll-h-assignee">Менеджер<small>{row.manager}</small></span> :
      <span className="updated">{row.changed}<small>Версия {row.revision}</small></span>}
  </a>}</li>;
}

function Search({ token, q, total, manager, page, pages, phoneNonce, rows, empty }: Props) {
  const auth = <><Token value={token} />{manager && <input type="hidden" name="manager" value="1" />}</>;
  const navigate = (title: string, target: number) => <form action="/search" method="post">
    {auth}<input type="hidden" name="q" value={q} />
    <button className="quiet" name="page" value={target}>{title}</button></form>;
  return <section aria-label="Список заказов" className="panel grid">
    <form method="post" action="/search" className="search" role="search" autoComplete="off">
      {auth}<input type="hidden" name="page" value="1" />
      {manager && <label htmlFor="query">Найти клиента</label>}
      <input id="query" name="q" type="search" data-phone="search" maxLength={120} defaultValue={q}
        aria-label={manager ? 'Найти клиента' : 'Поиск заказов'}
        placeholder={manager ? 'Имя, телефон или № заказа' : 'Номер, имя, телефон или адрес'} />
      <button>Найти</button>{q && <a href={manager ? '/manager/v2-orders' : '/'}>Сбросить</a>}
    </form>
    {phoneNonce && <script src="/deskPhone.js" nonce={phoneNonce} defer />}
    {q && <p className="found">Найдено · {total}</p>}
    {rows.length ? <>
      {!manager && <div className="order-row labels">
        <span>Заказ</span><span>Покупатель</span><span>Статус</span><span className="amount">Сумма</span>
        <span>Проверка</span><span>Подробности</span>
      </div>}
      <ul className="orders">{rows.map((row, i) => <Entry key={i} row={row} />)}</ul>
    </> : <p className="empty">{empty}</p>}
    {pages > 1 && <nav className="pager" aria-label="Страницы">
      {page > 1 && navigate('Назад', page - 1)}<span>{page} из {pages}</span>{page < pages && navigate('Далее', page + 1)}
    </nav>}
  </section>;
}

export function orderRegister(props: Props) {
  const { title, manager, training, sync, create, sources, stale, failed, trials, stats, history, waiting } = props;
  return renderToStaticMarkup(<>
    <div className="heading archive-head"><div><h1>{title}</h1>
      {manager ? <p>Выберите клиента по его прошлому заказу.</p> : <>{training && <TrainingBadge />}<p>{sync}</p></>}</div>
      {create && <a className="new-order" href="/manager/v2-orders">Создать заказ</a>}
      {sources && <div className="actions"><a href="/cjm#integrations">Проверка интеграций</a>
        <a href="/cjm">Сверка CJM · 27 задач</a>{sources.map((item, i) => <Badge key={i} {...item} />)}</div>}
    </div>
    {stale && <p role="alert">Обновить заказы не удалось. Показаны данные последней успешной синхронизации.</p>}
    {failed > 0 && <p role="alert">Не удалось обновить документы 1С. Число затронутых заказов · {failed}. Сведения по ним могут быть неполными или устаревшими.</p>}
    {trials && trials.length > 0 && <details className="panel"><summary>Черновики заказов и заявок · последние {trials.length}</summary>
      {trials.map(t => <p key={t.href}><a href={t.href}>{t.label}</a></p>)}</details>}
    {stats && <section className="stats" aria-label="Сводка">
      <div>Заказов<strong>{stats.count}</strong></div><div>Изменений<strong>{stats.changes}</strong></div>
      <div>Расхождений<strong className={stats.different ? 'alert' : ''}>{stats.different}</strong></div>
    </section>}
    {history && <HistoryControls {...history} />}
    {waiting && <p role="status">Обновляем историю. Пока доступны не все заказы.</p>}
    <Search {...props} />
  </>);
}

export function registerRow(row: Row) {
  return renderToStaticMarkup(<Entry row={row} />);
}
