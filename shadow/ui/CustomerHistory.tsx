import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';
import { ProductThumb } from './ProductThumb';
import { Identity, type IdentityProps } from './StaffIdentity';

export { productThumb } from './ProductThumb';

type HeaderProps = { kind: 'orders' | 'clients'; shopper?: boolean; personal?: boolean; byNumber?: boolean };
type RepeatLink = { href: string; number: string | number };
type FirstItem = {
  href: string | null; thumbnail: ComponentProps<typeof ProductThumb> | null; name: string; more: number;
};
type SharedOrder = {
  title: string; path: string; date: string; tone?: string; status: string;
  receive: string; address?: string; warehouse?: string;
  payMethod?: string; payLabel?: string; pay?: string; amount: string; amountNote: string;
};
type CustomerOrder = SharedOrder & { shopper: true; repeat: RepeatLink | null };
export type OrderRow = CustomerOrder | (SharedOrder & {
  shopper: false; action?: string; ownerOnly?: boolean; manager?: string;
} & ({ identity: IdentityProps } | { item: FirstItem }));

export function StaffHeaders({ kind, shopper, personal, byNumber }: HeaderProps) {
  const columns = kind === 'clients'
    ? ['Клиент', 'Телефон и город', byNumber ? 'По номеру' : 'Последний заказ', 'Покупки', 'Ответственный', '']
    : ['№ заказа', !shopper && (personal ? 'Состав' : 'Клиент'), 'Статус', 'Получение и склад',
        !shopper && 'Менеджер заказа', 'Оплата', 'Сумма', ''];
  return <div className={`sl-row sl-${kind} sl-labels`}>
    {columns.map((column, i) => column !== false &&
      <span key={i} className={i === 4 ? 'sl-manager' : i === 6 ? 'sl-price' : ''}>{column}</span>)}
  </div>;
}

function FirstProduct({ item }: { item: FirstItem }) {
  const label = <>{item.thumbnail && <ProductThumb {...item.thumbnail} />}<b>{item.name}</b></>;
  return <div className="sl-name">
    {item.href ? <a href={item.href}>{label}</a> : label}
    {item.more > 0 && <small>Ещё позиций · {item.more}</small>}
  </div>;
}

export function RepeatOrderLink({ link, paths }: { link: RepeatLink; paths: Icons }) {
  return <a className="ll-again" href={link.href} aria-label={`Повторить заказ № ${link.number}`}>
    <Icon paths={paths} name="rotate-ccw" size={18} /> Повторить
  </a>;
}

export function StaffOrderRow({ row, paths }: { row: OrderRow; paths: Icons }) {
  return <li className="sl-row sl-orders">
    <div className="sl-id"><a className="sl-target" href={row.path}>{row.title}</a><small>{row.date}</small></div>
    {!row.shopper && ('item' in row ? <FirstProduct item={row.item} /> : <Identity {...row.identity} />)}
    <div className="sl-state">
      <span className="sl-status" data-tone={row.tone}>{row.status}</span>
      {!row.shopper && row.action && <small className="sl-warning">
        <Icon paths={paths} name="triangle-alert" size={14} />{row.action}
      </small>}
    </div>
    <div className="sl-delivery">
      {row.receive && <span><Icon paths={paths} name="calendar-days" size={15} />{row.receive}</span>}
      {row.address && <small className="sl-address"><Icon paths={paths} name="map-pin" size={15} />{row.address}</small>}
      {row.warehouse && <small>Склад · {row.warehouse}</small>}
      {!row.receive && !row.address && !row.warehouse && <small>Нет данных о получении</small>}
    </div>
    {!row.shopper && <div className="sl-manager">{row.manager
      ? <><span>{row.ownerOnly ? 'Ответственный за клиента' : 'Менеджер заказа'} · </span>{row.manager}</>
      : <span className="sl-no-manager">Не указан</span>}</div>}
    <div className="sl-pay">
      <span title={row.payLabel}>{row.payMethod}</span>
      {row.pay && <small className={row.pay === 'Оплачен' ? 'sl-paid' : ''}>{row.pay}</small>}
    </div>
    <div className="sl-price">{row.amount}{row.amountNote && <small>{row.amountNote}</small>}</div>
    {row.shopper
      ? <div className="sl-repeat">{row.repeat && <RepeatOrderLink link={row.repeat} paths={paths} />}</div>
      : <span className="sl-chevron"><Icon paths={paths} name="chevron-right" size={16} /></span>}
  </li>;
}

export function staffHeaders(props: HeaderProps) {
  return renderToStaticMarkup(<StaffHeaders {...props} />);
}
export function staffOrderRow(props: ComponentProps<typeof StaffOrderRow>) {
  return renderToStaticMarkup(<StaffOrderRow {...props} />);
}

type RepeatIdentity = { ref: string } | { id: number; key: string };
type RepeatPlan = {
  count: number; total: number; amount: string | null; priced: number;
  pending: string[]; skipped: string[]; hasCart: boolean;
};
type HistoryProps = { paths: Icons } & (
  | { screen: 'list'; kind: string; partial?: boolean; drafts: boolean; rows: CustomerOrder[] }
  | { screen: 'fields'; identity: RepeatIdentity }
  | { screen: 'link'; link: RepeatLink }
  | { screen: 'replacement'; href: string }
  | { screen: 'updating' }
  | { screen: 'missing'; skipped: string[]; href: string }
  | { screen: 'repeat'; token: string; kind: string; identity: RepeatIdentity; plan: RepeatPlan | null }
);

function RepeatFields({ identity }: { identity: RepeatIdentity }) {
  return 'ref' in identity ? <input type="hidden" name="ref" value={identity.ref} /> :
    <><input type="hidden" name="id" value={identity.id} /><input type="hidden" name="key" value={identity.key} /></>;
}

function Replacement({ href }: { href: string }) {
  return <a href={href}>Подобрать замену в каталоге</a>;
}

function ItemNames({ items }: { items: string[] }) {
  return <ul>{items.map((name, i) => <li key={i}>{name}</li>)}</ul>;
}

function Missing({ items }: { items: string[] }) {
  return items.length ? <div className="shop-repeat-missing">Не перенесём в корзину<ItemNames items={items} /></div> : null;
}

function RepeatPreview({ plan }: { plan: RepeatPlan }) {
  return <div className="shop-repeat-plan">
    Доступно для повтора · {plan.count} из {plan.total}
    {plan.pending.length ? <>
      {plan.amount && <strong>Сумма позиций с ценой ({plan.priced}) · {plan.amount}</strong>}
      <div className="shop-repeat-pending">Добавим без цены · {plan.pending.length}
        <ItemNames items={plan.pending} />Цену уточнит менеджер.
      </div>
    </> : <strong>{plan.amount
      ? <>Товары в корзине после повтора · {plan.amount}. Доставку рассчитаем при оформлении.</>
      : 'Сумму нужно проверить в корзине'}</strong>}
    {plan.hasCart && <small>Для одинаковой фасовки оставим большее количество. Остальные товары в корзине сохранятся.</small>}
    <Missing items={plan.skipped} />
  </div>;
}

function CustomerHistory(props: HistoryProps) {
  switch (props.screen) {
    case 'fields': return <RepeatFields identity={props.identity} />;
    case 'link': return <RepeatOrderLink link={props.link} paths={props.paths} />;
    case 'replacement': return <Replacement href={props.href} />;
    case 'updating': return <p>Обновляем каталог. Повтор заказа будет доступен позже.</p>;
    case 'missing': return <>
      <Missing items={props.skipped} />
      <p>Нет доступных товаров для повтора. <Replacement href={props.href} /></p>
    </>;
    case 'repeat': return <form className="shop-repeat" id="repeat" method="post" action="/cart">
      <input type="hidden" name="token" value={props.token} />
      <input type="hidden" name="kind" value={props.kind} />
      <RepeatFields identity={props.identity} />
      {props.plan && <RepeatPreview plan={props.plan} />}
      <button name="action" value={'ref' in props.identity ? 'repeatPurchase' : 'repeat'}>Повторить заказ</button>
      {!props.plan?.pending.length && <small>Перенесём доступные товары в корзину по текущим ценам.</small>}
    </form>;
    case 'list': return <section className="sl sl-shopper">
      <h1>Мои заказы</h1>
      {props.partial && <p role="status">Часть заказов временно недоступна. Обновите страницу позже.</p>}
      {props.drafts && <p>Черновики доступны до выхода из кабинета или завершения сеанса.</p>}
      {props.rows.length ? <div className="sl-panel">
        <StaffHeaders kind="orders" shopper />
        <ul>{props.rows.map(row => <StaffOrderRow key={row.path} row={row} paths={props.paths} />)}</ul>
      </div> : !props.partial && <section className="panel">
        <h2>Заказов пока нет</h2><p><a href={`/catalog?kind=${props.kind}`}>В каталог</a></p>
      </section>}
    </section>;
  }
}

export function customerHistory(props: HistoryProps) {
  return renderToStaticMarkup(<CustomerHistory {...props} />);
}
