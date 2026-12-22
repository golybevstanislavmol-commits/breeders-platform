const { html, rub } = require('../html');
const { paymentURL } = require('./tbank');

const root = '/admin/payments';
const path = bill => root + '/tbank/' + encodeURIComponent(bill.id);
const clock = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short',
});
const stamp = date => date ? clock.format(new Date(date)) + ' МСК' : '—';
const amount = bill => rub(bill.amount / 100);

const states = {
  starting: ['Создаётся', 'info'],
  pending: ['Ожидает оплаты', 'info'],
  authorized: ['Авторизован', 'info'],
  paid: ['Оплачен', 'ok'],
  expired: ['Срок истёк', 'neutral'],
  rejected: ['Отклонён', 'warn'],
  review: ['Требует проверки', 'warn'],
  refunded: ['Возвращён', 'neutral'],
  partial: ['Частичный возврат', 'warn'],
  reversed: ['Оплата отменена', 'neutral'],
  failed: ['Ошибка', 'warn'],
};
function badge(state) {
  const [label, tone] = Object.hasOwn(states, state) ? states[state] : states.review;
  return html`<span class="sb-badge sb-${tone}">${label}</span>`;
}

function frame(title, status, body) {
  return html`<link rel="stylesheet" href="/sber-test.css?v=1">
    <div class="sb-test">
      <header class="sb-row">
        <div><p class="sb-kicker">Т-Банк · Тестовый контур</p><h1>${title}</h1></div>
        ${status}
      </header>
      ${body}
    </div>`;
}

const setup = html`<section class="sb-card">
  <h2>Подключите тестовый терминал</h2>
  <p>В Т-Банк Бизнес выберите тестовый терминал с ключом, который заканчивается на DEMO. Выберите тип подключения «Универсальное» и одностадийную оплату.</p>
  <p>В Railway укажите ключ и пароль этого терминала в переменных сервиса web.</p>
  <div class="sb-stack sb-notice sb-info">
    <code>TBANK_TEST_TERMINAL_KEY</code>
    <code>TBANK_TEST_PASSWORD</code>
  </div>
</section>`;
const sandbox = html`<small>Тестовые платежи не меняют заказы магазина. Сайт не отправляет СМС и не формирует кассовый чек.</small>`;

function dashboard({ready, token, nonce, bills = []}) {
  const status = ready
    ? html`<span class="sb-badge sb-ok">Реквизиты заданы</span>`
    : html`<span class="sb-badge sb-warn">Требуется настройка</span>`;
  return frame('Тестовые платежи', status, html`
    <div class="sb-grid sb-dashboard">
      ${ready ? html`<section class="sb-card">
        <h2>Новый тестовый платёж</h2>
        <p>Для проверки используйте тестовую карту. Реквизиты вводятся только на странице Т-Банка.</p>
        <form action="${root}/tbank/new" method="post" class="sb-stack" autocomplete="off">
          <input type="hidden" name="token" value="${token}">
          <input type="hidden" name="nonce" value="${nonce}">
          <label>Сумма, ₽
            <input name="amount" type="number" inputmode="decimal" min="1.00" max="10000.00" step="0.01" value="10.00" required>
            <small>От 1 до 10 000 ₽</small>
          </label>
          <button class="sb-btn sb-primary" type="submit">Создать тестовый платёж</button>
        </form>
        ${sandbox}
      </section>` : setup}
      <section class="sb-card">
        <h2>Последние платежи · ${bills.length}</h2>
        ${bills.length ? html`<div class="sb-list">
          ${bills.map(bill => html`<a class="sb-order" href="${path(bill)}">
            <span><strong>№ ${bill.number}</strong><small>${stamp(bill.created_at)}</small></span>
            ${badge(bill.state)}
            <strong class="sb-price">${amount(bill)}</strong>
          </a>`)}
        </div>` : html`<p>Здесь появятся тестовые платежи и их статусы.</p>`}
      </section>
    </div>
    <a class="sb-back" href="${root}?bank=sber">Архив Сбера →</a>`);
}

function detail({ready, token, bill}) {
  const link = ready && bill.state === 'pending' && bill.expires_at > Date.now() && paymentURL(bill.url);
  const issue = bill.issue || (bill.state === 'review' && 'Проверьте результат в банке перед созданием нового платежа.');
  return frame('Тестовый платёж', badge(bill.state), html`
    <a class="sb-back" href="${root}">← Все тестовые платежи</a>
    <div class="sb-grid">
      <section class="sb-card">
        <h2>№ ${bill.number}</h2>
        <dl>
          <div class="sb-pair"><dt>Создан</dt><dd>${stamp(bill.created_at)}</dd></div>
          <div class="sb-pair"><dt>ID платежа в банке</dt><dd>${bill.payment_id || '—'}</dd></div>
          <div class="sb-pair"><dt>Последняя сверка</dt><dd>${stamp(bill.checked_at)}</dd></div>
          ${bill.error_code && bill.error_code !== '0' && html`<div class="sb-pair"><dt>Код ошибки</dt><dd>${bill.error_code}</dd></div>`}
        </dl>
        ${issue && html`<p class="sb-notice sb-warn">${issue}</p>`}
        <div class="sb-row sb-total"><span>Сумма</span><strong>${amount(bill)}</strong></div>
        ${sandbox}
      </section>
      ${ready ? html`<section class="sb-card">
        <h2>${link ? 'Оплата в Т-Банке' : 'Сверка с Т-Банком'}</h2>
        ${link && html`<div class="sb-stack" data-tbank-link data-expires-at="${bill.expires_at.getTime()}">
            <p>Введите данные тестовой карты только на странице банка. Затем вернитесь сюда и проверьте статус.</p>
            <a class="sb-btn sb-primary" data-tbank-open href="${link}" target="_blank" rel="noreferrer">Открыть форму Т-Банка ↗</a>
            <label>Ссылка на тестовую оплату
              <input type="text" readonly data-tbank-url value="${link}" autocomplete="off" spellcheck="false">
            </label>
            <button class="sb-btn" type="button" data-tbank-copy>Копировать ссылку</button>
          </div>
          <small role="status" data-tbank-feedback>Ссылка действует до ${stamp(bill.expires_at)}</small>
          <script src="/tbank-copy.js?v=1" defer></script>`}
        ${bill.state === 'authorized' && html`<p class="sb-notice sb-info">Банк подтвердил авторизацию. Списание пока не подтверждено.</p>`}
        <form action="${path(bill)}/sync" method="post" class="sb-stack">
          <input type="hidden" name="token" value="${token}">
          <button class="sb-btn" type="submit">Проверить статус</button>
        </form>
      </section>` : setup}
    </div>`);
}

module.exports = { dashboard, detail };
