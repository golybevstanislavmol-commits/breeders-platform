const { html, raw, rub, pts, date, dateTime } = require('./html');
const { RULES, REASON_LABELS } = require('./points');
const { TG_FREQ, TG_HOURS, WDAYS, tgPrefs, tgDescribe } = require('./kennelData');

const BRAND = process.env.BRAND_NAME || 'Клуб заводчиков';

const ORDER_STATUS = {
  new: 'Новый', confirmed: 'Подтверждён', shipped: 'Отгружен', delivered: 'Доставлен', cancelled: 'Отменён',
};
const REVIEW_STATUS = { pending: 'На проверке', accepted: 'Принят', rejected: 'Отклонён' };
const LITTER_STATUS = { pending: 'На проверке', confirmed: 'Подтверждён', rejected: 'Отклонён' };
const NETWORKS = ['Telegram', 'VK', 'Instagram', 'YouTube', 'Дзен', 'Другое'];
// Сноска для упоминаний продуктов Meta (обязательна в РФ).
const META_NOTE = '* Instagram принадлежит компании Meta Platforms Inc., признанной экстремистской организацией и запрещённой в России.';
const netLabel = (n) => n === 'Instagram' ? 'Instagram*' : n;

const badge = (status, labels) => html`<span class="badge b-${status}">${labels[status] || status}</span>`;

const PAW = (cls, color) => raw(`<svg class="${cls}" width="38" height="38" viewBox="0 0 32 32" fill="${color}" aria-hidden="true"><ellipse cx="16" cy="21" rx="8" ry="6.5"/><ellipse cx="6.5" cy="13" rx="3" ry="4" transform="rotate(-20 6.5 13)"/><ellipse cx="12.5" cy="7.5" rx="3" ry="4.2"/><ellipse cx="19.5" cy="7.5" rx="3" ry="4.2"/><ellipse cx="25.5" cy="13" rx="3" ry="4" transform="rotate(20 25.5 13)"/></svg>`);
const ICON = {
  cart: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11h11L21 7H6.2"/><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/></svg>'),
  gift: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1c2-4 6-4 6-1s-6 1-6 1"/></svg>'),
  play: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>'),
  site: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/></svg>'),
  paw: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6.5" cy="10" r="1.8"/><circle cx="10" cy="6" r="1.8"/><circle cx="14" cy="6" r="1.8"/><circle cx="17.5" cy="10" r="1.8"/><path d="M8 17.5c0-2.5 1.8-5 4-5s4 2.5 4 5c0 1.5-1.2 2.5-2.5 2.5h-3C9.2 20 8 19 8 17.5z"/></svg>'),
  list: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/></svg>'),
  cal: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2"/></svg>'),
  bell: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 16v-5a6 6 0 0 0-12 0v5l-2 2h16z"/><path d="M10 21h4"/></svg>'),
  stack: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg>'),
  home: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/></svg>'),
  bag: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>'),
  menu: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>'),
  download: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>'),
  share: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3v12"/><path d="M8 7l4-4 4 4"/><path d="M5 12v8h14v-8"/></svg>'),
  plusbox: raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg>'),
  invite: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M18 8v6M15 11h6"/></svg>'),
};
const FONTS = raw('<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@500;600;700;800;900&display=swap" rel="stylesheet">');

const NAV = [['/app', 'Кабинет'], ['/app/shop', 'Магазин'], ['/app/orders', 'Заказы'], ['/app/litters', 'Помёты'], ['/app/reviews', 'Отзывы'], ['/app/invite', 'Пригласить'], ['/app/points', 'Баллы'], ['/app/site', 'Мой питомник']];

function tabbar(user, path) {
  const on = (cond) => cond ? 'on' : '';
  const inSite = path.startsWith('/app/site');
  const more = [['/app/orders', 'Заказы'], ['/app/litters', 'Помёты'], ['/app/reviews', 'Отзывы'], ['/app/invite', 'Пригласить'], ['/app/points', 'Баллы'], ['/app/profile', 'Профиль']];
  const moreOn = more.some(([h]) => path === h) || path.startsWith('/admin');
  return html`
  <nav class="tabbar" aria-label="Разделы">
    <a href="/app" class="${on(path === '/app')}">${ICON.home}<span>Кабинет</span></a>
    <a href="/app/shop" class="${on(path.startsWith('/app/shop') || path.startsWith('/app/product') || path === '/app/cart')}">${ICON.bag}<span>Магазин</span></a>
    <a href="/app/site" class="${on(inSite && !path.startsWith('/app/site/calendar'))}">${ICON.paw}<span>Питомник</span>${user.new_inquiries ? html`<b class="tb-cnt">${user.new_inquiries}</b>` : ''}</a>
    <a href="/app/site/calendar" class="${on(path.startsWith('/app/site/calendar'))}">${ICON.cal}<span>Календарь</span></a>
    <a href="#more" data-sheet="moreSheet" class="${on(moreOn)}">${ICON.menu}<span>Ещё</span></a>
  </nav>
  <div class="sheet" id="moreSheet" hidden><div class="sheet-card" role="dialog" aria-label="Ещё">
    <div class="sheet-grip"></div>
    <div class="sheet-user"><span class="avatar">${initials(user.name)}</span><div><b>${user.name}</b><span class="muted small">${user.phone}</span></div></div>
    <div class="sheet-links">
      ${more.map(([h, l]) => html`<a href="${h}" class="${on(path === h)}">${l}</a>`)}
      ${user.is_admin ? html`<a href="/admin" class="admin-link ${on(path.startsWith('/admin'))}">Админка</a>` : ''}
    </div>
    <button type="button" class="btn-cta sheet-install" data-install hidden>${ICON.download} Установить приложение</button>
    <div class="sheet-foot"><a href="/rules">Правила программы</a>
      <form method="post" action="/logout" class="inline"><button class="link">Выйти</button></form></div>
  </div></div>`;
}
// Баннер «поставьте на телефон» и подсказка для iPhone (там нет системной кнопки установки).
function installUi(user) {
  return html`
  ${user ? html`<div class="install-bar" id="installBar" hidden>
    <img src="/icons/icon-192.png" alt="" width="44" height="44">
    <div><b>Клуб в телефоне</b><span>Как приложение — в одно касание</span></div>
    <button type="button" class="btn small" data-install>Установить</button>
    <button type="button" class="ib-x" data-install-off aria-label="Не сейчас">✕</button>
  </div>` : ''}
  <div class="sheet" id="iosSheet" hidden><div class="sheet-card" role="dialog" aria-label="Как установить">
    <div class="sheet-grip"></div>
    <h2 class="h3">Установить на iPhone</h2>
    <ol class="ios-steps">
      <li><span class="ios-ic">${ICON.share}</span><div>Нажмите <b>«Поделиться»</b> внизу экрана Safari</div></li>
      <li><span class="ios-ic">${ICON.plusbox}</span><div>Выберите <b>«На экран „Домой“»</b></div></li>
      <li><span class="ios-ic"><img src="/icons/icon-192.png" alt="" width="28" height="28"></span><div>Нажмите <b>«Добавить»</b> — иконка клуба появится рядом с другими приложениями</div></li>
    </ol>
    <button type="button" class="btn-ghost" data-close>Понятно</button>
  </div></div>`;
}

function layout({ title, user, flash, body, wide, path = '', bare }) {
  const brand = html`<a href="${user ? '/app' : '/'}" class="brand"><img src="/brand/logo.svg" alt="КОТМАТРОС" class="logo-i" width="150" height="44"><span class="brand-sub">Клуб заводчиков</span></a>`;
  const header = user ? html`
  <header class="app-top"><div class="wrap app-top-in">
    ${brand}
    <nav class="app-nav">
      ${NAV.map(([href, label]) => html`<a href="${href}" class="${path === href || (href === '/app/shop' && path.startsWith('/app/product')) || (href === '/app/site' && path.startsWith('/app/site')) ? 'on' : ''}">${label}${href === '/app/site' && user.new_inquiries ? html` <span class="cnt">${user.new_inquiries}</span>` : ''}</a>`)}
      ${user.is_admin ? html`<a href="/admin" class="admin-link ${path.startsWith('/admin') ? 'on' : ''}">Админка</a>` : ''}
    </nav>
    <div class="who">
      <a href="/app/cart" class="cart-btn ${path === '/app/cart' ? 'on' : ''}" aria-label="Корзина">${ICON.cart}<span id="cartCount" class="cnt ${user.cart_count ? '' : 'hide'}">${user.cart_count || 0}</span></a>
      <a href="/app/profile" class="who-link ${path === '/app/profile' ? 'on' : ''}" title="Профиль"><span class="avatar">${initials(user.name)}</span><span class="who-name">${user.name}</span></a>
      <form method="post" action="/logout" class="inline"><button class="link">Выйти</button></form></div>
  </div></header>` : html`
  <div class="wrap"><header class="pill-top">
    ${brand}
    <div class="pill-actions"><a href="/login" class="btn-ghost-s">Войти</a><a href="/register" class="btn-cta-s">Присоединиться →</a></div>
  </header></div>`;
  return html`<!DOCTYPE html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#ffffff">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" type="image/png" href="/icons/favicon-64.png">
<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Заводчики"><meta name="apple-mobile-web-app-status-bar-style" content="default">
<title>${title ? title + ' — ' : ''}${BRAND}</title>
${FONTS}
<link rel="stylesheet" href="/style.css?v=32">
</head><body class="${user ? 'in-app' : 'public'}">
${header}
${bare ? html`${flash ? html`<div class="wrap"><div class="flash ${flash.type}">${flash.text}</div></div>` : ''}${body}` : html`
<main class="wrap page ${wide ? 'wide' : ''}">
${flash ? html`<div class="flash ${flash.type}">${flash.text}</div>` : ''}
${body}
</main>`}
<footer class="wrap foot">
  <div class="foot-brand"><img src="/brand/logo.svg" alt="КОТМАТРОС" class="logo-i" width="120" height="35"><span class="lbl small">Клуб заводчиков</span></div>
  <div class="foot-links"><a href="/rules">Правила программы</a></div>
  <p class="foot-note">${META_NOTE}</p>
</footer>
${user ? tabbar(user, path) : ''}
${installUi(user)}
${user ? html`<script src="/shop.js?v=5" defer></script>` : ''}
<script src="/app.js?v=1" defer></script>
</body></html>`;
}

function plural(n, one, few, many) {
  const a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b === 1) return one;
  if (b >= 2 && b <= 4) return few;
  return many;
}

function initials(name) {
  return String(name || '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0].toUpperCase()).join('') || '•';
}

const eyebrow = (text) => html`<div class="lbl">${text}</div>`;

function landing() {
  return html`
  <section class="wrap hero">
    <div class="hero-text">
      <div class="lbl"><span class="ping"></span>Для заводчиков собак и кошек</div>
      <h1 class="display">Всё для питомника — <span class="mark">в одном месте</span></h1>
      <p class="lead">Заказывайте корм без звонков менеджерам, получайте наборы для щенков и баллы, а ещё — бесплатный сайт питомника с заявками и календарём.</p>
      <ul class="dashes">
        <li>Товары по специальным ценам</li>
        <li>Специальные программы для заводчиков «Выкорм» и «Малыши»</li>
        <li>1 балл = 1 ₽ на следующие заказы</li>
        <li>Сайт питомника, лист ожидания и календарь с напоминаниями в Telegram</li>
      </ul>
      <div class="btn-row">
        <a href="/register" class="btn-cta">Присоединиться <span aria-hidden="true">→</span></a>
        <a href="#tools" class="btn-ghost">Что внутри</a>
      </div>
    </div>
    <div class="hero-visual" aria-hidden="true">
      <div class="halo"></div>
      ${PAW('paw paw-1', '#61CCF5')}${PAW('paw paw-2', '#F35D6B')}
      <div class="demo-card">
        <div class="demo-head"><b>Ваш питомник</b><span class="tag">Пример</span></div>
        <div class="balance"><span>Баллов на балансе</span><b>470</b><span>= 470 ₽ скидки</span></div>
        <div class="lines">
          <div><span>Видеоотзыв принят</span><b class="plus">+${pts(RULES.reviewVideo)}</b></div>
          <div><span>Друг сделал первый заказ</span><b class="plus">+${pts(RULES.referrer)}</b></div>
          <div><span>Оплата заказа баллами</span><b class="minus">−230</b></div>
        </div>
      </div>
      <div class="float f1">Помёт: 6 щенков</div>
      <div class="float f2">Новая заявка с сайта</div>
    </div>
  </section>

  <section class="wrap section" id="how">
    <div class="section-head">${eyebrow('Как это работает')}<h2 class="h2">Четыре действия — и баллы на вашем счёте</h2></div>
    <div class="grid4">
      <div class="tile"><div class="ic">${ICON.cart}</div><h3>Заказывайте</h3><p>Товары по специальным ценам. Оставили заявку — менеджер подтвердит и отправит.</p></div>
      <div class="tile"><div class="ic">${ICON.gift}</div><h3>Регистрируйте помёты</h3><p>Каждому щенку — набор «Мой малыш» в подарок. Он приедет с ближайшим заказом.</p></div>
      <div class="tile"><div class="ic">${ICON.play}</div><h3>Рассказывайте</h3><p>Сняли видео с нашими товарами? Выложите у себя и загрузите ссылку в личном кабинете — начислим ${pts(RULES.reviewVideo)} баллов.</p></div>
      <div class="tile"><div class="ic">${ICON.invite}</div><h3>Приглашайте коллег</h3><p>Друг сделал первый заказ — вам ${pts(RULES.referrer)} баллов, ему ${pts(RULES.referralWelcome)} на старт. И ещё ${RULES.referralOrderPercent}% от всех его заказов первые 3 месяца.</p></div>
    </div>
  </section>

  <section class="wrap section" id="tools">
    <div class="section-head">${eyebrow('Инструменты питомника · бесплатно')}<h2 class="h2">Сайт, заявки и календарь — всё в кабинете</h2>
      <p class="lead">Участники клуба ведут питомник прямо в личном кабинете: показывают животных и малышей, собирают заявки покупателей и не забывают о прививках.</p></div>
    <div class="grid3 tools">
      <div class="tile"><div class="ic">${ICON.site}</div><h3>Сайт питомника</h3><p>Свой адрес вида <b>имя.ligalap.ru</b>: производители с родословной и тестами здоровья, помёты, галерея, отзывы и контакты в мессенджерах. Собирается за вечер, без дизайнера.</p></div>
      <div class="tile"><div class="ic">${ICON.paw}</div><h3>Карточки малышей</h3><p>У каждого щенка или котёнка — окрас, класс (пет, брид, шоу), цена и фото. Статус «свободен», «бронь» или «продан» сразу виден на сайте.</p></div>
      <div class="tile"><div class="ic">${ICON.list}</div><h3>Анкета и лист ожидания</h3><p>Покупатель заполняет анкету: пол, класс, окрас, сроки, условия. Заявки встают в очередь, а система подсказывает, какой малыш подходит под пожелания.</p></div>
      <div class="tile"><div class="ic">${ICON.cal}</div><h3>Календарь питомника</h3><p>Прививки, обработки, течки, выставки — с повтором через нужное число дней. Роды, разъезд и прививки малышей календарь посчитает сам и предложит добавить.</p></div>
      <div class="tile"><div class="ic">${ICON.bell}</div><h3>Напоминания в Telegram</h3><p>Полная сводка календаря каждый день или раз в неделю — в удобное вам время. О новой заявке с сайта бот сообщит сразу.</p></div>
      <div class="tile"><div class="ic">${ICON.stack}</div><h3>Несколько питомников</h3><p>Ведёте разные породы или помогаете коллеге? В одном аккаунте можно завести до 10 питомников — у каждого свой сайт, заявки и календарь.</p></div>
    </div>
    <div class="tg-promo">
      <div class="tg-promo-text">
        <h3>Сводка приходит сама</h3>
        <p>Подключите Telegram в один клик и выберите, как часто получать сводку: каждый день или раз в неделю, в нужный час. Изменить можно на сайте или прямо в боте.</p>
        <ul class="dashes"><li>Что просрочено, что сегодня и завтра, что на неделе</li><li>Новые заявки покупателей — сразу</li><li>Без лишних уведомлений: частоту выбираете вы</li></ul>
      </div>
      <div class="tg-bubble" aria-hidden="true">
        <div class="tg-bubble-head"><span class="tg-ava">К</span><b>Клуб заводчиков</b><span>бот</span></div>
        <div class="tg-msg">
          <p>🗓 <b>Календарь питомника</b></p>
          <p><b>Сегодня</b><br>• Обработка от паразитов — Аврора</p>
          <p><b>Завтра</b><br>• Первая прививка малышам: Аврора × Буран</p>
          <p><b>На неделе</b><br>• Национальная выставка — 24.01<br>• Разъезд по новым домам — 26.01</p>
          <span class="tg-time">9:00</span>
        </div>
        <div class="tg-msg tg-alert"><p>🐾 <b>Новая заявка</b> — «Северный ветер»<br>Анна, Санкт-Петербург: девочка, шоу, весна</p><span class="tg-time">13:42</span></div>
      </div>
    </div>
  </section>

  <section class="wrap section">
    <div class="section-head">${eyebrow('Баллы')}<h2 class="h2">Понятные правила. Баллы не сгорают</h2></div>
    <div class="points-row">
      <div class="yellow-card waves-w"><div class="big">1 балл<br>= 1 ₽</div><p>Оплачивайте баллами следующие заказы. Деньгами баллы не выводятся.</p></div>
      <div class="soft-card">${rulesTable()}</div>
    </div>
  </section>

  <section class="wrap section">
    <div class="outline-card"><h2>Для кого клуб</h2><p>Для заводчиков, которые уже кормят нашими кормами или хотят попробовать, и для тех, кому нужен простой сайт питомника и порядок в заявках и прививках.</p></div>
  </section>

  <section class="wrap section last">
    <div class="final-cta">
      <img class="final-cat" src="/brand/cat.svg" alt="" aria-hidden="true">
      <h2>Регистрация за минуту</h2>
      <p>Нужны только имя, телефон и пароль — остальное можно заполнить позже.</p>
      <div class="btn-row center">
        <a href="/register" class="btn-cta">Зарегистрироваться <span aria-hidden="true">→</span></a>
        <a href="/login" class="btn-ghost">У меня есть аккаунт</a>
      </div>
    </div>
  </section>`;
}

function rulesTable() {
  return html`<table class="rules">
    <thead><tr><th>Действие</th><th class="r">Баллы</th></tr></thead>
    <tbody>
      <tr><td>Первый доставленный заказ</td><td class="r">${RULES.firstOrderPercent}% от суммы</td></tr>
      <tr><td>Каждый следующий заказ</td><td class="r">${RULES.nextOrderPercent}% от суммы</td></tr>
      <tr><td>Видеоотзыв в соцсетях</td><td class="r">${pts(RULES.reviewVideo)}</td></tr>
      <tr><td>Текстовый отзыв или фото</td><td class="r">${pts(RULES.reviewText)}</td></tr>
      <tr><td>Приглашённый сделал первый заказ</td><td class="r">${pts(RULES.referrer)}</td></tr>
      <tr><td>Заказы приглашённого в первые 3 месяца — пригласившему</td><td class="r">${RULES.referralOrderPercent}% суммы</td></tr>
      <tr><td>Регистрация по приглашению — приглашённому</td><td class="r">${pts(RULES.referralWelcome)}</td></tr>
      <tr><td>Регистрация помёта</td><td class="r">Набор на каждого щенка</td></tr>
    </tbody></table>`;
}

function rulesPage() {
  return html`<h1 class="h1">Правила программы</h1>
  <p class="muted-p">1 балл = 1 ₽ скидки на товары клуба. Баллы не сгорают и не выводятся деньгами. Начисляются после подтверждения менеджером.</p>
  <div class="soft-card">${rulesTable()}</div>`;
}

function authForm({ mode, values = {}, ref }) {
  const v = values;
  if (mode === 'login') {
    return html`<div class="auth"><h1 class="h1">Вход</h1>
    <form method="post" action="/login" class="form card-form">
      <label>Телефон<input name="phone" required value="${v.phone || ''}" placeholder="+7 900 000-00-00"></label>
      <label>Пароль<input name="password" type="password" required></label>
      <button class="btn-cta">Войти</button>
    </form><p class="auth-alt">Нет аккаунта? <a href="/register">Зарегистрироваться</a></p></div>`;
  }
  return html`<div class="auth"><h1 class="h1">Регистрация заводчика</h1>
  ${ref ? html`<p class="note">Вас пригласил коллега — после регистрации получите ${pts(RULES.referralWelcome)} баллов на первый заказ.</p>` : ''}
  <form method="post" action="/register" class="form card-form">
    <input type="hidden" name="ref" value="${ref || ''}">
    <input type="hidden" name="src" value="${v.src || ''}">
    <label>Имя и фамилия*<input name="name" required value="${v.name || ''}"></label>
    <label>Телефон*<input name="phone" required value="${v.phone || ''}" placeholder="+7 900 000-00-00"></label>
    <label>Электронная почта<input name="email" type="email" maxlength="200" autocomplete="email" value="${v.email || ''}" placeholder="name@example.ru"></label>
    <label>Пароль* (не короче 6 символов)<input name="password" type="password" minlength="6" required></label>
    <label>Город<input name="city" value="${v.city || ''}"></label>
    <label>Название питомника<input name="kennel" value="${v.kennel || ''}"></label>
    <label>Породы (через запятую)<input name="breeds" value="${v.breeds || ''}"></label>
    <label class="check"><input type="checkbox" name="consent" required> <span>Согласен на обработку персональных данных и с <a href="/rules" target="_blank">правилами программы</a></span></label>
    <button class="btn-cta">Зарегистрироваться →</button>
  </form><p class="auth-alt">Уже есть аккаунт? <a href="/login">Войти</a></p></div>`;
}

// Подключение Telegram: напоминания календаря, новые заявки, а админам — заказы и отзывы.
const TG_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.7.8l-4.8-3.5-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.5 13.2 1.8 11.7c-1-.3-1-1 .2-1.5L20.5 3c.9-.3 1.6.2 1.4 1.3z"/></svg>';
function tgSettings(user) {
  const p = tgPrefs(user);
  return html`<form method="post" action="/app/telegram/settings" class="tg-set">
    <label>Сводка<select name="freq" onchange="this.form.querySelector('.tg-wd').hidden=this.value!=='weekly';this.form.querySelector('.tg-hr').hidden=this.value==='off'">
      ${Object.entries(TG_FREQ).map(([k, t]) => html`<option value="${k}" ${p.freq === k ? 'selected' : ''}>${t}</option>`)}</select></label>
    <label class="tg-wd" ${p.freq === 'weekly' ? '' : raw('hidden')}>День<select name="wday">
      ${WDAYS.map((d, i) => html`<option value="${i + 1}" ${p.wday === i + 1 ? 'selected' : ''}>${d[0].toUpperCase() + d.slice(1)}</option>`)}</select></label>
    <label class="tg-hr" ${p.freq === 'off' ? raw('hidden') : ''}>Время (МСК)<select name="hour">
      ${TG_HOURS.map(h => html`<option value="${h}" ${p.hour === h ? 'selected' : ''}>${h}:00</option>`)}</select></label>
    <button class="btn small">Сохранить</button>
  </form>`;
}
function tgCard(user, { compact } = {}) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !user) return '';
  const what = user.is_admin ? 'Новые заказы, помёты и отзывы клуба, заявки с сайта питомника и сводка календаря.'
    : 'Новые заявки с сайта питомника — сразу, и сводка календаря: каждый день или раз в неделю, в удобное время.';
  if (user.tg_chat_id) {
    return compact ? '' : html`<div class="panel tg-panel on"><span class="tg-ico">${raw(TG_SVG)}</span>
      <div><b>Telegram подключён</b><span class="muted small">Сводка календаря: ${tgDescribe(user)}. О новых заявках — сразу. Настроить можно и в боте командой /settings.</span></div>
      <form method="post" action="/app/telegram/unlink"><button class="btn small ghost">Отключить</button></form>
      ${tgSettings(user)}</div>`;
  }
  return html`<div class="panel tg-panel"><span class="tg-ico">${raw(TG_SVG)}</span>
    <div><b>Уведомления в Telegram</b><span class="muted small">${what}</span></div>
    <a class="btn small" href="/app/telegram/link" target="_blank" rel="noopener">Подключить Telegram</a></div>`;
}

function profilePage({ user, values }) {
  const v = values || user;
  const f = (name, label, extra = {}) => html`<label>${label}<input name="${name}" value="${v[name] ?? ''}" ${raw(extra.attrs || '')}></label>`;
  return html`
  <div class="page-head"><div><h1 class="h1">Профиль</h1><p class="sub">Эти данные видит менеджер клуба. Телефон — ваш логин.</p></div></div>
  <div class="profile-grid">
    <form method="post" action="/app/profile" class="panel form">
      <h2 class="h3">Данные заводчика</h2>
      ${f('name', 'Имя и фамилия*', { attrs: 'required maxlength="100"' })}
      <label>Телефон<input value="${user.phone}" disabled><span class="muted small">Чтобы сменить номер, напишите менеджеру клуба.</span></label>
      ${f('email', 'Электронная почта', { attrs: 'type="email" maxlength="200" autocomplete="email" placeholder="name@example.ru"' })}
      ${f('city', 'Город')}
      ${f('kennel', 'Название питомника')}
      ${f('breeds', 'Породы (через запятую)')}
      <label>Адрес доставки по умолчанию<textarea name="address" rows="2" placeholder="Город, улица, дом, квартира">${v.address || ''}</textarea>
        <span class="muted small">Подставим при оформлении заказа.</span></label>
      <h2 class="h3">Соцсети</h2>
      <div class="two">
        ${f('social_tg', 'Telegram')}
        ${f('social_vk', 'ВКонтакте')}
        ${f('social_inst', 'Instagram*')}
        ${f('social_other', 'Другое (сайт, YouTube…)')}
      </div>
      ${f('followers', 'Подписчиков всего', { attrs: 'type="number" min="0"' })}
      <button class="btn-cta">Сохранить</button>
    </form>
    <div class="profile-side">
    ${tgCard(user)}
    <form method="post" action="/app/password" class="panel form">
      <h2 class="h3">Смена пароля</h2>
      <label>Текущий пароль<input name="current" type="password" required autocomplete="current-password"></label>
      <label>Новый пароль (не короче 6 символов)<input name="password" type="password" minlength="6" required autocomplete="new-password"></label>
      <label>Повторите новый пароль<input name="password2" type="password" minlength="6" required autocomplete="new-password"></label>
      <button class="btn-cta">Сменить пароль</button>
    </form>
    </div>
  </div>`;
}

function dashboard({ user, balance, orders, litters, reviews, invited, recent, link, qr }) {
  const sub = [user.kennel && `Питомник «${user.kennel}»`, user.breeds, user.city].filter(Boolean).join(' · ');
  return html`
  <div class="page-head">
    <div><h1 class="h1">Здравствуйте, ${user.name.split(' ')[0]}</h1><p class="sub">${sub ? html`${sub} · ` : ''}<a href="/app/profile">Редактировать профиль</a></p></div>
    <a href="/app/shop" class="btn-cta">В магазин <span aria-hidden="true">→</span></a>
  </div>
  <div class="stat-row">
    <a class="bal-card" href="/app/points"><span>Баллов на балансе</span><b>${pts(balance)}</b><span>1 балл = 1 ₽ · баллы не сгорают</span></a>
    <a class="stat-card" href="/app/orders"><b>${orders}</b><span>${plural(orders, 'заказ', 'заказа', 'заказов')}</span></a>
    <a class="stat-card" href="/app/litters"><b>${litters}</b><span>${plural(litters, 'помёт', 'помёта', 'помётов')}</span></a>
    <a class="stat-card" href="/app/reviews"><b>${reviews}</b><span>${plural(reviews, 'отзыв', 'отзыва', 'отзывов')}</span></a>
    <a class="stat-card" href="/app/invite"><b>${invited}</b><span>${plural(invited, 'приглашённый', 'приглашённых', 'приглашённых')}</span></a>
  </div>
  ${tgCard(user, { compact: true })}
  <div class="act-grid">
    <a class="act" href="/app/litters"><span class="ic-s">${ICON.gift}</span><span><b>Зарегистрировать помёт</b><span>Наборы для щенков с ближайшим заказом</span></span></a>
    <a class="act" href="/app/reviews"><span class="ic-s">${ICON.play}</span><span><b>Отправить отзыв</b><span>+${pts(RULES.reviewVideo)} баллов за видео</span></span></a>
    <a class="act" href="/app/invite"><span class="ic-s">${ICON.invite}</span><span><b>Пригласить коллегу</b><span>+${pts(RULES.referrer)} за первый заказ друга</span></span></a>
  </div>
  <div class="dash-row">
    <div class="panel grow">
      <div class="panel-head"><h2 class="h3">Последние заказы</h2><a href="/app/orders">Все заказы →</a></div>
      ${recent.length ? html`<div class="scroll"><table class="t plain"><thead><tr><th>№</th><th>Состав</th><th class="r">Сумма</th><th>Статус</th></tr></thead><tbody>
        ${recent.map(o => html`<tr><td><b>${o.id}</b></td><td>${o.items.map(i => html`${i.name} × ${i.qty}<br>`)}</td><td class="r"><b>${rub(o.total)}</b></td><td>${badge(o.status, ORDER_STATUS)}</td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Заказов пока нет. <a href="/app/shop">Сделать первый заказ →</a></p>`}
    </div>
    <div class="dark-panel">
      <h2 class="h3">Пригласите коллегу</h2>
      <p>Покажите QR-код на выставке или отправьте ссылку. Коллеге — ${pts(RULES.referralWelcome)} баллов, вам — ${pts(RULES.referrer)} после его первого заказа и ${RULES.referralOrderPercent}% от его заказов первые 3 месяца.</p>
      <div class="qr-row"><img src="${qr}" alt="QR-код приглашения" width="110" height="110">
        <div class="qr-text"><span class="muted-d">Ваша ссылка</span><span class="link-text">${link}</span>
        <button type="button" class="btn-cta-s" onclick="navigator.clipboard.writeText(this.parentNode.querySelector('.link-text').textContent);this.textContent='Скопировано'">Скопировать</button></div>
      </div>
    </div>
  </div>`;
}

function littersPage({ litters, user }) {
  return html`<h1>Помёты — программа выкорма</h1>
  <p>Зарегистрируйте помёт — на каждого щенка положим набор «Мой малыш» в ближайший заказ.</p>
  <form method="post" action="/app/litters" class="form">
    <label>Порода*<input name="breed" required value="${user.breeds || ''}"></label>
    <label>Дата рождения*<input type="date" name="birth_date" required></label>
    <label>Количество щенков*<input type="number" name="puppies" min="1" max="30" required></label>
    <label>Планируемая дата передачи<input type="date" name="handover_date"></label>
    <button class="btn">Зарегистрировать</button>
  </form>
  <h2>Мои помёты</h2>
  ${litters.length ? html`<table class="t"><tr><th>Порода</th><th>Родились</th><th>Щенков</th><th>Передача</th><th>Статус</th></tr>
  ${litters.map(l => html`<tr><td>${l.breed}</td><td>${date(l.birth_date)}</td><td>${l.puppies}</td><td>${date(l.handover_date)}</td>
   <td>${badge(l.status, LITTER_STATUS)}${l.order_id ? html` <span class="muted">наборы в заказе №${l.order_id}</span>` : ''}${l.note ? html`<br><span class="muted">${l.note}</span>` : ''}</td></tr>`)}
  </table>` : html`<p class="muted">Помётов пока нет.</p>`}`;
}

function reviewsPage({ reviews, products }) {
  return html`<h1>Отзывы</h1>
  <div class="note">
    <b>Как снять отзыв:</b> покажите упаковку и как собаки едят, расскажите своими словами, почему выбрали этот корм.
    После публикации пришлите ссылку.
    Видео — ${pts(RULES.reviewVideo)} баллов, текст или фото — ${pts(RULES.reviewText)}.
  </div>
  <form method="post" action="/app/reviews" class="form">
    <label>Ссылка на публикацию*<input name="url" type="url" required placeholder="https://"></label>
    <label>Соцсеть<select name="network">${NETWORKS.map(n => html`<option value="${n}">${netLabel(n)}</option>`)}</select></label>
    <label>Товар<select name="product_id"><option value="">—</option>${products.map(p => html`<option value="${p.id}">${p.brand} — ${p.name}</option>`)}</select></label>
    <label>Формат<select name="kind"><option value="video">Видео</option><option value="text">Текст или фото</option></select></label>
    <button class="btn">Отправить на проверку</button>
  </form>
  <h2>Мои отзывы</h2>
  ${reviews.length ? html`<table class="t"><tr><th>Дата</th><th>Ссылка</th><th>Формат</th><th>erid</th><th>Статус</th></tr>
  ${reviews.map(r => html`<tr><td>${date(r.created_at)}</td><td><a href="${r.url}" target="_blank" rel="noopener">${netLabel(r.network)}</a></td>
   <td>${r.kind === 'video' ? 'Видео' : 'Текст/фото'}</td><td>${r.erid || '—'}</td>
   <td>${badge(r.status, REVIEW_STATUS)}${r.reject_reason ? html`<br><span class="muted">${r.reject_reason}</span>` : ''}</td></tr>`)}
  </table>` : html`<p class="muted">Отзывов пока нет.</p>`}`;
}

function invitePage({ link, qr, invited }) {
  return html`<h1>Пригласить коллегу</h1>
  <p>Коллега регистрируется по вашей ссылке и получает ${pts(RULES.referralWelcome)} баллов на первый заказ. Когда заказ доставлен — вам ${pts(RULES.referrer)} баллов. А первые 3 месяца после его регистрации вы получаете ${RULES.referralOrderPercent}% баллами от каждого его доставленного заказа.</p>
  <div class="invite">
    <div><label>Ваша ссылка<input readonly value="${link}" onclick="this.select()"></label>
    <button class="btn small" type="button" onclick="navigator.clipboard.writeText(this.parentNode.querySelector('input').value);this.textContent='Скопировано'">Скопировать</button></div>
    <img src="${qr}" alt="QR-код ссылки" width="200" height="200">
  </div>
  <h2>Приглашённые</h2>
  ${invited.length ? html`<table class="t"><tr><th>Имя</th><th>Питомник</th><th>Дата</th><th>Статус</th></tr>
  ${invited.map(i => html`<tr><td>${i.name}</td><td>${i.kennel || ''}</td><td>${date(i.created_at)}</td>
   <td>${i.has_order ? html`<span class="badge b-accepted">Сделал первый заказ</span>` : html`<span class="badge b-pending">Зарегистрирован</span>`}</td></tr>`)}
  </table>` : html`<p class="muted">Пока никого.</p>`}`;
}

function pointsPage({ balance, history }) {
  return html`<h1>Баллы</h1>
  <div class="stats"><div class="stat"><b>${pts(balance)}</b><span>на балансе · 1 балл = 1 ₽</span></div></div>
  <p><a href="/rules">Правила начисления</a></p>
  ${history.length ? html`<table class="t"><tr><th>Дата</th><th>Операция</th><th>Баллы</th></tr>
  ${history.map(h => html`<tr><td>${dateTime(h.created_at)}</td><td>${REASON_LABELS[h.reason] || h.reason}${h.comment ? html`<br><span class="muted">${h.comment}</span>` : ''}</td>
   <td class="${h.amount > 0 ? 'plus' : 'minus'}">${h.amount > 0 ? '+' : ''}${pts(h.amount)}</td></tr>`)}
  </table>` : html`<p class="muted">Операций пока нет.</p>`}`;
}

module.exports = {
  tgCard,
  layout, landing, rulesPage, authForm, dashboard, profilePage, littersPage, reviewsPage, invitePage, pointsPage,
  badge, ORDER_STATUS, REVIEW_STATUS, LITTER_STATUS, BRAND, ICON, plural, META_NOTE, netLabel,
};
