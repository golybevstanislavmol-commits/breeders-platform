import { Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TrainingBadge } from './OrderRegister';

type Link = { href: string; text: string };
type Example = Link & { note: string };
type Background = {
  summary: string; examples: Example[]; candidates: Example[]; notes: string[];
  trial?: { number: string; description: string; conditions: string }; prior: string;
};
type Task = {
  id: string; name: string; meaning: string; observed: number; runs: number;
  alert: boolean; result: string; issues: Link[]; seen: Link[]; note?: string; history?: Background;
};
type Stock = {
  summary: string; missing: boolean; count: number;
  groups: { product: string; href?: string; changes: string[] }[];
};
type Check = {
  id: string; title: string; info: string; progress: string; review: number; metrics: string[];
  stock?: Stock; direct?: string; reading?: string; alerts: Link[]; examples: Link[];
};
type Differences = { links: Link[]; comparison: string }[];
type Integrations = { scenarios: string[]; errors: number; checks: Check[]; current: Differences; cancelled: Differences };
type Report = {
  scanned: number; stamp: string; read: number; stale: boolean; integrations?: Integrations;
  examples: number; issues: number; errors: number; invalid: number; invalidRows: Link[];
  blocked?: { count: number; rechecked: number; reasons: string[] };
  history?: { paragraphs: string[]; warnings: string[]; disputes: Example[] };
  tasks: Task[];
};

function Links({ links }: { links: Link[] }) {
  return links.map(({ href, text }, i) => <Fragment key={i}><a href={href}>{text}</a>{' '}</Fragment>);
}
function Paragraphs({ rows }: { rows: string[] }) {
  return rows.map((text, i) => <p key={i}>{text}</p>);
}
function Examples({ entries }: { entries: Example[] }) {
  return entries.map(({ href, text, note }, i) => <p key={i}><a href={href}>{text}</a> · {note}</p>);
}

function History({ summary, examples, candidates, notes, trial, prior }: Background) {
  return <>
    <h3>Заказы и их история</h3><p>{summary}</p>
    {examples.length > 0 && <><b>Факты сайта</b><Examples entries={examples} /></>}
    {candidates.length > 0 && <><b>Требуют подтверждения</b><Examples entries={candidates} /></>}
    <Paragraphs rows={notes} />
    {trial && <><h3>Пример расчёта · {trial.number}</h3>
      <p>{trial.description}</p><p>Условия смоделированы в копии. {trial.conditions}</p></>}
    <p>{prior}</p>
  </>;
}
function TaskRow({ task: t }: { task: Task }) {
  return <details className="cjm-row" data-task={t.id}>
    <summary><span className="cjm-line">
      <span>{t.id} · {t.name}</span><span><small>Факты</small>{t.observed}</span>
      <span><small>Проверки</small>{t.runs}</span>
      <span className={t.alert ? 'alert' : ''}><small>Расхождения</small>{t.result}</span>
    </span></summary>
    <p>{t.meaning}</p>{t.history && <History {...t.history} />}
    {!t.observed && <p>Подходящих фактов в срезе нет.</p>}
    {t.issues.length > 0 && <p>Проверить вручную · <Links links={t.issues} /></p>}
    {t.seen.length > 0 && <p>Примеры · <Links links={t.seen} /></p>}
    {t.note && <p>{t.note}</p>}
  </details>;
}

function Financial({ current, cancelled }: Pick<Integrations, 'current' | 'cancelled'>) {
  if (!current.length && !cancelled.length) return null;
  const render = (rows: Differences) => rows.map((v, i) => <p key={i}><Links links={v.links} /> · {v.comparison}</p>);
  return <article className="integration"><h3>Суммы для сверки</h3>
    <p>До запроса оплаты сверьте поступления и актуальную сумму. Прочерк означает, что однозначной суммы нет.</p>
    {current.length > 0 && <><h4>Действующие заказы · {current.length}</h4>{render(current)}</>}
    {cancelled.length > 0 && <><h4>Отменённые заказы · {cancelled.length}</h4>
      <p>Деньги по этим заказам собирать нельзя. Если сумма осталась в указании курьеру, проверьте отмену доставки.</p>
      {render(cancelled)}</>}
  </article>;
}

function StockCheck({ summary, missing, count, groups }: Stock) {
  return <>
    <p>{summary}</p>
    {missing && <p>Если по складу нет данных, на витрине показываем 0. В сверке такой ноль не учитываем.</p>}
    {count > 0 && <details><summary>Изменения по складам · {count}</summary>
      <p>Количество упаковок в копии каталога и на витрине. Снимки сделаны в разное время. Изменения могут быть связаны с продажами и поставками.</p>
      {groups.map(({ product, href, changes }, i) => <p key={i}>
        {href ? <a href={href}>{product}</a> : product}
        {changes.map((v, j) => <Fragment key={j}><br />{v}</Fragment>)}
      </p>)}
    </details>}
  </>;
}
function IntegrationsPanel({ data, scanned }: { data: Integrations; scanned: number }) {
  return <section className="panel" id="integrations"><h2>Проверка интеграций</h2>
    <p>Заказы сайта · {scanned}. В каждой строке своя выборка. Проверяются копии и данные чтения 1С. Новые платежи, сообщения и изменения документов не отправляются.</p>
    <details className="panel"><summary>Пять сценариев · данные прежнего сайта</summary>
      <p>В этом отчёте доступны только исходные данные.</p><Paragraphs rows={data.scenarios} />
    </details>
    <Financial current={data.current} cancelled={data.cancelled} />
    {data.errors > 0 && <p role="alert">Некоторые проверки не завершились · {data.errors}</p>}
    {data.checks.map(c => <article className="integration" data-integration={c.id} key={c.id}>
      <h3>{c.id} · {c.title}</h3><p>{c.info}</p>
      <p><b>{c.progress}</b>{c.review > 0 && <> · <strong className="alert">Требуют сверки · {c.review}</strong></>}</p>
      <p>{c.metrics.map((metric, i) => <span key={i}>{metric}</span>)}</p>
      {c.stock && <StockCheck {...c.stock} />}
      {c.direct && <p>{c.direct}</p>}{c.reading && <p>{c.reading}</p>}
      {c.alerts.length > 0 && <p>Проверить · <Links links={c.alerts} /></p>}
      {c.examples.length > 0 && <p>Примеры · <Links links={c.examples} /></p>}
    </article>)}
  </section>;
}

function Summary({ data: r }: { data: Report }) {
  return <>
    <p>Срез сайта · {r.stamp} · Документы 1С прочитаны для {r.read} из {r.scanned} заказов.</p>
    {r.stale && <p role="alert">Сверка устарела. Показан предыдущий срез.</p>}
    {r.integrations && <IntegrationsPanel data={r.integrations} scanned={r.scanned} />}
    <section className="stats" aria-label="Итоги сверки">
      <div>Заказов в срезе<strong>{r.scanned}</strong></div>
      <div>Задач с фактами<strong>{r.examples} из {r.tasks.length}</strong></div>
      <div>Задач с расхождениями<strong className={r.issues ? 'alert' : ''}>{r.issues}</strong></div>
    </section>
    <p>В столбце «Факты» указано число заказов с подходящими данными. В столбце «Проверки» указано число проверенных копий. Расчёт не подтверждает оплату, доставку сообщения или проведение документа.</p>
    {r.errors > 0 && <p role="alert">Есть ошибки выполнения. Затронутые проверки требуют повтора.</p>}
    {r.invalid > 0 && <p role="alert">Не удалось восстановить состав или сумму у {r.invalid} заказов. <Links links={r.invalidRows} /></p>}
    {r.blocked && <section className="panel"><h2>Проверить перед оплатой</h2>
      <p>Заказов с возможной блокировкой · {r.blocked.count}. Повторно прочитано из 1С · {r.blocked.rechecked}.</p>
      <Paragraphs rows={r.blocked.reasons} />
      <p>Сверка показывает возможные блокировки. Она не меняет статус оплаты и документы 1С.</p>
    </section>}
    {r.history && <section className="panel" id="history"><h2>История 11 задач</h2>
      <Paragraphs rows={r.history.paragraphs} />
      {r.history.warnings.map((text, i) => <p key={i} role="alert">{text}</p>)}
      <p>Раскройте задачу, чтобы увидеть примеры. Подсказки помогают искать документы. Результат моделирования не подтверждает, что событие произошло.</p>
      <Examples entries={r.history.disputes} />
    </section>}
    <section className="panel cjm">
      <div className="cjm-line labels"><span>Задача</span><span>Факты</span><span>Проверки</span><span>Расхождения</span></div>
      {r.tasks.map(t => <TaskRow key={t.id} task={t} />)}
    </section>
    <p>Состояние заказов могло измениться с момента сверки.</p>
  </>;
}
export function checks({ title, training, sources, report }: {
  title: string; training: boolean; sources?: { stock: string; warning?: string; price: string; xml: string }; report?: Report;
}) {
  return renderToStaticMarkup(<>
    <div className="heading"><h1>{title}</h1>{training && <TrainingBadge />}</div>
    {sources && <section aria-label="Источники данных">
      <h2>Источники данных</h2>
      <p>Остатки и серии · {sources.stock} {sources.warning && <strong role="alert">{sources.warning}</strong>}</p>
      <p>Оптовый прайс · {sources.price}</p>
      <p>Характеристики XML · {sources.xml}</p>
    </section>}
    {report ? <Summary data={report} /> : <p>Сверка ещё не готова. Обновите страницу после загрузки заказов.</p>}
  </>);
}
