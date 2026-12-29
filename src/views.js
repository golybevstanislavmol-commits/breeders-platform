const { isStaff, isLead } = require('./department');
const { html, raw, rub, pts, date, dateTime } = require('./html');
const { brandIcons, iconUrl } = require('./brandIcons');
const { RULES, REASON_LABELS, TURNOVER_MONTHS, fmtPct } = require('./points');
const { TG_FREQ, TG_HOURS, WDAYS, tgPrefs, tgDescribe } = require('./kennelData');

const BRAND = process.env.BRAND_NAME || 'Клуб заводчиков';

const { ORDER_STATUS, orderStatus } = require('./orderStatus');
const REVIEW_STATUS = { pending: 'На проверке', accepted: 'Принят', rejected: 'Отклонён' };
const LITTER_STATUS = { pending: 'На проверке', confirmed: 'Подтверждён', rejected: 'Отклонён' };
const NETWORKS = ['Telegram', 'VK', 'Instagram', 'YouTube', 'Дзен', 'Другое'];
// Сноска для упоминаний продуктов Meta (обязательна в РФ).
const META_NOTE = '* Instagram принадлежит компании Meta Platforms Inc., признанной экстремистской организацией и запрещённой в России.';
const netLabel = (n) => n === 'Instagram' ? 'Instagram*' : n;

const badge = (status, labels) => html`<span class="badge b-${status}">${labels[status] || status}</span>`;

const PAW = (cls, color) => raw(`<svg class="${cls}" width="38" height="38" viewBox="0 0 32 32" fill="${color}" aria-hidden="true"><ellipse cx="16" cy="21" rx="8" ry="6.5"/><ellipse cx="6.5" cy="13" rx="3" ry="4" transform="rotate(-20 6.5 13)"/><ellipse cx="12.5" cy="7.5" rx="3" ry="4.2"/><ellipse cx="19.5" cy="7.5" rx="3" ry="4.2"/><ellipse cx="25.5" cy="13" rx="3" ry="4" transform="rotate(20 25.5 13)"/></svg>`);
const ICON = {
  plus: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>'),
  cart: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11h11L21 7H6.2"/><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/></svg>'),
  gift: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1c2-4 6-4 6-1s-6 1-6 1"/></svg>'),
  play: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>'),
  site: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M3 9h18M7 6.5h.01M10 6.5h.01"/></svg>'),
  paw: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6.5" cy="10" r="1.8"/><circle cx="10" cy="6" r="1.8"/><circle cx="14" cy="6" r="1.8"/><circle cx="17.5" cy="10" r="1.8"/><path d="M8 17.5c0-2.5 1.8-5 4-5s4 2.5 4 5c0 1.5-1.2 2.5-2.5 2.5h-3C9.2 20 8 19 8 17.5z"/></svg>'),
  list: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6h11M9 12h11M9 18h11"/><path d="M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2"/></svg>'),
  cal: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4M8 14h2M14 14h2M8 17h2"/></svg>'),
  bell: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 16v-5a6 6 0 0 0-12 0v5l-2 2h16z"/><path d="M10 21h4"/></svg>'),
  stack: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l9 5-9 5-9-5z"/><path d="M3 13l9 5 9-5"/></svg>'),
  home: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 11l9-7 9 7"/><path d="M5 10v10h5v-6h4v6h5V10"/></svg>'),
  bag: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 8h14l-1 12H6z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>'),
  menu: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>'),
  invite: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M18 8v6M15 11h6"/></svg>'),
};
const FONTS = raw('<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Montserrat:wght@500;600;700;800;900&display=swap" rel="stylesheet">');

// Установка на телефон (PWA): название под иконкой на рабочем столе — короткое, иначе обрежется.
const APP_SHORT = process.env.APP_SHORT_NAME || 'Котматрос';
const THEME = '#ffffff', APP_BG = '#F6FAFD';
const PWA_HEAD = html`<meta name="theme-color" content="${THEME}">
<link rel="manifest" href="${iconUrl('/manifest.webmanifest')}">
${brandIcons}
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="${APP_SHORT}">`;

function manifest() {
  const small = iconUrl('/icons/icon-192.png');
  return {
    id: '/app', name: BRAND, short_name: APP_SHORT, lang: 'ru', dir: 'ltr',
    description: 'Кабинет заводчика: заказы, помёты, баллы, сайт питомника, заявки и календарь.',
    start_url: '/app?source=pwa', scope: '/', display: 'standalone',
    theme_color: THEME, background_color: APP_BG,
    icons: [
      { src: small, sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: iconUrl('/icons/icon-512.png'), sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: iconUrl('/icons/icon-maskable-512.png'), sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
    shortcuts: [
      { name: 'Магазин', url: '/app/shop', icons: [{ src: small, sizes: '192x192' }] },
      { name: 'Календарь питомника', url: '/app/site/calendar', icons: [{ src: small, sizes: '192x192' }] },
      { name: 'Заявки', url: '/app/site/inquiries', icons: [{ src: small, sizes: '192x192' }] },
    ],
  };
}

// Нижняя панель на телефоне: четыре главных раздела + «Ещё» с остальными.
const TABS = [['/app', 'Главная', 'home'], ['/app/shop', 'Магазин', 'bag'], ['/app/site', 'Питомник', 'paw'], ['/app/cart', 'Корзина', 'cart']];
const MORE = [['/app/orders', 'Мои заказы'], ['/app/litters', 'Помёты и наборы'], ['/app/reviews', 'Отзывы'], ['/app/invite', 'Пригласить коллегу'], ['/app/points', 'Баллы'], ['/app/profile', 'Профиль']];
const navOn = (href, path) => path === href || (href === '/app/shop' && path.startsWith('/app/product')) || (href === '/app/site' && path.startsWith('/app/site'))
  || (href === '/manager/orders' && /^\/manager\/orders\/\d+$/.test(path))
  || (href === '/manager' && /^\/manager\/[uc]\d+$/.test(path));

const STAFF_TABS = [['/manager/orders','Заказы','list'],['/manager/orders/new','Создать','plus'],['/manager','Клиенты','paw'],['/app/shop','Каталог','bag']];
const staffTabs = (user, path) => user?.staff_login || path.startsWith('/manager') ? STAFF_TABS : null;
const catalogTarget = (path,href) => href==='/app/shop' && /^\/manager\/orders\/(?:new|\d+\/edit)\/?$/.test(path)
  ? html`target="_blank" rel="noopener" title="Открыть каталог в новой вкладке"` : '';
function tabbar(user, path) {
  const moreOn = !user.staff_login && (MORE.some(([href]) => path === href) || path.startsWith('/admin'));
  return html`<nav class="tabbar" aria-label="Разделы">
    ${(staffTabs(user,path)||TABS).map(([href, label, ic]) => html`<a href="${href}" class="${navOn(href, path) ? 'on' : ''}"${navOn(href, path) ? raw(' aria-current="page"') : ''} ${catalogTarget(path,href)}>
      <span class="tb-ic">${ICON[ic]}${href === '/app/cart' ? html`<span class="cnt js-cart ${user.cart_count ? '' : 'hide'}">${user.cart_count || 0}</span>` : ''}${href === '/app/site' && user.new_inquiries ? html`<span class="cnt">${user.new_inquiries}</span>` : ''}</span>${label}</a>`)}
    <details class="tb-more">
      <summary class="${moreOn ? 'on' : ''}"><span class="tb-ic">${ICON.menu}</span>Ещё</summary>
      <div class="tb-sheet">
        <div class="tb-who"><span class="avatar">${initials(user.name)}</span><div><b>${user.name}</b><span class="muted" style="overflow-wrap:anywhere">${user.staff_login||user.phone}</span></div></div>
        ${user.staff_login ? html`<a href="/app/profile">Профиль</a>` : staffTabs(user,path) && html`<a href="/app">Кабинет</a>`}
        ${!user.staff_login && MORE.map(([href, label]) => html`<a href="${href}" class="${path === href ? 'on' : ''}">${label}</a>`)}
        ${isStaff(user)?html`<a href="/manager/orders" class="admin-link">Заказы магазина</a><a href="/manager" class="admin-link">Мои клиенты</a>`:''}
        ${user.is_admin ? html`<a href="/admin" class="admin-link ${path.startsWith('/admin') ? 'on' : ''}">Админка</a>` : ''}
        <button type="button" class="tb-install" hidden>Установить приложение</button>
        <p class="tb-ios" hidden>В Safari нажмите «Поделиться» внизу экрана, затем «На экран „Домой“» и «Добавить» — иконка клуба появится рядом с другими приложениями.</p>
        ${!user.staff_login && html`<a href="/rules">Правила программы</a>`}
        <form method="post" action="/logout"><button class="tb-out">Выйти</button></form>
      </div>
    </details>
  </nav>`;
}

const NAV = [['/app', 'Кабинет'], ['/app/shop', 'Магазин'], ['/app/orders', 'Заказы'], ['/app/litters', 'Помёты'], ['/app/reviews', 'Отзывы'], ['/app/invite', 'Пригласить'], ['/app/points', 'Баллы'], ['/app/site', 'Мой питомник']];

function layout({ title, user, flash, body, wide, path = '', bare, tg }) {
  const staffPage = staffTabs(user,path);
  const brand = html`<a href="${user ? '/app' : '/'}" class="brand"><img src="/brand/logo.svg" alt="КОТМАТРОС" class="logo-i" width="150" height="44"><span class="brand-sub">Клуб заводчиков</span></a>`;
  const header = user ? html`
  <header class="app-top"><div class="wrap app-top-in">
    ${staffPage ? html`<a href="/manager/orders" class="brand"><b>${isLead(user)?'Главный менеджер':'Кабинет менеджера'}</b></a>` : brand}
    <nav class="app-nav">
      ${(staffPage||NAV).map(([href, label]) => html`<a href="${href}" class="${navOn(href, path) ? 'on' : ''}" ${catalogTarget(path,href)}>${label}${href === '/app/site' && user.new_inquiries ? html` <span class="cnt">${user.new_inquiries}</span>` : ''}</a>`)}
      ${staffPage && !user.staff_login && html`<a href="/app">Кабинет</a>`}
      ${isStaff(user)&&!staffPage?html`<a href="/manager/orders" class="admin-link">Менеджер</a>`:''}
        ${user.is_admin ? html`<a href="/admin" class="admin-link ${path.startsWith('/admin') ? 'on' : ''}">Админка</a>` : ''}
    </nav>
    <div class="who">
      ${!staffPage && html`<a href="/app/cart" class="cart-btn ${path === '/app/cart' ? 'on' : ''}" aria-label="Корзина">${ICON.cart}<span id="cartCount" class="cnt js-cart ${user.cart_count ? '' : 'hide'}">${user.cart_count || 0}</span></a>`}
      <a href="/app/profile" class="who-link ${path === '/app/profile' ? 'on' : ''}" title="Профиль"><span class="avatar">${initials(user.name)}</span><span class="who-name">${user.name}</span></a>
      <form method="post" action="/logout" class="inline"><button class="link">Выйти</button></form></div>
  </div></header>` : html`
  <div class="wrap"><header class="pill-top">
    ${brand}
    <div class="pill-actions"><a href="/login" class="btn-ghost-s">Войти</a><a href="/register" class="btn-cta-s">Присоединиться →</a></div>
  </header></div>`;
  return html`<!DOCTYPE html>
<html lang="ru"${tg ? raw(' class="tg"') : ''}><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${/^\/(?:admin\/desk|manager\/orders)(?:\/|$)/.test(path) && html`<meta name="format-detection" content="telephone=no">`}
<title>${title ? title + ' — ' : ''}${staffPage ? (isLead(user)?'Главный менеджер':'Кабинет менеджера') : BRAND}</title>
${PWA_HEAD}
${FONTS}
${tg ? raw('<script src="https://telegram.org/js/telegram-web-app.js"></script>') : ''}
<link rel="stylesheet" href="/style.css?v=88">
</head><body class="${user ? 'in-app' : 'public'}">
${require('./config').isPreview(process.env) ? html`<aside style="background:#fff1bd;color:#563a06;padding:8px;text-align:center">Тестовый стенд · Только вымышленные данные. Платежи и сообщения отключены.</aside>` : ''}
${header}
${bare ? html`${flash ? html`<div class="wrap"><div class="flash ${flash.type}">${flash.text}</div></div>` : ''}${body}` : html`
<main class="wrap page ${wide ? 'wide' : ''}">
${flash ? html`<div class="flash ${flash.type}">${flash.text}</div>` : ''}
${body}
</main>`}
${!staffPage && html`<footer class="wrap foot">
  <div class="foot-brand"><img src="/brand/logo.svg" alt="КОТМАТРОС" class="logo-i" width="120" height="35"><span class="lbl small">Клуб заводчиков</span></div>
  <div class="foot-links"><a href="/rules">Правила программы</a></div>
  <p class="foot-note">${META_NOTE}</p>
</footer>`}
${user ? tabbar(user, path) : ''}
${user ? html`<script src="/shop.js?v=38" defer></script>` : ''}
<script src="/pwa.js?v=4" defer></script>
${tg ? raw('<script src="/tg.js?v=1" defer></script>') : ''}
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

function landingVisual(exampleAction = 'Друг сделал первый заказ', examplePoints = RULES.referrer) {
  return html`<div class="hero-visual" aria-hidden="true">
      <div class="halo"></div>
      ${PAW('paw paw-1', '#61CCF5')}${PAW('paw paw-2', '#F35D6B')}
      <div class="demo-card">
        <div class="demo-head"><b>Ваш питомник</b><span class="tag">Пример</span></div>
        <div class="balance"><span>Баллов на балансе</span><b>470</b><span>= 470 ₽ скидки</span></div>
        <div class="lines">
          <div><span>Видеоотзыв принят</span><b class="plus">+${pts(RULES.reviewVideo)}</b></div>
          <div><span>${exampleAction}</span><b class="plus">+${pts(examplePoints)}</b></div>
          <div><span>Оплата заказа баллами</span><b class="minus">−230</b></div>
        </div>
      </div>
      <div class="float f1">Помёт: 6 щенков</div>
      <div class="float f2">Новая заявка с сайта</div>
    </div>`;
}

function landingTools({club = false} = {}) {
  return html`<section class="wrap section" id="tools">
    <div class="section-head">${eyebrow('Инструменты питомника · бесплатно')}<h2 class="h2">Сайт, заявки и календарь — всё в кабинете</h2>
      <p class="lead">Участники клуба ведут питомник прямо в личном кабинете: показывают животных и малышей, собирают заявки покупателей и не забывают о прививках.</p></div>
    <div class="grid3 tools">
      <div class="tile"><div class="ic">${ICON.site}</div><h3>Сайт питомника</h3><p>${club ? 'Покажите родителей, помёты и фотографии малышей. Опубликуйте страницу и поделитесь ссылкой с будущими владельцами.' : html`Свой адрес вида <b>имя.ligalap.ru</b>: производители с родословной и тестами здоровья, помёты, галерея, отзывы и контакты в мессенджерах. Собирается за вечер, без дизайнера.`}</p></div>
      <div class="tile"><div class="ic">${ICON.paw}</div><h3>Карточки малышей</h3><p>У каждого щенка или котёнка — окрас, класс (пет, брид, шоу), цена и фото. Статус «свободен», «бронь» или «продан» сразу виден на сайте.</p></div>
      <div class="tile"><div class="ic">${ICON.list}</div><h3>Анкета и лист ожидания</h3><p>Покупатель заполняет анкету: пол, класс, окрас, сроки, условия. Заявки встают в очередь, а система подсказывает, какой малыш подходит под пожелания.</p></div>
      <div class="tile"><div class="ic">${ICON.cal}</div><h3>Календарь питомника</h3><p>Прививки, обработки, течки, выставки — с повтором через нужное число дней. Роды, разъезд и прививки малышей календарь посчитает сам и предложит добавить.</p></div>
      <div class="tile"><div class="ic">${ICON.bell}</div><h3>Напоминания в Telegram</h3><p>${club ? 'Выберите, как часто получать сводку календаря. На тестовом стенде сообщения не отправляются.' : 'Полная сводка календаря каждый день или раз в неделю — в удобное вам время. О новой заявке с сайта бот сообщит сразу.'}</p></div>
      <div class="tile"><div class="ic">${ICON.stack}</div><h3>Несколько питомников</h3><p>Ведёте разные породы или помогаете коллеге? В одном аккаунте можно завести до 10 питомников — у каждого свой сайт, заявки и календарь.</p></div>
    </div>
    <div class="tg-promo">
      <div class="tg-promo-text">
        <h3>${club ? 'Пример сводки в Telegram' : 'Сводка приходит сама'}</h3>
        <p>${club ? 'В одном сообщении собраны ближайшие события питомника. Так удобно сверять планы на день и на неделю.' : 'Подключите Telegram в один клик и выберите, как часто получать сводку: каждый день или раз в неделю, в нужный час. Изменить можно на сайте или прямо в боте.'}</p>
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
  </section>`;
}

function landing({ tiers = [] } = {}) {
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
    ${landingVisual()}
  </section>

  <section class="wrap section" id="how">
    <div class="section-head">${eyebrow('Как это работает')}<h2 class="h2">Четыре действия — и баллы на вашем счёте</h2></div>
    <div class="grid4">
      <div class="tile"><div class="ic">${ICON.cart}</div><h3>Заказывайте</h3><p>Товары по специальным ценам. Оставили заявку — менеджер подтвердит и отправит.</p></div>
      <div class="tile"><div class="ic">${ICON.gift}</div><h3>Регистрируйте помёты</h3><p>Каждому щенку — набор «Мой малыш» в подарок. Он приедет с ближайшим заказом.</p></div>
      <div class="tile"><div class="ic">${ICON.play}</div><h3>Рассказывайте</h3><p>Сняли видео с нашими товарами? Выложите у себя и загрузите ссылку в личном кабинете — начислим ${pts(RULES.reviewVideo)} баллов.</p></div>
      <div class="tile"><div class="ic">${ICON.invite}</div><h3>Приглашайте коллег</h3><p>Друг сделал первый заказ — вам ${pts(RULES.referrer)} баллов, ему ${pts(RULES.referralWelcome)} на старт. И ещё ${RULES.referralOrderPercent}% от суммы, которую он заплатит за товары в первые 3 месяца.</p></div>
    </div>
  </section>

  ${landingTools()}

  <section class="wrap section">
    <div class="section-head">${eyebrow('Баллы')}<h2 class="h2">Понятные правила. Баллы не сгорают</h2></div>
    <div class="points-row">
      <div class="yellow-card waves-w"><div class="big">1 балл<br>= 1 ₽</div><p>Оплачивайте баллами следующие заказы. Деньгами баллы не выводятся.</p></div>
      <div class="soft-card">${rulesTable(tiers)}</div>
    </div>
    ${tiers.length > 1 ? html`<div class="tier-strip">${tiers.map((t, i) => html`<div class="tier-chip t${Math.min(i, 3)}">
      <b>${t.name}</b><span>${fmtPct(t.order_pct)}% с заказа · до ${t.max_redeem_pct}% баллами</span><span class="muted small">${tierNeeds(t)}</span></div>`)}</div>
      <p class="muted-p center"><a href="/rules#tiers">Как растёт уровень →</a></p>` : ''}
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

// Условия уровня одной строкой: «от 3 заказов · оборот от 100 000 ₽ · …».
function tierNeeds(t) {
  const n = [
    t.min_orders && `${t.min_orders} ${plural(t.min_orders, 'доставленный заказ', 'доставленных заказа', 'доставленных заказов')}`,
    t.min_turnover && `оборот от ${rub(t.min_turnover)} за ${TURNOVER_MONTHS} мес.`,
    t.min_referrals && `${t.min_referrals} ${plural(t.min_referrals, 'приглашённый', 'приглашённых', 'приглашённых')} с заказом`,
    t.min_profile && (t.min_profile >= 100 ? 'профиль заполнен полностью' : `профиль заполнен на ${t.min_profile}%`),
  ].filter(Boolean);
  return n.length ? n.join(' · ') : 'сразу после регистрации';
}

function tiersTable(tiers, current) {
  return html`<div class="scroll"><table class="rules tiers-t">
    <thead><tr><th>Уровень</th><th>Условия</th><th class="r">Начисление с заказа</th><th class="r">Оплата баллами</th></tr></thead>
    <tbody>${tiers.map(t => html`<tr class="${current && current.id === t.id ? 'cur' : ''}">
      <td data-label="Уровень"><b>${t.name}</b>${current && current.id === t.id ? html` <span class="tier-you">ваш</span>` : ''}${t.perks ? html`<br><span class="muted small">${t.perks}</span>` : ''}</td>
      <td data-label="Условия">${tierNeeds(t)}</td>
      <td class="r" data-label="Начисление">${fmtPct(t.order_pct)}%</td>
      <td class="r" data-label="Оплата баллами">до ${t.max_redeem_pct}% заказа</td></tr>`)}</tbody></table></div>`;
}

function rulesTable(tiers = []) {
  const low = tiers.length ? Math.min(...tiers.map(t => t.order_pct)) : RULES.nextOrderPercent;
  const high = tiers.length ? Math.max(...tiers.map(t => t.order_pct)) : RULES.nextOrderPercent;
  return html`<table class="rules">
    <thead><tr><th>Действие</th><th class="r">Баллы</th></tr></thead>
    <tbody>
      <tr><td>Первый доставленный заказ</td><td class="r">от ${RULES.firstOrderPercent}%</td></tr>
      <tr><td>Каждый следующий заказ — зависит от уровня</td><td class="r">${low === high ? `${fmtPct(low)}%` : `${fmtPct(low)}–${fmtPct(high)}%`} от суммы</td></tr>
      <tr><td>Видеоотзыв в соцсетях</td><td class="r">${pts(RULES.reviewVideo)}</td></tr>
      <tr><td>Текстовый отзыв или фото</td><td class="r">${pts(RULES.reviewText)}</td></tr>
      <tr><td>Приглашённый сделал первый заказ</td><td class="r">${pts(RULES.referrer)}</td></tr>
      <tr><td>Заказы приглашённого в первые 3 месяца — пригласившему</td><td class="r">${RULES.referralOrderPercent}% суммы</td></tr>
      <tr><td>Регистрация по приглашению — приглашённому</td><td class="r">${pts(RULES.referralWelcome)}</td></tr>
      <tr><td>Регистрация помёта</td><td class="r">Набор на каждого щенка</td></tr>
    </tbody></table>
    <p class="muted small">Процент за свои заказы и заказы приглашённых начисляется после получения. Учитываем только стоимость товаров за вычетом списанных баллов. Доставка в расчёт не входит.</p>`;
}

function rulesPage({ tiers = [] } = {}) {
  return html`<h1 class="h1">Правила программы</h1>
  <p class="muted-p">1 балл = 1 ₽ скидки на товары клуба. Баллы не сгорают и не выводятся деньгами.</p>
  <div class="soft-card">${rulesTable(tiers)}</div>
  ${tiers.length ? html`<h2 class="h2" id="tiers">Уровни участника</h2>
  <p class="muted-p">Уровень растёт сам, когда выполнены все его условия: заказы, оборот, приглашённые коллеги и заполненный профиль.
    Чем выше уровень — тем больше баллов с каждого заказа, тем большую часть заказа можно оплатить баллами и тем больше персональных акций.</p>
  <div class="soft-card">${tiersTable(tiers)}</div>` : ''}`;
}

function authForm({ mode, review, values = {}, ref, source, sms, token, ending, challengeId, verified, unavailable }) {
  const v = values;
  const csrf = token ? html`<input type="hidden" name="token" value="${token}">` : '';
  const tel = html`<label>Телефон<input name="phone" type="tel" inputmode="tel" autocomplete="tel" required value="${v.phone || ''}" placeholder="+7 900 000-00-00"></label>`;
  if (mode === 'login') {
    return html`<div class="auth"><h1 class="h1">Вход</h1>
    ${review&&html`<p data-review-login>Тестовый кабинет · <strong>${review.label}</strong></p>
      <p>Введите пароль этой роли. Вход переключит аккаунт во всех вкладках этого браузера.</p>`}
    <form method="post" action="/login" class="form card-form">
      ${csrf}<label>Телефон или логин<input name="phone" type="text" ${review&&html`value="${review.login}"`} autocomplete="username" autocapitalize="none" spellcheck="false" required placeholder="+7 900 000-00-00 или логин"></label>
      <label>Пароль<input name="password" type="password" autocomplete="current-password" required></label>
      <button class="btn-cta">Войти</button>
    </form><p class="auth-alt"><a href="/recover">Забыли пароль?</a></p>
    <p class="auth-alt">Нет аккаунта? <a href="/register">Зарегистрироваться</a></p></div>`;
  }
  const register = mode === 'register';
  const url = register ? '/register' : '/recover';
  const title = register ? 'Регистрация заводчика' : 'Восстановление пароля';
  const consent = html`<label class="check"><input type="checkbox" name="consent" required ${v.consent ? 'checked' : ''}>
    <span>Согласен на обработку персональных данных и с <a href="/rules" target="_blank">правилами программы</a></span></label>`;
  const invite = register && ref ? html`<p class="note">Вас пригласил коллега — после регистрации получите ${pts(RULES.referralWelcome)} баллов на первый заказ.</p>` : '';
  const login = html`<p class="auth-alt"><a href="/login">Войти с паролем</a></p>`;
  if (unavailable) return html`<div class="auth"><h1 class="h1">${title}</h1>
    <p class="note">Подтверждение по СМС сейчас недоступно. Попробуйте позже или обратитесь к менеджеру.</p>${login}</div>`;
  const step = verified ? 3 : ending ? 2 : 1;
  const heading = register && sms ? html`<p class="muted">Регистрация · Шаг ${step} из 3</p>
    <h1 class="h1">${['Номер телефона', 'Подтвердите номер', 'Анкета заводчика'][step - 1]}</h1>`
    : html`<h1 class="h1">${title}</h1>`;
  if (sms && !ending) return html`<div class="auth">${heading}${invite}
    <form method="post" action="${url}" class="form card-form">
      ${csrf}<input type="hidden" name="action" value="send">
      <p>${register ? 'Подтвердите российский мобильный номер. На него придёт код для регистрации.'
        : 'Введите подтверждённый номер для входа в кабинет заводчика. Для других аккаунтов обратитесь к администратору.'}</p>
      ${tel}${consent}
      <button class="btn-cta">Получить код по СМС</button>
    </form>${login}</div>`;
  const changeNumber = register && sms ? html`<form method="post" action="/register" class="auth-alt">
    ${csrf}<input type="hidden" name="challengeId" value="${challengeId}">
    <button class="link" name="action" value="change">Изменить номер</button></form>` : '';
  const pin = sms && !verified ? html`<input type="hidden" name="action" value="verify">
    <p>${register ? 'Если номер свободен, код придёт на телефон' : 'Если номер подтверждён в кабинете заводчика, код придёт на телефон'} •• ${ending}.
      ${register ? '' : html`<a href="${url}?change=1">Изменить номер</a>`}</p>
    <label>Код из СМС · действует 5 минут<input required name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" placeholder="6 цифр"></label>` : '';
  const resend = sms ? html`<form method="post" action="${url}" class="auth-alt">
    ${csrf}<input type="hidden" name="action" value="resend">
    <button class="link">Запросить повторно через минуту</button></form>` : '';
  if (register && sms && !verified) return html`<div class="auth">${heading}
    <form method="post" action="/register" class="form card-form">
      ${csrf}${pin}
      <button class="btn-cta">Подтвердить номер</button>
    </form>${resend}${changeNumber}${login}</div>`;
  if (!register) return html`<div class="auth">${heading}
    <form method="post" action="${url}" class="form card-form">
      ${csrf}${pin}
      <label>Новый пароль (от 8 символов)<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
      <label>Повторите пароль<input name="password2" type="password" minlength="8" autocomplete="new-password" required></label>
      <p class="note">Все сеансы будут завершены. Telegram потребуется подключить заново.</p>
      <button class="btn-cta">Сменить пароль</button>
    </form>${resend}${login}</div>`;
  return html`<div class="auth">${heading}${invite}
  <form method="post" action="/register" class="form card-form">
    ${csrf}
    ${sms ? html`<input type="hidden" name="action" value="complete">
      <input type="hidden" name="registrationId" value="${challengeId}">
      <p class="hint">Номер •• ${ending} подтверждён. На заполнение анкеты есть час с момента подтверждения.</p>` : ''}
    <input type="hidden" name="ref" value="${ref || ''}">
    <input type="hidden" name="src" value="${source || ''}">
    <label>Имя и фамилия*<input name="name" autocomplete="name" required value="${v.name || ''}"></label>
    ${sms ? '' : tel}
    <label>Электронная почта<input name="email" type="email" maxlength="200" autocomplete="email" value="${v.email || ''}" placeholder="name@example.ru"></label>
    <label>Пароль* (от 8 символов)<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>
    <label>Город<input name="city" autocomplete="address-level2" value="${v.city || ''}"></label>
    <label>Название питомника<input name="kennel" value="${v.kennel || ''}"></label>
    <label>Породы (через запятую)<input name="breeds" value="${v.breeds || ''}"></label>
    ${consent}
    <button class="btn-cta">Зарегистрироваться</button>
  </form>${changeNumber}${login}</div>`;
}

// Подключение Telegram: напоминания календаря, новые заявки, а админам — заказы и отзывы.
const TG_SVG = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M21.9 4.3 18.7 19.4c-.2 1-.9 1.3-1.7.8l-4.8-3.5-2.3 2.2c-.3.3-.5.5-1 .5l.3-4.9 8.9-8c.4-.3-.1-.5-.6-.2L6.5 13.2 1.8 11.7c-1-.3-1-1 .2-1.5L20.5 3c.9-.3 1.6.2 1.4 1.3z"/></svg>';
function tgSettings(user) {
  const p = tgPrefs(user);
  return html`<form method="post" action="/app/telegram/settings" class="tg-set">
    <label>${user.is_admin ? 'Сводка календаря' : 'Сводка'}<select name="freq" onchange="this.form.querySelector('.tg-wd').hidden=this.value!=='weekly';this.form.querySelector('.tg-hr').hidden=this.value==='off'">
      ${Object.entries(TG_FREQ).map(([k, t]) => html`<option value="${k}" ${p.freq === k ? 'selected' : ''}>${t}</option>`)}</select></label>
    <label class="tg-wd" ${p.freq === 'weekly' ? '' : raw('hidden')}>День<select name="wday">
      ${WDAYS.map((d, i) => html`<option value="${i + 1}" ${p.wday === i + 1 ? 'selected' : ''}>${d[0].toUpperCase() + d.slice(1)}</option>`)}</select></label>
    <label class="tg-hr" ${p.freq === 'off' ? raw('hidden') : ''}>Время (МСК)<select name="hour">
      ${TG_HOURS.map(h => html`<option value="${h}" ${p.hour === h ? 'selected' : ''}>${h}:00</option>`)}</select></label>
    <button class="btn small">Сохранить</button>
  </form>`;
}
function tgCard(user, { compact, home, orders } = {}) {
  if (!process.env.TELEGRAM_BOT_TOKEN || !user || (orders && !isStaff(user))) return '';
  const icon = html`<span class="tg-ico">${raw(TG_SVG)}</span>`;
  const unlink = html`<form method="post" action="/app/telegram/unlink"><button class="btn small ghost">Отключить${home ? ' Telegram' : ''}</button></form>`;
  if (orders) {
    const copy = html`<span class="tg-home-copy"><b>Новые заказы в Telegram</b>
      ${user.tg_chat_id && html`<span class="small plus">Уведомления включены</span>`}</span>`;
    if (user.tg_chat_id) return html`<div class="panel tg-orders">${icon}${copy}${unlink}</div>`;
    return html`<a class="panel tg-orders" href="/app/telegram/link" target="_blank" rel="noopener">
      ${icon}${copy}<span class="tg-home-action">Подключить <span aria-hidden="true">→</span></span></a>`;
  }
  const orderInfo = 'Новые заказы с сайта и от менеджеров, изменения в заказах. Итоги дня в 21:00 МСК.';
  const calendarNote = 'Настройки календаря не влияют на уведомления о заказах и итоги дня.';
  if (home) {
    const linked = !!user.tg_chat_id;
    const info = linked ? 'Telegram подключён' : user.is_admin ? orderInfo : 'Заявки с сайта и сводка календаря';
    const row = html`${icon}
      <span class="tg-home-copy"><b>Уведомления в Telegram</b><span class="small ${linked ? 'plus' : 'muted'}">${info}</span></span>
      <span class="tg-home-action">${linked ? 'Настроить' : 'Подключить'}<span aria-hidden="true">${linked ? '⌄' : '→'}</span></span>`;
    if (!linked) return html`<a class="panel tg-home tg-home-row" href="/app/telegram/link" target="_blank" rel="noopener">${row}</a>`;
    return html`<details class="panel tg-home">
      <summary class="tg-home-row">${row}</summary>
      ${tgSettings(user)}
      <div class="tg-home-foot"><span class="muted small">${user.is_admin ? orderInfo + ' ' + calendarNote : 'О новых заявках бот сообщит сразу, даже если сводка отключена.'}</span>${unlink}</div>
    </details>`;
  }
  const what = user.is_admin ? orderInfo + ' Помёты и отзывы клуба, заявки с сайта питомника и сводка календаря.'
    : 'Новые заявки с сайта питомника — сразу, и сводка календаря: каждый день или раз в неделю, в удобное время.';
  if (user.tg_chat_id) {
    return compact ? '' : html`<div class="panel tg-panel on">${icon}
      <div><b>Telegram подключён</b>
        ${user.is_admin && html`<span class="muted small">${orderInfo} ${calendarNote}</span>`}
        <span class="muted small">Сводка календаря: ${tgDescribe(user)}. О новых заявках — сразу. Настроить можно и в боте командой /settings.</span></div>
      ${unlink}
      ${tgSettings(user)}</div>`;
  }
  return html`<div class="panel tg-panel">${icon}
    <div><b>Уведомления в Telegram</b><span class="muted small">${what}</span></div>
    <a class="btn small" href="/app/telegram/link" target="_blank" rel="noopener">Подключить Telegram</a></div>`;
}

function profilePage({ user, values, staff=false }) {
  const passwordForm = html`<form method="post" action="${staff?'/manager/password':'/app/password'}" class="panel form">
      <h2 class="h3">Смена пароля</h2>
      <label>Текущий пароль<input name="current" type="password" required autocomplete="current-password"></label>
      <label>Новый пароль (не короче 8 символов)<input name="password" type="password" minlength="8" required autocomplete="new-password"></label>
      <label>Повторите новый пароль<input name="password2" type="password" minlength="8" required autocomplete="new-password"></label>
      <button class="btn-cta">Сменить пароль</button>
    </form>`;
  if (staff || user.staff_login) return html`<div class="auth">
    <h1 class="h1">Профиль</h1>
    <div class="form">
      <div class="panel form" style="overflow-wrap:anywhere">
        <b>${user.name}</b>
        <span>${isLead(user) ? 'Главный менеджер' : 'Менеджер'}</span>
        <div><span class="muted">Логин</span><br>${user.staff_login||user.phone}</div>
        <a href="${require('./config').iamEnabled()?'/manager/v2-orders':'/manager/orders'}">К заказам →</a>
      </div>
      ${tgCard(user, { orders: true })}
      ${passwordForm}
      <form method="post" action="/logout"><button class="btn ghost">Выйти</button></form>
    </div>
  </div>`;
  const v = values || user;
  const f = (name, label, extra = {}) => html`<label>${label}<input name="${name}" value="${v[name] ?? ''}" ${raw(extra.attrs || '')}></label>`;
  return html`
  <div class="page-head"><div><h1 class="h1">Профиль</h1><p class="sub">Эти данные видит менеджер клуба. Телефон — ваш логин.</p></div></div>
  <div class="profile-grid">
    <form method="post" action="/app/profile" class="panel form">
      <h2 class="h3">Данные заводчика</h2>
      ${f('name', 'Имя и фамилия*', { attrs: 'required maxlength="100" autocomplete="name"' })}
      <label>Телефон<input value="${user.phone}" disabled><span class="muted small">Чтобы сменить номер, напишите менеджеру клуба.</span></label>
      ${f('email', 'Электронная почта', { attrs: 'type="email" maxlength="200" autocomplete="email" placeholder="name@example.ru"' })}
      ${f('city', 'Город', { attrs: 'autocomplete="address-level2"' })}
      ${f('kennel', 'Название питомника')}
      ${f('breeds', 'Породы (через запятую)')}
      <label>Адрес доставки по умолчанию<textarea name="address" rows="2" autocomplete="street-address" placeholder="Город, улица, дом, квартира">${v.address || ''}</textarea>
        <span class="muted small">Подставим при оформлении заказа.</span></label>
      <h2 class="h3">Соцсети</h2>
      <div class="two">
        ${f('social_tg', 'Telegram')}
        ${f('social_vk', 'ВКонтакте')}
        ${f('social_inst', 'Instagram*')}
        ${f('social_other', 'Другое (сайт, YouTube…)')}
      </div>
      ${f('followers', 'Подписчиков всего', { attrs: 'type="number" min="0" inputmode="numeric"' })}
      <button class="btn-cta">Сохранить</button>
    </form>
    <div class="profile-side">
    ${tgCard(user, { orders: isStaff(user) })}
    ${passwordForm}
    </div>
  </div>`;
}

// Карточка уровня: что даёт и что осталось до следующего.
function tierCard(loy, { full = false } = {}) {
  const { tier, next, progress, manual, profile } = loy;
  const idx = loy.tiers.findIndex(t => t.id === tier.id);
  const needProfile = progress.some(p => p.label.startsWith('Заполненность') && !p.done);
  return html`<div class="panel tier-card t${Math.min(Math.max(idx, 0), 3)}">
    <div class="tier-top"><span class="tier-badge">${ICON.gift}</span>
      <div><span class="muted small">Ваш уровень${manual ? ' · закреплён менеджером' : ''}</span><b class="tier-name">${tier.name}</b></div>
      ${full ? '' : html`<a href="/app/points" class="tier-more">Подробнее →</a>`}</div>
    <ul class="tier-perks">
      <li><b>${fmtPct(tier.order_pct)}%</b> баллами с каждого доставленного заказа</li>
      <li>Оплата баллами — <b>до ${tier.max_redeem_pct}%</b> суммы заказа</li>
      ${tier.perks ? html`<li>${tier.perks}</li>` : ''}
    </ul>
    ${next ? html`<div class="tier-next"><span class="muted small">До уровня «${next.name}»: ${fmtPct(next.order_pct)}% с заказа, до ${next.max_redeem_pct}% баллами</span>
      ${progress.map(p => html`<div class="tier-prog ${p.done ? 'done' : ''}"><span>${p.label}</span><b>${p.done ? '✓' : `${pts(p.have)} из ${pts(p.need)}`}</b>
        <i style="--p:${Math.min(100, Math.round(100 * p.have / (p.need || 1)))}%"></i></div>`)}
      ${needProfile && profile.missing.length ? html`<p class="small">Заполните в <a href="/app/profile">профиле</a>: ${profile.missing.join(', ')}.</p>` : ''}
    </div>` : html`<p class="muted small">Это максимальный уровень клуба.</p>`}
  </div>`;
}

function promoList(promos) {
  if (!promos.length) return '';
  return html`<div class="promo-list">${promos.map(p => html`<div class="promo ${p.user_id ? 'personal' : ''}">
    <span class="promo-tag">${p.user_id ? 'Персонально для вас' : p.tier_ids.length ? 'Для вашего уровня' : 'Акция клуба'}</span>
    <b>${p.title}</b>${p.body ? html`<p>${p.body}</p>` : ''}
    ${p.ends_on ? html`<span class="muted small">до ${date(p.ends_on)}</span>` : ''}</div>`)}</div>`;
}

function dashboard({ user, balance, orders, litters, reviews, invited, recent, link, qr, loy, promos = [] }) {
  const sub = [user.kennel && `Питомник «${user.kennel}»`, user.breeds, user.city].filter(Boolean).join(' · ');
  return html`
  <div class="page-head">
    <div><h1 class="h1">Здравствуйте, ${user.name.split(' ')[0]}</h1><p class="sub">${sub ? html`${sub} · ` : ''}<a href="/app/profile">Редактировать профиль</a> ${require("./phones").enabled()?html` · <a href="/app/phones">Подтвердить телефоны и посмотреть старые заказы</a>`:""}</p></div>
    <a href="/app/shop" class="btn-cta">В магазин <span aria-hidden="true">→</span></a>
  </div>
  ${tgCard(user, { home: true })}
  <div class="stat-row">
    <a class="bal-card" href="/app/points"><span>Баллов на балансе</span><b>${pts(balance)}</b><span>1 балл = 1 ₽ · баллы не сгорают</span></a>
    <a class="stat-card" href="/app/orders"><b>${orders}</b><span>${plural(orders, 'заказ', 'заказа', 'заказов')}</span></a>
    <a class="stat-card" href="/app/litters"><b>${litters}</b><span>${plural(litters, 'помёт', 'помёта', 'помётов')}</span></a>
    <a class="stat-card" href="/app/reviews"><b>${reviews}</b><span>${plural(reviews, 'отзыв', 'отзыва', 'отзывов')}</span></a>
    <a class="stat-card" href="/app/invite"><b>${invited}</b><span>${plural(invited, 'приглашённый', 'приглашённых', 'приглашённых')}</span></a>
  </div>
  <div class="tier-row">${tierCard(loy)}${promos.length ? html`<div class="tier-promos"><h2 class="h3">Ваши акции</h2>${promoList(promos)}</div>` : ''}</div>
  <div class="act-grid">
    <a class="act" href="/app/litters"><span class="ic-s">${ICON.gift}</span><span><b>Зарегистрировать помёт</b><span>Наборы для щенков с ближайшим заказом</span></span></a>
    <a class="act" href="/app/reviews"><span class="ic-s">${ICON.play}</span><span><b>Отправить отзыв</b><span>+${pts(RULES.reviewVideo)} баллов за видео</span></span></a>
    <a class="act" href="/app/invite"><span class="ic-s">${ICON.invite}</span><span><b>Пригласить коллегу</b><span>+${pts(RULES.referrer)} за первый заказ друга</span></span></a>
  </div>
  <div class="dash-row">
    <div class="panel grow">
      <div class="panel-head"><h2 class="h3">Последние заказы</h2><a href="/app/orders">Все заказы →</a></div>
      ${recent.length ? html`<div class="scroll"><table class="t plain cards"><thead><tr><th>№</th><th>Состав</th><th class="r">Сумма</th><th>Статус</th></tr></thead><tbody>
        ${recent.map(o => html`<tr><td data-label="Заказ"><b>№ ${o.id}</b></td><td class="c-main">${o.items.map(i => html`${i.name} × ${i.qty}<br>`)}</td><td class="r" data-label="Сумма"><b>${rub(o.total)}</b></td><td data-label="Статус">${badge(orderStatus(o), ORDER_STATUS)}</td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Заказов пока нет. <a href="/app/shop">Сделать первый заказ →</a></p>`}
    </div>
    <div class="dark-panel">
      <h2 class="h3">Пригласите коллегу</h2>
      <p>Покажите QR-код на выставке или отправьте ссылку. Коллеге — ${pts(RULES.referralWelcome)} баллов, вам — ${pts(RULES.referrer)} после его первого заказа и ${RULES.referralOrderPercent}% от суммы, которую он заплатит за товары в первые 3 месяца.</p>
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
  <p>Коллега регистрируется по вашей ссылке и получает ${pts(RULES.referralWelcome)} баллов на первый заказ. Когда заказ доставлен — вам ${pts(RULES.referrer)} баллов. В первые 3 месяца после регистрации коллеги вы получаете ${RULES.referralOrderPercent}% от суммы, которую он заплатил за товары. Доставку и часть заказа, оплаченную баллами, не учитываем.</p>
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

function pointsPage({ balance, history, loy, promos = [] }) {
  return html`<h1>Баллы</h1>
  <div class="stats"><div class="stat"><b>${pts(balance)}</b><span>на балансе · 1 балл = 1 ₽</span></div></div>
  <div class="tier-row">${tierCard(loy, { full: true })}${promos.length ? html`<div class="tier-promos"><h2 class="h3">Ваши акции</h2>${promoList(promos)}</div>` : ''}</div>
  <h2 class="h3">Уровни клуба</h2>
  <div class="soft-card">${tiersTable(loy.tiers, loy.tier)}</div>
  <p><a href="/rules">Правила начисления</a></p>
  <h2 class="h3">История</h2>
  ${history.length ? html`<table class="t"><tr><th>Дата</th><th>Операция</th><th>Баллы</th></tr>
  ${history.map(h => html`<tr><td>${dateTime(h.created_at)}</td><td>${REASON_LABELS[h.reason] || h.reason}${h.comment ? html`<br><span class="muted">${h.comment}</span>` : ''}</td>
   <td class="${h.amount > 0 ? 'plus' : 'minus'}">${h.amount > 0 ? '+' : ''}${pts(h.amount)}</td></tr>`)}
  </table>` : html`<p class="muted">Операций пока нет.</p>`}`;
}

module.exports = {
  tgCard,
  tierNeeds, tiersTable, tierCard, promoList,
  layout, manifest, landing, landingTools, landingVisual, rulesPage, authForm, dashboard, profilePage, littersPage, reviewsPage, invitePage, pointsPage,
  badge, ORDER_STATUS, REVIEW_STATUS, LITTER_STATUS, BRAND, ICON, plural, META_NOTE, netLabel,
};
