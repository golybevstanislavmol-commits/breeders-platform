import type { ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Identity, Timeline, Pager, type Person, type Entry, type Paging } from './History';
import { Token } from './Login';
import { OrderProducts, OrderRepeat } from './OrderCard';

type Search = { token: string; q: string; action: string };
type Decision = { scope: 'group' | 'order'; uid?: number; proof: string; label: string };
type Link = { href: string; text: string };
type Candidate = {
  person: Person; matches: string; differs: string; orders: number;
  recent: string[]; choices: Decision[];
};
type Compare = {
  token: string; q: string; order: { ref: string; number: string; label: string; status: string;
    href: string; amount: string; date: string; name: string; phones: string; kennel: string;
    address: string; contact: string; shared: boolean; override: boolean; count: number };
  choice?: { profile?: Link; actor: number; time: string };
  products: ComponentProps<typeof OrderProducts>['products'];
  related: Entry[]; choices: Decision[]; candidates: Candidate[];
};
type Document = {
  pair: string; proof: string; ref: string; buyer: string; total: string;
  order: Link; document: Link; siteInfo: string; info: string; lines: string[];
  decision?: { action: string; actor: number; time: string };
};
type Tab = { href: string; text: string; active: boolean };
type Review = {
  conflicts: { id: number; name: string; role: string }[];
  token: string; q: string; results: Link[]; orders: Entry[]; tabs: Tab[]; filters: Tab[];
  total: number; pending: number; documents: Document[] | null; pager: Paging;
  rows: { href: string; name: string; note: string; number: string; date: string; count: number; label: string; candidates: number }[];
};

function Find({ action, token, q }: Search) {
  return <form action={action} method="post" className="ll-h-find" role="search" autoComplete="off">
    <Token value={token}/>
    <input type="search" aria-label="Найти клиента" name="q" defaultValue={q} placeholder="Поиск клиента"
      maxLength={120} data-phone="search" required/>
    <button>Найти</button><small>Телефон, имя, питомник или номер заказа</small>
  </form>;
}

function Decisions({ token, order, choices }: { token: string; order: string; choices: Decision[] }) {
  return <div className="ll-h-buttons">{choices.map(({ proof, scope, uid, label }) =>
    <form key={scope} method="post" action="/history/confirm">
      <Token value={token}/>
      <input type="hidden" name="proof" value={proof}/>
      <input type="hidden" name="ref" value={order}/>
      <input type="hidden" name="scope" value={scope}/>
      {!!uid && <input type="hidden" name="uid" value={uid}/>}
      <button name="action" value={uid ? 'link' : 'separate'} className={scope === 'group' && uid ? '' : 'quiet'}>{label}</button>
    </form>)}</div>;
}
function SharedWarning() {
  return <small className="alert">Несколько номеров. Проверьте, кто покупатель и кто получатель.</small>;
}

export function historyCompare({ token, q, order: o, choice, products, related, choices, candidates }: Compare) {
  const action = o.href + '/compare';
  return renderToStaticMarkup(<>
    <a href="/history/review">← К проверке</a><h1>Связать или разделить</h1>
    <p>В зарегистрированном кабинете клиент увидит выбранные вами заказы. Гостевые карточки видны только сотрудникам. Решение можно изменить здесь же.</p>
    <div className="ll-h-pair"><div>
      <section className="panel"><small>{o.label}</small>
        <h2><a href={o.href}>№ {o.number}</a> · {o.amount}</h2><p>{o.date} · {o.status}</p>
        <div className="ll-h-id">
          <b>{o.name}</b><span>{o.phones}</span>
          {o.kennel && <span>Питомник · {o.kennel}</span>}
          <span>{o.address}</span>
          {o.contact && <small>Контакт · {o.contact}</small>}
          {o.shared && <SharedWarning/>}
        </div>
        {choice && <p>{choice.profile ? <a href={choice.profile.href}>{choice.profile.text}</a> : o.label}
          <small>Администратор № {choice.actor} · {choice.time}</small></p>}
        <details><summary>Состав заказа · {o.count}</summary><div className="order-card"><OrderProducts products={products}/></div></details>
        {!related.length ? <p>По этим данным можно подтвердить только один документ.</p> : <>
          <h3>Группа · {related.length}</h3>
          <p>Решение для группы действует на заказы с тем же телефоном, именем и питомником, включая будущие. Отдельные решения сохраняются.</p>
          <details><summary>Проверить заказы группы</summary><Timeline rows={related}/></details>
          {o.override && <p>Для этого заказа действует отдельное решение. Чтобы изменить его, выберите действие «только № {o.number}».</p>}
        </>}
        <Decisions token={token} order={o.ref} choices={choices}/>
      </section></div>
      <section className="panel"><h2>Профиль клиента</h2><Find {...{ action, token, q }}/>
        {q && <a href={action}>Вернуться к подсказкам</a>}
        {!candidates.length && <p>{q ? 'Нет подходящих профилей.' : 'По телефону профиля нет. Найдите покупателя по имени или другому номеру.'}</p>}
        {candidates.length > 1 && <p className="alert">Найдено несколько профилей. Сверьте данные перед выбором.</p>}
        {candidates.map(c => <div className="ll-h-candidate" key={c.person.id}>
          <Identity person={c.person}/>
          <p>{c.matches ? 'Совпадает · ' + c.matches : 'Совпадений нет'}</p>
          {c.differs && <p className="alert">Различается · {c.differs}</p>}
          <a href={'/history/u' + c.person.id}>История · {c.orders}</a>
          {c.recent.map((text, i) => <small key={i}>{text}</small>)}
          <Decisions token={token} order={o.ref} choices={c.choices}/>
        </div>)}
      </section>
    </div>
  </>);
}

function DocumentPair({ data, token }: { data: Document; token: string }) {
  const { order, document, buyer, total, siteInfo, info, lines, decision, ref, pair, proof } = data;
  return <article className="panel">
    <h2><a href={order.href}>Заказ № {order.text}</a> · <a href={document.href}>Документ № {document.text}</a></h2>
    <p>{buyer} · {total}</p><p>Заказ · {siteInfo}<br/>Документ · {info}</p>
    <details><summary>Состав</summary>{lines.map((line, i) => <p key={i}>{line}</p>)}</details>
    {decision && <p>{decision.action === 'merge' ? 'Объединены' : 'Разные заказы'} · Администратор № {decision.actor} · {decision.time}</p>}
    <form className="actions" method="post" action="/history/confirm">
      <Token value={token}/>
      <input type="hidden" name="scope" value="document"/>
      <input type="hidden" name="ref" value={ref}/>
      <input type="hidden" name="pair" value={pair}/>
      <input type="hidden" name="proof" value={proof}/>
      {decision ? <button name="action" value="undo" className="quiet">Отменить решение</button> : <>
        <button name="action" value="merge">Это один заказ</button><button className="quiet" name="action" value="distinct">Разные заказы</button>
      </>}
    </form>
  </article>;
}

function Tabs({ title, tabs }: { title: string; tabs: Tab[] }) {
  if (!tabs.length) return null;
  return <div className="ll-h-bar"><nav aria-label={title}>{tabs.map(tab =>
    <a key={tab.href} href={tab.href} aria-current={tab.active ? 'page' : 'false'}>{tab.text}</a>)}</nav></div>;
}
export function historyReview({ conflicts, token, q, results, orders, tabs, filters, total, pending, documents, rows, pager }: Review) {
  return renderToStaticMarkup(<>
    <a href="/">← Все заказы</a><h1>Связать с клиентами</h1>
    <p>Если в заказе один телефон и он совпадает с одним профилем, заказ сразу попадает в историю клиента. Здесь можно проверить спорные случаи и исправить связь.</p>
    {!!conflicts.length && <details className="panel"><summary>Проверить роль клиента · {conflicts.length}</summary>
      <p>В старых заказах встречаются обе роли. Сохранена роль действующего входа.</p>
      {conflicts.map(u => <p key={u.id}><a href={'/history/u' + u.id}>{u.name} · № {u.id}</a> · {u.role}</p>)}
    </details>}
    <Find action="/history/review" token={token} q={q}/>
    {q && <section className="panel"><h2>Профили</h2>
      {results.map(r => <p key={r.href}><a href={r.href}>{r.text}</a></p>)}
      <h2>Заказы для сверки</h2><Timeline rows={orders}/><a href="/history/review">Сбросить поиск</a>
    </section>}
    <Tabs title="Проверка заказов" tabs={tabs}/><Tabs title="Совпадения по телефону" tabs={filters}/>
    {documents ? <>
      <p>Совпало пар · {total}. Ожидают решения · {pending}.</p>
      <p>Совпали клиент, день, сумма и состав. До подтверждения обе покупки учитываются отдельно. Решение не меняет клиента.</p>
      {documents.map(data => <DocumentPair key={data.pair} data={data} token={token}/>)}
    </> : <>
      <p>Групп и отдельных документов · {total}</p>
      <div className="ll-h-list">{rows.map(row => <a key={row.href} href={row.href}>
        <span>{row.name}<small>{row.note}</small>
          <small>№ {row.number} · {row.date} · Заказов в группе · {row.count}</small></span>
        <span>{row.label}<small>Профилей · {row.candidates}</small></span></a>)}</div>
    </>}
    <Pager {...pager}/>
  </>);
}

type Actions = {
  history?: Link; compare?: string; repeat?: string;
  search?: Search & { matches: { person: Person; href: string }[] };
};
export function historyActions({ history, compare, repeat, search }: Actions) {
  return renderToStaticMarkup(<>
    {history && <a href={history.href}>История клиента · {history.text}</a>}
    {compare && <a href={compare}>Связать или разделить</a>}
    {repeat && <OrderRepeat href={repeat}/>}
    {search && <details open={!!search.q}><summary>Повторить заказ</summary>
      <p>Выберите покупателя только для нового заказа. Исходный заказ в его истории не появится.</p>
      <Find {...search}/>
      {search.matches.map(({ person, href }) => <div className="ll-h-candidate" key={person.id}>
        <Identity person={person}/><OrderRepeat href={href}/>
      </div>)}
      {search.q && !search.matches.length && <p>Профиль не найден</p>}
    </details>}
  </>);
}
type Extra = { duplicate?: string; label?: string; shared?: boolean; paid?: string; due?: string; related?: Entry[] };
export function historyExtra({ duplicate, label, shared, paid, due, related }: Extra) {
  return renderToStaticMarkup(<>
    {duplicate && <p>Учтён в истории один раз · <a href={'/orders/' + duplicate}>Заказ № {duplicate}</a></p>}
    {label && <small>{label}</small>}{shared && <SharedWarning/>}
    {paid && <p>Внесено · {paid} · Остаток · {due}</p>}
    {related && <details className="panel"><summary>Связанные документы · {related.length}</summary>
      <p>Заказы с тем же телефоном, именем и питомником. У каждого заказа может быть своя привязка.</p>
      <Timeline rows={related}/>
    </details>}
  </>);
}

export function historyMessage({ text, href, label, alert }: { text: string; href: string; label: string; alert?: boolean }) {
  return renderToStaticMarkup(<><p role={alert ? 'alert' : undefined}>{text}</p><a href={href}>{label}</a></>);
}

type KennelReview = {
  token: string; revision: string;
  report: {
    orders: number; customers: number; matched: number; ineligible: number; cards: number; filled: number;
    added?: number; updated?: number; newlyFilled?: number; verified?: number; contacts?: number; profiles?: number; covered?: number;
  };
  rows: { key: string; prior: string; title: string; count: number; example: string; reason: string; enabled: boolean; manual?: boolean }[];
};

export function historyKennelReview({ token, revision, report, rows }: KennelReview) {
  const complete = report.added !== undefined;
  const available = rows.filter(row => row.enabled && !row.manual).length;
  const manual = rows.filter(row => row.enabled && row.manual).length;
  return renderToStaticMarkup(<div className="ll-history">
    <h1>Названия питомников из заказов</h1>
    <div className="ll-h-report">
      <section className="panel">
        {complete && <>
          <h2>Перенос завершён</h2>
          <dl>
            <div><dt>Добавлено названий</dt><dd>{report.added}</dd></div>
            <div><dt>Обновлено карточек</dt><dd>{report.updated}</dd></div>
            <div><dt>Заполнено впервые</dt><dd>{report.newlyFilled}</dd></div>
            <div><dt>Изменения проверены в базе</dt><dd>{report.verified}</dd></div>
          </dl>
        </>}
        <h2>Комментарии к заказам</h2>
        <dl>
          <div><dt>Заказов с упоминанием питомника</dt><dd>{report.orders}</dd></div>
          <div><dt>Клиентов в этих заказах</dt><dd>{report.customers}</dd></div>
          <div><dt>Название уже было в карточке</dt><dd>{report.matched}</dd></div>
          {complete && <div><dt>Заказов с совпадением после переноса</dt><dd>{report.covered}</dd></div>}
          <div><dt>Заказов вне выборки клиентов</dt><dd>{report.ineligible}</dd></div>
        </dl>
      </section>
      <section className="panel">
        <h2>Справочник клиентов</h2>
        <dl>
          <div><dt>Карточек в выборке</dt><dd>{report.cards}</dd></div>
          <div><dt>Карточек с названиями</dt><dd>{report.filled}</dd></div>
          <div><dt>Без названия</dt><dd>{report.cards - report.filled}</dd></div>
          {complete && <>
            <div><dt>Обновлено профилей</dt><dd>{report.profiles}</dd></div>
            <div><dt>Обновлено архивных контактов</dt><dd>{report.contacts}</dd></div>
          </>}
        </dl>
        <p>{complete ? 'Прежние названия сохранены. Остальные карточки не изменились.' :
          'Перенос можно выполнить один раз. Добавятся только отмеченные или введённые названия. Прежние названия сохранятся, остальные карточки останутся без изменений.'}</p>
      </section>
    </div>
    {!complete && <form method="post" action="/history/review/kennels" autoComplete="off">
      <Token value={token}/>
      <input type="hidden" name="revision" value={revision}/>
      <section className="panel">
        <h2>{manual ? 'Готовые названия' : 'Доступно для добавления'} · {available}</h2>
        {!!manual && <p>Для ручного ввода · {manual}. Скопируйте название дословно из комментария. Чтобы пропустить строку, оставьте поле пустым.</p>}
        {!!(available || manual) && <p>Сверьте название с комментарием и проверьте, кому принадлежит питомник.</p>}
        {!rows.length && <p>Новых названий в комментариях нет.</p>}
        {rows.map((row, index) => <article key={row.key} className="ll-h-candidate">
          {row.enabled && !row.manual ? <label className="da-check">
            <input type="checkbox" name={row.key} value="1" aria-describedby={'kennel-info-' + index}/>
            <strong>{row.title}</strong>
          </label> : <div className="heading"><strong>{row.title}</strong>{!row.enabled && <span className="tag">Пропущено</span>}</div>}
          <div id={'kennel-info-' + index} className="ll-h-id">
            <small>Заказов · {row.count}</small>
            {row.prior && <span>В карточке · {row.prior}</span>}
            {row.example && <span>Из комментария · «{row.example}»</span>}
            {row.reason && <span className="alert">{row.reason}</span>}
          </div>
          {row.enabled && row.manual && <label>Название из комментария · {row.key}
            <input type="text" name={row.key} maxLength={80} autoComplete="off" aria-describedby={'kennel-info-' + index}/>
          </label>}
        </article>)}
      </section>
      {!!(available || manual) && <div className="ll-h-buttons">
        <button type="submit" name="action" value="apply">Добавить выбранные названия</button>
      </div>}
    </form>}
  </div>);
}

export function historyPage({ body }: { body: { content: string } }) {
  return renderToStaticMarkup(<div className="ll-history" dangerouslySetInnerHTML={{ __html: body.content }} />);
}
