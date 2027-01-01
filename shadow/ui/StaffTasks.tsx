import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

type Manager = { id: number; name: string | null };
type Overview = {
  intake: { pending: number; overdue: number };
  late: number; unreached: number; withoutOrder: number; conversion: string;
  managers: (Manager & {
    total: number; reached: number; late: number; drafts: number; ordered: number; conversion: string;
  })[];
};
type Task = {
  id: string; revision: number; subject: string; name: string; phone: string;
  location: string; question: string | null; created: string; due: string;
  overdue: boolean; missed: number; done: string | null; result?: string;
  manager: number; owner: string; replacement: string | null;
  order: { number: string; href: string | null } | null; draft?: string;
  excluded: boolean; canAdjust: boolean;
  events: { name: string | null; at: string; note: string; label: string }[];
};
type Controls = { token: string; staff?: Manager[]; results: Record<string, string> };
type Board = Controls & {
  person?: Manager; personal?: { phone: string | null };
  open: Task[]; done: Task[]; overview: Overview | null;
  covers: {
    id: string; owner: string | null; replacement: string | null;
    planned: boolean; starts: string; until: string;
  }[];
};

function Dashboard({ overview, open }: { overview: Overview; open: number }) {
  const { intake, late, unreached, withoutOrder, conversion, managers } = overview;
  return <section className="panel st-overview">
    <div className="st-numbers">
      <a href="/applications"><b>{intake.pending}</b>Ждут решения
        {intake.overdue > 0 && <small>Просрочено · {intake.overdue}</small>}</a>
      <span><b>{open}</b>Открыто задач</span>
      <span><b>{late}</b>Просрочено</span>
      <span><b>{unreached}</b>Не связались</span>
      <span><b>{withoutOrder}</b>Без первого заказа</span>
      <span><b>{conversion}</b>Конверсия в заказ</span>
    </div>
    {managers.length > 0 && <details><summary>По менеджерам</summary>
      <p>Учитываем первый заказ после одобрения анкеты. Отмены и черновики в конверсию не входят.</p>
      {managers.map(p => <div key={p.id} className="st-person">
        <strong>{p.name}</strong>
        <span>Одобрено · {p.total}</span><span>Связались · {p.reached}</span>
        <span>Просрочено · {p.late}</span><span>Без заказа · {p.total - p.ordered}</span>
        <span>Черновики · {p.drafts}</span><b>Заказали · {p.ordered} ({p.conversion})</b>
      </div>)}
    </details>}
  </section>;
}

function TaskForm({ token, task, children, className = 'st-fields' }: {
  token: string; task?: Task; children: ReactNode; className?: string;
}) {
  return <form method="post" action="/tasks" className={className || undefined}>
    <input type="hidden" name="token" value={token} />
    {task && <>
      <input type="hidden" name="task" value={task.id} />
      <input type="hidden" name="revision" value={task.revision} />
    </>}
    {children}
  </form>;
}

function ManagerSelect({ staff, name, skip, selected }: {
  staff: Manager[]; name: 'manager' | 'substitute'; skip?: number; selected?: Manager | undefined;
}) {
  return <select name={name} required defaultValue={selected?.id ?? ''}>
    <option value="">Выберите менеджера</option>
    {staff.map(p => p.id !== skip && <option key={p.id} value={p.id}>{p.name || 'Сотрудник № ' + p.id}</option>)}
  </select>;
}

function Coverage({ staff, covers, personal, person, token }: Board) {
  return <section className="st-tools">
    {(staff || covers.length > 0) && <details id="coverage" className="panel st-cover" open={!staff || !!person}>
      <summary>Замещение менеджеров{covers.length > 0 && ' · ' + covers.length}</summary>
      <p>На время отсутствия менеджера его задачи и обращения переходят к коллеге. После окончания срока они вернутся автоматически.</p>
      {covers.map(c => <div key={c.id} className="st-cover-row">
        <div><strong>{c.owner}</strong> → {c.replacement}
          <p>{c.planned ? 'Запланировано' : 'Действует'} · {c.starts} — {c.until}</p></div>
        {staff && <TaskForm token={token} className="">
          <input type="hidden" name="cover" value={c.id} />
          <button className="quiet" name="action" value="end">{c.planned ? 'Отменить' : 'Завершить'}</button>
        </TaskForm>}
      </div>)}
      {staff && <TaskForm token={token}>
        <label>Кто отсутствует<ManagerSelect staff={staff} name="manager" selected={person} /></label>
        <label>Кто заменяет<ManagerSelect staff={staff} name="substitute" /></label>
        <label>С какого времени · МСК<input type="datetime-local" name="starts" /><small>Пусто — с текущего момента</small></label>
        <label>До какого времени · МСК<input type="datetime-local" name="until" required /></label>
        <button name="action" value="cover">Назначить замещение</button>
      </TaskForm>}
    </details>}
    {personal && <details className="panel"><summary>Мой рабочий телефон</summary>
      <p>Этот номер видят закреплённые за вами клиенты. Чтобы скрыть его, очистите поле и сохраните.</p>
      <TaskForm token={token}>
        <label>Телефон для связи<input type="tel" data-phone="buyer" name="phone" autoComplete="off" defaultValue={personal.phone ?? ''} /></label>
        <button className="quiet" name="action" value="phone">Сохранить телефон</button>
      </TaskForm>
    </details>}
  </section>;
}

function TaskCard({ task, token, staff, results }: Controls & { task: Task }) {
  const { order, events } = task;
  const label = order && 'Первый заказ · ' + order.number;
  return <article data-task={task.id} className="panel st-task">
    <div className="st-title">
      <div><h3><a href={'/history/' + task.subject}>{task.name}</a></h3><p>{task.location}</p></div>
      {task.done ? <span className="tag">{task.result}</span> :
        <span className={'tag ' + (task.overdue ? 'warn' : 'ready')}>
          {task.overdue ? 'Просрочено' : 'Связаться до'} · {task.due}
        </span>}
    </div>
    <div className="st-meta">
      <a href={'tel:' + task.phone}>{task.phone}</a>
      <span>Создана · {task.created}</span>
      <span>Менеджер · {task.owner}{task.replacement && ' · заменяет ' + task.replacement}</span>
      {task.missed > 0 && <span>Не дозвонились · {task.missed} из 3</span>}
      {task.done && <span>Завершена · {task.done}</span>}
    </div>
    {task.question && <p><b>Комментарий клиента</b> · {task.question}</p>}
    <div className="actions">
      {order ? (order.href ? <a href={order.href}>{label}</a> : label) :
        <a href={'/manager/v2-orders/new?subject=' + task.subject}>Создать заказ</a>}
      {task.draft && <a href={'/manager/v2-orders/' + task.draft}>Черновик заказа</a>}
    </div>
    {!task.done && <TaskForm token={token} task={task} className="st-fields st-result">
      <label>Результат связи<select name="result" required>
        <option value="">Выберите результат</option>
        {Object.entries(results).map(([key, name]) =>
          (key !== 'ordered' || order) && <option key={key} value={key}>{name}</option>)}
      </select></label>
      <label className="st-next">Следующий звонок · МСК<input name="next" type="datetime-local" /></label>
      <label>Комментарий<input type="text" name="note" maxLength={500} placeholder="О чём договорились" /></label>
      <button name="action" value="result">Сохранить результат</button>
    </TaskForm>}
    {staff?.some(p => p.id !== task.manager) && <details><summary>Сменить ответственного</summary>
      <TaskForm token={token} task={task}>
        <label>Новый менеджер клиента<ManagerSelect name="manager" staff={staff} skip={task.manager} /></label>
        <button className="quiet" name="action" value="reassign">Передать клиента</button>
      </TaskForm>
    </details>}
    {task.excluded && <p>Исключена из статистики отдела</p>}
    {task.canAdjust && <details>
      <summary>{task.excluded ? 'Вернуть в статистику' : 'Исключить из статистики'}</summary>
      <p>Это изменит показатели отдела. Карточка клиента и история звонков сохранятся.</p>
      <TaskForm token={token} task={task}>
        <label>Причина<input name="note" required maxLength={500} /></label>
        <button className="quiet" name="action" value={task.excluded ? 'include' : 'exclude'}>Подтвердить</button>
      </TaskForm>
    </details>}
    {events.length > 0 && <details><summary>История · {events.length}</summary>
      {events.map((e, i) => <div className="st-event" key={i}>
        <b>{e.label}</b> · {e.at} · {e.name}{e.note && <p>{e.note}</p>}
      </div>)}
    </details>}
  </article>;
}

function StaffTasks(props: Board) {
  const { person, staff, overview, open, done } = props;
  const card = (task: Task) => <TaskCard {...props} task={task} key={task.id} />;
  return <div className="st-board">
    <h1>{person ? 'Задачи · ' + (person.name || 'Сотрудник № ' + person.id) : staff ? 'Задачи отдела' : 'Мои задачи'}</h1>
    {person ? <a href="/tasks">Все задачи отдела</a> : overview && <Dashboard overview={overview} open={open.length} />}
    <Coverage {...props} />
    <h2 id="contacts">Первый контакт · {open.length}</h2>
    <p>Первый звонок в течение двух рабочих часов. Если клиент не отвечает, повторите звонок в следующий рабочий день. После трёх попыток задача закроется.</p>
    {open.length ? open.map(card) : <div className="panel">Нет открытых задач</div>}
    {done.length > 0 && <details className="st-closed"><summary>Завершённые задачи · {done.length}</summary>
      {done.map(card)}</details>}
  </div>;
}

export function staffTasks(props: Board) {
  return renderToStaticMarkup(<StaffTasks {...props} />);
}
