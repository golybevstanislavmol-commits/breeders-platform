import { renderToStaticMarkup } from 'react-dom/server';
import { shopper, staff, valid, type Role } from '../roles.mts';
import { Icon, type Icons } from './Icon';
import { profilePages, profileTitle } from '../profilePages.mts';

const links = {
  account: ['/account', 'circle-user-round', 'Кабинет'],
  catalog: ['/catalog', 'layout-grid', 'Каталог'],
  favorites: ['/favorites', 'heart', 'Избранное'],
  cart: ['/cart', 'shopping-basket', 'Корзина'],
  purchases: ['/purchases', 'package', 'Заказы'],
  create: ['/manager/v2-orders', 'circle-plus', 'Создать'],
  orders: ['/', 'package', 'Заказы'],
  clients: ['/clients', 'users', 'Клиенты'],
  tasks: ['/tasks', 'clipboard-list', 'Задачи'],
  profile: [profilePages.details, 'settings', 'Настройки'],
  team: ['/team', 'users', 'Отдел'],
  club: ['/club', 'house', 'О клубе'],
  apply: ['/application', 'file-text', 'Заявка']
} as const;
type Section = keyof typeof links;
type NavProps = {
  role?: Role; active: string; paths: Icons;
  counts: { cart?: number; favorites?: number; total?: string; home?: boolean };
};

const byTitle = new Map<string, Section>([
  ['Клиенты', 'clients'], ['Мои заказы', 'purchases'], ['Заказы', 'orders'], ['Заказы отдела', 'orders'],
  ['Карточка заказа', 'orders'], ['Вступление в клуб', 'apply'], ['Моя заявка', 'apply'],
  ['Клуб ЛигаЛап', 'club'], ['Создать заказ', 'create']
]);
export function activeTab(title: string): Section {
  if (title.startsWith('Каталог')) return 'catalog';
  if (title.startsWith('Корзина') || title.startsWith('Оформление')) return 'cart';
  return byTitle.get(title) ?? 'account';
}

export function currentSection(title: string, active: string, role?: Role) {
  if (title.startsWith('Задачи')) return 'tasks';
  if (title.startsWith('Настройки') || title === profileTitle(true) || title === profileTitle(false) || title === 'Мои питомники')
    return shopper(role) ? 'account' : 'profile';
  if (title === 'Заказы отдела' && role === 'admin') return 'team';
  return active;
}

function sections({ role, active, counts }: NavProps): Section[] {
  if (!valid(role)) return [];
  if (shopper(role)) return ['catalog', 'favorites', 'account', 'purchases', 'cart', 'profile'];
  if (!staff(role)) return counts.home || active === 'club' ? ['club', 'account'] : ['club', 'apply', 'account'];
  const result: Section[] = ['catalog', 'create', 'orders', 'clients', 'account'];
  if (active !== 'account') result.push('tasks');
  if (!counts.home) result.push(role === 'admin' ? 'team' : 'profile');
  return result;
}

function Navigation(props: NavProps) {
  const { active, paths, counts } = props;
  const tabs = sections(props);
  if (!tabs.length) return null;
  return <nav className="ll-nav" aria-label="Разделы"><div>{tabs.map(section => {
    const [path, shape, label] = links[section];
    const cart = section === 'cart';
    return <a key={section} href={path} aria-current={section === active ? 'page' : 'false'}
      data-section={section} aria-labelledby={cart ? 'll-cart-label ll-cart-qty ll-cart-sum' : undefined}>
      <span><Icon paths={paths} name={shape} size={21} />
        {cart && <sup id="ll-cart-qty" className="ll-cart-count">{counts.cart || ''}</sup>}
        {section === 'favorites' && <sup className="ll-favorites-count">{counts.favorites || ''}</sup>}
      </span>{cart ? <><b id="ll-cart-label">{label}</b>
        <small id="ll-cart-sum" className="ll-cart-total">{counts.total || ''}</small></> : label}
    </a>;
  })}</div></nav>;
}
export function navigation(props: NavProps) {
  return renderToStaticMarkup(<Navigation {...props} />);
}

export function reviewNavigation() {
  return renderToStaticMarkup(<nav className="wrap actions">
    <a href="/">Заказы</a><a href="/catalog">Каталог</a><a href="/cjm">Сверка CJM</a>
  </nav>);
}

export function CatalogStatus({ outside = false }: { outside?: boolean }) {
  return <div id="dc-status" className={outside ? 'shop-city-status wrap' : 'dc-status'} role="status" />;
}

export function header({ tools, outside, ...props }: NavProps & {
  tools: { content: string }; outside: boolean;
}) {
  const { role, counts } = props;
  const href = !role ? '/' : shopper(role) && !counts.home ? '/catalog' : undefined;
  const nav = navigation(props);
  const logo = <img src="/brand/ligalap.svg?v=2" width={626} height={117} alt="ЛигаЛап"
    decoding="async" fetchPriority="low" />;
  const brand = renderToStaticMarkup(href ?
    <a className="ll-brand" href={href} aria-label="ЛигаЛап">{logo}</a> :
    <span className="ll-brand">{logo}</span>);
  const bar = <header className="ll-head"><div className="ll-bar"
    dangerouslySetInnerHTML={{ __html: brand + tools.content + nav }} /></header>;
  // The buyer catalogue replaces its header together with the results.
  // Keep the skip target after the menu across those replacements.
  return renderToStaticMarkup(outside ? <div className="ll-shop-head">{bar}<CatalogStatus outside /></div> :
    <>{bar}{shopper(role) && (props.active === 'catalog' || props.active === 'favorites') &&
      <span id="catalog-content" tabIndex={-1} />}</>);
}
