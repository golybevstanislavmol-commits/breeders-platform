const { html, rub, pts } = require('../html');

const root = '/admin/payments';
const archivePath = root + '?bank=sber';
const endpoint = bill => root + '/' + encodeURIComponent(bill.id);
const clock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short',
});
const stamp = value => value && Number.isFinite(+new Date(value)) ? clock.format(new Date(value)) : '—';
const money = value => value == null ? '—' : rub(Number(value) / 100);
const states = {
  draft: 'Черновик', issued: 'Счёт выставлен', registering: 'Регистрация в банке',
  pending: 'Ожидает оплаты', expired: 'Срок истёк', paid: 'Оплачен',
  refund_review: 'Проверить возврат', refund_pending: 'Возврат в обработке',
  refunded: 'Возвращён', partial: 'Частичный возврат', reversed: 'Оплата отменена',
  review: 'Требует проверки', cancelled: 'Счёт отменён',
};
const labels = {
  new: 'Создан тестовый заказ', issue: 'Выставлен счёт', cancel: 'Отмена заказа',
  sync: 'Сверка с банком', receipts: 'Проверка чеков', approve: 'Подтверждение возврата',
  finish: 'Закрывающий чек', start: 'Открытие оплаты', retry: 'Повторное выставление счёта',
  sms: 'Тестовая СМС', return: 'Возврат из банка',
};
const receiptLabels = ['Неизвестно', 'Ждёт отправки', 'Ждёт результата', 'Готов', 'Ошибка', 'Ошибка', 'Ошибка'];
function receiptBadge(code) {
  const label = Number.isInteger(code) && receiptLabels[code] || 'Неизвестно';
  const tone = code === 3 ? 'ok' : code >= 4 ? 'warn' : 'neutral';
  return html`<span class="sb-badge sb-${tone}">${label} · ${code}</span>`;
}
const needsReview = state => ['review', 'refund_review', 'partial'].includes(state);
const has = (bill, action) => bill.actions?.includes(action);
const status = state => {
  const tone = needsReview(state) ? 'warn' : ['paid', 'refunded', 'reversed'].includes(state) ? 'ok'
    : ['pending', 'issued', 'registering', 'refund_pending'].includes(state) ? 'info' : 'neutral';
  return html`<span class="sb-badge sb-${tone}">${Object.hasOwn(states, state) ? states[state] : 'Неизвестный статус'}</span>`;
};

function frame(ready, title, content, back = '', archive = false) {
  const backLabel = back === archivePath ? 'Архив Сбера' : back === root
    ? (archive ? 'Тестовые платежи Т-Банка' : 'Все тестовые заказы') : 'Карточка заказа';
  return html`<link rel="stylesheet" href="/sber-test.css?v=1">
  <div class="sb-test">
    ${back && html`<a class="sb-back" href="${back}">← ${backLabel}</a>`}
    <header class="sb-row">
      <div><p class="sb-kicker">Сбер · Тестовый контур</p><h1>${title}</h1></div>
      ${archive ? html`<span class="sb-badge sb-neutral">${ready ? 'Просмотр и сверка' : 'Только просмотр'}</span>`
        : html`<span class="sb-badge ${ready ? 'sb-ok' : 'sb-warn'}">${ready ? 'Реквизиты заданы' : 'Настройка не завершена'}</span>`}
    </header>
    ${!archive && !ready && html`<p class="sb-notice sb-warn">Для оплаты нужны логин и пароль тестового шлюза Сбера.</p>`}
    ${content}
  </div>`;
}

function dashboard({ ready, token, bills = [], nonce, archive = false }) {
  const count = bills.filter(b => needsReview(b.state)).length;
  return frame(ready, archive ? 'Архив Сбера' : 'Тестовые платежи', html`
    <div class="${archive ? 'sb-stack' : 'sb-grid sb-dashboard'}">
      ${!archive && html`<section class="sb-card sb-create">
        <h2>Новый тестовый заказ</h2>
        <p>Создайте пример с одним товаром. Заказ доступен только администраторам.</p>
        <form action="${root}/new" method="post" autocomplete="off" class="sb-stack">
          <input type="hidden" name="token" value="${token}">
          <input type="hidden" name="nonce" value="${nonce}">
          <input type="hidden" name="email" value="buyer@example.com">
          <label>Стоимость товара, ₽<input name="price" type="number" step="0.01" min="0.01" max="999999.99" inputmode="decimal" value="2127" required></label>
          <div class="sb-two">
            <label>Баллы клуба<input name="points" type="number" min="0" max="999999" step="1" inputmode="numeric" value="100" required></label>
            <label>Доставка, ₽<input name="delivery" type="number" step="0.01" min="0" max="999999.99" inputmode="decimal" value="350" required></label>
          </div>
          <small>Тестовая почта для чека · buyer@example.com</small>
          <button type="submit" class="sb-btn sb-primary">Создать черновик</button>
        </form>
      </section>`}
      <section class="sb-card sb-orders">
        <div class="sb-row"><h2>Последние заказы · ${bills.length}</h2>
          ${count > 0 && html`<span class="sb-badge sb-warn">К проверке · ${count}</span>`}</div>
        ${bills.length ? html`<div class="sb-list">
          ${bills.map(bill => html`<a class="sb-order" href="${endpoint(bill)}">
            <span class="sb-id"><strong>№ ${bill.number}</strong><small>${stamp(bill.created_at)} МСК</small></span>
            ${status(bill.state)}
            <strong class="sb-price">${money(bill.snapshot.amount)}</strong>
          </a>`)}
        </div>` : archive ? html`<p>В архиве нет тестовых заказов.</p>`
          : html`<p>Здесь появятся тестовые заказы. Откройте заказ, чтобы выставить счёт и проверить оплату.</p>`}
      </section>
    </div>`, archive ? root : '', archive);
}

function row(label, value) {
  return html`<div class="sb-pair"><dt>${label}</dt><dd>${value}</dd></div>`;
}

function summary({ snapshot }) {
  return html`<section class="sb-card">
    <h2>Состав заказа</h2>
    ${snapshot.items.map(item => html`<div class="sb-row sb-item">
      <div><strong>${item.name}</strong>
        <small>${item.sku && html`Арт. ${item.sku} · `}${item.qty} × ${money(item.price)}</small>
      </div>
      <strong>${money(item.price * item.qty)}</strong>
    </div>`)}
    <dl>
      ${row('Доставка', money(snapshot.delivery))}
      ${row('Баллы клуба', snapshot.points ? '−' + pts(snapshot.points) : '0')}
    </dl>
    <div class="sb-row sb-total"><span>Сумма счёта</span><strong>${money(snapshot.amount)}</strong></div>
  </section>`;
}

function post(bill, token, action, text, body = '', style = '') {
  if (!has(bill, action)) return '';
  return html`<form action="${endpoint(bill)}/${action}" method="post" class="sb-stack">
    <input type="hidden" name="token" value="${token}">
    <input type="hidden" name="version" value="${bill.version}">
    ${body}
    <button type="submit" class="sb-btn ${style}">${text}</button>
  </form>`;
}

function checked(text) {
  return html`<label class="sb-check"><input type="checkbox" name="checked" value="1" required><span>${text}</span></label>`;
}

function payLink(bill, link) {
  if (!link || bill.cancelled || !['issued','pending'].includes(bill.state)) return '';
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost','127.0.0.1'].includes(url.hostname))) return '';
    if (url.username || url.password || url.pathname !== endpoint(bill) + '/pay' || url.search || url.hash) return '';
    return url.href;
  } catch { return ''; }
}

function paymentLink(bill, token, link, ready) {
  const href = payLink(bill, link);
  if (!href) return '';
  return html`<section class="sb-card">
    <h2>Ссылка на оплату</h2>
    <p>Страница открывается только под учётной записью администратора.</p>
    <a class="sb-btn sb-primary" href="${href}">Открыть страницу оплаты →</a>
    <div class="sb-stack"><h3>Пример СМС</h3>
      <p class="sb-sms">Кот Матрос. ТЕСТ, без списания. ${money(bill.snapshot.amount)} ${href}</p>
    </div>
    ${ready && post(bill, token, 'sms', 'Отправить тестовую СМС себе', html`
      <p class="sb-notice sb-warn">СМС придёт на ваш подтверждённый номер администратора. Оператор спишет реальную плату по тарифу.</p>
      ${checked('Подтверждаю платную отправку себе')}`)}
  </section>`;
}

function settlement(bill) {
  return html`<dl>
    ${row('Деньгами', money(bill.cash))}
    ${row('Бонусами Сбера', money(bill.bonus))}
    ${bill.requested && row('Одобрено к возврату', money(bill.requested))}
    ${row('Возвращено через банк', money(bill.refunded))}
    ${row('Восстановлено баллов клуба', pts(bill.restored))}
  </dl>`;
}

function review(bill, token, ready) {
  if (!has(bill, 'approve')) return '';
  return html`<section class="sb-card sb-review">
    <h2>Проверка возврата</h2>
    <p>Сверьте оплату в банке и причину отмены. Отдельно проверьте бонусы Сбера и баллы клуба.</p>
    ${bill.reason && html`<p><b>Причина отмены</b> · ${bill.reason}</p>`}
    ${settlement(bill)}
    <div class="sb-row sb-total"><span>Сумма заказа</span><strong>${money(bill.snapshot.amount)}</strong></div>
    ${ready && post(bill, token, 'approve', 'Подтвердить возврат', html`
      <label>Операция в банке
        <select name="operation" required>
          <option value="">Выберите операцию</option>
          <option value="reverse">Полная отмена до взаиморасчётов</option>
          <option value="refund">Возврат после взаиморасчётов</option>
        </select>
      </label>
      <label>Состав возврата
        <select name="part" required>
          <option value="all">Заказ целиком · ${money(bill.snapshot.amount)}</option>
          ${bill.snapshot.delivery > 0 && html`
            <option value="goods">Только товар · ${money(bill.snapshot.amount - bill.snapshot.delivery)}</option>
            <option value="delivery">Только доставка · ${money(bill.snapshot.delivery)}</option>`}
        </select>
      </label>
      <small>Частичный возврат доступен после взаиморасчётов. Баллы клуба восстановятся только при возврате товара. На стенде доступен один подтверждённый возврат на заказ.</small>
      ${bill.bonus > 0 && html`<p>При возврате после взаиморасчётов банк обработает деньги и бонусы через autoRefund.</p>`}
      <p class="sb-notice sb-warn">Подтверждение отправит запрос в тестовый банк. Если ответ задержится, сначала проверьте статус операции.</p>
      ${checked('Я сверил суммы и подтверждаю выбранную операцию')}`, 'sb-danger')}
  </section>`;
}

function bank(bill, token, ready) {
  return html`<section class="sb-card">
    <h2>Заказ и оплата</h2>
    <dl>
      ${row('Заказ', bill.cancelled ? 'Отменён' : 'Создан')}
      ${row('Создан, МСК', stamp(bill.created_at))}
      ${bill.expires_at && row('Срок оплаты, МСК', stamp(bill.expires_at))}
      ${row('ID заказа', bill.id)}
      ${row('ID в Сбере', bill.order_id || 'Не присвоен')}
      ${bill.last_check && row('Последняя сверка, МСК', stamp(bill.last_check))}
      ${bill.settlement_at && row('Запрос чека, МСК', stamp(bill.settlement_at))}
    </dl>
    ${!has(bill,'approve') && settlement(bill)}
    ${!has(bill,'approve') && bill.reason && html`<p><b>Причина отмены</b> · ${bill.reason}</p>`}
    ${bill.shape?.length > 0 && html`<details><summary>Поля ответа банка</summary><p>${bill.shape.join(', ')}</p></details>`}
    ${post(bill, token, 'issue', 'Согласовать и выставить счёт', '', 'sb-primary')}
    ${post(bill, token, 'retry', 'Выставить новый счёт', '', 'sb-primary')}
    ${ready && post(bill, token, 'sync', 'Сверить оплату с банком')}
    ${has(bill, 'cancel') && html`<details><summary class="sb-cancel">Отменить заказ</summary>
      ${post(bill, token, 'cancel', 'Подтвердить отмену', html`
        <label>Причина отмены<input type="text" name="reason" required pattern=".*\\S.*" maxlength="500" autocomplete="off"></label>
        <small>После отмены оплаченного заказа возврат отдельно подтверждает администратор.</small>`, 'sb-danger')}
    </details>`}
  </section>`;
}

function receipts(bill, token, ready, archive) {
  const waitForSplit = bill.state === 'paid' && !bill.cancelled && !bill.settlement_at &&
    bill.bonus > 0 && bill.snapshot.delivery > 0;
  return html`<section class="sb-card">
    <h2>Чеки</h2>
    ${bill.receipt_status?.length ? bill.receipt_status.map(check => html`<div class="sb-row sb-item">
      <div><strong>${check.type === 'sell' ? 'Приход' : check.type === 'sell_refund' ? 'Возврат прихода' : check.type || 'Чек'}</strong><small>ID · ${check.id}</small></div>
      ${receiptBadge(check.status)}
    </div>`) : html`<p>Статусы чеков пока не получены.</p>`}
    ${ready && post(bill, token, 'receipts', 'Проверить чеки')}
    ${!archive && waitForSplit && html`<p class="sb-notice sb-warn">Для закрывающего чека нужна разбивка бонусов СберСпасибо между товаром и платной доставкой. Пока её нет, чек недоступен. Для проверки можно создать заказ с бесплатной доставкой.</p>`}
    ${ready && bill.state === 'paid' && !bill.cancelled && !waitForSplit &&
      post(bill, token, 'finish', 'Оформить закрывающий чек', html`<small>Только после выдачи товара.</small>`)}
  </section>`;
}

function history(events) {
  return html`<section class="sb-card"><h2>Журнал операций</h2>
    ${events.length ? html`<ol class="sb-list">${events.map(e => html`<li class="sb-event">
      <span><strong>${Object.hasOwn(labels,e.action) ? labels[e.action] : e.action}</strong>
        <small>${stamp(e.created_at)} МСК · ${e.actor_id ? 'Администратор № ' + e.actor_id : 'Система'}</small>
      </span>
      ${status(e.state)}
      ${e.reason && html`<p>${e.reason}</p>`}
    </li>`)}</ol>` : html`<p>Операций пока нет.</p>`}
  </section>`;
}

function detail({ ready, token, bill, events = [], link, archive = false }) {
  if (archive) bill = {...bill, actions:['sync','receipts'].filter(action => has(bill,action))};
  return frame(ready, 'Заказ № ' + bill.number, html`
    <div class="sb-row">${status(bill.state)}${bill.cancelled && html`<strong>Заказ отменён</strong>`}</div>
    ${bill.error && html`<p class="sb-notice sb-warn" role="alert">${bill.error}</p>`}
    <div class="sb-grid">
      <div class="sb-stack">
        ${summary(bill)}
        ${review(bill, token, ready)}
        ${!archive && paymentLink(bill, token, link, ready)}
      </div>
      <div class="sb-stack">
        ${bank(bill, token, ready)}
        ${receipts(bill, token, ready, archive)}
      </div>
    </div>
    ${history(events)}`, archive ? archivePath : root, archive);
}

function payPage({ bill, token, ready, archive = false }) {
  if (archive) return detail({bill, token, ready, archive});
  return html`<div class="sb-pay">${frame(ready, 'Оплата заказа № ' + bill.number, html`
    <div class="sb-row">${status(bill.state)}
      ${bill.expires_at && html`<small>Срок оплаты · ${stamp(bill.expires_at)} МСК</small>`}</div>
    ${summary(bill)}
    ${ready && !has(bill, 'start') && ['issued', 'pending', 'expired'].includes(bill.state) &&
      html`<p class="sb-notice sb-warn">Оплата по ссылке недоступна. Проверьте срок и статус счёта в карточке заказа.</p>`}
    ${ready && has(bill, 'start') && !bill.cancelled && ['issued', 'pending'].includes(bill.state) && html`
      <p class="sb-notice sb-info">Проверка для администратора. На странице Сбера используйте только тестовую карту.</p>
      ${post(bill, token, 'start', 'Перейти к оплате · ' + money(bill.snapshot.amount), '', 'sb-primary')}`}`, endpoint(bill))}</div>`;
}

module.exports = { dashboard, detail, payPage };
