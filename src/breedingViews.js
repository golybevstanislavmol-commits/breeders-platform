// Кабинет: малыши помёта, анкета, заявки и лист ожидания, календарь.
const { html, raw, date } = require('./html');
const { photoUrl } = require('./photos');
const SV = require('./siteViews');
const { KLASS, KLASS_LONG, KID_STATUS, kidStatus, INQ_STATUS, PRESETS, MAX_CUSTOM, EV, REPEATS } = require('./kennelData');
const { plural, pair, iso, paras, photoManager, fileInput } = SV.helpers;

const rubles = (n) => n ? new Intl.NumberFormat('ru-RU').format(n) + ' ₽' : '';
const YOUNG_ONE = { dog: 'щенок', cat: 'котёнок', both: 'малыш' };
const YOUNG_MANY = { dog: 'Щенки', cat: 'Котята', both: 'Малыши' };
const kidName = (k, i) => k.name || `${k.sex === 'f' ? 'Девочка' : 'Мальчик'} ${i != null ? '№' + (i + 1) : ''}`.trim();
const sign = (k) => k.sex === 'f' ? '♀' : '♂';
const statusCls = { available: 'free', reserved: 'res', sold: 'sold', kept: 'kept' };

// ---------- малыши ----------
function kidCounts(kids) {
  const c = { total: kids.length, available: 0, reserved: 0, sold: 0, kept: 0 };
  kids.forEach(k => { c[k.status] = (c[k.status] || 0) + 1; });
  return c;
}

function kidsBlock({ l, kids, species }) {
  const c = kidCounts(kids);
  const many = YOUNG_MANY[species] || 'Малыши';
  return html`
  <section class="panel kids-panel" id="kids">
    <div class="kids-head"><h2 class="h3">${many} помёта</h2>
      <a href="/app/site/litters/${l.id}/kids/new" class="btn small">+ Добавить</a></div>
    ${kids.length ? html`
    <div class="kid-stats">
      <div><span>Всего</span><b>${c.total}</b></div>
      <div class="free"><span>Свободно</span><b>${c.available}</b></div>
      <div class="res"><span>Бронь</span><b>${c.reserved}</b></div>
      <div class="sold"><span>Уехали</span><b>${c.sold}</b></div>
      ${c.kept ? html`<div><span>Оставлены</span><b>${c.kept}</b></div>` : ''}
    </div>
    <div class="kid-grid">${kids.map((k, i) => html`
      <div class="kid-card">
        <a href="/app/site/kids/${k.id}" class="kid-img">${k.cover ? html`<img src="${photoUrl(k.cover, true)}" alt="" loading="lazy">` : html`<span>${sign(k)}</span>`}</a>
        <div class="kid-b">
          ${require('./config').iamEnabled() && html`<a href="/app/invitations?kid=${k.id}">${k.status==='sold'?'Малыш уехал домой · ':''}Пригласить владельца</a>`}
          <a href="/app/site/kids/${k.id}"><b>${kidName(k, i)} <span class="k-sx ${k.sex}">${sign(k)}</span></b></a>
          <span class="muted small">${[k.color, k.klass && KLASS[k.klass]].filter(Boolean).join(' · ') || ' '}</span>
          ${k.buyer ? html`<span class="small">Покупатель: <a href="/app/site/inquiries#q${k.inquiry_id}">${k.buyer}</a></span>` : ''}
          <div class="kid-foot">
            <form method="post" action="/app/site/kids/${k.id}/status"><select name="status" class="st-${statusCls[k.status]}" onchange="this.form.submit()">
              ${Object.entries(KID_STATUS).map(([v, t]) => html`<option value="${v}" ${v === k.status ? 'selected' : ''}>${t}</option>`)}</select><noscript><button class="btn small">OK</button></noscript></form>
            <b class="kid-price">${rubles(k.price)}</b>
          </div>
          ${!k.is_public ? html`<span class="badge b-rejected">Скрыт с сайта</span>` : ''}
        </div>
      </div>`)}</div>
    <p class="muted small">«Всего» и «свободно» на сайте теперь считаются по этим карточкам.</p>`
    : html`
    <p class="muted">Добавьте каждого малыша отдельно: окрас, класс, цена, фото и статус. Покупатели увидят, кто свободен, и смогут оставить заявку на конкретного.</p>
    <form method="post" action="/app/site/litters/${l.id}/kids/bulk" class="form kids-bulk">
      <div class="three">
        <label>Мальчиков<input type="number" name="males" min="0" max="20" value="${l.total ? Math.ceil(l.total / 2) : 0}"></label>
        <label>Девочек<input type="number" name="females" min="0" max="20" value="${l.total ? Math.floor(l.total / 2) : 0}"></label>
        <label>Цена, ₽<input type="number" name="price" min="0" step="500" placeholder="60000"></label>
      </div>
      <button class="btn">Создать карточки</button>
      <span class="muted small">Клички, окрасы и фото заполните потом.</span>
    </form>`}
  </section>`;
}

function kidForm({ k, l, photos, buyers, species }) {
  const isNew = !k.id;
  const one = YOUNG_ONE[species] || 'малыш';
  return html`
  <p class="crumbs"><a href="/app/site/litters">Помёты</a> / <a href="/app/site/litters/${l.id}#kids">${pair(l) || l.breed || 'Помёт'}</a> / ${isNew ? 'Новый' : kidName(k)}</p>
  <div class="site-grid">
    ${require('./config').iamEnabled() && !isNew && html`<a class="btn small" href="/app/invitations?kid=${k.id}">Пригласить владельца</a>`}
    <form method="post" action="${isNew ? `/app/site/litters/${l.id}/kids` : `/app/site/kids/${k.id}`}" enctype="multipart/form-data" class="panel form site-main">
      <h2 class="h3">${isNew ? `Новый ${one}` : kidName(k)}</h2>
      <div class="two">
        <label>Кличка<input name="name" maxlength="120" value="${k.name || ''}" placeholder="Можно оставить пустым"></label>
        <label>Пол<select name="sex"><option value="m" ${k.sex !== 'f' ? 'selected' : ''}>Мальчик</option><option value="f" ${k.sex === 'f' ? 'selected' : ''}>Девочка</option></select></label>
        <label>Окрас<input name="color" maxlength="100" value="${k.color || ''}"></label>
        <label>Класс<select name="klass"><option value="">— не указан —</option>${Object.entries(KLASS_LONG).map(([v, t]) => html`<option value="${v}" ${v === k.klass ? 'selected' : ''}>${t}</option>`)}</select></label>
        <label>Цена, ₽<input type="number" name="price" min="0" step="500" value="${k.price ?? ''}"></label>
        <label>Статус<select name="status">${Object.entries(KID_STATUS).map(([v, t]) => html`<option value="${v}" ${v === k.status ? 'selected' : ''}>${t}</option>`)}</select></label>
      </div>
      <label>Покупатель <span class="muted small">— из заявок и листа ожидания</span>
        <select name="inquiry_id"><option value="">— нет —</option>${buyers.map(b => html`<option value="${b.id}" ${b.id === k.inquiry_id ? 'selected' : ''}>${b.name}${b.phone ? ' · ' + b.phone : ''} (${INQ_STATUS[b.status]})</option>`)}</select></label>
      <label>Заметка для себя <span class="muted small">— на сайте не видна</span><textarea name="note" rows="2" maxlength="1000">${k.note || ''}</textarea></label>
      ${fileInput(isNew ? 'Фото' : 'Добавить фото')}
      <label class="check"><input type="checkbox" name="is_public" value="1" ${k.is_public ? 'checked' : ''}> <span>Показывать на сайте</span></label>
      <label class="short">Порядок<input type="number" name="sort" value="${k.sort || 0}"></label>
      <div class="btn-row"><button class="btn-cta">${isNew ? 'Добавить' : 'Сохранить'}</button>
        ${isNew ? '' : html`<button class="btn-ghost danger" name="delete" value="1" formnovalidate onclick="return confirm('Удалить карточку и её фото?')">Удалить</button>`}</div>
    </form>
    ${isNew ? '' : html`<aside class="site-side"><div class="panel"><h2 class="h3">Фото</h2>${photoManager(photos, { hint: 'Добавьте их в форме слева.' })}</div></aside>`}
  </div>`;
}

// ---------- заявки и лист ожидания ----------
const FILTERS = [['all', 'Все'], ['new', 'Новые'], ['waitlist', 'Лист ожидания'], ['matched', 'Совпало'], ['archive', 'Архив']];
const SEX_WANT = { m: 'мальчик', f: 'девочка' };
const wishes = (q) => [q.want_sex && SEX_WANT[q.want_sex], q.want_class && KLASS[q.want_class] && KLASS[q.want_class].toLowerCase(), q.want_color].filter(Boolean).join(' · ');
const fits = (q, k) => (!q.want_sex || q.want_sex === k.sex) && (!q.want_class || !k.klass || q.want_class === k.klass);
const statusBadge = { new: 'b-new', waitlist: 'b-confirmed', matched: 'b-done', done: '', rejected: 'b-rejected' };

function inquiriesPage({ list, filter, counts, freeKids, species }) {
  const pickOf = { dog: 'щенка', cat: 'котёнка' };
  const kidOpt = (q) => {
    const sorted = [...freeKids].sort((a, b) => (fits(q, b) ? 1 : 0) - (fits(q, a) ? 1 : 0));
    return sorted.map(k => html`<option value="${k.id}">${fits(q, k) && (q.want_sex || q.want_class) ? '★ ' : ''}${kidName(k)} ${sign(k)}${k.color ? ', ' + k.color : ''}${k.klass ? ', ' + KLASS[k.klass] : ''} — ${k.litter}${k.status === 'reserved' ? ' (бронь)' : ''}</option>`);
  };
  return html`
  <div class="toolbar inq-tools">
    <div class="tabs sub">${FILTERS.map(([k, t]) => html`<a href="/app/site/inquiries${k === 'all' ? '' : '?f=' + k}" class="${filter === k ? 'on' : ''}">${t} <span class="muted">${counts[k] || 0}</span></a>`)}</div>
    <a href="/app/site/form" class="btn small ghost">Настроить анкету</a>
  </div>
  <details class="panel add-wait" ${!list.length && filter === 'waitlist' ? 'open' : ''}><summary><b>+ Добавить в лист ожидания вручную</b> <span class="muted small">— если покупатель позвонил или написал в мессенджер</span></summary>
    <form method="post" action="/app/site/inquiries/add" class="form">
      <div class="two">
        <label>Имя*<input name="name" required maxlength="100"></label>
        <label>Телефон<input name="phone" type="tel" inputmode="tel" placeholder="+7 900 000-00-00"></label>
        <label>Пол<select name="want_sex"><option value="">Не важно</option><option value="m">Мальчик</option><option value="f">Девочка</option></select></label>
        <label>Класс<select name="want_class"><option value="">Не важно</option>${Object.entries(KLASS_LONG).map(([v, t]) => html`<option value="${v}">${t}</option>`)}</select></label>
      </div>
      <label>Окрас и пожелания<input name="want_color" maxlength="200"></label>
      <label>Заметка<input name="note" maxlength="1000"></label>
      <button class="btn-cta">Добавить</button>
    </form>
  </details>
  ${list.length ? html`
  <form id="bulk" method="post" action="/app/site/inquiries/bulk" class="bulk-bar">
    <span class="muted small">Отмеченные:</span>
    <button class="btn small ghost" name="action" value="waitlist">В лист ожидания</button>
    <button class="btn small ghost" name="action" value="done">В архив</button>
    <button class="btn small ghost danger" name="action" value="rejected">Отказать</button>
  </form>
  <div class="inq-list">${list.map(q => html`
    <article class="panel inq ${q.status}" id="q${q.id}">
      <div class="inq-head">
        <input type="checkbox" name="ids" value="${q.id}" form="bulk" aria-label="Отметить">
        ${q.pos ? html`<span class="inq-pos">#${q.pos}</span>` : ''}
        <b>${q.name}</b>${q.city ? html`<span class="muted">${q.city}</span>` : ''}
        <span class="muted small">${date(q.created_at)}${q.source === 'manual' ? ' · вручную' : ''}</span>
        <span class="badge ${statusBadge[q.status] || ''}">${INQ_STATUS[q.status] || q.status}</span>
      </div>
      <p class="inq-contacts">${q.phone ? html`<a href="tel:${q.phone}">${q.phone}</a>` : ''} ${q.email ? html`<a href="mailto:${q.email}">${q.email}</a>` : ''}
        ${q.phone ? html`<a href="https://wa.me/${q.phone.replace(/\D/g, '')}" target="_blank" rel="noopener" class="muted small">WhatsApp ↗</a>` : ''}</p>
      ${wishes(q) ? html`<p><span class="muted">Ищет:</span> ${wishes(q)}</p>` : ''}
      ${q.req_kid ? html`<p><span class="muted">Заявка на:</span> ${q.req_kid}</p>` : q.interest ? html`<p><span class="muted">Интересует:</span> ${q.interest}</p>` : ''}
      ${q.kids && q.kids.length ? html`<p class="inq-match">${q.kids.map(k => html`→ <a href="/app/site/kids/${k.id}">${kidName(k)} ${sign(k)}</a>, ${k.litter} <span class="muted small">(${KID_STATUS[k.status]})</span> `)}</p>` : ''}
      ${q.message ? html`<div class="inq-msg">${paras(q.message)}</div>` : ''}
      ${q.answers && q.answers.length ? html`<details class="inq-ans"><summary>Анкета: ${q.answers.length} ${plural(q.answers.length, 'ответ', 'ответа', 'ответов')}</summary>
        <dl>${q.answers.map(a => html`<dt>${a.q}</dt><dd>${a.a}</dd>`)}</dl></details>` : ''}
      <form method="post" action="/app/site/inquiries/${q.id}" class="inq-note"><input name="note" value="${q.note || ''}" maxlength="1000" placeholder="Заметка для себя"><button class="btn small ghost" name="action" value="note">Сохранить</button></form>
      <div class="inq-acts">
        ${q.status === 'new' ? html`
          <form method="post" action="/app/site/inquiries/${q.id}"><button class="btn small" name="action" value="waitlist">В лист ожидания</button></form>` : ''}
        ${['new', 'waitlist', 'matched'].includes(q.status) && freeKids.length ? html`
          <form method="post" action="/app/site/inquiries/${q.id}" class="match-form"><select name="offspring_id" required><option value="">Подобрать ${pickOf[species] || 'малыша'}…</option>${kidOpt(q)}</select><button class="btn small" name="action" value="match">Привязать</button></form>` : ''}
        ${q.status === 'matched' ? html`
          <form method="post" action="/app/site/inquiries/${q.id}"><button class="btn small" name="action" value="sold">Уехал домой — закрыть</button></form>
          <form method="post" action="/app/site/inquiries/${q.id}"><button class="btn small ghost" name="action" value="unmatch">Отвязать</button></form>` : ''}
        ${['new', 'waitlist'].includes(q.status) ? html`
          <form method="post" action="/app/site/inquiries/${q.id}"><button class="btn small ghost" name="action" value="done">В архив</button></form>
          <form method="post" action="/app/site/inquiries/${q.id}"><button class="btn small ghost danger" name="action" value="rejected">Отказать</button></form>` : ''}
        ${['done', 'rejected'].includes(q.status) ? html`
          <form method="post" action="/app/site/inquiries/${q.id}"><button class="btn small ghost" name="action" value="waitlist">Вернуть в лист ожидания</button></form>` : ''}
      </div>
    </article>`)}</div>`
  : html`<div class="empty panel"><p><b>${filter === 'waitlist' ? 'Лист ожидания пуст' : filter === 'archive' ? 'Архив пуст' : 'Заявок пока нет'}</b></p>
      <p class="muted">${filter === 'waitlist' ? 'Переносите сюда подходящие заявки — очередь сохранится по порядку.' : 'Когда покупатель заполнит анкету на сайте, заявка появится здесь, а в меню загорится счётчик.'}</p></div>`}`;
}

function formSettings({ cfg }) {
  const p = (cfg && cfg.presets) || {};
  const custom = (cfg && Array.isArray(cfg.custom) ? cfg.custom : []);
  const rows = Array.from({ length: MAX_CUSTOM }, (_, i) => custom[i] || {});
  return html`
  <p class="crumbs"><a href="/app/site/inquiries">Заявки</a> / Анкета</p>
  <form method="post" action="/app/site/form" class="panel form form-cfg">
    <h2 class="h3">Анкета для покупателей</h2>
    <p class="muted">Имя, телефон, почта и «расскажите о себе» есть всегда. Выберите, что ещё спросить. Ответы о поле, классе и окрасе помогают подбирать малышей из листа ожидания.</p>
    <div class="cfg-list">${PRESETS.map(q => html`
      <div class="cfg-row"><span><b>${q.label}</b>${q.options ? html`<span class="muted small">${q.options.join(' / ')}</span>` : html`<span class="muted small">свободный ответ</span>`}</span>
        <select name="p_${q.k}">
          <option value="" ${!p[q.k] ? 'selected' : ''}>Не спрашивать</option>
          <option value="on" ${p[q.k] === 'on' ? 'selected' : ''}>Спрашивать</option>
          <option value="req" ${p[q.k] === 'req' ? 'selected' : ''}>Обязательно</option>
        </select></div>`)}</div>
    <h2 class="h3">Свои вопросы</h2>
    <p class="muted small">До ${MAX_CUSTOM} вопросов. Для выбора из вариантов перечислите их через запятую.</p>
    ${rows.map((q, i) => html`
      <div class="cfg-custom">
        <input name="c_label_${i}" maxlength="200" value="${q.label || ''}" placeholder="Вопрос, например: Готовы ли к кастрации пет-класса?">
        <select name="c_type_${i}"><option value="text" ${q.type !== 'choice' ? 'selected' : ''}>Ответ текстом</option><option value="choice" ${q.type === 'choice' ? 'selected' : ''}>Выбор из вариантов</option></select>
        <input name="c_options_${i}" maxlength="300" value="${(q.options || []).join(', ')}" placeholder="Да, Нет, Обсудим">
        <label class="check"><input type="checkbox" name="c_req_${i}" value="1" ${q.req ? 'checked' : ''}> <span>Обязательно</span></label>
      </div>`)}
    <div class="btn-row"><button class="btn-cta">Сохранить анкету</button><a href="${'/app/site/form/preview'}" target="_blank" class="btn-ghost">Посмотреть на сайте ↗</a></div>
  </form>`;
}

// ---------- календарь ----------
const WD = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function dayTitle(d, today) {
  const t = new Date(d + 'T00:00:00Z');
  const diff = Math.round((t - new Date(today + 'T00:00:00Z')) / 864e5);
  const wd = WD[t.getUTCDay()];
  const base = `${diff > 1 ? wd[0].toUpperCase() + wd.slice(1) : wd}, ${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}`;
  return diff === 0 ? `Сегодня · ${base}` : diff === 1 ? `Завтра · ${base}` : diff > 1 ? `${base} · через ${diff} ${plural(diff, 'день', 'дня', 'дней')}` : base;
}
const shortDate = (d) => { const t = new Date(d + 'T00:00:00Z'); return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]}${t.getUTCFullYear() !== new Date().getUTCFullYear() ? ' ' + t.getUTCFullYear() : ''}`; };

function eventRow(e, { compact } = {}) {
  const t = EV[e.type] || EV.other;
  const what = e.title || t.label;
  const about = [e.animal, e.litter && `помёт ${e.litter}`].filter(Boolean).join(' · ');
  return html`<li class="ev ${e.done ? 'done' : ''} ${e.auto ? 'auto' : ''}" style="${raw(`--ev:${t.color}`)}">
    <span class="ev-dot"></span>
    <div class="ev-b"><span><b>${what}</b>${e.title && !e.auto ? html` <span class="muted small">· ${t.label}</span>` : ''}</span>
      ${about && !e.auto ? html`<span class="muted small">${about}</span>` : ''}
      ${compact ? html`<span class="muted small">${shortDate(e.date)}</span>` : ''}
      ${e.note ? html`<span class="ev-note">${e.note}</span>` : ''}
      ${e.repeat_days && !e.done ? html`<span class="muted small">↻ повтор через ${e.repeat_days} дн. после отметки</span>` : ''}
      ${e.auto ? html`<span class="muted small">${e.forecast ? 'Прогноз' : 'Рассчитано автоматически'}</span>` : ''}</div>
    <div class="ev-acts">${e.auto
      ? html`<a class="btn small ghost" href="/app/site/calendar/new?type=${e.type}&date=${e.date}${e.animal_id ? '&animal=' + e.animal_id : ''}${e.litter_id ? '&litter=' + e.litter_id : ''}&title=${encodeURIComponent(e.title || '')}">В календарь</a>`
      : html`<form method="post" action="/app/site/calendar/${e.id}">${e.done
        ? html`<button class="btn small ghost" name="action" value="undo">Вернуть</button>`
        : html`<button class="btn small" name="action" value="done">Выполнено</button>`}
        <button class="ev-x" name="action" value="delete" title="Удалить" onclick="return confirm('Удалить событие?')">✕</button></form>`}</div>
  </li>`;
}

function sugRow(e) {
  const t = EV[e.type] || EV.other;
  const href = `/app/site/calendar/new?type=${e.type}&date=${e.date}${e.animal_id ? '&animal=' + e.animal_id : ''}${e.litter_id ? '&litter=' + e.litter_id : ''}${e.forecast ? '' : '&title=' + encodeURIComponent(e.title || '')}`;
  return html`<li class="sug" style="${raw(`--ev:${t.color}`)}">
    <div class="sug-b"><span class="sug-d">${shortDate(e.date)} · ${t.label}${e.forecast ? ' · прогноз' : ''}</span>
      <b>${e.title || t.label}</b>${e.note ? html`<span class="muted small">${e.note}</span>` : ''}</div>
    <a class="btn small ghost" href="${href}">+ Добавить</a></li>`;
}

function calendarPage({ cal, days, type, tg, animals, litters }) {
  const groups = [];
  cal.upcoming.forEach(e => { const g = groups[groups.length - 1]; if (g && g.date === e.date) g.list.push(e); else groups.push({ date: e.date, list: [e] }); });
  const q = (o) => { const p = new URLSearchParams({ ...(days !== 60 ? { d: days } : {}), ...(type ? { t: type } : {}), ...o }); [...p.keys()].forEach(k => { if (!p.get(k)) p.delete(k); }); const s = p.toString(); return '/app/site/calendar' + (s ? '?' + s : ''); };
  return html`
  <div class="toolbar cal-tools">
    <div class="tabs sub">${[30, 60, 120].map(d => html`<a href="${q({ d: d === 60 ? '' : d })}" class="${days === d ? 'on' : ''}">${d} дней</a>`)}</div>
    <a href="/app/site/calendar/new" class="btn-cta">+ Событие</a>
  </div>
  <div class="ev-legend">
    <a href="${q({ t: '' })}" class="${!type ? 'on' : ''}">Все</a>
    ${Object.entries(EV).map(([k, v]) => html`<a href="${q({ t: k })}" class="${type === k ? 'on' : ''}" style="${raw(`--ev:${v.color}`)}"><i></i>${v.label}</a>`)}
  </div>
  <div class="cal-grid ${cal.suggest.length ? '' : 'solo'}">
  <div class="cal-main">
  ${cal.overdue.length ? html`<section class="panel cal-over"><h2 class="h3">Просрочено <span class="muted">${cal.overdue.length}</span></h2>
    <ul class="ev-list">${cal.overdue.map(e => eventRow(e, { compact: true }))}</ul></section>` : ''}
  ${groups.length ? html`<div class="cal-days">${groups.map(g => html`
    <section class="cal-day"><h3>${dayTitle(g.date, cal.from)}</h3><ul class="ev-list">${g.list.map(e => eventRow(e))}</ul></section>`)}</div>`
  : html`<div class="empty panel"><p><b>В календаре на ближайшие ${days} ${plural(days, 'день', 'дня', 'дней')} пусто</b></p>
    <p class="muted">${cal.suggest.length ? 'Добавьте предложенные события или свои: прививки, обработки, течки, выставки.' : html`Добавьте прививки, обработки, течки и выставки. Роды, разъезд и прививки малышей мы предложим сами по датам вязки и рождения помёта${animals.length || litters.length ? '' : ' — сначала добавьте животных и помёты'}.`}</p>
    <a href="/app/site/calendar/new" class="btn-cta">Добавить событие</a></div>`}
  ${cal.doneCount ? html`<a class="cal-done-link" href="${'/app/site/calendar/done' + (type ? '?t=' + type : '')}">✓ Выполненные <span class="muted">${cal.doneCount}</span><span class="arr">→</span></a>` : ''}
  </div>
  ${cal.suggest.length ? html`<aside class="cal-side panel">
    <h2 class="h3">Предложено добавить <span class="muted">${cal.suggest.length}</span></h2>
    <p class="muted small">Посчитали по датам вязки, рождения помёта и прошлых течек. Это ещё не в календаре — добавьте нужное, и событие можно будет отметить выполненным.</p>
    <ul class="sug-list">${cal.suggest.map(sugRow)}</ul>
  </aside>` : ''}
  </div>
  ${tg ? html`<div class="cal-tg">${tg}</div>` : ''}
  <p class="muted small cal-hint">Сроки родов, разъезда и прививок малышей — ориентиры. Прогноз течки строится по датам прошлых течек: отмечайте их в календаре.</p>`;
}

const MONTHS_NOM = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
function donePage({ done, type, limit }) {
  const groups = [];
  done.list.forEach(e => {
    const t = new Date(e.date + 'T00:00:00Z'), key = e.date.slice(0, 7);
    const g = groups[groups.length - 1];
    if (g && g.key === key) g.list.push(e); else groups.push({ key, title: `${MONTHS_NOM[t.getUTCMonth()]} ${t.getUTCFullYear()}`, list: [e] });
  });
  const q = (o) => { const p = new URLSearchParams({ ...(type ? { t: type } : {}), ...o }); [...p.keys()].forEach(k => { if (!p.get(k)) p.delete(k); }); const s = p.toString(); return '/app/site/calendar/done' + (s ? '?' + s : ''); };
  return html`
  <p class="crumbs"><a href="${'/app/site/calendar' + (type ? '?t=' + type : '')}">← Календарь</a></p>
  <div class="ev-legend">
    <a href="${q({ t: '' })}" class="${!type ? 'on' : ''}">Все</a>
    ${Object.entries(EV).map(([k, v]) => html`<a href="${q({ t: k })}" class="${type === k ? 'on' : ''}" style="${raw(`--ev:${v.color}`)}"><i></i>${v.label}</a>`)}
  </div>
  ${groups.length ? html`
  <p class="muted small">Здесь всё, что отмечено выполненным: ${done.total} ${plural(done.total, 'событие', 'события', 'событий')}. «Вернуть» снимает отметку, и событие снова появляется в календаре.</p>
  <div class="cal-days cal-archive">${groups.map(g => html`
    <section class="cal-day"><h3>${g.title}</h3><ul class="ev-list">${g.list.map(e => eventRow(e, { compact: true }))}</ul></section>`)}</div>
  ${done.more ? html`<p class="cal-more"><a class="btn small ghost" href="${q({ n: limit + 50 })}">Показать ещё</a></p>` : ''}`
  : html`<div class="empty panel"><p><b>Выполненных событий${type ? ' этого типа' : ''} пока нет</b></p>
    <p class="muted">Когда вы нажмёте «Выполнено», событие уйдёт сюда, и его всегда можно будет вернуть в календарь.</p></div>`}`;
}

function eventForm({ e, animals, litters }) {
  const opt = (list, cur, label) => list.map(x => html`<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${label(x)}</option>`);
  return html`
  <p class="crumbs"><a href="/app/site/calendar">Календарь</a> / Новое событие</p>
  <form method="post" action="/app/site/calendar" class="panel form ev-form">
    <h2 class="h3">Новое событие</h2>
    <div class="two">
      <label>Что<select name="type" id="evType">${Object.entries(EV).map(([k, v]) => html`<option value="${k}" data-repeat="${v.repeat || 0}" ${k === e.type ? 'selected' : ''}>${v.label}</option>`)}</select></label>
      <label>Дата*<input type="date" name="date" required value="${e.date || ''}"></label>
      <label>Животное<select name="animal_id"><option value="">—</option>${opt(animals, e.animal_id, a => `${a.name}${a.sex === 'f' ? ' ♀' : ' ♂'}`)}</select></label>
      <label>Помёт<select name="litter_id"><option value="">—</option>${opt(litters, e.litter_id, l => pair(l) || l.breed || `Помёт ${l.id}`)}</select></label>
    </div>
    <label>Название <span class="muted small">— необязательно</span><input name="title" maxlength="200" value="${e.title || ''}" placeholder="Например, комплексная прививка или CACIB Москва"></label>
    <div class="two">
      <label>Повторить<select name="repeat_days" id="evRepeat">${REPEATS.map(([d, t]) => html`<option value="${d}" ${d === (e.repeat_days || 0) ? 'selected' : ''}>${t}</option>`)}
        <option value="custom">Своё количество дней…</option></select></label>
      <label id="evCustom" hidden>Через сколько дней<input type="number" name="repeat_custom" min="1" max="1095" placeholder="Например, 21"></label>
    </div>
    <label>Заметка<textarea name="note" rows="2" maxlength="1000">${e.note || ''}</textarea></label>
    <p class="muted small">Повтор создаётся, когда вы отмечаете событие выполненным: следующая прививка или обработка встанет в календарь сама.</p>
    <button class="btn-cta">Добавить</button>
  </form>
  <script>(function(){var t=document.getElementById('evType'),r=document.getElementById('evRepeat'),touched=${e.repeat_days ? 'true' : 'false'};
    var c=document.getElementById('evCustom'),ci=c.querySelector('input');
    function cust(){var on=r.value==='custom';c.hidden=!on;ci.required=on;if(on)ci.focus();else ci.value='';}
    r.addEventListener('change',function(){touched=true;cust();});
    function upd(){if(touched)return;var d=t.options[t.selectedIndex].getAttribute('data-repeat');r.value=d;cust();}
    t.addEventListener('change',upd);upd();})();</script>`;
}

// Блок на странице животного.
function animalCalendar({ a, ev, forecast }) {
  return html`<div class="panel"><h2 class="h3">Календарь</h2>
    ${a.sex === 'f' ? html`<p class="small">${ev.heats.length ? html`Последняя течка: <b>${shortDate(ev.heats[ev.heats.length - 1])}</b>` : 'Течки ещё не отмечены.'}
      ${forecast ? html`<br>Следующая — примерно <b>${shortDate(forecast.date)}</b> <span class="muted">(цикл ~${forecast.interval} дн.)</span>` : ''}</p>
      <form method="post" action="/app/site/calendar" class="inline-form"><input type="hidden" name="type" value="heat"><input type="hidden" name="animal_id" value="${a.id}">
        <input type="date" name="date" required><button class="btn small">Отметить течку</button></form>` : ''}
    ${ev.next.length ? html`<h3 class="h4">Скоро</h3><ul class="ev-list mini">${ev.next.map(e => eventRow(e, { compact: true }))}</ul>` : ''}
    ${ev.past.length ? html`<h3 class="h4">Было</h3><ul class="ev-list mini">${ev.past.map(e => eventRow(e, { compact: true }))}</ul>` : ''}
    <a href="/app/site/calendar/new?animal=${a.id}" class="btn small ghost">+ Прививка, обработка, выставка…</a>
  </div>`;
}

module.exports = { kidsBlock, kidForm, kidName, inquiriesPage, formSettings, calendarPage, donePage, eventForm, animalCalendar, rubles };
