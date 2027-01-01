import { Fragment } from 'react';
import { EditorForm, paragraphs as paras, type Resources, type Kid, type Inquiry, type Species, type FormConfig } from './KennelShared';

export function inquiryViews({ helpers, data, date, kidName }: Resources) {
  const { KLASS, KLASS_LONG, KID_STATUS, INQ_STATUS, PRESETS, MAX_CUSTOM } = data;
  const { plural, sexSign: sign } = helpers;
  const FILTERS: [string, string][] = [
    ['all', 'Все'],
    ['new', 'Новые'],
    ['waitlist', 'Лист ожидания'],
    ['matched', 'Совпало'],
    ['archive', 'Архив']
  ];
  const SEX_WANT = { m: 'мальчик', f: 'девочка' };
  const wishes = (q: Inquiry) =>
    [q.want_sex && SEX_WANT[q.want_sex], q.want_class && KLASS[q.want_class] && KLASS[q.want_class].toLowerCase(), q.want_color].filter(Boolean).join(' · ');
  const fits = (q: Inquiry, k: Kid) => (!q.want_sex || q.want_sex === k.sex) && (!q.want_class || !k.klass || q.want_class === k.klass);
  const statusBadge = { new: 'b-new', waitlist: 'b-confirmed', matched: 'b-done', done: '', rejected: 'b-rejected' };

  function inquiriesPage({
    list,
    filter,
    counts,
    freeKids,
    species
  }: {
    list: Inquiry[];
    filter: string;
    counts: Record<string, number>;
    freeKids: Kid[];
    species: Species;
  }) {
    const pickOf = { dog: 'щенка', cat: 'котёнка', both: 'малыша' };
    const kidOpt = (q: Inquiry) => {
      const sorted = [...freeKids].sort((a, b) => (fits(q, b) ? 1 : 0) - (fits(q, a) ? 1 : 0));
      return sorted.map((k) => (
        <option key={k.id} value={k.id}>
          {fits(q, k) && (q.want_sex || q.want_class) ? '★ ' : ''}
          {kidName(k)} {sign(k)}
          {k.color ? ', ' + k.color : ''}
          {k.klass ? ', ' + KLASS[k.klass] : ''} — {k.litter}
          {k.status === 'reserved' ? ' (бронь)' : ''}
        </option>
      ));
    };
    return (
      <>
        <div className="toolbar inq-tools">
          <div className="tabs sub">
            {FILTERS.map(([k, t]) => (
              <a key={k} href={`/app/site/inquiries${k === 'all' ? '' : '?f=' + k}`} className={filter === k ? 'on' : ''}>
                {t} <span className="muted">{counts[k] || 0}</span>
              </a>
            ))}
          </div>
          <a href="/app/site/form" className="btn small ghost">
            Настроить анкету
          </a>
        </div>
        <details className="panel add-wait" open={!list.length && filter === 'waitlist'}>
          <summary>
            <b>+ Добавить в лист ожидания вручную</b> <span className="muted small">— если покупатель позвонил или написал в мессенджер</span>
          </summary>
          <EditorForm action="/app/site/inquiries/add" className="form">
            <div className="two">
              <label>
                Имя*
                <input name="name" required maxLength={100} />
              </label>
              <label>
                Телефон
                <input name="phone" type="tel" inputMode="tel" placeholder="+7 900 000-00-00" />
              </label>
              <label>
                Пол
                <select name="want_sex">
                  <option value="">Не важно</option>
                  <option value="m">Мальчик</option>
                  <option value="f">Девочка</option>
                </select>
              </label>
              <label>
                Класс
                <select name="want_class">
                  <option value="">Не важно</option>
                  {Object.entries(KLASS_LONG).map(([v, t]) => (
                    <option key={v} value={v}>
                      {t}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Окрас и пожелания
              <input name="want_color" maxLength={200} />
            </label>
            <label>
              Заметка
              <input name="note" maxLength={1000} />
            </label>
            <button className="btn-cta">Добавить</button>
          </EditorForm>
        </details>
        {list.length ? (
          <>
            <EditorForm id="bulk" action="/app/site/inquiries/bulk" className="bulk-bar">
              <span className="muted small">Отмеченные:</span>
              <button className="btn small ghost" name="action" value="waitlist">
                В лист ожидания
              </button>
              <button className="btn small ghost" name="action" value="done">
                В архив
              </button>
              <button className="btn small ghost danger" name="action" value="rejected">
                Отказать
              </button>
            </EditorForm>
            <div className="inq-list">
              {list.map((q) => (
                <article key={q.id} className={`panel inq ${q.status}`} id={`q${q.id}`}>
                  <div className="inq-head">
                    <input type="checkbox" name="ids" defaultValue={q.id} form="bulk" aria-label="Отметить" />
                    {q.pos ? <span className="inq-pos">#{q.pos}</span> : ''}
                    <b>{q.name}</b>
                    {q.city ? <span className="muted">{q.city}</span> : ''}
                    <span className="muted small">
                      {date(q.created_at)}
                      {q.source === 'manual' ? ' · вручную' : ''}
                    </span>
                    <span className={`badge ${statusBadge[q.status] || ''}`}>{INQ_STATUS[q.status] || q.status}</span>
                  </div>
                  <p className="inq-contacts">
                    {q.phone ? <a href={`tel:${q.phone}`}>{q.phone}</a> : ''} {q.email ? <a href={`mailto:${q.email}`}>{q.email}</a> : ''}
                    {q.phone ? (
                      <a href={`https://wa.me/${q.phone.replace(/\D/g, '')}`} target="_blank" rel="noopener" className="muted small">
                        WhatsApp ↗
                      </a>
                    ) : (
                      ''
                    )}
                  </p>
                  {wishes(q) ? (
                    <p>
                      <span className="muted">Ищет:</span> {wishes(q)}
                    </p>
                  ) : (
                    ''
                  )}
                  {q.req_kid ? (
                    <p>
                      <span className="muted">Заявка на:</span> {q.req_kid}
                    </p>
                  ) : q.interest ? (
                    <p>
                      <span className="muted">Интересует:</span> {q.interest}
                    </p>
                  ) : (
                    ''
                  )}
                  {q.kids && q.kids.length ? (
                    <p className="inq-match">
                      {q.kids.map((k) => (
                        <Fragment key={k.id}>
                          →{' '}
                          <a href={`/app/site/kids/${k.id}`}>
                            {kidName(k)} {sign(k)}
                          </a>
                          , {k.litter} <span className="muted small">({KID_STATUS[k.status]})</span>{' '}
                        </Fragment>
                      ))}
                    </p>
                  ) : (
                    ''
                  )}
                  {q.message ? <div className="inq-msg">{paras(q.message)}</div> : ''}
                  {q.answers && q.answers.length ? (
                    <details className="inq-ans">
                      <summary>
                        Анкета: {q.answers.length} {plural(q.answers.length, 'ответ', 'ответа', 'ответов')}
                      </summary>
                      <dl>
                        {q.answers.map((a, i) => (
                          <Fragment key={i}>
                            <dt>{a.q}</dt>
                            <dd>{a.a}</dd>
                          </Fragment>
                        ))}
                      </dl>
                    </details>
                  ) : (
                    ''
                  )}
                  <EditorForm action={`/app/site/inquiries/${q.id}`} className="inq-note">
                    <input name="note" defaultValue={q.note || ''} maxLength={1000} placeholder="Заметка для себя" />
                    <button className="btn small ghost" name="action" value="note">
                      Сохранить
                    </button>
                  </EditorForm>
                  <div className="inq-acts">
                    {q.status === 'new' ? (
                      <EditorForm action={`/app/site/inquiries/${q.id}`}>
                        <button className="btn small" name="action" value="waitlist">
                          В лист ожидания
                        </button>
                      </EditorForm>
                    ) : (
                      ''
                    )}
                    {['new', 'waitlist', 'matched'].includes(q.status) && freeKids.length ? (
                      <EditorForm action={`/app/site/inquiries/${q.id}`} className="match-form">
                        <select name="offspring_id" required>
                          <option value="">Подобрать {pickOf[species] || 'малыша'}…</option>
                          {kidOpt(q)}
                        </select>
                        <button className="btn small" name="action" value="match">
                          Привязать
                        </button>
                      </EditorForm>
                    ) : (
                      ''
                    )}
                    {q.status === 'matched' ? (
                      <>
                        <EditorForm action={`/app/site/inquiries/${q.id}`}>
                          <button className="btn small" name="action" value="sold">
                            Уехал домой — закрыть
                          </button>
                        </EditorForm>
                        <EditorForm action={`/app/site/inquiries/${q.id}`}>
                          <button className="btn small ghost" name="action" value="unmatch">
                            Отвязать
                          </button>
                        </EditorForm>
                      </>
                    ) : (
                      ''
                    )}
                    {['new', 'waitlist'].includes(q.status) ? (
                      <>
                        <EditorForm action={`/app/site/inquiries/${q.id}`}>
                          <button className="btn small ghost" name="action" value="done">
                            В архив
                          </button>
                        </EditorForm>
                        <EditorForm action={`/app/site/inquiries/${q.id}`}>
                          <button className="btn small ghost danger" name="action" value="rejected">
                            Отказать
                          </button>
                        </EditorForm>
                      </>
                    ) : (
                      ''
                    )}
                    {['done', 'rejected'].includes(q.status) ? (
                      <EditorForm action={`/app/site/inquiries/${q.id}`}>
                        <button className="btn small ghost" name="action" value="waitlist">
                          Вернуть в лист ожидания
                        </button>
                      </EditorForm>
                    ) : (
                      ''
                    )}
                  </div>
                </article>
              ))}
            </div>
          </>
        ) : (
          <div className="empty panel">
            <p>
              <b>{filter === 'waitlist' ? 'Лист ожидания пуст' : filter === 'archive' ? 'Архив пуст' : 'Заявок пока нет'}</b>
            </p>
            <p className="muted">
              {filter === 'waitlist'
                ? 'Переносите сюда подходящие заявки — очередь сохранится по порядку.'
                : 'Когда покупатель заполнит анкету на сайте, заявка появится здесь, а в меню загорится счётчик.'}
            </p>
          </div>
        )}
      </>
    );
  }

  function formSettings({ cfg }: { cfg: FormConfig }) {
    const p = (cfg && cfg.presets) || {};
    const custom = cfg && Array.isArray(cfg.custom) ? cfg.custom : [];
    const rows: NonNullable<FormConfig['custom']> = Array.from({ length: MAX_CUSTOM }, (_, i) => custom[i] || {});
    return (
      <>
        <p className="crumbs">
          <a href="/app/site/inquiries">Заявки</a> / Анкета
        </p>
        <EditorForm action="/app/site/form" className="panel form form-cfg">
          <h2 className="h3">Анкета для покупателей</h2>
          <p className="muted">
            Имя, телефон, почта и «расскажите о себе» есть всегда. Выберите, что ещё спросить. Ответы о поле, классе и окрасе помогают подбирать малышей из
            листа ожидания.
          </p>
          <div className="cfg-list">
            {PRESETS.map((q) => (
              <div key={q.k} className="cfg-row">
                <span>
                  <b>{q.label}</b>
                  {q.options ? <span className="muted small">{q.options.join(' / ')}</span> : <span className="muted small">свободный ответ</span>}
                </span>
                <select name={`p_${q.k}`} defaultValue={p[q.k] || ''}>
                  <option value="">Не спрашивать</option>
                  <option value="on">Спрашивать</option>
                  <option value="req">Обязательно</option>
                </select>
              </div>
            ))}
          </div>
          <h2 className="h3">Свои вопросы</h2>
          <p className="muted small">До {MAX_CUSTOM} вопросов. Для выбора из вариантов перечислите их через запятую.</p>
          {rows.map((q, i) => (
            <div key={i} className="cfg-custom">
              <input name={`c_label_${i}`} maxLength={200} defaultValue={q.label || ''} placeholder="Вопрос, например: Готовы ли к кастрации пет-класса?" />
              <select name={`c_type_${i}`} defaultValue={q.type || 'text'}>
                <option value="text">Ответ текстом</option>
                <option value="choice">Выбор из вариантов</option>
              </select>
              <input name={`c_options_${i}`} maxLength={300} defaultValue={(q.options || []).join(', ')} placeholder="Да, Нет, Обсудим" />
              <label className="check">
                <input type="checkbox" name={`c_req_${i}`} defaultValue="1" defaultChecked={q.req} /> <span>Обязательно</span>
              </label>
            </div>
          ))}
          <div className="btn-row">
            <button className="btn-cta">Сохранить анкету</button>
            <a href={'/app/site/form/preview'} target="_blank" className="btn-ghost">
              Посмотреть на сайте ↗
            </a>
          </div>
        </EditorForm>
      </>
    );
  }

  return { inquiriesPage, formSettings };
}
