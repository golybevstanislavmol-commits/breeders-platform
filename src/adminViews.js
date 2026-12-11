const { html, rub, pts, date, dateTime } = require('./html');
const { badge, ORDER_STATUS, REVIEW_STATUS, LITTER_STATUS, netLabel } = require('./views');
const { REASON_LABELS } = require('./points');

const tabs = (active, counts) => html`<div class="tabs">
  ${[['orders', 'Заказы', counts.orders], ['reviews', 'Отзывы', counts.reviews], ['litters', 'Помёты', counts.litters],
     ['users', 'Пользователи'], ['products', 'Каталог'], ['export', 'Выгрузка']]
    .map(([k, l, c]) => html`<a href="/admin/${k}" class="${k === active ? 'on' : ''}">${l}${c ? html` <span class="cnt">${c}</span>` : ''}</a>`)}
</div>`;

const statusFilter = (base, labels, current) => html`<p class="filters">
  <a href="${base}" class="${!current ? 'on' : ''}">Все</a>
  ${Object.entries(labels).map(([k, l]) => html`<a href="${base}?status=${k}" class="${current === k ? 'on' : ''}">${l}</a>`)}
</p>`;

function orders({ list, counts, status }) {
  return html`${tabs('orders', counts)}<h1>Заказы</h1>${statusFilter('/admin/orders', ORDER_STATUS, status)}
  <div class="scroll"><table class="t cards"><tr><th>№</th><th>Дата</th><th>Клиент</th><th>Состав и адрес</th><th>Сумма / баллами</th><th>Статус и действия</th></tr>
  ${list.map(o => html`<tr>
    <td data-label="Заказ"><b>№ ${o.id}</b></td><td data-label="Дата">${dateTime(o.created_at)}</td>
    <td class="c-main"><a href="/admin/users/${o.user_id}">${o.name}</a><br>${o.phone}<br><span class="muted">${o.city || ''}</span></td>
    <td class="c-main">${o.items.map(i => html`${i.name} × ${i.qty} (${rub(i.price)})<br>`)}<span class="muted">${o.address}</span>
      ${o.comment ? html`<br><i>${o.comment}</i>` : ''}
      ${o.litters ? html`<br><b>Положить наборы: ${o.litters} шт.</b>` : ''}</td>
    <td data-label="Сумма">${rub(o.total)}<br><span class="muted">баллами ${pts(o.points_used)}</span></td>
    <td class="c-main">${badge(o.status, ORDER_STATUS)}
      ${o.status !== 'cancelled' && o.status !== 'delivered' ? html`
      <form method="post" action="/admin/orders/${o.id}" class="mini">
        <select name="status">${Object.entries(ORDER_STATUS).map(([k, l]) => html`<option value="${k}" ${k === o.status ? 'selected' : ''}>${l}</option>`)}</select>
        <input name="total" type="number" min="1" value="${o.total}" title="Сумма заказа, ₽">
        <input name="manager_note" placeholder="Комментарий клиенту" value="${o.manager_note || ''}">
        <button class="btn small">Сохранить</button>
      </form>` : (o.manager_note ? html`<br><span class="muted">${o.manager_note}</span>` : '')}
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

function users({ list, counts, q }) {
  return html`${tabs('users', counts)}<h1>Пользователи</h1>
  <form class="mini" method="get"><input name="q" value="${q || ''}" placeholder="Имя, телефон, питомник, город"><button class="btn small">Найти</button></form>
  <div class="scroll"><table class="t"><tr><th>Имя</th><th>Телефон</th><th>Город</th><th>Питомник / породы</th><th>Источник</th><th>Баланс</th><th>Заказов</th><th>Дата</th></tr>
  ${list.map(u => html`<tr><td><a href="/admin/users/${u.id}">${u.name}</a>${u.is_admin ? ' (админ)' : ''}</td><td>${u.phone}</td><td>${u.city || ''}</td>
    <td>${u.kennel || ''}<br><span class="muted">${u.breeds || ''}</span></td><td>${u.source || ''}${u.referrer ? html`<br><span class="muted">от ${u.referrer}</span>` : ''}</td>
    <td>${pts(u.balance)}</td><td>${u.orders}</td><td>${date(u.created_at)}</td></tr>`)}
  </table></div>`;
}

function user({ u, balance, history, counts, sites = [] }) {
  const soc = [['Telegram', u.social_tg], ['VK', u.social_vk], ['Instagram*', u.social_inst], ['Другое', u.social_other]].filter(s => s[1]);
  return html`${tabs('users', counts)}<h1>${u.name}</h1>
  <div class="grid2"><div>
    <p>${u.phone}${u.email ? html` · <a href="mailto:${u.email}">${u.email}</a>` : ''} · ${u.city || 'город не указан'}<br>Питомник: ${u.kennel || '—'} · Породы: ${u.breeds || '—'}<br>
    Подписчиков: ${u.followers || '—'} · Источник: ${u.source || '—'} · С ${date(u.created_at)}</p>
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
  </table></div>`;
}

function products({ list, counts }) {
  return html`${tabs('products', counts)}<h1>Каталог</h1>
  <div class="scroll"><table class="t"><tr><th>Бренд</th><th>Название</th><th>Фасовка</th><th>Цена, ₽</th><th>Порядок</th><th>Активен</th><th>В наличии</th><th></th></tr>
  ${list.map(p => { const f = 'pf' + p.id; return html`<tr>
    <td><input form="${f}" name="brand" value="${p.brand}" required></td><td><input form="${f}" name="name" value="${p.name}" required></td>
    <td><input form="${f}" name="pack" value="${p.pack || ''}"></td><td><input form="${f}" name="price" type="number" min="1" value="${p.price}" required></td>
    <td><input form="${f}" name="sort" type="number" value="${p.sort}" class="short"></td>
    <td><input form="${f}" type="checkbox" name="active" ${p.active ? 'checked' : ''}></td>
    <td><input form="${f}" type="checkbox" name="in_stock" ${p.in_stock ? 'checked' : ''}></td>
    <td><form id="${f}" method="post" action="/admin/products/${p.id}"><button class="btn small">Сохранить</button></form></td></tr>`; })}
  <tr>
    <td><input form="pnew" name="brand" placeholder="Бренд" required></td><td><input form="pnew" name="name" placeholder="Название" required></td>
    <td><input form="pnew" name="pack" placeholder="15 кг"></td><td><input form="pnew" name="price" type="number" min="1" required></td>
    <td><input form="pnew" name="sort" type="number" value="0" class="short"></td><td><input form="pnew" type="checkbox" name="active" checked></td><td><input form="pnew" type="checkbox" name="in_stock" checked></td>
    <td><form id="pnew" method="post" action="/admin/products"><button class="btn small">Добавить</button></form></td></tr>
  </table></div>`;
}

function exportPage({ counts }) {
  return html`${tabs('export', counts)}<h1>Выгрузка в CSV</h1>
  <p>Файлы открываются в Excel (разделитель — точка с запятой).</p>
  <ul><li><a href="/admin/export/users.csv">Пользователи с балансом</a></li>
  <li><a href="/admin/export/orders.csv">Заказы</a></li>
  <li><a href="/admin/export/points.csv">Операции с баллами</a></li></ul>`;
}

module.exports = { orders, reviews, litters, users, user, products, exportPage };
