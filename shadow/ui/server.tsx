import { Icon, type Icons } from './Icon';
import { FilterAdmin, type FilterAdminProps } from './FilterAdmin';
import { Access, type AccessProps } from './Login';
import { ApplicationPicker, type FieldName } from './ApplicationPicker';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';
export { customerHistory, staffHeaders, staffOrderRow, productThumb } from './CustomerHistory';
export { staffList, historyControls } from './StaffList';
export { discountAdmin } from './DiscountAdmin';
export { staffTasks } from './StaffTasks';
export { catalogAction, catalogDetail } from './CatalogCards';
export { catalogFavorites, catalogGrid, catalogResults, catalogNotices } from './CatalogListing';
export * from './CabinetScreens';

// Only the V2 server supplies these fragments. They come from the existing
// escaping template helpers. Never pass a database field as a fragment.
type Fragment = { content: string };
type Link = [url: string, icon: string, label: string, note?: string];
export function filterAdmin({ paths, ...props }: Omit<FilterAdminProps, 'icon'> & { paths: Icons }) {
  return renderToString(<FilterAdmin {...props} icon={(name, size) => <Icon paths={paths} name={name} size={size} />} />);
}

type NavProps = {
  tabs: string[]; links: Record<string, Link>; active: string; paths: Icons;
  counts: { cart?: number; favorites?: number; total?: string };
};
function Navigation({ tabs, links, active, paths, counts }: NavProps) {
  return <nav className="ll-nav" aria-label="Разделы"><div>{tabs.map(section => {
    const [path, shape, label] = links[section]!;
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

type Notice = { message: string } & (
  { screen: 'tasks' } | { screen: 'order'; href: string } | { screen: 'loading'; title: string }
);
export function staffNotice(props: Notice) {
  switch (props.screen) {
    case 'loading': return renderToStaticMarkup(<><h1>{props.title}</h1><p role="status">{props.message}</p></>);
    case 'tasks': return renderToStaticMarkup(<section className="panel">
      <p role="alert">{props.message}</p><a href="/tasks">К задачам</a>
    </section>);
    case 'order': return renderToStaticMarkup(<><p role="alert">{props.message}</p>
      <a href={props.href}>Вернуться к заказу</a></>);
  }
}

function CatalogStatus({ outside = false }: { outside?: boolean }) {
  return <div id="dc-status" className={outside ? 'shop-city-status wrap' : 'dc-status'} role="status" />;
}

export function catalogPage({ content }: { content: Fragment }) {
  return renderToStaticMarkup(<>
    <CatalogStatus />
    <div id="ll-catalog" dangerouslySetInnerHTML={{ __html: content.content }} />
  </>);
}

export function header({ href, tools, nav, outside }: {
  href?: string; tools: Fragment; nav: Fragment; outside: boolean;
}) {
  const logo = <img src="/brand/ligalap.svg?v=2" width={626} height={117} alt="ЛигаЛап"
    decoding="async" fetchPriority="low" />;
  const brand = renderToStaticMarkup(href ?
    <a className="ll-brand" href={href} aria-label="ЛигаЛап">{logo}</a> :
    <span className="ll-brand">{logo}</span>);
  const bar = <header className="ll-head"><div className="ll-bar"
    dangerouslySetInnerHTML={{ __html: brand + tools.content + nav.content }} /></header>;
  return renderToStaticMarkup(outside ? <div className="ll-shop-head">{bar}<CatalogStatus outside /></div> : bar);
}

export function catalogSearch({ kind, q, paths }: { kind: string; q: string; paths: Icons }) {
  return renderToStaticMarkup(<div className="dc-top">
    <form className="dc-search" role="search" action="/catalog" method="get" autoComplete="off">
      <input name="kind" type="hidden" value={kind} />
      <div>
        <button type="submit" aria-label="Найти"><Icon paths={paths} name="search" size={21} /></button>
        <input name="q" type="search" maxLength={100} defaultValue={q} placeholder="Название, вкус или артикул"
          role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dc-suggestions" aria-label="Поиск по каталогу" />
        <button type="button" className="dc-clear" aria-label="Очистить поиск" hidden={!q}>×</button>
        <div id="dc-suggestions" role="listbox" aria-label="Подсказки" hidden />
      </div>
    </form>
  </div>);
}

export { catalogFacets } from './CatalogFacets';

type Suggestions = {
  paths: Icons; all: string; city?: string;
  items: { href: string; label: string; hint?: string; smart: boolean; fix: boolean }[];
  products: { href: string; title: string; thumb?: string; original?: string; packs: string[]; price: string }[];
};
function Option({ href, index, mode = '', children }: {
  href: string; index: number; mode?: string; children: React.ReactNode;
}) {
  return <a role="option" aria-selected="false" data-dc-link="" href={href} id={'dc-opt-' + index}
    className={'dc-option' + (mode ? ' ' + mode : '')}>{children}</a>;
}
export function catalogSuggestions({ paths, all, city, items, products }: Suggestions) {
  if (!items.length && !products.length)
    return renderToStaticMarkup(<p role="status">Ничего не нашлось. Попробуйте другое слово.</p>);
  return renderToStaticMarkup(<>
    {items.map(({ href, label, hint, smart, fix }, i) =>
      <Option key={i} href={href} index={i} mode={smart ? 'dc-smart' : ''}>
        <Icon paths={paths} name={smart ? 'sliders-horizontal' : fix ? 'search' : 'chevron-right'} size={18} />
        <span>{fix && 'Возможно, вы искали '}{label}{hint && <> <small>{hint}</small></>}</span>
      </Option>)}
    {products.length > 0 && <b className="dc-results-label">Товары{city && ' · ' + city}</b>}
    {products.map(({ href, thumb, original, title, packs, price }, i) =>
      <Option key={href} href={href} index={items.length + i} mode="dc-option-product">
        {thumb ? <img src={thumb} data-original={original} decoding="async" alt="" fetchPriority="low" referrerPolicy="no-referrer" />
          : <Icon paths={paths} name="shopping-bag" size={24} />}
        <span>{title}{packs.map((pack, n) => <small key={n}>{pack}</small>)}</span>
        <b>{price}</b>
      </Option>)}
    <Option href={all} index={items.length + products.length} mode="dc-all">
      Все результаты <Icon paths={paths} name="chevron-right" size={18} />
    </Option>
  </>);
}

type HomeProps = {
  role: string; primary: Link; shortcuts: Link[]; paths: Icons; token?: string;
  main: Fragment; passwordSaved: boolean; partial: boolean; defaultsSaved: boolean;
  contact?: { name: string; phone?: string };
};
function Account({ role, primary, shortcuts, paths, token, main, passwordSaved, partial, defaultsSaved, contact }: HomeProps) {
  const logout = token && <form className="ll-account-exit" method="post" action="/logout">
    <input type="hidden" name="token" value={token} />
    <button type="submit" className="quiet"><Icon paths={paths} name="log-out" size={18} /> Выйти</button>
  </form>;
  return <div className="ll-home" data-home={role}>
    {passwordSaved && <p className="ll-hint" role="status">Пароль сохранён. На других устройствах потребуется войти заново.</p>}
    {partial && <p className="ll-hint" role="status">Часть заказов временно недоступна.</p>}
    {defaultsSaved && <p className="ll-hint" role="status">Настройки заказов сохранены.</p>}
    <section className="ll-welcome">
      <h1>Мой кабинет</h1><p>Добрый день!</p>
      <a href={primary[0]}><Icon paths={paths} name={primary[1]} size={22} /> {primary[2]}</a>
    </section>
    <div className="ll-home-columns">
      <section dangerouslySetInnerHTML={{ __html: main.content }} />
      {contact || shortcuts.length ? <aside>
        {contact && <><h2>Ваш менеджер</h2><p>{contact.name}
          {contact.phone && <><br /><a href={'tel:' + contact.phone}>{contact.phone}</a></>}</p></>}
        {shortcuts.length > 0 && <><h2>Быстрый доступ</h2><div className="ll-links">
          {shortcuts.map(([path, name, label, note]) => <a key={path} href={path}>
            <span className="ll-tile"><Icon paths={paths} name={name} size={21} /></span>
            <span><b>{label}</b>{note && <small>{note}</small>}</span>
            <Icon paths={paths} name="chevron-right" size={18} />
          </a>)}
        </div></>}
        {logout}
      </aside> : logout}
    </div>
  </div>;
}
export function account(props: HomeProps) {
  return renderToStaticMarkup(<Account {...props} />);
}

type Layout = {
  title: string; active: string; head: Fragment; header: Fragment; content: Fragment; footer: Fragment;
  pageClass?: string; mainClass?: string;
};
export function layout({ title, active, head, header, content, footer, pageClass, mainClass }: Layout) {
  const main = renderToStaticMarkup(<main id="content" className={mainClass ?? 'wrap'}
    dangerouslySetInnerHTML={{ __html: content.content }} />);
  const skip = renderToStaticMarkup(<a className="skip" href="#content">К содержанию</a>);
  const meta = renderToStaticMarkup(<>
    <meta charSet="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="robots" content="noindex,nofollow" /><meta name="referrer" content="same-origin" />
    <title>{title + ' · ЛигаЛап'}</title>
  </>);
  return '<!doctype html>\n' + renderToStaticMarkup(<html lang="ru">
    <head dangerouslySetInnerHTML={{ __html: meta + head.content }} />
    <body className={pageClass ?? 'll-page'} data-view={active}
      dangerouslySetInnerHTML={{ __html: skip + header.content + main + footer.content }} />
  </html>);
}

export function access({ paths, ...screen }: AccessProps & { paths: Icons }) {
  return renderToStaticMarkup(<Access screen={screen} icon={<Icon paths={paths} name="user-round" size={26} />} />);
}

export function applicationPicker(name: FieldName, initial: string) {
  // The first render is also the accessible no-script input. Suggestions
  // use the local browser directory only after hydration.
  return renderToString(<ApplicationPicker name={name} initial={initial} entries={[]} />);
}

export { shopScreen } from './ShopScreen';

export { deskDefaults } from './OrdersSettings';
export { paymentPage, paymentPanel } from './Payment';
export { historyProfile, historyReport } from './History';
export { historyActions, historyCompare, historyExtra, historyKennelReview, historyMessage, historyReview } from './HistoryReview';

export { orderRegister, registerRow, auditBadge } from './OrderRegister';

export { deskScreen } from './DeskScreens';
export { logisticsScreen } from './LogisticsScreens';

export * from './OrderReview';

export { checks } from './Checks';
