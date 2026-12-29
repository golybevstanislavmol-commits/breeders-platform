const { html, raw, rub, pts, date, dateTime } = require('./html');
const utPayment = require('./utPaymentView');
const { roleNames, roleChoices, roles } = require('./staffRoles');
const { orderStatus, deliveryLabel } = require('./orderStatus');
const { badge, ORDER_STATUS, REVIEW_STATUS, LITTER_STATUS, netLabel, tierNeeds } = require('./views');
const { REASON_LABELS, TURNOVER_MONTHS, fmtPct, RULES } = require('./points');
const contactPhone = u => u.desk_guest && /^7\d{10}$/.test(u.phone) ? '+' + u.phone : u.phone;

const tabs = (active, counts) => html`<div class="tabs">
  ${[['orders', 'Заказы', counts.orders], ['payments', 'Платежи · тест'], ['delivery','Логистика'], ['analytics','Аналитика'], ['reviews', 'Отзывы', counts.reviews], ['litters', 'Помёты', counts.litters],
     ['breeders', 'Заводчики'], ['users', 'Пользователи'], ['sms', 'СМС'], ['loyalty', 'Лояльность'], ['products', 'Каталог'], ['export', 'Выгрузка'], ['onec', '1С']]
    .map(([k, l, c]) => html`<a href="/admin/${k}" class="${k === active ? 'on' : ''}">${l}${c ? html` <span class="cnt">${c}</span>` : ''}</a>`)}
</div>`;

const statusFilter = (base, labels, current) => html`<p class="filters">
  <a href="${base}" class="${!current ? 'on' : ''}">Все</a>
  ${Object.entries(labels).map(([k, l]) => html`<a href="${base}?status=${k}" class="${current === k ? 'on' : ''}">${l}</a>`)}
</p>`;

function productPreview(result) {
  if (result.error) return html`<p class="flash error" role="alert">${result.error}</p>`;
  return html`<h3>Получено позиций — ${result.items.length}</h3>
    ${result.checked != null ? html`<p>Проверено артикулов сайта — ${result.checked}. Ищем по артикулу и коду в 1С.</p>` : ''}
    ${!result.foldersFiltered ? html`<p>В выборку могут входить группы номенклатуры.</p>` : ''}
    <p>Сравнение с активными карточками сайта (${result.active}). Совпадения проверены только в этой выборке.</p>
    ${result.matches.map(m => html`<p><b>${m.field} → ${m.column}</b> · однозначных совпадений ${m.unique}, неоднозначных ${m.ambiguous}</p>`)}
    <details><summary>Заполненность полей</summary>
      ${Object.entries(result.coverage).map(([field, n]) => html`<p>${field} · ${n} из ${result.items.length}</p>`)}
    </details>
    <p class="muted">Нажмите на название, чтобы посмотреть реквизиты. Поля с окончанием _Key содержат ссылки на объекты 1С.</p>
    ${result.items.map(p => html`<details style="padding:12px 0;border-top:1px solid var(--line)">
      <summary><b>${p.Description || 'Без названия'}</b><br>
      <span class="muted">Код ${p.Code || '—'} · Артикул ${p.Артикул || '—'}</span></summary>
      ${Object.keys(result.coverage).filter(k => p[k] && !['Code','Description','Артикул'].includes(k)).map(k =>
        html`<p><b>${k}</b><br>${p[k] === '00000000-0000-0000-0000-000000000000' ? 'Пустая ссылка' : p[k]}</p>`)}
    </details>`)}`;
}

const klatzTable = (counts, ...args) => html`${tabs('onec', counts)}${require('./onec/table').table(...args)}`;
const tableLink = html`<p><a class="btn" href="/admin/onec/orders">Обмен заказами с 1С</a></p><p><a class="btn" href="/admin/onec/simulator">Симулятор заказа 1С</a></p><p><a class="btn" href="/admin/breeders">База заводчиков и архив заказов</a></p><p><a class="btn ghost" href="/admin/onec/offers">Скидки и акции 1С</a></p><p><a class="btn" href="/admin/onec/klatz/table">KLATZ! · Сверка цен и остатков</a></p>`;

function klatz(counts, report, scope, query) {
  const top = html`${tabs('onec', counts)}<h1>KLATZ! из 1С</h1>${tableLink}`;
  if (!report) return html`${top}<p>Выгрузка ещё не готова.</p>`;
  const { stats, items, date } = report;
  const groups = [
    ['all', 'Все позиции', items],
    ['new', 'Без совпадения на сайте', items.filter(p => !p.reasons.includes('артикул сайта') && !p.review)],
    ['site', 'Совпал артикул', items.filter(p => p.reasons.includes('артикул сайта') && !p.review)],
    ['review', 'Проверить', items.filter(p => p.review)],
  ];
  const group = groups.find(g => g[0] === scope) || groups[0];
  const found = group[2].filter(p => [p.Description, p.НаименованиеПолное, p.Артикул, p.Code, p.path]
    .some(v => v?.toLowerCase().includes(query.toLowerCase())));
  return html`${top}
    <section class="panel" style="overflow-wrap:anywhere">
    <p>Получено позиций — ${stats.matched} · ${dateTime(date)}. Цены и наличие в магазине не менялись.</p>
    ${stats.missingBrandSet ? html`<p>Справочник марок недоступен. Отбор по названиям, папкам и артикулам сайта.</p>` : ''}
    <p><a class="btn ghost small" href="/admin/onec/klatz.csv">Скачать все позиции в CSV</a></p>
    <p class="filters">${groups.map(([id, title, list]) => html`<a href="?scope=${id}" class="${id === group[0] ? 'on' : ''}">${title} · ${list.length}</a>`)}</p>
    <form method="get"><input type="hidden" name="scope" value="${group[0]}">
      <input type="search" aria-label="Поиск по выборке" name="q" value="${query}" placeholder="Название, артикул, код или папка" maxlength="100">
      <button class="btn small">Найти</button></form>
    <p class="muted">Найдено — ${found.length}. Нажмите на название, чтобы открыть карточку.</p>
    ${found.map(p => html`<details style="padding:12px 0;border-top:1px solid var(--line)">
      <summary><b>${p.Description || p.НаименованиеПолное || 'Без названия'}</b><br>
      Артикул ${p.Артикул || '—'} · Код ${p.Code || '—'}
      ${p.review ? html`<br><b>${p.review}</b>` : ''}</summary>
      <p>${p.path || 'Без папки'}<br>Совпадение по полям — ${p.reasons.join(', ')}</p>
      ${Object.entries(p).filter(([k,v]) => v && v !== '00000000-0000-0000-0000-000000000000' &&
        !['path','reasons','review','Description','Артикул','Code'].includes(k))
        .map(([k,v]) => html`<p><b>${k}</b><br>${v}</p>`)}
    </details>`)}
  </section>`;
}

function onec(counts, report, sample) {
  const missing = ['ONEC_ODATA_URL', 'ONEC_USER', 'ONEC_PASSWORD'].filter(k => !process.env[k]);
  return html`${tabs('onec', counts)}<h1>Подключение к 1С</h1>${tableLink}
    <p><a class="btn" href="/admin/onec/klatz">Ассортимент KLATZ!</a></p>
    ${missing.length ? '' : html`<section class="panel" style="overflow-wrap:anywhere;margin-bottom:16px">
      <h2>Товары из 1С</h2>
      <p>До 100 позиций для проверки. Цены и остатки на сайте не изменятся.</p>
      <form method="post" action="/admin/onec/products"><button class="btn">Посмотреть товары</button>
        <button class="btn ghost" name="scope" value="sku">Сверить до 50 артикулов сайта</button></form>
      ${sample ? productPreview(sample) : ''}
    </section>`}
    <section class="panel">
      <h2>Проверка OData</h2>
      <p>Проверка запрашивает только список объектов и их полей. Обмен остатками и заказами выключен.</p>
      ${missing.length ? html`<p>Добавьте в Railway в сервис web переменные ${missing.join(', ')}.</p>` :
        html`<form method="post" action="/admin/onec/check"><button class="btn">Проверить подключение</button>
          <button type="submit" class="btn small ghost" name="download" value="1">Скачать схему JSON</button></form>`}
      ${!report ? '' : !report.ok ? html`<p role="alert">${report.error}</p>` : html`
        <p>Описание получено. Всего наборов данных — ${report.count}. По названию подходят — ${report.objects.length}.</p>
        <p class="muted">Наличие объекта в описании не подтверждает права на изменение данных.</p>
        <div style="overflow-wrap:anywhere">
          ${report.objects.map(o => html`<details><summary>${o.name}</summary><p>${o.fields.join(', ')}</p>
            ${o.tables.map(t => html`<p><b>${t.name}</b> — ${t.fields.join(', ')}</p>`)}</details>`)}
          ${report.functions.map(f => html`<p>${f}</p>`)}
        </div>`}
    </section>`;
}

function orderControls(o, token) {
  if (String(o.details?.version)==='2') return html`<p><a class="btn small" href="/manager/v2-orders/${o.id}">Перейти в заказы отдела</a></p>`;
  if (o.lock_id) return html`<p>Редактирует ${o.lock_name}</p><a href="/admin/desk/${o.id}">Открыть заказ →</a>`;
  if (o.cancel_request_id) return html`<p><a href="/admin/desk/${o.id}">Проверить запрос на отмену →</a></p>`;
  if (o.remote_shipment?.uncertain) return html`<p><a href="/admin/desk/${o.id}">Сверить отгрузку с 1С →</a></p>`;
  const next = require('./orderFlow').nextStatuses(o);
  if (!next.length) return o.manager_note ? html`<br><span class="muted">${o.manager_note}</span>` : '';
  const unknownFee = o.details?.method === 'courier' && o.details.delivery_price == null;
  const statuses = [o.status, ...next.filter(s => s !== 'cancelled' && !(s === 'shipped' && unknownFee))];
  const fields = html`<input type="hidden" name="token" value="${token}">
    <input type="hidden" name="edit_revision" value="${o.edit_revision}">
    <input type="hidden" name="from" value="${o.status}">
    <input type="hidden" name="stage" value="${o.warehouse_status || ''}">
    <input type="hidden" name="delivery_stage" value="${o.delivery_status || ''}">`;
  return html`<form method="post" action="/admin/orders/${o.id}" class="mini">
    ${fields}
    <select name="status" aria-label="Статус заказа № ${o.id}">${statuses.map(k => html`<option value="${k}">${k === o.status ? ORDER_STATUS[orderStatus(o)] : ORDER_STATUS[k]}</option>`)}</select>
    <input name="manager_note" placeholder="Комментарий клиенту" maxlength="500" value="${o.manager_note || ''}">
    <button class="btn small">Сохранить</button>
  </form>
  ${unknownFee && next.includes('shipped') && html`<a href="/admin/desk/${o.id}">Согласовать доставку до отгрузки →</a>`}
  ${next.includes('cancelled') && (require('./cancelPayment').reason(o,true)
    ? html`<a href="/admin/desk/${o.id}">Проверить оплату и отменить →</a>`
    : html`<details><summary>Отменить заказ</summary>
    <form method="post" action="/admin/orders/${o.id}" class="mini">
      ${fields}<input type="hidden" name="status" value="cancelled">
      <label>Причина для сотрудников<input name="note" maxlength="1000" required></label>
      <button class="btn small">Отменить заказ № ${o.id}</button>
    </form>
  </details>`)}`;
}

function orders({ list, counts, status, token }) {
  const v2=require('./config').iamEnabled();
  const desk=v2?'/manager/v2-orders':'/admin/desk';
  return html`${tabs('orders', counts)}<div class="page-head"><h1>Заказы</h1>
    <a href="${desk}" class="btn small">Рабочее место</a>
    <a href="${desk+(v2?'/create':'/new')}" class="btn small ghost">+ Создать заказ</a>
    <a href="${v2?'/admin/shipping':'/admin/checkout'}" class="btn small ghost">Доставка и оплата</a></div>${statusFilter('/admin/orders', ORDER_STATUS, status)}
  <div class="scroll"><table class="t cards"><tr><th>№</th><th>Дата</th><th>Клиент</th><th>Состав и адрес</th><th>Сумма / баллами</th><th>Статус и действия</th></tr>
  ${list.map(o => html`<tr>
    <td data-label="Заказ"><a href="${String(o.details?.version)==='2'?'/manager/v2-orders/':'/admin/desk/'}${o.id}"><b>№ ${o.id}</b></a></td><td data-label="Дата">${dateTime(o.created_at)}</td>
    <td class="c-main"><a href="/admin/users/${o.user_id}">${o.name}</a><br>${contactPhone(o)}<br><span class="muted">${o.city || ''}</span></td>
    <td class="c-main">${o.items.map(i => html`${i.name} × ${i.qty} (${i.offerTotal == null ? rub(i.price) : 'по акции за строку ' + rub(i.offerTotal)})<br>`)}<span class="muted o-det">${require('./checkout').detailsText(o)}</span>
      ${o.comment ? html`<br><i>${o.comment}</i>` : ''}
      ${o.litters ? html`<br><b>Положить наборы: ${o.litters} шт.</b>` : ''}</td>
    <td data-label="Сумма">${rub(o.total)}<br><span class="muted">баллами ${pts(o.points_used)}</span>
      ${o.ut_payment && html`<br>${utPayment.render(o)}`}</td>
    <td class="c-main">${badge(orderStatus(o), ORDER_STATUS)}
      ${o.details?.method === 'courier' && html`<p>Доставка · ${deliveryLabel(o)}</p>`}
      ${String(o.details?.version)!=='2'&&html`<p><a href="/admin/onec/simulator?id=${o.id}">Симулятор 1С →</a></p><p><a href="/admin/onec/orders/${o.id}">Обмен с 1С →</a></p>`}
      ${orderControls(o,token)}
    </td></tr>`)}
  </table></div>${list.length ? '' : html`<p class="muted">Нет заказов.</p>`}`;
}

function reviews({ list, counts, status }) {
  return html`${tabs('reviews', counts)}<h1>Отзывы</h1>${statusFilter('/admin/reviews', REVIEW_STATUS, status)}
  <div class="scroll"><table class="t"><tr><th>Дата</th><th>Автор</th><th>Публикация</th><th>Статус</th><th>Действия</th></tr>
  ${list.map(r => html`<tr>
    <td>${dateTime(r.created_at)}</td>
    <td><a href="/admin/users/${r.user_id}">${r.name}</a><br><span class="muted">${r.kennel || ''}</span></td>
    <td><a href="${r.url}" target="_blank" rel="noopener">${netLabel(r.network)}: открыть</a><br>${r.kind === 'video' ? 'Видео' : 'Текст/фото'}${r.product ? html` · ${r.product}` : ''}
      ${r.erid ? html`<br>erid: ${r.erid}` : ''}</td>
    <td>${badge(r.status, REVIEW_STATUS)}${r.reject_reason ? html`<br><span class="muted">${r.reject_reason}</span>` : ''}
      ${r.status === 'accepted' ? html`<br><span class="muted">Перепроверить пост: ${date(new Date(new Date(r.reviewed_at).getTime() + 30 * 864e5))}</span>` : ''}</td>
    <td>${r.status === 'pending' ? html`
      <form method="post" action="/admin/reviews/${r.id}" class="mini">
        <input name="erid" placeholder="erid" value="${r.erid || ''}">
        <button name="action" value="accept" class="btn small">Принять</button>
      </form>
      <form method="post" action="/admin/reviews/${r.id}" class="mini">
        <input name="reason" placeholder="Причина отказа" required>
        <button name="action" value="reject" class="btn small ghost">Отклонить</button>
      </form>` : html`
      <form method="post" action="/admin/reviews/${r.id}" class="mini"
        onsubmit="return confirm('${r.status === 'accepted' ? 'Вернуть отзыв на проверку? Начисленные за него баллы будут сняты.' : 'Вернуть отзыв на проверку?'}')">
        <button name="action" value="reopen" class="btn small ghost">Вернуть на проверку</button>
      </form>`}</td></tr>`)}
  </table></div>${list.length ? '' : html`<p class="muted">Нет отзывов.</p>`}`;
}

function litters({ list, counts, status }) {
  return html`${tabs('litters', counts)}<h1>Помёты</h1>${statusFilter('/admin/litters', LITTER_STATUS, status)}
  <div class="scroll"><table class="t"><tr><th>Заводчик</th><th>Порода</th><th>Родились</th><th>Щенков</th><th>Передача</th><th>Статус</th><th>Действия</th></tr>
  ${list.map(l => html`<tr>
    <td><a href="/admin/users/${l.user_id}">${l.name}</a><br><span class="muted">${l.kennel || ''}</span></td>
    <td>${l.breed}</td><td>${date(l.birth_date)}</td><td>${l.puppies}</td><td>${date(l.handover_date)}</td>
    <td>${badge(l.status, LITTER_STATUS)}${l.order_id ? html`<br>наборы в заказе №${l.order_id}` : ''}${l.note ? html`<br><span class="muted">${l.note}</span>` : ''}</td>
    <td>${l.status === 'pending' ? html`
      <form method="post" action="/admin/litters/${l.id}" class="mini"><button name="action" value="confirm" class="btn small">Подтвердить</button></form>
      <form method="post" action="/admin/litters/${l.id}" class="mini"><input name="note" placeholder="Причина" required><button name="action" value="reject" class="btn small ghost">Отклонить</button></form>`
      : (l.status === 'confirmed' ? html`
      <form method="post" action="/admin/litters/${l.id}" class="mini"><input name="order_id" type="number" placeholder="№ заказа" value="${l.order_id || ''}"><button name="action" value="attach" class="btn small">Привязать к заказу</button></form>` : '')}
    </td></tr>`)}
  </table></div>${list.length ? '' : html`<p class="muted">Нет помётов.</p>`}`;
}

const userStyles = html`<link rel="stylesheet" href="/adminUsers.css?v=4">`;
const userRoles = { ...roleNames, admin: 'Администратор', guest: 'Без кабинета' };
const userRole = u => u.is_admin ? 'admin' : u.desk_guest ? 'guest' : u.role;
const canChangePassword = u => roles.includes(userRole(u)) && !u.pending_password && u.password_hash !== '!';
const userSource = u => u.source === 'admin' ? 'Админка' : u.source === 'manager' ? 'Менеджер' : u.source;
function users({ list, counts, q, role = '', page = 1, more }) {
  const href = (r, n = 1) => '/admin/users?' + new URLSearchParams({
    ...(q && {q}), ...(r && { role: r }), ...(n > 1 && { page: n })
  });
  return html`${tabs('users', counts)}${userStyles}
  <div class="page-head"><h1 class="h1">Пользователи</h1>
    <a class="btn" href="/admin/users/new">＋ Создать пользователя</a></div>
  <form class="au-search" method="get" action="/admin/users">
    <input type="search" name="q" value="${q}" maxlength="100" aria-label="Поиск пользователей" placeholder="Имя, телефон, логин, питомник, город">
    ${role && html`<input type="hidden" name="role" value="${role}">`}
    <button class="btn">Найти</button>${(q || role) && html`<a href="/admin/users">Сбросить</a>`}
  </form>
  <nav class="filters au-roles" aria-label="Роль">
    ${Object.entries({'':'Все', manager:'Менеджеры', lead_manager:'Главные менеджеры', breeder:'Заводчики', admin:'Администраторы', guest:'Без кабинета', staff_disabled:'Доступ отключён'}).map(([v,label]) =>
      html`<a class="${role===v?'on':''}" aria-current="${role===v?'page':'false'}" href="${href(v)}">${label}</a>`)}
  </nav>
  ${list.length ? html`<table class="t au-list"><thead><tr><th>Пользователь</th><th>Роль</th><th>Город и питомник</th><th>Клуб</th><th>Регистрация</th></tr></thead>
  <tbody>${list.map(u => html`<tr>
    <td><a href="/admin/users/${u.id}"><b>${u.name}</b></a><br>${u.staff_login || contactPhone(u)}
      ${u.staff_login && u.pending_password && u.role !== 'staff_disabled' && html`<a class="au-access" href="/admin/users/${u.id}#first-password">Задать пароль</a>`}
      ${canChangePassword(u) && html`<a class="au-access" href="/admin/users/${u.id}?password=1#change-password" aria-label="Сменить пароль · ${u.name}">Сменить пароль</a>`}</td>
    <td>${userRoles[userRole(u)] || 'Другая роль'}
      ${Object.hasOwn(roleNames,userRole(u)) && html`<a class="au-access" href="/admin/users/${u.id}?access=1#access" aria-label="Изменить роль · ${u.name}">Изменить роль</a>`}</td>
    <td>${[u.city,u.kennel].filter(Boolean).join(' · ') || '—'}${u.breeds && html`<br><span class="muted">${u.breeds}</span>`}</td>
    <td>Баллы · ${pts(u.balance)}<br>Заказы · ${u.orders}</td>
    <td>${date(u.created_at)}<br><span class="muted">${userSource(u) || ''}${u.referrer ? html` · от ${u.referrer}` : ''}</span></td>
  </tr>`)}</tbody></table>` : html`<section class="panel">Пользователи не найдены. <a href="/admin/users">Сбросить фильтры</a></section>`}
  ${(more || page > 1) && html`<nav class="au-roles" aria-label="Страницы">
    ${page > 1 && html`<a href="${href(role, page-1)}">← Назад</a>`} Страница ${page}
    ${more && html`<a href="${href(role, page+1)}">Дальше →</a>`}</nav>`}`;
}

function newUser({ counts, token, values = {}, error, field, existing }) {
  const focus = name => field === name ? raw('aria-invalid="true" aria-describedby="au-error" autofocus') : '';
  return html`${tabs('users', counts)}${userStyles}
    <p><a href="/admin/users">← Пользователи</a></p>
    <h1>Новый пользователь</h1>
    <form class="form panel au-create" method="post" autocomplete="off" action="/admin/users/new">
      <input type="hidden" name="token" value="${token}">
      ${error && html`<div id="au-error" role="alert" class="flash error">${error}
        ${existing && html`<a href="/admin/users/${existing.id}">Открыть карточку</a>`}</div>`}
      <label>Имя и фамилия<input name="name" required maxlength="100" value="${values.name}" ${focus('name')}></label>
      ${roleChoices({ selected: values.role || 'breeder' })}
      <fieldset class="au-identity">
        <legend>Данные для входа</legend>
        <small>Заводчику нужен телефон. Для сотрудника укажите телефон или отдельный логин.</small>
        <label>Телефон<input type="tel" name="phone" maxlength="30" value="${values.phone}" placeholder="+7 900 000-00-00" ${focus('phone')}></label>
        <label>Логин сотрудника<input name="staff_login" maxlength="40" autocapitalize="off" spellcheck="false"
          autocomplete="off" value="${values.login}" placeholder="manager.01" ${field === 'login' ? focus('login') : raw('aria-describedby="au-login-hint"')}>
          <small id="au-login-hint">От 4 до 40 символов. Начните с латинской буквы. Можно добавить цифры, точку, дефис и подчёркивание.</small>
        </label>
      </fieldset>
      <div class="grid2">
        <label>Пароль<input type="password" name="password" minlength="8" maxlength="72" autocomplete="new-password" required ${focus('password')}></label>
        <label>Повторите пароль<input type="password" name="password2" minlength="8" maxlength="72" autocomplete="new-password" required></label>
      </div>
      <div class="muted small">Минимум 8 символов. Передайте пароль лично и попросите сменить его в профиле. СМС не отправляется.</div>
      <label class="check"><input type="checkbox" name="confirm" value="yes" required ${focus('confirm')}>
        Данные проверены, пользователь согласен на создание кабинета с выбранной ролью</label>
      <div class="btn-row"><button class="btn">Создать пользователя</button><a class="btn ghost" href="/admin/users">Отмена</a></div>
    </form>`;
}

function changePassword(u, token, open) {
  if (!canChangePassword(u)) return '';
  return html`<details class="panel" id="change-password" ${open && 'open'}>
    <summary>Сменить пароль</summary>
    <form class="form au-create" method="post" action="/admin/users/${u.id}/password" autocomplete="off">
      <input type="hidden" name="token" value="${token}">
      <input type="hidden" name="epoch" value="${u.access_epoch}">
      <p><b>${u.name}</b> · ${u.staff_login || u.phone}</p>
      <div class="grid2">
        <label>Новый пароль пользователя<input type="password" name="password" minlength="8" maxlength="72" autocomplete="new-password" required></label>
        <label>Повторите новый пароль<input type="password" name="password2" minlength="8" maxlength="72" autocomplete="new-password" required></label>
      </div>
      <small>Минимум 8 символов. Передайте пароль лично. СМС не отправляется.</small>
      <label>Ваш пароль администратора<input type="password" name="current" autocomplete="current-password" required></label>
      <p>Все сеансы пользователя завершатся. Telegram нужно будет подключить заново.</p>
      <div class="btn-row"><button class="btn">Сохранить новый пароль</button>
        <a class="btn ghost" href="/admin/users/${u.id}">Отмена</a></div>
    </form>
  </details>`;
}

function staffUser({ u, access, counts, token }) {
  const active = ['manager','lead_manager'].includes(u.role);
  return html`${tabs('users',counts)}${userStyles}<div class="au-card">
    <p><a href="/admin/users">← Пользователи</a></p>
    <h1>${u.name}</h1>
    <p>Логин для входа · <b>${u.staff_login}</b></p>
    ${!active ? html`<p>Вход отключён. Чтобы вернуть доступ, назначьте сотруднику рабочую роль.</p>`
      : u.password_hash === '!' ? html`<form class="form panel au-create" method="post" id="first-password"
          action="/admin/users/${u.id}/first-password" autocomplete="off">
          <h2>Задать пароль</h2>
          <input type="hidden" name="token" value="${token}">
          <input type="hidden" name="epoch" value="${u.access_epoch}">
          <p>Вход закрыт, пока вы не зададите первый пароль. Передайте его лично сотруднику. СМС не отправляется.</p>
          <div class="grid2">
            <label>Пароль<input type="password" name="password" minlength="8" maxlength="72" autocomplete="new-password" required></label>
            <label>Повторите пароль<input type="password" name="password2" minlength="8" maxlength="72" autocomplete="new-password" required></label>
          </div>
          <small>Минимум 8 символов. После входа сотрудник сможет сменить пароль в профиле.</small>
          <button class="btn">Задать пароль</button>
        </form>`
      : html`<p>Пароль задан. Сотрудник может войти по логину.</p>`}
    ${access}
    ${active && html`<p>Чтобы закрепить клиента, откройте <a href="/admin/users?role=breeder">карточку клиента</a>
      или <a href="/admin/desk">заказ</a> и выберите «Ответственный».</p>`}
  </div>`;
}

function user({ u, staffPanel, balance, history, counts, sites = [], loy }) {
  const soc = [['Telegram', u.social_tg], ['VK', u.social_vk], ['Instagram*', u.social_inst], ['Другое', u.social_other]].filter(s => s[1]);
  return html`${tabs('users', counts)}${userStyles}<div class="au-card">
  <p><a href="/admin/users">← Пользователи</a></p>
  <h1>${u.name}</h1>
  ${u.is_admin ? html`<p>Администратор · права защищены</p>`
    : u.desk_guest ? html`<p>Клиент без кабинета · назначение роли недоступно</p>` : ''}
  ${staffPanel}
  ${['manager','lead_manager'].includes(userRole(u)) && html`<p>Чтобы закрепить клиента за менеджером, откройте
    <a href="/admin/users?role=breeder">карточку клиента</a> или <a href="/admin/desk">заказ</a> и выберите «Ответственный».</p>`}
  <div class="grid2"><div>
    <p>${contactPhone(u)}${u.email ? html` · <a href="mailto:${u.email}">${u.email}</a>` : ''} · ${u.city || 'город не указан'}<br>Питомник: ${u.kennel || '—'} · Породы: ${u.breeds || '—'}<br>
    Подписчиков: ${u.followers || '—'} · Источник: ${userSource(u) || '—'} · С ${date(u.created_at)}</p>
    ${soc.length ? html`<p>${soc.map(([n, l]) => html`${n}: ${l}<br>`)}</p>` : ''}
    <p>Реферальный код: ${u.referral_code}</p>
    ${sites.map(site => html`<div class="panel"><b>Питомник:</b> ${site.title} <span class="muted">(${site.slug}${site.published ? ', опубликован' : ', черновик'})</span>
      <form method="post" action="/admin/users/${u.id}/transfer-site" class="form" onsubmit="return confirm('Передать питомник со всеми животными, помётами, фото, заявками и календарём?')">
        <input type="hidden" name="kennel_id" value="${site.id}">
        <label>Передать пользователю — телефон<input name="to_phone" required placeholder="+7 900 000-00-00"></label>
        <button class="btn small">Передать</button>
      </form></div>`)}
  </div><div>
    <div class="stat"><b>${pts(balance)}</b><span>баллов</span></div>
    ${loy ? html`<div class="panel"><b>Уровень: ${loy.tier.name}</b> ${loy.manual ? html`<span class="muted">(закреплён вручную)</span>` : html`<span class="muted">(автоматически)</span>`}<br>
      <span class="muted small">Доставлено заказов · ${loy.stats.orders} · оборот за ${TURNOVER_MONTHS} мес. ${rub(loy.stats.turnover)} · приглашённых с заказом ${loy.stats.referrals} · профиль ${loy.stats.profile}%</span>
      <form method="post" action="/admin/users/${u.id}/tier" class="mini">
        <select name="tier_id"><option value="">Автоматически</option>${loy.tiers.map(t => html`<option value="${t.id}" ${u.tier_id === t.id ? 'selected' : ''}>${t.name}</option>`)}</select>
        <button class="btn small">Закрепить</button></form></div>` : ''}
    <form method="post" action="/admin/users/${u.id}/points" class="form">
      <label>Начислить / списать (отрицательное число — списать)<input name="amount" type="number" required></label>
      <label>Комментарий*<input name="comment" required></label>
      <button class="btn small">Провести</button>
    </form>
  </div></div>
  <h2>История баллов</h2>
  <div class="scroll"><table class="t"><tr><th>Дата</th><th>Операция</th><th>Баллы</th></tr>
  ${history.map(h => html`<tr><td>${dateTime(h.created_at)}</td><td>${REASON_LABELS[h.reason] || h.reason}${h.comment ? html` — ${h.comment}` : ''}${h.admin ? html` <span class="muted">(${h.admin})</span>` : ''}</td>
    <td class="${h.amount > 0 ? 'plus' : 'minus'}">${h.amount > 0 ? '+' : ''}${pts(h.amount)}</td></tr>`)}
  </table></div></div>`;
}

function feedPanel(feed) {
  const l = feed.last;
  const webp = feed.photos?.webp;
  return html`<form method="post" action="/admin/products/feed" class="panel form feed-panel">
    <h2 class="h3">Номенклатура 1С и контент XML</h2>
    <label>Ссылка на XML-выгрузку<input name="feed_url" type="url" value="${feed.url}" placeholder="https://…/yandex_market/….xml"></label>
    <p class="muted small">Каталог обновляется автоматически каждые ${feed.hours} ч. 1С задаёт ассортимент, оптовые цены и остатки. Новые позиции скрыты до включения. XML дополняет карточки по ID упаковки. Без XML сохраняется прежний контент. Нулевой остаток не ограничивает заказ.</p>
    ${l?.ok && l.matchedXML!=null ? html`<p>Связано с XML · ${l.matchedXML} из ${l.xmlCount ?? 0}. Упаковок 1С · ${l.matched}.</p>` : ''}
    ${feed.review?.length ? html`<details><summary>Проверить привязки · ${feed.review.length}</summary>
      <p class="muted small">По последней успешной сверке. Исправьте связь в источнике и повторите загрузку. По артикулу товар автоматически не подставляется.</p>
      <div class="scroll"><table class="t"><tr><th>ID XML</th><th>Артикул</th><th>Причина</th><th>GUID упаковки или товара</th></tr>
      ${feed.review.map(r=>html`<tr><td>${r.external_id||'—'}</td><td>${r.sku||'—'}</td><td>${r.reason}</td><td>${r.pack||r.ref||'—'}</td></tr>`)}
      </table></div></details>` : ''}
    ${l ? html`<p class="${l.ok ? 'feed-ok' : 'feed-err'}">Последняя загрузка: ${dateTime(l.at)} —
      ${l.ok ? `${l.total} товаров (в наличии ${l.inStock}), новых ${l.added}, обновлено ${l.updated}${l.hidden ? `, снято с наличия ${l.hidden}` : ''}` : `ошибка: ${l.error}`}</p>`
      : html`<p class="muted small">Выгрузка ещё не загружалась.</p>`}
    ${l && !l.ok && l.lastSuccessAt ? html`<p class="muted small">Показываем данные от ${dateTime(l.lastSuccessAt)}. Проверьте цены и сроки перед подтверждением заказа.</p>` : ''}
    ${feed.photos ? html`<p class="muted small"><strong>Фото каталога в S3</strong> ·
      ${feed.photos.unavailable ? 'Не удалось проверить хранилище. Повторим автоматически.' :
        `Сохранено ${feed.photos.saved} из ${feed.photos.total} уникальных фото. Позиций без ссылки для загрузки — ${feed.photos.missing}.${feed.photos.running ? ' Идёт загрузка.' : ''}${feed.photos.errors ? ' Ошибок — ' + feed.photos.errors + '. Повторим автоматически.' : ''}`}</p>` : ''}
    ${webp ? html`<p class="muted small"><strong>Копии WebP в S3</strong> ·
      ${webp.unavailable ? 'Не удалось прочитать список. Повторим автоматически.' :
        `Готово ${webp.saved} из ${webp.total}.${webp.running ? ' Подготовка идёт в фоне.' : ''}${webp.errors ? ' Ошибок — ' + webp.errors + '. Повторим автоматически.' : ''}`}</p>` : ''}
    <div class="btn-row"><button class="btn small">Сохранить и загрузить сейчас</button></div>
  </form>`;
}

// Ссылки на страницы: 1 … 4 5 [6] 7 8 … 60
function pager(pageNo, pages, href) {
  if (pages < 2) return '';
  const nums = [...new Set([1, pages, ...[-2, -1, 0, 1, 2].map(d => pageNo + d)])].filter(n => n >= 1 && n <= pages).sort((a, b) => a - b);
  const out = []; nums.forEach((n, i) => { if (i && n - nums[i - 1] > 1) out.push(null); out.push(n); });
  return html`<nav class="pager" aria-label="Страницы">
    ${pageNo > 1 ? html`<a href="${href(pageNo - 1)}" rel="prev" aria-label="Предыдущая">←</a>` : ''}
    ${out.map(n => n === null ? html`<span>…</span>` : n === pageNo ? html`<b aria-current="page">${n}</b>` : html`<a href="${href(n)}">${n}</a>`)}
    ${pageNo < pages ? html`<a href="${href(pageNo + 1)}" rel="next" aria-label="Следующая">→</a>` : ''}
  </nav>`;
}

function products({ list, total, pageNo, pages, show, text, shows, tally, back, counts, feed }) {
  const url = (o) => { const q = new URLSearchParams(); const v = { q: text, show, page: 1, ...o };
    if (v.q) q.set('q', v.q); if (v.show !== 'all') q.set('show', v.show); if (v.page > 1) q.set('page', v.page);
    const s = q.toString(); return '/admin/products' + (s ? '?' + s : ''); };
  return html`${tabs('products', counts)}<div class="page-head"><h1>Каталог</h1><span class="head-links"><a href="/admin/products/search" class="btn small ghost">Поиск</a> <a href="/admin/products/filters" class="btn small ghost">Фильтры магазина</a> <a href="/admin/products/variants" class="btn small ghost">Фасовки: объединить в одну карточку</a></span></div>
  ${feed ? feedPanel(feed) : ''}
  <form method="get" action="/admin/products" class="adm-search" role="search">
    <input type="search" name="q" value="${text}" placeholder="Бренд, название, артикул, штрихкод" aria-label="Поиск по каталогу">
    ${show !== 'all' ? html`<input type="hidden" name="show" value="${show}">` : ''}
    <button class="btn small">Найти</button>${text ? html` <a href="${url({ q: '' })}" class="small">сбросить</a>` : ''}
  </form>
  <p class="filters">${Object.entries(shows).map(([k, [label]]) => html`<a href="${url({ show: k })}" class="${k === show ? 'on' : ''}">${label} <span class="muted">${tally[k]}</span></a>`)}</p>
  <p class="muted small">${text || show !== 'all' ? `Найдено: ${total}` : `Всего товаров: ${total}`}${pages > 1 ? ` · страница ${pageNo} из ${pages}` : ''}</p>
  <div class="scroll"><table class="t"><tr><th>Бренд</th><th>Название</th><th>Фасовка</th><th>Цена, ₽</th><th>Порядок</th><th>Активен</th><th>В наличии</th><th></th></tr>
  ${list.map(p => { const f = 'pf' + p.id; return html`<tr>
    <td>${p.onec_issue ? html`<span class="feed-err">${p.onec_issue}</span>` : ''}
    ${p.onec_ref ? html`<details class="small"><summary>Связь с 1С</summary>Номенклатура · ${p.onec_ref}<br>Упаковка · ${p.onec_pack}<br>Единиц · ${p.onec_units}<br>ID XML · ${p.external_id||'—'}</details>` : ''}
    <input form="${f}" name="brand" value="${p.brand}" required>${p.external_id ? html`<br><span class="muted small" title="Обновляется из выгрузки">из выгрузки · ${p.sku || p.external_id}${p.stock != null ? ` · остаток ${p.stock}` : ''}</span>` : ''}</td><td><input form="${f}" name="name" value="${p.name}" required></td>
    <td><input form="${f}" name="pack" value="${p.pack || ''}"></td><td><input form="${f}" name="price" type="number" step="0.01" min="0" value="${p.price}" ${p.external_id || p.onec_ref ? 'readonly' : 'required'}></td>
    <td><input form="${f}" name="sort" type="number" value="${p.sort}" class="short"></td>
    <td><input form="${f}" type="checkbox" name="active" ${p.active ? 'checked' : ''}></td>
    <td><input form="${f}" type="checkbox" name="in_stock" ${p.external_id || p.onec_ref ? 'disabled' : ''} ${p.in_stock ? 'checked' : ''}></td>
    <td><form id="${f}" method="post" action="/admin/products/${p.id}"><input type="hidden" name="back" value="${back}"><button class="btn small">Сохранить</button></form></td></tr>`; })}
  ${!list.length ? html`<tr><td colspan="8" class="muted">Ничего не найдено</td></tr>` : ''}
  <tr>
    <td><input form="pnew" name="brand" placeholder="Бренд" required></td><td><input form="pnew" name="name" placeholder="Название" required></td>
    <td><input form="pnew" name="pack" placeholder="15 кг"></td><td><input form="pnew" name="price" type="number" step="0.01" min="0.01" required></td>
    <td><input form="pnew" name="sort" type="number" value="0" class="short"></td><td><input form="pnew" type="checkbox" name="active" checked></td><td><input form="pnew" type="checkbox" name="in_stock" checked></td>
    <td><form id="pnew" method="post" action="/admin/products"><input type="hidden" name="back" value="${back}"><button class="btn small">Добавить</button></form></td></tr>
  </table></div>
  ${pager(pageNo, pages, (n) => url({ page: n }))}`;
}

function exportPage({ counts }) {
  return html`${tabs('export', counts)}<h1>Выгрузка в CSV</h1>
  <p>Файлы открываются в Excel (разделитель — точка с запятой).</p>
  <ul><li><a href="/admin/export/users.csv">Пользователи с балансом</a></li>
  <li><a href="/admin/export/orders.csv">Заказы</a></li>
  <li><a href="/admin/export/points.csv">Операции с баллами</a></li></ul>`;
}

function loyalty({ tiers, promos, counts, tierCounts }) {
  const fixed = new Map(tierCounts.map(r => [r.tier_id, r.n]));
  const tierName = new Map(tiers.map(t => [t.id, t.name]));
  const field = (form, t, name, label, attrs = '') => html`<label>${label}<input form="${form}" name="${name}" value="${t ? t[name] ?? '' : ''}" ${raw(attrs)}></label>`;
  const tierForm = (t) => { const f = t ? 'tf' + t.id : 'tnew'; return html`<div class="panel tier-edit">
    <form id="${f}" method="post" action="/admin/loyalty/tiers${t ? '/' + t.id : ''}"></form>
    <div class="tier-grid">
      ${field(f, t, 'name', 'Название*', 'required maxlength="60"')}
      ${field(f, t, 'sort', 'Порядок (выше — лучше)', 'type="number"')}
      ${field(f, t, 'min_orders', 'Мин. доставленных заказов', 'type="number" min="0"')}
      ${field(f, t, 'min_turnover', `Мин. оборот за ${TURNOVER_MONTHS} мес., ₽`, 'type="number" min="0"')}
      ${field(f, t, 'min_referrals', 'Мин. приглашённых с заказом', 'type="number" min="0"')}
      ${field(f, t, 'min_profile', 'Мин. заполненность профиля, %', 'type="number" min="0" max="100"')}
      ${field(f, t, 'order_pct', 'Начисление с заказа, %', 'inputmode="decimal"')}
      ${field(f, t, 'max_redeem_pct', 'Оплата баллами, до % заказа', 'type="number" min="0" max="100"')}
      <label class="wide">Что ещё даёт уровень (видят участники)<input form="${f}" name="perks" maxlength="300" value="${t ? t.perks || '' : ''}"></label>
    </div>
    <div class="btn-row">
      <button form="${f}" class="btn small">${t ? 'Сохранить' : 'Добавить уровень'}</button>
      ${t ? html`<button form="${f}" name="delete" value="1" class="btn small ghost" onclick="return confirm('Удалить уровень? Закреплённые за ним участники перейдут на автоматический расчёт.')">Удалить</button>
        <span class="muted small">${tierNeeds(t)}${fixed.get(t.id) ? ` · закреплён вручную у ${fixed.get(t.id)}` : ''}</span>` : ''}
    </div></div>`; };
  const promoTarget = (p) => p.user_id ? html`Персонально: <a href="/admin/users/${p.user_id}">${p.user_name}</a>`
    : p.tier_ids.length ? `Уровни: ${p.tier_ids.map(id => tierName.get(id) || '—').join(', ')}` : 'Все участники';
  return html`${tabs('loyalty', counts)}<h1>Программа лояльности</h1>
  <p class="muted">Уровень участника — самый высокий, все условия которого выполнены (условие 0 не учитывается).
    Оборот — сумма доставленных заказов за ${TURNOVER_MONTHS} мес. Приглашённые считаются, только если у них есть доставленный заказ.
    Первый заказ всегда даёт не меньше ${fmtPct(RULES.firstOrderPercent)}%. Уровень можно закрепить вручную на странице участника.</p>
  <h2>Уровни</h2>
  ${tiers.map(t => tierForm(t))}
  <details class="panel"><summary><b>+ Новый уровень</b></summary>${tierForm(null)}</details>

  <h2>Акции</h2><p><a class="btn small" href="${require('./config').iamEnabled()?'/manager/terms':'/manager/offers'}">Акции на товары →</a></p>
  <h3>Объявления для участников</h3>
  <form method="post" action="/admin/loyalty/promos" class="panel form">
    <h3 class="h3">Новая акция</h3>
    <label>Заголовок*<input name="title" required maxlength="150" placeholder="−10% на корм для щенков"></label>
    <label>Описание<textarea name="body" rows="2" maxlength="2000" placeholder="Условия, промокод, как воспользоваться"></textarea></label>
    <fieldset class="tier-checks"><legend>Для уровней (ничего не выбрано — для всех)</legend>
      ${tiers.map(t => html`<label class="check"><input type="checkbox" name="tier_ids" value="${t.id}"> ${t.name}</label>`)}</fieldset>
    <label>Или персонально — телефон участника<input name="phone" placeholder="+7 900 000-00-00"></label>
    <div class="two"><label>С<input type="date" name="starts_on"></label><label>По<input type="date" name="ends_on"></label></div>
    <button class="btn small">Добавить акцию</button>
  </form>
  ${promos.length ? html`<div class="scroll"><table class="t cards"><tr><th>Акция</th><th>Для кого</th><th>Сроки</th><th>Статус</th><th></th></tr>
  ${promos.map(p => html`<tr><td class="c-main"><b>${p.title}</b>${p.body ? html`<br><span class="muted">${p.body}</span>` : ''}</td>
    <td data-label="Для кого">${promoTarget(p)}</td>
    <td data-label="Сроки">${p.starts_on || p.ends_on ? `${p.starts_on ? 'с ' + date(p.starts_on) : ''} ${p.ends_on ? 'по ' + date(p.ends_on) : ''}` : 'бессрочно'}</td>
    <td data-label="Статус">${p.active ? html`<span class="badge b-accepted">Активна</span>` : html`<span class="badge b-rejected">Выключена</span>`}</td>
    <td><form method="post" action="/admin/loyalty/promos/${p.id}" class="btn-row">
      <button class="btn small ghost">${p.active ? 'Выключить' : 'Включить'}</button>
      <button name="delete" value="1" class="btn small ghost" onclick="return confirm('Удалить акцию?')">Удалить</button></form></td></tr>`)}
  </table></div>` : html`<p class="muted">Акций пока нет.</p>`}`;
}

function searchAdmin({ top, empty, status, synonyms, days, counts }) {
  const try_ = (q) => html`<a href="/app/shop?${new URLSearchParams({ q })}" target="_blank" rel="noopener">${q}</a>`;
  return html`${tabs('products', counts)}<p><a href="/admin/products">← Каталог</a></p><h1>Поиск</h1>
  <p class="muted">Поиск понимает запрос целиком: «сухой корм для котят клатц 1,5 кг» превращается в фильтры (тип, возраст, бренд, фасовка),
    остальное ищется по названию, характеристикам и описанию. Учитываются формы слов, опечатки, английская раскладка и транслит брендов.</p>

  <div class="panel">
    <h2>Синонимы</h2>
    <p class="muted small">Одна строка — слова, которые означают одно и то же, через запятую. Например: <code>консервы, влажный корм, паучи</code>.
      Если покупатели ищут слово, которого нет в названиях, добавьте его сюда вместе с тем, как товар называется в каталоге.</p>
    <form method="post" action="/admin/products/search"><input type="hidden" name="action" value="synonyms">
      <textarea name="synonyms" rows="${Math.min(16, Math.max(6, synonyms.split('\n').length + 2))}" class="syn">${synonyms}</textarea>
      <div class="row"><button class="btn small">Сохранить синонимы</button></div>
    </form>
  </div>

  <div class="grid2">
    <div class="panel"><h2>Искали и не нашли <span class="muted">за ${days} дней</span></h2>
      ${empty.length ? html`<table class="t"><tr><th>Запрос</th><th>Раз</th><th>Последний</th></tr>
        ${empty.map(r => html`<tr><td>${try_(r.q)}</td><td>${r.n}</td><td>${dateTime(r.last)}</td></tr>`)}</table>
        <p class="muted small">Подсказка: добавьте синоним или проверьте, есть ли такой товар в выгрузке.</p>`
        : html`<p class="muted">Пусто — всё, что искали, находилось.</p>`}
    </div>
    <div class="panel"><h2>Что ищут чаще всего <span class="muted">за ${days} дней</span></h2>
      ${top.length ? html`<table class="t"><tr><th>Запрос</th><th>Раз</th><th>Находится</th></tr>
        ${top.map(r => html`<tr><td>${try_(r.q)}</td><td>${r.n}</td><td>${r.found}</td></tr>`)}</table>`
        : html`<p class="muted">Запросов пока не было.</p>`}
    </div>
  </div>

  <div class="panel">
    <h2>Индекс</h2>
    <p>В поиске ${status.indexed} из ${status.total} товаров магазина. Индекс обновляется сам после каждой выгрузки и правки товара.</p>
    <form method="post" action="/admin/products/search"><input type="hidden" name="action" value="reindex"><button class="btn small ghost">Пересобрать сейчас</button></form>
  </div>`;
}

function filters({ config, facets, counts }) {
  const { FILTERS, VALUE_ORDERS, orderValues } = require('./catalog');
  const VIEWS = { list: 'Список с галочками', chips: 'Плашки' };
  const opts = (map, cur) => Object.entries(map).map(([k, v]) => html`<option value="${k}" ${k === cur ? 'selected' : ''}>${v}</option>`);
  return html`${tabs('products', counts)}<p><a href="/admin/products">← Каталог</a></p><h1>Фильтры магазина</h1>
  <p class="muted">Порядок групп меняется стрелками. Группа с одним вариантом в магазине не показывается.</p>
  <form method="post" action="/admin/products/filters" id="flt-form">
    <div id="flt-list">
    ${config.map(c => { const def = FILTERS[c.key]; const map = facets[c.key];
      const values = orderValues(c.key, [...map.keys()], map, { ...c, order: c.order === 'manual' ? 'manual' : c.order });
      const name = (v) => (def.name ? def.name(v) : v);
      return html`<div class="panel flt-row" data-key="${c.key}">
      <input type="hidden" name="key" value="${c.key}">
      <div class="flt-head">
        <span class="flt-move"><button type="button" class="btn small ghost" data-mv="-1" aria-label="Выше">↑</button><button type="button" class="btn small ghost" data-mv="1" aria-label="Ниже">↓</button></span>
        <label class="check flt-on"><input type="checkbox" name="enabled_${c.key}" value="1" ${c.enabled ? 'checked' : ''}><span><b>${def.label}</b></span></label>
        <span class="muted small">${map.size} ${map.size % 10 === 1 && map.size % 100 !== 11 ? 'вариант' : [2, 3, 4].includes(map.size % 10) && ![12, 13, 14].includes(map.size % 100) ? 'варианта' : 'вариантов'}</span>
      </div>
      <div class="flt-grid">
        <label>Вид<select name="view_${c.key}">${opts(def.size ? { ...VIEWS, slider: 'Ползунок по общему весу' } : VIEWS, c.view)}</select></label>
        <label>Порядок вариантов<select name="order_${c.key}" class="flt-order">${opts(VALUE_ORDERS, c.order)}</select></label>
        <label>Сколько показать до «Ещё» (0 — все)<input type="number" name="limit_${c.key}" min="0" max="100" value="${c.limit || 0}"></label>
        <label class="check"><input type="checkbox" name="hide_${c.key}" value="1" ${c.hideEmpty ? 'checked' : ''}><span>Скрывать варианты без товаров</span></label>
      </div>
      <label class="flt-manual" ${c.order === 'manual' ? '' : raw('hidden')}>Свой порядок — по одному значению в строке; переставьте строки в нужном порядке
        <textarea name="manual_${c.key}" rows="${Math.min(12, Math.max(4, values.length))}">${values.join('\n')}</textarea>
        ${def.name ? html`<span class="muted small">Коды: ${values.map(v => `${v} = ${name(v)}`).join(', ')}</span>` : ''}</label>
      <p class="muted small flt-preview">Сейчас: ${values.slice(0, 12).map(name).join(' · ')}${values.length > 12 ? ` … ещё ${values.length - 12}` : ''}</p>
    </div>`; })}
    </div>
    <div class="row"><button class="btn">Сохранить</button>
      <button name="action" value="reset" class="btn ghost" onclick="return confirm('Вернуть настройки по умолчанию?')">Сбросить</button></div>
  </form>
  <script>(function(){var list=document.getElementById('flt-list');
    list.addEventListener('click',function(e){var b=e.target.closest('[data-mv]');if(!b)return;var row=b.closest('.flt-row');
      if(b.dataset.mv==='-1'&&row.previousElementSibling)list.insertBefore(row,row.previousElementSibling);
      else if(b.dataset.mv==='1'&&row.nextElementSibling)list.insertBefore(row.nextElementSibling,row);});
    list.addEventListener('change',function(e){if(!e.target.classList.contains('flt-order'))return;
      e.target.closest('.flt-row').querySelector('.flt-manual').hidden=e.target.value!=='manual';});})();</script>`;
}

function variants({ list, more = 0, q = '', groups, groupsMore = 0, groupsTotal = groups.length, groupedIds, suggestions, suggMore = 0, suggTotal = suggestions.length, counts }) {
  const row = (p) => html`${p.brand} ${p.name} — <b>${p.pack || 'без фасовки'}</b>, ${rub(p.price)}${p.sku ? html` <span class="muted small">арт. ${p.sku}</span>` : ''}${!p.active ? html` <span class="muted small">(скрыт)</span>` : ''}${p.in_stock === false ? html` <span class="muted small">(нет в наличии)</span>` : ''}`;
  const grouped = groupedIds || new Set(groups.flatMap(g => g.map(p => p.id)));
  const moreNote = (n) => (n ? html`<p class="muted small">И ещё ${n} — найдите нужные поиском выше.</p>` : '');
  return html`${tabs('products', counts)}<p><a href="/admin/products">← Каталог</a></p><h1>Фасовки</h1>
  <p class="muted">Один и тот же товар в разной фасовке можно показать одной карточкой с переключателем «1,5 кг / 10 кг».
    Цены, остатки и заказы у каждой фасовки свои; выгрузка объединение не сбрасывает.</p>
  <form method="get" action="/admin/products/variants" class="adm-search" role="search">
    <input type="search" name="q" value="${q}" placeholder="Бренд, название или артикул — например, KLATZ котят" aria-label="Поиск товаров и групп">
    <button class="btn small">Найти</button>${q ? html` <a href="/admin/products/variants" class="small">сбросить</a>` : ''}
  </form>

  ${suggestions.length ? html`<h2>Похоже на один товар <span class="muted">${suggTotal}</span></h2><p class="muted small">Тот же бренд и название, разная фасовка.</p>
  ${!q && suggTotal > 1 ? html`<form method="post" action="/admin/products/variants" class="row"><input type="hidden" name="action" value="merge_all">
    <button class="btn small" onclick="return confirm('Объединить все ${suggTotal} подсказок?')">Объединить все ${suggTotal}</button></form>` : ''}
  ${suggestions.map(g => html`<form method="post" action="/admin/products/variants" class="panel var-group">
    <input type="hidden" name="action" value="merge">${g.map(p => html`<input type="hidden" name="ids" value="${p.id}">`)}
    <ul>${g.map(p => html`<li>${row(p)}</li>`)}</ul><button class="btn small">Объединить</button></form>`)}${moreNote(suggMore)}` : ''}

  <h2>Объединённые <span class="muted">${groupsTotal}</span></h2>
  ${groups.length ? groups.map(g => html`<div class="panel var-group">
    <ul>${g.map(p => html`<li>${row(p)} <form method="post" action="/admin/products/variants" class="inline"><input type="hidden" name="action" value="remove"><input type="hidden" name="ids" value="${p.id}"><button class="link small">убрать</button></form></li>`)}</ul>
    <form method="post" action="/admin/products/variants"><input type="hidden" name="action" value="split"><input type="hidden" name="group" value="${g[0].variant_group}">
      <button class="btn small ghost">Разъединить</button></form></div>`) : html`<p class="muted">${q ? 'Среди найденного нет.' : 'Пока нет.'}</p>`}
  ${moreNote(groupsMore)}

  <h2>Объединить вручную</h2>
  <p class="muted small">Если названия отличаются (например, «для котят и кормящих» и «для котят, беременных и кормящих»), отметьте фасовки одного товара и нажмите «Объединить выбранные».</p>
  ${!q ? html`<p class="muted small">Найдите товары поиском вверху страницы — здесь появятся галочки.</p>` : !list.length ? html`<p class="muted">Ничего не найдено.</p>` : ''}
  ${list.length ? html`<form method="post" action="/admin/products/variants" class="panel var-pick">
    <input type="hidden" name="action" value="merge">
    ${more ? html`<p class="muted small">Показаны первые 100, ещё ${more} — уточните поиск.</p>` : ''}
    ${list.map(p => html`<label class="check"><input type="checkbox" name="ids" value="${p.id}"><span>${row(p)}${grouped.has(p.id) ? html` <span class="badge b-accepted">в группе</span>` : ''}</span></label>`)}
    <div class="var-pick-bar"><button class="btn small">Объединить выбранные</button></div>
  </form>` : ''}`;
}

function offers(counts,report,query) {
  const title=html`${tabs('onec',counts)}<h1>Скидки и акции 1С</h1>`;
  if(!report)return html`${title}<p>Выгрузка ещё не готова.</p>`;
  const q=typeof query.q==='string'?query.q.slice(0,100).trim().toLowerCase():'';
  const matches=v=>String(v||'').toLowerCase().includes(q);
  const scope=query.scope==='klatz';
  const rules=report.rules.filter(r=>(!scope||r.brand)&&(matches(r.name)||r.products.some(p=>matches(p.name)||matches(p.sku))||
    [...r.audience,...r.segments].some(matches)));
  const labels=r=>html`${r.segments.length?html`<p>Группы товаров · ${r.segments.join(', ')}</p>`:''}
    ${r.audience.length?html`<p>Сегменты покупателей · ${r.audience.join(', ')}</p>`:''}`;
  const range=(from,to)=>[from,to].map(v=>v?v.split('-').reverse().join('.'):'не указано').join(' — ');
  return html`${title}<section class="panel" style="overflow-wrap:anywhere">
    <p>Выгрузка от ${dateTime(report.at)} · Правил ${report.rules.length}</p>
    <p>В справочнике скидок нет дат начала и окончания. Наличие правила не подтверждает, что акция действует. Скидки на сайте не применяются.</p>
    <p class="filters"><a href="/admin/onec/offers" class="${!scope?'on':''}">Все правила</a>
      <a href="?scope=klatz" class="${scope?'on':''}">KLATZ</a></p>
    <form method="get">${scope?html`<input type="hidden" name="scope" value="klatz">`:''}
      <input type="search" name="q" maxlength="100" value="${q}" aria-label="Поиск" placeholder="Скидка, товар, артикул, сегмент">
      <button class="btn small">Найти</button></form>
    <h2>Правила · ${rules.length}</h2>
    ${rules.map((r,i)=>html`<details ${scope&&i===0?'open':''} style="padding:14px 0;border-top:1px solid var(--line)">
      <summary><b>${r.name}</b><br>${r.mode==='Процент'?html`${r.rate}%`:r.mode} · Позиций в отборе ${r.products.length}</summary>
      ${labels(r)}${r.conditions.map(c=>html`<p>Условие · ${c}</p>`)}
      ${r.products.length?html`<p class="muted">${r.simple?'Товары из списка 1С':'Ссылки из настроек отбора. Среди них могут быть исключения.'}</p>
        ${r.products.map(p=>html`<p>${p.folder?'Группа · ':''}<b>${p.sku}</b> ${p.name}${p.deleted?' · Пометка удаления':''}</p>`)}`:
        html`<p>Явный список товаров не получен.</p>`}
    </details>`)}
    ${scope?'':html`<h2>Маркетинговые мероприятия · ${report.campaigns.length}</h2>
      <p class="muted">У мероприятий отдельные сроки. Привязка к правилам скидок не подтверждена.</p>
      ${report.campaigns.map(c=>html`<p><b>${c.name}</b>${c.closed?' · Завершено':''}<br>План · ${range(c.planFrom,c.planUntil)}<br>Факт · ${range(c.from,c.until)}</p>${labels(c)}${c.items?html`<p>Связь через цены KLATZ · ${c.items.join(', ')||'не найдена'}</p>`:''}`)}`}
  </section>`;
}

module.exports = { tabs, offers, klatzTable, klatz, onec, orders, reviews, litters, users, user, staffUser, newUser, changePassword, products, exportPage, loyalty, variants, filters, searchAdmin };
