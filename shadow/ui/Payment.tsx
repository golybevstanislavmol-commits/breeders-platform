import { renderToStaticMarkup } from 'react-dom/server';

type BalanceProps = { paid?: string; due: string; expires: string };
function Balance({ paid, due, expires }: BalanceProps) {
  return <>
    {paid && <dl><dt>Уже оплачено</dt><dd>{paid}</dd></dl>}
    <div className="heading entry"><strong>К оплате</strong><strong>{due}</strong></div>
    <small>Ссылка действует до {expires} МСК</small>
  </>;
}

export function paymentPanel({ balance, staff, url, expiresAt, nonce }: {
  balance: BalanceProps; staff: boolean; url: string; expiresAt: number; nonce?: string;
}) {
  return renderToStaticMarkup(<>
    <Balance {...balance} />
    <div className="entry" data-tbank-link="" data-expires-at={expiresAt}>
      <a data-tbank-open="" className="primary" href={url} rel="noreferrer" referrerPolicy="no-referrer">
        {staff ? 'Открыть оплату' : 'Перейти к оплате'}</a>
      {staff && <>
        <label>Ссылка для покупателя<input data-tbank-url="" readOnly value={url} /></label>
        <div><button type="button" className="quiet" data-tbank-copy="">Копировать ссылку</button></div>
      </>}
    </div>
    {staff && <>
      <small role="status" data-tbank-feedback="" />
      {nonce && <script nonce={nonce} src="/paymentClient.js?v=1" defer />}
    </>}
  </>);
}

function Details({ path, error }: { path: string; error?: string }) {
  return <form className="entry" action={path + '/items'} method="post" autoComplete="off">
    <h2>Состав заказа</h2>
    <label>Последние 4 цифры телефона покупателя
      <input name="digits" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} required placeholder="••••" autoComplete="off" />
    </label>
    {error && <p role="alert">{error}</p>}
    <button className="quiet" type="submit">Показать состав</button>
  </form>;
}

type Summary = {
  view: 'summary'; path: string; number: string; total: string; state: string;
  pending?: { balance: BalanceProps; changed: boolean; ticket: string };
};
type Contents = {
  view: 'items'; path: string; error?: string;
  order?: { products: { content: string }; delivery?: string; total: string };
};
type Props = Summary | Contents | { view: 'missing' };

function SummaryView({ path, number, total, state, pending }: Summary) {
  return <>
    <p>{number}</p>
    <div className="heading"><span>Сумма заказа</span><strong>{total}</strong></div>
    {pending && <>
      <Balance {...pending.balance} />
      {pending.changed && <p role="alert">Проверьте сумму ещё раз и подтвердите оплату.</p>}
      <form method="post" action={path + '/confirm'}>
        <input type="hidden" name="ticket" value={pending.ticket} />
        <button type="submit">{pending.balance.paid ? 'Доплатить' : 'Оплатить'} в Сбере</button>
      </form>
      <p>Реквизиты карты вводятся на странице банка.</p>
      <Details path={path} />
    </>}
    {state === 'checking' && <><p>Не оплачивайте заказ повторно. Проверьте статус через минуту.</p>
      <a href={path}>Проверить оплату</a></>}
    {['expired', 'review'].includes(state) && <p>Свяжитесь с менеджером. Если деньги списаны, не оплачивайте заказ повторно.</p>}
    <p><a href="/account">В кабинет</a></p>
  </>;
}

function ContentsView({ path, error, order }: Contents) {
  return <>
    {order ? <>
      {/* The same server-rendered, public-only line items as the order card. */}
      <div className="order-card" dangerouslySetInnerHTML={{ __html: order.products.content }} />
      {order.delivery && <p>Доставка · {order.delivery}</p>}
      <p><strong>Итого · {order.total}</strong></p>
    </> : error ? <Details path={path} error={error} /> : <p>Состав заказа недоступен.</p>}
    <p><a href={path}>Вернуться к оплате</a></p>
  </>;
}

export function paymentPage(props: Props & { title: string }) {
  return renderToStaticMarkup(<section className="panel login">
    <h1>{props.title}</h1>
    {props.view === 'items' ? <ContentsView {...props} /> : props.view === 'summary' ? <SummaryView {...props} /> :
      <p>Проверьте ссылку или запросите её у менеджера.</p>}
  </section>);
}
