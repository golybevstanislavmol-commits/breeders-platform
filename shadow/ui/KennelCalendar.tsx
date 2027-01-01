import type { CSSProperties } from 'react';
import { EditorForm, type Animal, type Litter, type Resources } from './KennelShared';

type Event = {
  id?: number;
  type: string;
  date: string;
  title?: string;
  note?: string;
  done?: boolean;
  auto?: boolean;
  forecast?: boolean;
  animal?: string;
  animal_id?: number;
  litter?: string;
  litter_id?: number;
  repeat_days?: number;
};
type Calendar = { upcoming: Event[]; overdue: Event[]; suggest: Event[]; from: string; doneCount: number };
function calendarLinks(suffix: string, type: string, days = 60) {
  return (options: Record<string, number | string>) => {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ d: days === 60 ? '' : days, t: type, ...options })) {
      if (value) query.set(key, String(value));
    }
    return '/app/site/calendar' + suffix + (query.size ? '?' + query : '');
  };
}

export function calendarViews({ data: { EV, REPEATS }, helpers: { plural, pair } }: Resources) {
  const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];

  function dayTitle(d: string, today: string) {
    const t = new Date(d + 'T00:00:00Z');
    const diff = Math.round((+t - +new Date(today + 'T00:00:00Z')) / 864e5);
    const wd = WD[t.getUTCDay()]!;
    const base = `${diff > 1 ? wd[0]!.toUpperCase() + wd.slice(1) : wd}, ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
    return diff === 0
      ? `Сегодня · ${base}`
      : diff === 1
        ? `Завтра · ${base}`
        : diff > 1
          ? `${base} · через ${diff} ${plural(diff, 'день', 'дня', 'дней')}`
          : base;
  }
  const shortDate = (d: string) => {
    const t = new Date(d + 'T00:00:00Z');
    return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}${t.getUTCFullYear() !== new Date().getUTCFullYear() ? ' ' + t.getUTCFullYear() : ''}`;
  };
  const eventKey = (e: Event) => e.id ?? [e.type, e.date, e.animal_id, e.litter_id, e.title].join('/');

  function eventLink(e: Event, keepTitle = true) {
    const params = new URLSearchParams({ type: e.type, date: e.date });
    if (e.animal_id) params.set('animal', String(e.animal_id));
    if (e.litter_id) params.set('litter', String(e.litter_id));
    if (keepTitle && e.title) params.set('title', e.title);
    return '/app/site/calendar/new?' + params;
  }

  function eventRow(e: Event, { compact }: { compact?: boolean } = {}) {
    const t = EV[e.type] || EV.other!;
    const what = e.title || t.label;
    const about = [e.animal, e.litter && `помёт ${e.litter}`].filter(Boolean).join(' · ');
    return (
      <li key={eventKey(e)} className={`ev ${e.done ? 'done' : ''} ${e.auto ? 'auto' : ''}`} style={{ '--ev': t.color } as CSSProperties}>
        <span className="ev-dot"></span>
        <div className="ev-b">
          <span>
            <b>{what}</b>
            {e.title && !e.auto ? <span className="muted small">· {t.label}</span> : ''}
          </span>
          {about && !e.auto ? <span className="muted small">{about}</span> : ''}
          {compact ? <span className="muted small">{shortDate(e.date)}</span> : ''}
          {e.note ? <span className="ev-note">{e.note}</span> : ''}
          {e.repeat_days && !e.done ? <span className="muted small">↻ повтор через {e.repeat_days} дн. после отметки</span> : ''}
          {e.auto ? <span className="muted small">{e.forecast ? 'Прогноз' : 'Рассчитано автоматически'}</span> : ''}
        </div>
        <div className="ev-acts">
          {e.auto ? (
            <a className="btn small ghost" href={eventLink(e)}>
              В календарь
            </a>
          ) : (
            <EditorForm action={`/app/site/calendar/${e.id}`}>
              {e.done ? (
                <button className="btn small ghost" name="action" value="undo">
                  Вернуть
                </button>
              ) : (
                <button className="btn small" name="action" value="done">
                  Выполнено
                </button>
              )}
              <button className="ev-x" name="action" value="delete" title="Удалить" data-confirm="Удалить событие?">
                ✕
              </button>
            </EditorForm>
          )}
        </div>
      </li>
    );
  }

  function sugRow(e: Event) {
    const t = EV[e.type] || EV.other!;
    const href = eventLink(e, !e.forecast);
    return (
      <li key={eventKey(e)} className="sug" style={{ '--ev': t.color } as CSSProperties}>
        <div className="sug-b">
          <span className="sug-d">
            {shortDate(e.date)} · {t.label}
            {e.forecast ? ' · прогноз' : ''}
          </span>
          <b>{e.title || t.label}</b>
          {e.note ? <span className="muted small">{e.note}</span> : ''}
        </div>
        <a className="btn small ghost" href={href}>
          + Добавить
        </a>
      </li>
    );
  }

  function legend(type: string, q: ReturnType<typeof calendarLinks>) {
    return (
      <div className="ev-legend">
        <a href={q({ t: '' })} className={!type ? 'on' : ''}>
          Все
        </a>
        {Object.entries(EV).map(([k, v]) => (
          <a key={k} href={q({ t: k })} className={type === k ? 'on' : ''} style={{ '--ev': v.color } as CSSProperties}>
            <i></i>
            {v.label}
          </a>
        ))}
      </div>
    );
  }

  function calendarPage({
    cal,
    days,
    type,
    tg,
    animals,
    litters
  }: {
    cal: Calendar;
    days: number;
    type: string;
    tg: string;
    animals: Animal[];
    litters: Litter[];
  }) {
    const groups: { date: string; list: Event[] }[] = [];
    cal.upcoming.forEach((e) => {
      const g = groups[groups.length - 1];
      if (g && g.date === e.date) g.list.push(e);
      else groups.push({ date: e.date, list: [e] });
    });
    const q = calendarLinks('', type, days);
    return (
      <>
        <div className="toolbar cal-tools">
          <div className="tabs sub">
            {[30, 60, 120].map((d) => (
              <a key={d} href={q({ d: d === 60 ? '' : d })} className={days === d ? 'on' : ''}>
                {d} дней
              </a>
            ))}
          </div>
          <a href="/app/site/calendar/new" className="btn-cta">
            + Событие
          </a>
        </div>
        {legend(type, q)}
        <div className={`cal-grid ${cal.suggest.length ? '' : 'solo'}`}>
          <div className="cal-main">
            {cal.overdue.length ? (
              <section className="panel cal-over">
                <h2 className="h3">
                  Просрочено <span className="muted">{cal.overdue.length}</span>
                </h2>
                <ul className="ev-list">{cal.overdue.map((e) => eventRow(e, { compact: true }))}</ul>
              </section>
            ) : (
              ''
            )}
            {groups.length ? (
              <div className="cal-days">
                {groups.map((g) => (
                  <section key={g.date} className="cal-day">
                    <h3>{dayTitle(g.date, cal.from)}</h3>
                    <ul className="ev-list">{g.list.map((e) => eventRow(e))}</ul>
                  </section>
                ))}
              </div>
            ) : (
              <div className="empty panel">
                <p>
                  <b>
                    В календаре на ближайшие {days} {plural(days, 'день', 'дня', 'дней')} пусто
                  </b>
                </p>
                <p className="muted">
                  {cal.suggest.length ? (
                    'Добавьте предложенные события или свои: прививки, обработки, течки, выставки.'
                  ) : (
                    <>
                      Добавьте прививки, обработки, течки и выставки. Роды, разъезд и прививки малышей мы предложим сами по датам вязки и рождения помёта
                      {animals.length || litters.length ? '' : ' — сначала добавьте животных и помёты'}.
                    </>
                  )}
                </p>
              </div>
            )}
            {cal.doneCount ? (
              <a className="cal-done-link" href={'/app/site/calendar/done' + (type ? '?t=' + type : '')}>
                ✓ Выполненные <span className="muted">{cal.doneCount}</span>
                <span className="arr">→</span>
              </a>
            ) : (
              ''
            )}
          </div>
          {cal.suggest.length ? (
            <aside className="cal-side panel">
              <h2 className="h3">
                Предложено добавить <span className="muted">{cal.suggest.length}</span>
              </h2>
              <p className="muted small">
                Посчитали по датам вязки, рождения помёта и прошлых течек. Это ещё не в календаре — добавьте нужное, и событие можно будет отметить
                выполненным.
              </p>
              <ul className="sug-list">{cal.suggest.map(sugRow)}</ul>
            </aside>
          ) : (
            ''
          )}
        </div>
        {tg ? <div className="cal-tg">{tg}</div> : ''}
        <p className="muted small cal-hint">
          Сроки родов, разъезда и прививок малышей — ориентиры. Прогноз течки строится по датам прошлых течек: отмечайте их в календаре.
        </p>
      </>
    );
  }
  const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];

  function donePage({ done, type, limit }: { done: { list: Event[]; total: number; more: boolean }; type: string; limit: number }) {
    const groups: { key: string; title: string; list: Event[] }[] = [];
    done.list.forEach((e) => {
      const t = new Date(e.date + 'T00:00:00Z'),
        key = e.date.slice(0, 7);
      const g = groups[groups.length - 1];
      if (g && g.key === key) g.list.push(e);
      else groups.push({ key, title: `${MONTHS_NOM[t.getUTCMonth()]} ${t.getUTCFullYear()}`, list: [e] });
    });
    const q = calendarLinks('/done', type);
    return (
      <>
        <p className="crumbs">
          <a href={'/app/site/calendar' + (type ? '?t=' + type : '')}>← Календарь</a>
        </p>
        {legend(type, q)}
        {groups.length ? (
          <>
            <p className="muted small">
              Здесь всё, что отмечено выполненным: {done.total} {plural(done.total, 'событие', 'события', 'событий')}. «Вернуть» снимает отметку, и событие
              снова появляется в календаре.
            </p>
            <div className="cal-days cal-archive">
              {groups.map((g) => (
                <section key={g.key} className="cal-day">
                  <h3>{g.title}</h3>
                  <ul className="ev-list">{g.list.map((e) => eventRow(e, { compact: true }))}</ul>
                </section>
              ))}
            </div>
            {done.more ? (
              <p className="cal-more">
                <a className="btn small ghost" href={q({ n: limit + 50 })}>
                  Показать ещё
                </a>
              </p>
            ) : (
              ''
            )}
          </>
        ) : (
          <div className="empty panel">
            <p>
              <b>Выполненных событий{type ? ' этого типа' : ''} пока нет</b>
            </p>
            <p className="muted">Когда вы нажмёте «Выполнено», событие уйдёт сюда, и его всегда можно будет вернуть в календарь.</p>
          </div>
        )}
      </>
    );
  }

  function eventForm({ e, animals, litters }: { e: Event; animals: Animal[]; litters: Litter[] }) {
    const opt = <T extends { id: number }>(list: T[], label: (item: T) => string) =>
      list.map((x) => (
        <option key={x.id} value={x.id}>
          {label(x)}
        </option>
      ));
    return (
      <>
        <p className="crumbs">
          <a href="/app/site/calendar">Календарь</a> / Новое событие
        </p>
        <EditorForm action="/app/site/calendar" className="panel form ev-form">
          <h2 className="h3">Новое событие</h2>
          <div className="two">
            <label>
              Что
              <select name="type" defaultValue={e.type} id="evType">
                {Object.entries(EV).map(([k, v]) => (
                  <option key={k} value={k} data-repeat={v.repeat || 0}>
                    {v.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Дата*
              <input type="date" name="date" required defaultValue={e.date || ''} />
            </label>
            <label>
              Животное
              <select name="animal_id" defaultValue={e.animal_id || ''}>
                <option value="">—</option>
                {opt(animals, (a) => `${a.name}${a.sex === 'f' ? ' ♀' : ' ♂'}`)}
              </select>
            </label>
            <label>
              Помёт
              <select name="litter_id" defaultValue={e.litter_id || ''}>
                <option value="">—</option>
                {opt(litters, (l) => pair(l) || l.breed || `Помёт ${l.id}`)}
              </select>
            </label>
          </div>
          <label>
            Название <span className="muted small">— необязательно</span>
            <input name="title" maxLength={200} defaultValue={e.title || ''} placeholder="Например, комплексная прививка или CACIB Москва" />
          </label>
          <div className="two">
            <label>
              Повторить
              <select name="repeat_days" defaultValue={e.repeat_days || 0} id="evRepeat">
                {REPEATS.map(([d, t]) => (
                  <option key={d} value={d}>
                    {t}
                  </option>
                ))}
                <option value="custom">Своё количество дней…</option>
              </select>
            </label>
            <label id="evCustom" hidden>
              Через сколько дней
              <input type="number" name="repeat_custom" min="1" max="1095" placeholder="Например, 21" />
            </label>
          </div>
          <label>
            Заметка
            <textarea name="note" rows={2} maxLength={1000} defaultValue={e.note || ''} />
          </label>
          <p className="muted small">Повтор создаётся, когда вы отмечаете событие выполненным: следующая прививка или обработка встанет в календарь сама.</p>
          <button className="btn-cta">Добавить</button>
        </EditorForm>
      </>
    );
  }
  // Блок на странице животного.

  function animalCalendar({
    a,
    ev,
    forecast
  }: {
    a: Animal;
    ev: { heats: string[]; next: Event[]; past: Event[] };
    forecast?: { date: string; interval: number };
  }) {
    return (
      <div className="panel">
        <h2 className="h3">Календарь</h2>
        {a.sex === 'f' ? (
          <>
            <p className="small">
              {ev.heats.length ? (
                <>
                  Последняя течка: <b>{shortDate(ev.heats[ev.heats.length - 1]!)}</b>
                </>
              ) : (
                'Течки ещё не отмечены.'
              )}
              {forecast ? (
                <>
                  <br />
                  Следующая — примерно <b>{shortDate(forecast.date)}</b> <span className="muted">(цикл ~{forecast.interval} дн.)</span>
                </>
              ) : (
                ''
              )}
            </p>
            <EditorForm action="/app/site/calendar" className="inline-form">
              <input type="hidden" name="type" defaultValue="heat" />
              <input type="hidden" name="animal_id" defaultValue={a.id} />
              <input type="date" name="date" required />
              <button className="btn small">Отметить течку</button>
            </EditorForm>
          </>
        ) : (
          ''
        )}
        {ev.next.length ? (
          <>
            <h3 className="h4">Скоро</h3>
            <ul className="ev-list mini">{ev.next.map((e) => eventRow(e, { compact: true }))}</ul>
          </>
        ) : (
          ''
        )}
        {ev.past.length ? (
          <>
            <h3 className="h4">Было</h3>
            <ul className="ev-list mini">{ev.past.map((e) => eventRow(e, { compact: true }))}</ul>
          </>
        ) : (
          ''
        )}
        <a href={`/app/site/calendar/new?animal=${a.id}`} className="btn small ghost">
          + Прививка, обработка, выставка…
        </a>
      </div>
    );
  }

  return { calendarPage, donePage, eventForm, animalCalendar };
}
