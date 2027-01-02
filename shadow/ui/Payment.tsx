import { renderToStaticMarkup } from 'react-dom/server';
import { Token } from './Login';

type BalanceProps = { paid?: string; due: string; expires: string };
function Balance({ paid, due, expires }: BalanceProps) {
  return <>
    {paid && <dl><dt>Уже оплачено</dt><dd>{paid}</dd></dl>}
    <div className="heading entry"><strong>К оплате</strong><strong>{due}</strong></div>
    <small>Банковская сессия до {expires} МСК</small>
  </>;
}

type StaffControls = {
  action: string; token: string; proof?: string; sync?: boolean; checked?: string; message?: string;
  buyer?: string; recipient?: string;
};

function PaymentFields({ token, proof }: StaffControls) {
  return <>
    <Token value={token} />
    {proof && <input type="hidden" name="proof" value={proof} />}
  </>;
}

function Sms({ controls }: { controls: StaffControls }) {
  if (!controls.buyer || !controls.proof) return controls.message ? null :
    <small>Отправка СМС недоступна. Ссылку можно скопировать.</small>;
  return <details className="oc-payment">
    <summary className="oc-button">Отправить СМС</summary>
    <form method="post" action={controls.action} autoComplete="off">
      <PaymentFields {...controls} />
      {controls.recipient ? <fieldset>
        <legend>Кому отправить ссылку</legend>
        <label><input type="radio" name="recipient" value="buyer" defaultChecked />{controls.buyer}</label>
        <label><input type="radio" name="recipient" value="recipient" />{controls.recipient}</label>
      </fieldset> : <>
        <input type="hidden" name="recipient" value="buyer" />
        <strong>{controls.buyer}</strong>
      </>}
      <button type="submit" name="action" value="sms">Подтвердить отправку</button>
    </form>
  </details>;
}

type PanelProps = {
  balance?: BalanceProps; staff: boolean; url?: string; expiresAt?: number; nonce?: string; resume?: boolean; controls?: StaffControls; preview?: boolean;
};

export function PaymentPanel({ balance, staff, url, expiresAt, nonce, controls, preview, resume }: PanelProps) {
  if (preview) return <p role="status">В режиме «Войти как» в кабинете покупателя оплата недоступна. Откройте заказ в кабинете менеджера или администратора.</p>;
  return <>
    {staff && controls && <div id="order-payment">
      {controls.checked && <small>{controls.checked}</small>}
      {controls.message && <p role="status">{controls.message}</p>}
      {controls.sync && <form method="post" action={controls.action}>
        <PaymentFields {...controls} />
        <button type="submit" className="quiet" name="action" value="sync">Проверить оплату</button>
      </form>}
    </div>}
    {url && (resume || (balance || staff && controls) && expiresAt != null) && <>
      {balance && <Balance {...balance} />}
      {resume && <small>При открытии этой же ссылки проверим оплату и при необходимости обновим банковскую сессию.</small>}
      <div className="entry" data-tbank-link="" data-resume={resume || undefined} data-expires-at={expiresAt}>
        {staff && <>
          <label>Ссылка для покупателя<input data-tbank-url="" readOnly value={url} /></label>
          <div className="oc">
            <div className="oc-actions">
              <button type="button" className="oc-button" data-tbank-copy="">Копировать</button>
              {!resume && controls && <Sms controls={controls} />}
            </div>
          </div>
        </>}
        <a data-tbank-open="" className={staff ? 'oc-open-payment' : 'primary'} href={url} rel="noreferrer" referrerPolicy="no-referrer">
          {staff ? 'Открыть оплату' : 'Перейти к оплате'}</a>
      </div>
      {staff && <>
        <small role="status" data-tbank-feedback="" />
        {nonce && <script nonce={nonce} src="/paymentClient.js?v=2" defer />}
      </>}
    </>}
  </>;
}

export function paymentPanel(props: PanelProps) {
  return renderToStaticMarkup(<PaymentPanel {...props} />);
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
