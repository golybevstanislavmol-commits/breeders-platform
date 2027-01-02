import { Fragment, isValidElement, type ReactElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ProductThumb } from './ProductThumb';
import { Icon, type Icons } from './Icon';
import { Token } from './Login';

// The server wraps each slot with the view template's escaping helper first.
// These are only for pre-rendered, role-specific components (e.g. bank payment).
type Slot = { content: string } | ReactElement | null;
function SectionContent({ slot, className }: { slot: Slot; className?: string }) {
  if (isValidElement(slot)) return className ? <div className={className}>{slot}</div> : slot;
  return slot?.content ? <div className={className} dangerouslySetInnerHTML={{ __html: slot.content }} /> : null;
}

type Product = {
  link: string | null; thumb: ComponentProps<typeof ProductThumb>; title: string; sub: string;
  details: string[]; stock: Slot; quantity: string; sum: string;
};
type Pairs = [label: string, value: string][];
type Controls = {
  edit?: { href: string; label: string };
  payment?: {
    path: string; token: string; order: string; proof: string;
    due: string; paid?: string; options: { key: string; label: string }[];
  };
  local: boolean; reason?: string;
};
type Timeline = { history: { at: string; actor: string; label: string }[]; prior: Slot };

export function Details({ fields }: { fields: Pairs }) {
  return fields.length ? <dl>{fields.map(([label, value], index) =>
    <Fragment key={index}><dt>{label}</dt><dd>{value}</dd></Fragment>)}</dl> : null;
}

export function OrderProducts({ products }: { products: Product[] }) {
  return <ul className="products">{products.map((item, i) => {
    const info = <><ProductThumb {...item.thumb} />
      <div><strong>{item.title}</strong>
        <small>{item.sub}</small>
        {item.details.map((text, n) => <small key={n}>{text}</small>)}
        <SectionContent slot={item.stock} />
      </div></>;
    return <li key={i}>
      {item.link ? <a className="oc-product" href={item.link}>{info}</a> : <div className="oc-product">{info}</div>}
      <span>{item.quantity}</span><strong>{item.sum}</strong>
    </li>;
  })}</ul>;
}

export function OrderRepeat({ href }: { href: string }) {
  return <a className="primary" href={href}>Повторить заказ</a>;
}

function ChangeControls({ edit, payment, local, reason }: Controls) {
  return <section className="oc" aria-label="Изменение заказа">
    {(edit || payment) && <div className="oc-actions">
      {edit && <a className="oc-button" href={edit.href}>{edit.label}</a>}
      {payment && <details className="oc-payment">
        <summary className="oc-button">Изменить оплату</summary>
        <form method="post" action={payment.path}>
          <Token value={payment.token} />
          <input type="hidden" name="order" value={payment.order} />
          <input type="hidden" name="proof" value={payment.proof} />
          <fieldset><legend>Способ оплаты {payment.paid && 'остатка '}· {payment.due}</legend>
            {payment.paid && <p>Уже оплачено · {payment.paid}. Сумма заказа сохранится.</p>}
            {payment.options.map(p => <label key={p.key}><input type="radio" name="payment" required value={p.key} /> {p.label}</label>)}
          </fieldset>
          <button type="submit">Сохранить</button>
        </form>
      </details>}
    </div>}
    {local && <small>Изменения сохранятся в Shadow. Документы 1С и платежи останутся без изменений.</small>}
    {reason && <small>{reason}</small>}
  </section>;
}

function Changes({ history, prior }: Timeline) {
  return <details className="panel oc-log">
    <summary>История изменений{history.length && !prior ? ' · ' + history.length : ''}</summary>
    {history.map((entry, i) => <div className="entry" key={i}>
      <small>{entry.at} · {entry.actor}</small><p>{entry.label}</p>
    </div>)}
    <SectionContent slot={prior} />
  </details>;
}

type Card = {
  staff: boolean; title: string; created?: string; cancelled: boolean; status: string;
  products: Product[]; unavailable: boolean; method?: string; hasDelivery: boolean; deliveryNote?: string;
  handling: Pairs; buyer: Pairs; deliveryFields: Pairs; price: Pairs; total: string; paymentFields: Pairs;
  meta: Slot; badges: Slot; notices: Slot; actions: Slot; extra: Slot; settlement: Slot; payment: Slot; below: Slot;
  controls?: Controls; timeline?: Timeline; paths?: Icons;
  paymentView?: {label:string; tone:'pending'|'ok'|'warning'|'error'; advice?:string; history:Pairs};
  bankInfo?: Pairs;
  buyerPayment?: { revision:string; waiting:boolean; nonce?:string };
};
type PaymentProps = Pick<Card,'paymentFields'|'paymentView'|'buyerPayment'|'bankInfo'|'paths'|'payment'|'settlement'>;
function PaymentSection({paymentFields, paymentView: view, bankInfo, paths, payment, settlement, buyerPayment}: PaymentProps) {
  if (!view) return <>
    <Details fields={paymentFields} /><SectionContent slot={settlement} /><SectionContent slot={payment} />
  </>;
  const [method, ...balance] = paymentFields;
  const icon = view.tone === 'ok' ? 'circle-check' : view.tone === 'pending' ? 'clock-3' : 'info';
  return <>
    {method && <Details fields={[method]} />}
    <div className="oc-pay" data-buyer-payment={buyerPayment?.revision} data-waiting={buyerPayment?.waiting || undefined}>
      <div className={'oc-pay-state oc-pay-' + view.tone} role="status" aria-label="Статус оплаты">
        {paths && <Icon paths={paths} name={icon} size={18} />}<strong>{view.label}</strong>
      </div>
      <Details fields={balance} />
      {view.advice && <p className="oc-pay-note">{view.advice}</p>}
      <SectionContent slot={payment} className="oc-pay-actions" />
      <details className="oc-pay-history">
        <summary>История оплаты</summary>
        <ol>{view.history.map(([at,event],i) => <li key={i}><small>{at}</small>{event}</li>)}</ol>
        {!!bankInfo?.length && <Details fields={bankInfo} />}
        <SectionContent slot={settlement} />
      </details>
    </div>
    {buyerPayment?.waiting && buyerPayment.nonce && <>
      <span data-payment-watch="" role="status" />
      <script nonce={buyerPayment.nonce} src="/paymentClient.js?v=3" defer />
    </>}
  </>;
}
export function orderPayment(props: PaymentProps) {
  return renderToStaticMarkup(<PaymentSection {...props} />);
}
export function OrderCard(card: Card) {
  return <article className="order-card">
    <a className="back" href={card.staff ? '/' : '/purchases'}>← Все заказы</a>
    <div className="heading oc-title"><div><h1>{card.title}</h1>
      {card.created && <small>Создан · {card.created}</small>}<SectionContent slot={card.meta} /></div>
      <div className="actions">
        <span className={'tag ' + (card.cancelled ? 'warn' : 'syncing')}>{card.status}</span>
        <SectionContent slot={card.badges} />
      </div>
    </div>
    <SectionContent slot={card.notices} />
    <SectionContent slot={card.actions} className="oc-main-actions" />
    {card.controls && <ChangeControls {...card.controls} />}
    <div className="columns"><div className="oc-body">
      <section className="panel"><h2>Состав заказа</h2>
        {card.products.length ? <OrderProducts products={card.products} /> : <p>Состав не сохранён</p>}</section>
      {(card.buyer.length > 0 || card.hasDelivery || card.extra || card.unavailable) && <section className="panel">
        <h2>{card.staff ? 'Покупатель и доставка' : 'Получение'}</h2>
        {card.unavailable ? <p>Связь с клиентом запрещена.</p> : <>
          <Details fields={card.buyer} />
          {card.method && <h3>{card.method}</h3>}<Details fields={card.deliveryFields} />
          {card.deliveryNote && <p>{card.deliveryNote}</p>}
          <SectionContent slot={card.extra} /></>}
      </section>}
      {card.handling.length > 0 && <section className="panel"><h2>Обработка заказа</h2><Details fields={card.handling} /></section>}
    </div><aside className="oc-side"><section className="panel">
      <h2>Сумма заказа</h2><Details fields={card.price} />
      <div className="entry oc-total"><strong>{card.total}</strong></div>
      <h3>Оплата</h3><PaymentSection {...card} />
    </section></aside></div>
    <SectionContent slot={card.below} />
    {card.timeline && <Changes {...card.timeline} />}
  </article>;
}

export function orderCard(card: Card) {
  return renderToStaticMarkup(<OrderCard {...card} />);
}

export function orderProducts(props: { products: Product[] }) {
  return renderToStaticMarkup(<OrderProducts {...props} />);
}
type StaffActions = {
  subject?: string; href: string | null; notice?: string;
  confirmation?: { path: string; token: string; version: string };
};
export function staffReceiptActions({ subject, href, confirmation, notice }: StaffActions) {
  return renderToStaticMarkup(<>
    {notice && <p className="shop-note" role="status">{notice}</p>}
    {confirmation && <form className="oc-confirm" action={confirmation.path} method="post">
      <Token value={confirmation.token} />
      <input type="hidden" name="version" value={confirmation.version} />
      <button type="submit">Подтвердить заказ</button>
      <small>После подтверждения заказ уйдёт в 1С.</small>
    </form>}
    {subject && <a href={'/history/' + subject}>История клиента</a>}
    {href && <OrderRepeat href={href} />}
  </>);
}
export function orderPairs({ fields }: { fields: Pairs }) {
  return renderToStaticMarkup(<Details fields={fields} />);
}
export function orderControls(props: Controls) {
  return renderToStaticMarkup(<ChangeControls {...props} />);
}
export function orderTimeline(props: Timeline) {
  return renderToStaticMarkup(<Changes {...props} />);
}
