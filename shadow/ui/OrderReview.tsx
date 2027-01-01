import { renderToStaticMarkup } from 'react-dom/server';
import { Details, OrderRepeat } from './OrderCard';
import { TrainingBadge } from './OrderRegister';
import { Token } from './Login';
import { Icon, type Icons } from './Icon';

type Fields = [string,string][];
type Experiment = {
  saved?: Fields; error?: string; action?: string; token: string; revision: number;
  status: string; options: [string,string][]; total: string; label: string; note?: string;
};
function Draft({ saved, error, action, token, revision, status, options, label, total, note }: Experiment) {
  return <section className="panel experiment"><h2>Черновик изменений</h2>
    <p>Черновик не меняет заказ и документы 1С. При обновлении заказа черновик сбросится.</p>
    {saved && <div className="result"><b>Сохранённые изменения</b><Details fields={saved} /></div>}
    {error && <p role="alert">{error}</p>}
    {!action ? <p>Изменения недоступны.</p> : <form method="post" action={action} autoComplete="off">
      <Token value={token} /><input type="hidden" name="revision" value={revision} />
      <label>Статус<select name="status" required defaultValue={status}>
        {options.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select></label>
      <label>{label}<input name="total" inputMode="decimal" maxLength={13} pattern="[0-9]{1,10}([.,][0-9]{1,2})?" required defaultValue={total} /></label>
      <label>Заметка<textarea rows={3} maxLength={500} name="note" defaultValue={note} /></label>
      <div className="actions"><button name="action" value="save">Сохранить черновик</button>
        {saved && <button className="quiet" name="action" value="clear" formNoValidate>Сбросить</button>}
      </div>
    </form>}
  </section>;
}

type Review = {
  title: string; fields: Fields; alerts: string[]; messages: string[];
  lines: { line: string; sum: string; cancelled: boolean; packs: number; quantity: number; product: string; warehouse?: string; series?: string }[];
  invoices: { number: string; total: string; status: string }[];
};
function Comparison({ title, fields, alerts, messages, lines, invoices }: Review) {
  return <section className="panel" id="reconcile"><div className="heading"><h2>{title}</h2></div>
    <Details fields={fields} />
    {alerts.map((text, i) => <p key={i} role="alert">{text}</p>)}
    {messages.map((text, i) => <p key={i}>{text}</p>)}
    {lines.length > 0 && <details className="entry">
      <summary>Строки документа 1С · {lines.length}</summary>
      {lines.map((item, i) => <div className="entry" key={i}>
        <b>Строка {item.line} · {item.sum}</b>{item.cancelled && ' · Отменена'}
        <small>Упаковок · {item.packs} · Единиц · {item.quantity}</small>
        <small>Товар · {item.product}</small>
        {item.warehouse && <small>Склад · {item.warehouse}</small>}
        {item.series && <small>Серия · {item.series}</small>}
      </div>)}
    </details>}
    {invoices.map((invoice, i) => <div key={i} className="entry">Счёт № {invoice.number} · {invoice.total}
      <small>{invoice.status}</small></div>)}
  </section>;
}

type InvoiceProps = {
  amount: string; greater: boolean; fields: Fields; explanation: string; notice?: string; warning: boolean;
  untraced: boolean; differences: string[]; sales?: string[]; changes: string[]; schedule?: Fields;
};
function Invoice({ bill, paths }: { bill: InvoiceProps; paths: Icons }) {
  return <section className="panel ll-invoice" id="invoice"><h2>Счёт и заказ в 1С</h2>
    <div className="ll-mast"><div><small>Разница в суммах</small><strong>{bill.amount}</strong></div>
      <Icon name="git-compare-arrows" paths={paths} size={30} /></div>
    <p className="alert">Счёт на {bill.amount} {bill.greater ? 'больше' : 'меньше'} заказа.</p>
    <Details fields={bill.fields} />
    <p>{bill.explanation}</p>
    {bill.notice && <p className={bill.warning ? 'alert' : ''}>Указание курьеру при сверке · {bill.notice}.
      {bill.warning && ' Сумма отличается от заказа. Перед сбором нужна проверка.'}</p>}
    {bill.untraced && <p>По записи журнала точный состав изменения не установлен.</p>}
    {bill.differences.length > 0 && <><h3>Из чего сложилась разница</h3>
      {bill.differences.map((text, i) => <p key={i}>{text}</p>)}
      <p>Изменения строк в сумме совпадают с разницей между документами.</p></>}
    {bill.sales ? bill.sales.map((text, i) => <p key={i}>{text}</p>) : <p>Сумма по реализациям не подтверждена.</p>}
    {bill.changes.map((text, i) => <p key={i}>{text}</p>)}
    {bill.schedule ? <Details fields={bill.schedule} /> : <p>Сверка обоих графиков пока не подтверждена.</p>}
    <p>Счёт сам по себе не подтверждает оплату. До выяснения расхождения не запрашивайте оплату повторно.</p>
  </section>;
}

export function orderReview({ paths, bill, open, review, draft }: {
  paths: Icons; bill?: InvoiceProps; open: boolean; review: Review; draft?: Experiment;
}) {
  return renderToStaticMarkup(<>
    {bill && <Invoice bill={bill} paths={paths} />}
    <details className="panel oc-diagnostics" open={open}>
      <summary>Сверка с 1С</summary><Comparison {...review} />
    </details>
    {draft && <Draft {...draft} />}
  </>);
}

export function orderSettlement({ totals, payments, points }: {
  totals: Fields; payments: Fields[]; points: { amount: number; note: string }[];
}) {
  return renderToStaticMarkup(<>
    <Details fields={totals} />
    {payments.map((fields, i) => <div key={i} className="entry"><Details fields={fields} /></div>)}
    {points.map(({ amount, note }, i) => <div key={i} className="entry">Баллы · {amount} <small>{note}</small></div>)}
  </>);
}

export function priorChanges({ changes, versions }: {
  changes: { at: string; actor: string; status?: string; note?: string; fields: Fields }[];
  versions: { title: string; fields: Fields; items: string[] }[];
}) {
  return renderToStaticMarkup(<>
    {changes.map((e, i) => <article className="entry" key={i}>
      <b>{e.at}</b> · {e.actor}
      {e.status && <p>{e.status}</p>}{e.note && <p>{e.note}</p>}
      {e.fields.map(([name, value], j) => <div key={j}><b>{name}</b><small>{value}</small></div>)}
    </article>)}
    {versions.length > 0 && <h3>Предыдущие версии копии</h3>}
    {versions.map((v, i) => <details className="entry" key={i}>
      <summary>{v.title}</summary><Details fields={v.fields} />
      {v.items.map((text, j) => <p key={j}>{text}</p>)}
    </details>)}
  </>);
}

export function orderLinks({ create, profile, preview, repeat }: {
  create: string; profile?: string; preview?: { token: string; query: string }; repeat?: string;
}) {
  return renderToStaticMarkup(<>
    <a href={create}>Создать заказ для клиента</a>
    {profile && <a href={profile}>История клиента</a>}
    {preview && <form method="post" action="/preview"><Token value={preview.token} />
      <input type="hidden" name="q" value={preview.query} />
      <button className="quiet" name="action" value="search">Посмотреть кабинет клиента</button></form>}
    {repeat && <OrderRepeat href={repeat} />}
  </>);
}

export function orderMeta({ training, version }: { training: boolean; version?: string }) {
  return renderToStaticMarkup(<>{training && <TrainingBadge />}{version && <small>{version}</small>}</>);
}

export function orderNotices({ removed, warning }: { removed: boolean; warning?: string }) {
  return renderToStaticMarkup(<>
    {removed && <p role="alert">Заказ недоступен. Показана последняя сохранённая копия.</p>}
    {warning && <p role="alert">{warning} Проверьте документ перед обработкой.</p>}
  </>);
}
