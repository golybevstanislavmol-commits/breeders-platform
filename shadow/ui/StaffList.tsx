import { Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaffHeaders, StaffOrderRow, type OrderRow } from './CustomerHistory';
import { Icon } from './Icon';
import { Identity, type IdentityProps } from './StaffIdentity';
import { StaffSearch } from './StaffSearch';

type Labels = Record<string, string>;
type Controls = { report: boolean; review: boolean; unavailable: boolean; partial: boolean };
type ClientRow = {
  identity: IdentityProps; phone: string; city: string; manager: string;
  orders: { href: string; number: string; date: string }[];
  orderCount: number;
  sales: { count: number; total: string; date: string } | null;
  create: { href: string; pending: boolean; name: string } | null;
};

type ListProps = {
  paths: Labels; title: string; token: string; listKey: string;
  config: { sorts: Labels; facets: Labels; tabs: Labels };
  state: { scope: 'mine' | 'all'; q: string; tab: string; sort: string; page: number; f: Record<string, string | string[]> };
  counts: Record<string, number>; choices: Record<string, Map<string, string>>;
  today: string; tomorrow: string; pages: number; size: number; total: number;
  showScope: boolean; partial?: boolean; sourceError: boolean; failed?: number;
  missingManager: boolean; live: boolean;
  chips: { key: string; index: number; label: string }[];
  byNumber: boolean;
} & (
  { kind: 'clients'; rows: ClientRow[]; extra: null } |
  { kind: 'orders'; rows: OrderRow[]; extra: {
    controls: Controls; admin: boolean;
    applications: { id: string; buyer: string; created: string }[];
  } }
);

export function HistoryControls({ report, review, unavailable, partial }: Controls) {
  return <>
    {report && <div className="ll-h-bar"><div className="actions">
      <a href="/history/report">Продажи по менеджерам</a>
      {review && <a href="/history/review">Связать с клиентами</a>}
    </div></div>}
    {(unavailable || partial) && <p role="status">{unavailable
      ? 'Не удалось обновить историю заказов. Показаны последние сохранённые данные.'
      : 'История заказов обновлена частично.'}</p>}
  </>;
}

export function historyControls(props: Controls) {
  return renderToStaticMarkup(<HistoryControls {...props} />);
}

function Client({ row, paths }: { row: ClientRow; paths: Labels }) {
  const { identity, phone, city, orders, orderCount, sales, manager, create } = row;
  return <li className="sl-row sl-clients">
    <Identity {...identity} />
    <div className="sl-phone">{phone}{city && <small>{city}</small>}</div>
    <div className="sl-last">{orders.length ? <>
      {orders.map(order => <Fragment key={order.href}>
        <a href={order.href}>№ {order.number}</a><small>{order.date}</small>
      </Fragment>)}
      <small>Заказов · {orderCount}</small>
    </> : 'Без заказов'}</div>
    <div className="sl-sales">{sales ? <>
      <strong>{sales.total}</strong><small>Покупок · {sales.count}</small>
      {sales.date && <small>{sales.date}</small>}
    </> : 'Нет покупок'}</div>
    <div className="sl-manager">{manager ? <><span>Ответственный · </span>{manager}</> : 'Без ответственного'}</div>
    <div className="sl-add">{create && <a href={create.href}
      aria-label={(create.pending ? 'Создать заявку' : 'Создать заказ') + ' · ' + create.name}>
      <Icon paths={paths} name="plus" size={17} />{create.pending ? 'Заявка' : 'Заказ'}
    </a>}</div>
  </li>;
}

function Select({ name, choices, value, paths }: {
  name: 'sort' | 'scope'; choices: Labels; value: string; paths: Labels;
}) {
  return <label className={'sl-' + name}>
    {name === 'sort' && <Icon paths={paths} name="arrow-up-down" size={18} />}
    <select name={name} aria-label={name === 'sort' ? 'Сортировка' : 'Область просмотра'} defaultValue={value}>
      {Object.entries(choices).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
    </select>
  </label>;
}

function Drawer({ kind, state: { f, scope }, choices, config, today, tomorrow, total }: ListProps) {
  function date(key: string, label: string) {
    return <span className="sl-date">
      <input type="date" aria-label={label} data-date={key} defaultValue={f[key] ?? ''} />
      <span aria-hidden="true" />
    </span>;
  }
  function group(key: string) {
    const options = choices[key];
    if ((key === 'owner' && scope === 'mine') || !options?.size) return null;
    const entries = [...options].sort((a, b) => a[1].localeCompare(b[1], 'ru'));
    const large = entries.length > 10;
    return <fieldset key={key}>
      <legend>{config.facets[key]}</legend>
      {large && <input type="search" className="sl-find" placeholder="Найти" aria-label={'Поиск · ' + config.facets[key]} />}
      <div className={large ? 'sl-options sl-scroll' : 'sl-options'}>
        {entries.map(([value, label]) => <label key={value}>
          <input type="checkbox" data-key={key} value={value} defaultChecked={f[key]?.includes(value)} />
          <span>{label}</span>
        </label>)}
      </div>
    </fieldset>;
  }
  return <dialog className="sl-dialog" aria-label="Фильтры">
    <div className="sl-bar"><h2>Фильтры</h2><button type="button" data-close="" aria-label="Закрыть фильтры">×</button></div>
    <div className="sl-inside">
      {kind === 'clients' ? Object.keys(choices).map(group) : <>
        {group('status')}
        <fieldset><legend>Дата получения</legend><div className="sl-dates">
          <button type="button" data-day={today} aria-pressed={f.due === today}>Сегодня</button>
          <button type="button" data-day={tomorrow} aria-pressed={f.due === tomorrow}>Завтра</button>
          {date('due', 'Дата получения')}
        </div></fieldset>
        {['payMethod', 'pay', 'method', 'warehouse', 'owner'].map(group)}
        <fieldset><legend>Создание заказа</legend><div className="sl-period">
          <label>С{date('from', 'Создан с')}</label><label>По{date('to', 'Создан по')}</label>
        </div></fieldset>
      </>}
    </div>
    <div className="sl-bar">
      <button type="button" data-clear="">Сбросить</button>
      <button type="button" data-apply="" aria-live="polite">Показать · {total}</button>
    </div>
  </dialog>;
}

function Pager({ state: { page }, pages, total, size }: ListProps) {
  if (pages <= 1) return null;
  const start = Math.max(1, Math.min(page - 1, pages - 2));
  return <nav className="sl-pages" aria-label="Страницы">
    <span>{(page - 1) * size + 1}–{Math.min(page * size, total)} из {total}</span>
    <div>
      {page > 1 && <button name="page" value={page - 1}>Назад</button>}
      {Array.from({length: Math.min(pages, 3)}, (_, i) => start + i).map(value =>
        <button key={value} name="page" value={value} aria-current={value === page ? 'page' : undefined}>{value}</button>)}
      {page < pages && <button name="page" value={page + 1}>Далее</button>}
    </div>
  </nav>;
}

function Results(props: ListProps) {
  const { kind, paths, byNumber, live, missingManager, state, chips, total } = props;
  return <div data-results="">
    {chips.length > 0 && <div className="sl-chips">
      {chips.map(({ key, index, label }) => <button key={key + ':' + index} type="button" data-drop={key}
        data-index={index} aria-label={'Снять фильтр ' + label}>{label} ×</button>)}
      {chips.length > 1 && <button type="button" data-reset="">Снять фильтры</button>}
    </div>}
    <div className="sl-count" role="status" data-total={total}>Найдено · {total}</div>
    {props.rows.length ? <>
      <StaffHeaders kind={kind} byNumber={byNumber} />
      <ul>{props.kind === 'clients'
        ? props.rows.map(row => <Client row={row} paths={paths} key={row.identity.href} />)
        : props.rows.map(row => <StaffOrderRow row={row} paths={paths} key={row.path} />)}</ul>
    </> : missingManager ? <div className="sl-none">
      <h2>Менеджер не определён</h2>
      {live ? <p>Проверьте привязку учётной записи с администратором.</p> :
        <p><a href="/profile">Выберите менеджера 1С в настройках заказов</a>, чтобы видеть его заказы здесь.</p>}
    </div> : <div className="sl-none">
      <h2>Совпадений нет</h2>
      <p>{kind === 'orders' && state.scope === 'mine'
        ? 'Измените условия поиска или выберите «Заказы отдела».'
        : 'Измените запрос или условия отбора.'}</p>
      {!chips.length && (state.q || state.tab !== 'all') && <button type="button" data-all="">Сбросить поиск</button>}
    </div>}
    <Pager {...props} />
  </div>;
}

function StaffList(props: ListProps) {
  const { kind, title, token, listKey, state, config, paths, counts, chips, showScope, partial, sourceError, failed, extra } = props;
  const clients = kind === 'clients';
  const prompt = clients ? 'Имя, телефон, питомник, город или № заказа' : '№ заказа, имя, телефон, питомник или адрес';
  return <section className="sl" data-kind={kind} data-key={listKey}>
    <form method="post" action={clients ? '/clients' : '/search'} role="search" autoComplete="off" data-page={state.page}>
      <div data-meta="">
        <input type="hidden" name="token" value={token} />
        <input type="hidden" name="filters" value={JSON.stringify(state.f)} />
        <input type="hidden" name="tab" value={state.tab} />
        <div className="sl-heading">
          <h1>{title}</h1>
          {showScope && <Select name="scope" paths={paths} value={state.scope}
            choices={clients ? { all: 'Весь отдел', mine: 'Мои клиенты' } : { mine: 'Мои заказы', all: 'Заказы отдела' }} />}
          {!clients && <a className="new-order" href="/manager/v2-orders"><Icon name="plus" size={19} paths={paths} />Создать заказ</a>}
        </div>
        {partial && <p role="status">Часть заказов временно недоступна. Обновите страницу позже.</p>}
        {sourceError && <p role="alert">Показаны данные последней успешной синхронизации.</p>}
        {failed != null && failed > 0 && <p role="alert">Не удалось обновить документы 1С · {failed}. Сведения могут быть неполными.</p>}
      </div>
      <div className="sl-panel">
        <div className="sl-tabs">{Object.entries(config.tabs).map(([key, label]) =>
          <button type="submit" name="pick" key={key} value={key} aria-pressed={state.tab === key}>
            <span>{label}</span><b>{counts[key]}</b>
          </button>)}</div>
        <div className="sl-tools">
          <div className="sl-search">
            <Icon name="search" size={19} paths={paths} />
            <span data-entry=""><StaffSearch q={state.q} prompt={prompt} /></span>
          </div>
          <button type="button" className="sl-filters">
            <Icon name="sliders-horizontal" size={18} paths={paths} />Фильтры{chips.length > 0 && <b>{chips.length}</b>}
          </button>
          <Select name="sort" paths={paths} choices={config.sorts} value={state.sort} />
          <noscript><button>Найти</button></noscript>
        </div>
        <div data-notice="" />
        <Results {...props} />
      </div>
      <Drawer {...props} />
    </form>
    <div data-extra="">{extra && <>
      <HistoryControls {...extra.controls} />
      {extra.applications.length > 0 && <details className="panel">
        <summary>Заявки без цен · {extra.applications.length}</summary>
        {extra.applications.map(row => <p key={row.id}><a href={'/manager/v2-orders/' + row.id}>{row.buyer} · {row.created}</a></p>)}
      </details>}
      {extra.admin && <div className="actions">
        <a href="/cjm#integrations">Проверка интеграций</a><a href="/cjm">Сверка CJM</a>
      </div>}
    </>}</div>
  </section>;
}

export function staffList(props: ListProps) {
  return renderToStaticMarkup(<StaffList {...props} />);
}
