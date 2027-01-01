import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Icon, type Icons } from './Icon';
import { EmailField, type EmailFieldProps } from './Legal';
import { ProductThumb } from './ProductThumb';
import { ShopQuantity } from './ShopQuantity';

type Markup = { content: string };
type City = {
  screen: 'city'; paths: Icons; token: string; returnTo: string; current: string;
  warehouses: { id: string; name: string }[];
};
type Address = Record<string, string | undefined>;
export type Book = {
  token: string; addressVersion: string; path: string; list: Address[];
  fields: { key: string; label: string; max: number; required: boolean }[];
  canAdd: boolean; form?: Address; remove?: Address; error?: string;
};

function Hidden({ name, value }: { name: string; value: string | number }) {
  return <input type="hidden" name={name} value={value} />;
}

function CityPicker({ paths, token, returnTo, current, warehouses }: City) {
  return <form className="shop-city" method="post" action="/shop-city" aria-label="Город заказа">
    <Hidden name="token" value={token} /><Hidden name="returnTo" value={returnTo} />
    <label><Icon paths={paths} name="map-pin" size={18} /><span>Город</span>
      <select name="orderWarehouse" aria-label="Город заказа" required defaultValue={current}>
        {warehouses.map(w => <option key={w.id} value={w.id}>{w.name}</option>)}
      </select>
    </label>
    <noscript>Для автоматической смены города включите JavaScript.</noscript>
  </form>;
}

function addressLine(a: Address, city = true) {
  return [city && a.city, a.street, a.flat && 'кв. / офис ' + a.flat,
    a.entrance && 'подъезд ' + a.entrance, a.floor && 'этаж ' + a.floor].filter(Boolean).join(', ');
}

export function AddressBook({ token, addressVersion, path, fields, list, canAdd, form, remove, error }: Book) {
  const hidden = (id?: string) => <>
    <Hidden name="token" value={token} /><Hidden name="addressVersion" value={addressVersion} />
    {id && <Hidden name="id" value={id} />}
  </>;
  const cancel = <button className="quiet" formNoValidate name="action" value="address-cancel">Отмена</button>;
  const editor = (a: Address) => <form className="panel ll-address-edit" method="post" action={path} autoComplete="off">
    {hidden(a.id)}
    <div className="ll-address-fields">{fields.map(({ key, label, max, required }) =>
      <label key={key}>{label}<input name={key} defaultValue={a[key] || ''} maxLength={max} required={required}
        placeholder={key === 'label' ? 'Например, дом или работа' : undefined} /></label>)}</div>
    {list.length > 0 && list[0]?.id !== a.id && <label className="ll-address-default">
      <input type="checkbox" name="primary" value="1" defaultChecked={a.primary === '1'} /> Сделать основным</label>}
    <div className="ll-address-buttons">
      <button name="action" value={a.id ? 'address-save' : 'address-create'}>Сохранить адрес</button>{cancel}
    </div>
  </form>;
  return <section className="ll-addresses" id="street"><h2>Мои адреса</h2>
    {error && <p role="alert">{error}</p>}
    {remove ? <form className="panel" method="post" action={path}>
      {hidden(remove.id)}
      <h3>Удалить адрес?</h3><p>{addressLine(remove)}</p><p>В оформленных заказах адрес сохранится.</p>
      <div className="ll-address-buttons"><button name="action" value="address-delete">Удалить адрес</button>{cancel}</div>
    </form> : form ? <><h3>{form.id ? 'Изменить адрес' : 'Новый адрес'}</h3>{editor(form)}</> : <>
      <p>{list[0]?.city ? 'Основной адрес подставится при оформлении заказа.' : list.length ?
        'Для доставки укажите населённый пункт в сохранённом адресе.' : 'Добавьте первый адрес, чтобы не вводить его при заказе.'}</p>
      {list.map((a, i) => <form key={a.id} className="panel ll-address" method="post" action={path}>
        {hidden(a.id)}
        <div><h3>{a.label || a.city || 'Уточните город'}{!i && a.city && <span>Основной</span>}</h3>
          <div>{addressLine(a, !!a.label)}</div></div>
        <div className="ll-address-buttons">
          <button className="quiet" name="action" value="address-edit">Изменить</button>
          {i > 0 && a.city && <button className="quiet" name="action" value="address-primary">Сделать основным</button>}
          <button className="quiet" name="action" value="address-confirm">Удалить</button>
        </div>
      </form>)}
      {canAdd && <details className="ll-address-add"><summary>+ Добавить адрес</summary>{editor({})}</details>}
    </>}
  </section>;
}

type Auth = { token: string; kind: string };
type Stock = { text: string; shortage?: boolean };
type Product = { id: number; sku: string; name: string; pack: string };
type Item = Product & {
  brand: string; href: string; thumbnail: ComponentProps<typeof ProductThumb>; qty: number;
  stock: Stock[]; byStore: boolean; price: string | null; subtotal: string | null;
  unpriced: boolean; was?: string; review?: boolean; before?: string; discount?: number;
};
type Removed = Product & { removed: true; count: string; undoKey: string; until: string };
type Summary = { count: string; total: string; pending: number; stockNote: string };
type Cart = Summary & Auth & {
  screen: 'cart'; nav: { cart: number; total: string }; warehouse: string;
  items: (Item | Removed)[]; empty: boolean; notice: Markup; error: Markup; message: string;
  bar: { label: string; review?: string } | null;
};
type Checkout = Summary & Auth & {
  screen: 'checkout'; email: EmailFieldProps; comment: string; items: Item[]; orderKey: string;
  delivery: number | ''; free: number | ''; goods: number; sections: Markup; working: boolean;
};
type Repeat = {
  screen: 'repeat'; number: string | number; count: number; total: number;
  mirrored: boolean; changed: boolean; skipped: string; replacement: Markup | null;
};

function Credentials({ token, kind }: Auth) {
  return <><Hidden name="token" value={token} /><Hidden name="kind" value={kind} /></>;
}

function StockLines({ rows }: { rows: Stock[] }) {
  return rows.map((row, index) =>
    <small key={index} className={row.shortage ? 'shop-supply' : undefined}>{row.text}</small>);
}

function Undo({ item, auth }: { item: Removed; auth: Auth }) {
  return <li className="shop-removed" id={'removed-' + item.id}>
    <form method="post" action="/cart">
      <Credentials {...auth} /><Hidden name="id" value={item.id} /><Hidden name="key" value={item.undoKey} />
      <span role="status"><b>Удалено · {item.count}</b>
        <small>{item.name} · {item.pack} · Арт. {item.sku}</small>
        <small>Можно вернуть до {item.until} МСК</small>
      </span>
      <button name="action" value="undo" aria-label={'Вернуть в корзину, арт. ' + item.sku}>Вернуть</button>
    </form>
  </li>;
}

function Saving({ item }: { item: Item }) {
  return item.before && <b className="dc-saving">−{item.discount}%</b>;
}

function CartItem({ item, auth }: { item: Item; auth: Auth }) {
  const { id, name, sku, pack, brand, qty, price, before, subtotal, stock } = item;
  const availability = <StockLines rows={stock} />;
  return <li className="panel" id={'line-' + id}>
    <a className="shop-description" href={item.href}>
      <ProductThumb {...item.thumbnail} /><span><b>{brand}</b>{name}<small>{pack} · Арт. {sku}</small></span>
    </a>
    <div className="shop-stocks">{item.byStore
      ? <details><summary>В наличии · По складам</summary>{availability}</details> : availability}</div>
    <form method="post" action="/cart">
      <Credentials {...auth} /><Hidden name="id" value={id} /><Hidden name="expected" value={qty} />
      {price ? <div>
        {item.was && <small>Ранее в корзине · {item.was}</small>}
        {item.review && <small>Цена изменилась</small>}
        <small>{before && <><del>{before}</del>{' '}</>}{price} × {qty}{before && <> <Saving item={item} /></>}</small>
        <strong>{subtotal}</strong>
      </div> : item.unpriced ? <div className="shop-pending">Без цены<small>Цену уточнит менеджер</small></div>
        : <p className="alert">Недоступно для заказа</p>}
      <button className="shop-save" name="action" value="save">Обновить</button>
      <div className="shop-step"><ShopQuantity raw={String(qty)} row={{
        min: '0', max: '999', step: '1', label: 'Количество упаковок, арт. ' + sku,
        less: 'Уменьшить количество, арт. ' + sku, more: 'Увеличить количество, арт. ' + sku
      }} /></div>
      <button className="shop-remove" name="action" value="remove" formNoValidate>Удалить</button>
    </form>
  </li>;
}

function Basket({ items, empty, kind, token, stockNote, pending, message, bar, total }: Cart) {
  const auth = { kind, token }, catalog = '/catalog?kind=' + kind;
  return <>
    {stockNote && <p className="shop-note">{stockNote}</p>}
    {!!items.length && <section aria-label="Состав корзины"><ul className="shop-lines">
      {items.map(item => 'removed' in item
        ? <Undo key={item.id} item={item} auth={auth} />
        : <CartItem key={item.id} item={item} auth={auth} />)}
    </ul></section>}
    {empty ? <section className="panel"><h2>Корзина пуста</h2>
      <p>Выберите товар и фасовку в каталоге.</p><div className="actions"><a href={catalog}>Перейти в каталог</a></div>
    </section> : <>
      <a className="shop-more" href={catalog}>＋ Добавить товары</a>
      {pending > 0 && <p className="shop-note">Без цены · {pending}. Можно заказать все товары. Менеджер назначит цены после оформления.</p>}
      {message && <p role="alert">{message}</p>}
      {bar && <div className="shop-bar">
        <div><small>{bar.label}</small><strong>{total}</strong></div>
        {bar.review ? <form method="post" action="/cart">
          <Credentials {...auth} /><Hidden name="review" value={bar.review} />
          <button name="action" value="accept">Принять новые цены</button>
        </form> : <a href="/checkout" className="shop-buy" aria-label="Оформить заказ">К оформлению</a>}
      </div>}
    </>}
  </>;
}

function Composition({ items, stockNote, count, pending, total }: Checkout) {
  return <>
    {stockNote && <p className="shop-note">{stockNote}</p>}
    <details className="panel shop-composition">
      <summary>Состав · {count}</summary>
      <ul className="shop-summary">{items.map(item => <li key={item.id}>
        <ProductThumb {...item.thumbnail} />
        <div><a href={item.href}>{item.name}</a>
          <small>{item.pack} · Арт. {item.sku} · {item.qty}{item.unpriced ? ' шт.' : ' × ' + item.price}</small>
          {item.before && <small><del>{item.before}</del> <Saving item={item} /></small>}
          <StockLines rows={item.stock} />
        </div>
        <strong>{item.unpriced ? 'Цену назначит менеджер' : item.subtotal}</strong>
      </li>)}</ul>
      <div className="shop-total"><strong>{pending ? 'Сумма позиций с ценой' : 'Товары'}</strong><strong>{total}</strong></div>
    </details>
  </>;
}

function Contacts({ email, comment }: Checkout) {
  return <section className="df-box"><h2>Контакты покупателя</h2><EmailField {...email} />
    <label>Комментарий к заказу<textarea name="comment" rows={2} maxLength={500}
      placeholder="Например, позвонить за час до приезда" defaultValue={comment} /></label>
  </section>;
}

function CheckoutForm(props: Checkout) {
  const { token, kind, orderKey, goods, delivery, free, count, total, pending, working, sections } = props;
  // The server builds delivery and payment fields once for both checkout flows.
  // Preserve their native form ownership and direct-child layout.
  const main = renderToStaticMarkup(<Composition {...props} />) + sections.content + renderToStaticMarkup(<Contacts {...props} />);
  return <>
    <link rel="stylesheet" href="/deskForm.css?v=25" />
    <link rel="stylesheet" href="/deliveryCheckout.css?v=2" />
    <link rel="stylesheet" href="/deskTheme.css?v=3" />
    <div className="shadow-desk">
      <form method="post" action="/checkout" className="df" data-shop="" data-base="/checkout" autoComplete="off"
        data-pending={pending ? 1 : 0} data-goods={goods} data-delivery={delivery} data-free={free}>
        <Credentials token={token} kind={kind} /><Hidden name="key" value={orderKey} /><Hidden name="expected_delivery" value="" />
        <div className="df-main" dangerouslySetInnerHTML={{ __html: main }} />
        <aside className="df-box df-total">
          <h2>{pending ? 'Предварительный расчёт' : 'Сумма заказа'}</h2>
          {pending > 0 && <p>Менеджер назначит цены на {pending} поз. Итог с доставкой появится в «Моих заказах» без повторного подтверждения.</p>}
          <div aria-live="polite">
            <div className="df-row"><span>{count}</span><b>{total}</b></div>
            <div className="df-row" id="df-delivery-cost"><span id="df-method">Доставка</span><b id="df-fee" /></div>
            <div className="df-row df-sum"><span id="df-caption">{pending ? 'Сумма позиций с ценой' : 'Итого'}</span>
              <strong id="df-amount">{total}</strong></div>
          </div>
          {!working && <small className="desk-safety">Заказ не передаётся в обработку. Оплаты и резерва не будет.</small>}
          <noscript>Для расчёта доставки и оформления включите JavaScript.</noscript>
          <button type="submit" className="df-submit" disabled>{working ? 'Оформить заказ' : 'Сохранить черновик'}</button>
          <a className="shop-back" href="/cart">Вернуться в корзину</a>
        </aside>
      </form>
    </div>
  </>;
}

function RepeatNotice({ number, count, total, mirrored, changed, skipped, replacement }: Repeat) {
  return <p className="shop-notice" role="status">
    Перенесено позиций из заказа № {number} · {count} из {total}.
    {mirrored && ' Проверьте текущие цены и наличие перед оформлением.'}
    {changed && ' Цены изменились. Проверьте новую сумму.'}
    {skipped && <small>Не добавлены · {skipped}. Проверьте фасовки и цены в каталоге или освободите место в корзине.</small>}
    {replacement && <span dangerouslySetInnerHTML={{ __html: replacement.content }} />}
  </p>;
}

type Page = { screen: 'page'; title: string; error?: string; content: Markup };
type Screen = City | Cart | Checkout | Page | Repeat | { screen: 'stock'; rows: Stock[] };
export function shopScreen(props: Screen) {
  switch (props.screen) {
    case 'city': return renderToStaticMarkup(<CityPicker {...props} />);
    case 'stock': return renderToStaticMarkup(<StockLines rows={props.rows} />);
    case 'checkout': return renderToStaticMarkup(<CheckoutForm {...props} />);
    case 'repeat': return renderToStaticMarkup(<RepeatNotice {...props} />);
    case 'cart': {
      const alert = props.error.content ? renderToStaticMarkup(<p role="alert" dangerouslySetInnerHTML={{ __html: props.error.content }} />) : '';
      return renderToStaticMarkup(<div className="shop-cart" data-cart-count={props.nav.cart} data-cart-total={props.nav.total}
        data-warehouse={props.warehouse} dangerouslySetInnerHTML={{
          __html: props.notice.content + alert + renderToStaticMarkup(<Basket {...props} />)
        }} />);
    }
    case 'page': {
      const heading = renderToStaticMarkup(<><div className="heading"><h1>{props.title}</h1></div>
        {props.error && <p role="alert">{props.error}</p>}</>);
      return renderToStaticMarkup(<div className="shop" dangerouslySetInnerHTML={{ __html: heading + props.content.content }} />);
    }
  }
}
