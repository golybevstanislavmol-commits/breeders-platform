import { Access, type AccessProps } from './Login';
import { ApplicationPicker, type FieldName } from './ApplicationPicker';
import { renderToStaticMarkup, renderToString } from 'react-dom/server';

// Only the V2 server supplies these fragments. They come from the existing
// escaping template helpers. Never pass a database field as a fragment.
type Fragment = { content: string };
type Icons = Record<string, string>;
type Link = [url: string, icon: string, label: string, note?: string];
function Icon({ paths, name, size }: { paths: Icons; name: string; size: number }) {
  if (!Object.hasOwn(paths, name)) throw Error('UNKNOWN_ICON');
  return <svg width={size} height={size} viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.85"
    strokeLinecap="round" strokeLinejoin="round" fill="none" aria-hidden="true"
    dangerouslySetInnerHTML={{ __html: paths[name]! }} />;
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
  return renderToStaticMarkup(outside ? <div className="ll-shop-head">{bar}</div> : bar);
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
