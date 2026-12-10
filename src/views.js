const { html, raw, rub, pts, date, dateTime } = require('./html');
const { RULES, REASON_LABELS } = require('./points');

const BRAND = process.env.BRAND_NAME || 'Клуб заводчиков';

const ORDER_STATUS = {
  new: 'Новый', confirmed: 'Подтверждён', shipped: 'Отгружен', delivered: 'Доставлен', cancelled: 'Отменён',
};
const REVIEW_STATUS = { pending: 'На проверке', accepted: 'Принят', rejected: 'Отклонён' };
const LITTER_STATUS = { pending: 'На проверке', confirmed: 'Подтверждён', rejected: 'Отклонён' };
const NETWORKS = ['Telegram', 'VK', 'Instagram', 'YouTube', 'Дзен', 'Другое'];

const badge = (status, labels) => html`<span class="badge b-${status}">${labels[status] || status}</span>`;

const LOGO = raw('<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="5" r="2.5"/><path d="M12 7.5V21M7 11h10M4 15c0 3.5 3.5 6 8 6s8-2.5 8-6"/></svg>');
const PAW = (cls, color) => raw(`<svg class="${cls}" width="38" height="38" viewBox="0 0 32 32" fill="${color}" aria-hidden="true"><ellipse cx="16" cy="21" rx="8" ry="6.5"/><ellipse cx="6.5" cy="13" rx="3" ry="4" transform="rotate(-20 6.5 13)"/><ellipse cx="12.5" cy="7.5" rx="3" ry="4.2"/><ellipse cx="19.5" cy="7.5" rx="3" ry="4.2"/><ellipse cx="25.5" cy="13" rx="3" ry="4" transform="rotate(20 25.5 13)"/></svg>`);
const ICON = {
  cart: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 4h2l2.4 11h11L21 7H6.2"/><circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/></svg>'),
  gift: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1c2-4 6-4 6-1s-6 1-6 1"/></svg>'),
  play: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>'),
  invite: raw('<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.8-3.5 3.4-5.5 6.5-5.5s5.7 2 6.5 5.5M18 8v6M15 11h6"/></svg>'),
};
const FONTS = raw('<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="https://fonts.googleapis.com/css2?family=Onest:wght@400;500;600;700&family=Unbounded:wght@700;800;900&display=swap" rel="stylesheet">');

const NAV = [['/app', 'Кабинет'], ['/app/order', 'Заказ'], ['/app/litters', 'Помёты'], ['/app/reviews', 'Отзывы'], ['/app/invite', 'Пригласить'], ['/app/points', 'Баллы']];

function layout({ title, user, flash, body, wide, path = '', bare }) {
  const brand = html`<a href="${user ? '/app' : '/'}" class="brand">${LOGO}<span class="brand-name">КОТМАТРОС</span><span class="brand-sub">Клуб заводчиков</span></a>`;
  const header = user ? html`
  <header class="app-top"><div class="wrap app-top-in">
    ${brand}
    <nav class="app-nav">
      ${NAV.map(([href, label]) => html`<a href="${href}" class="${path === href ? 'on' : ''}">${label}</a>`)}
      ${user.is_admin ? html`<a href="/admin" class="admin-link ${path.startsWith('/admin') ? 'on' : ''}">Админка</a>` : ''}
    </nav>
    <div class="who"><span class="avatar">${initials(user.name)}</span><span class="who-name">${user.name}</span>
      <form method="post" action="/logout" class="inline"><button class="link">Выйти</button></form></div>
  </div></header>` : html`
  <div class="wrap"><header class="pill-top">
    ${brand}
    <div class="pill-actions"><a href="/login" class="btn-ghost-s">Войти</a><a href="/register" class="btn-cta-s">Присоединиться →</a></div>
  </header></div>`;
  return html`<!DOCTYPE html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title ? title + ' — ' : ''}${BRAND}</title>
${FONTS}
<link rel="stylesheet" href="/style.css?v=5">
</head><body class="${user ? 'in-app' : 'public'}">
${header}
${bare ? html`${flash ? html`<div class="wrap"><div class="flash ${flash.type}">${flash.text}</div></div>` : ''}${body}` : html`
<main class="wrap page ${wide ? 'wide' : ''}">
${flash ? html`<div class="flash ${flash.type}">${flash.text}</div>` : ''}
${body}
</main>`}
<footer class="wrap foot">
  <div class="foot-brand">${LOGO}<b>КОТМАТРОС</b><span>· Клуб заводчиков</span></div>
  <div class="foot-links"><a href="/rules">Правила программы</a></div>
</footer>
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

const eyebrow = (text) => html`<div class="eyebrow"><span class="dot"></span>${text}</div>`;

function landing() {
  return html`
  <section class="wrap hero">
    <div class="hero-text">
      <div class="chip"><span class="dot blue"></span>Для заводчиков собак и кошек</div>
      <h1 class="display">Всё для питомника — <span class="mark">в одном месте</span></h1>
      <p class="lead">Заказывайте корм без звонков менеджерам, получайте наборы для щенков и баллы за то, что вы и так делаете.</p>
      <ul class="dashes">
        <li>Товары по специальным ценам</li>
        <li>Специальные программы для заводчиков «Выкорм» и «Малыши»</li>
        <li>1 балл = 1 ₽ на следующие заказы</li>
      </ul>
      <div class="btn-row">
        <a href="/register" class="btn-cta">Присоединиться <span aria-hidden="true">→</span></a>
        <a href="#how" class="btn-ghost">Как это работает</a>
      </div>
    </div>
    <div class="hero-visual" aria-hidden="true">
      <div class="halo"></div>
      ${PAW('paw paw-1', '#FFC400')}${PAW('paw paw-2', '#2E5BFF')}
      <div class="demo-card">
        <div class="demo-head"><b>Ваш питомник</b><span class="tag">Пример</span></div>
        <div class="balance"><span>Баллов на балансе</span><b>970</b><span>= 970 ₽ скидки</span></div>
        <div class="lines">
          <div><span>Видеоотзыв принят</span><b class="plus">+${pts(RULES.reviewVideo)}</b></div>
          <div><span>Друг сделал первый заказ</span><b class="plus">+${pts(RULES.referrer)}</b></div>
          <div><span>Оплата заказа баллами</span><b class="minus">−230</b></div>
        </div>
      </div>
      <div class="float f1">Помёт: 6 щенков</div>
      <div class="float f2">Заказ доставлен</div>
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

  <section class="wrap section">
    <div class="section-head">${eyebrow('Баллы')}<h2 class="h2">Понятные правила. Баллы не сгорают</h2></div>
    <div class="points-row">
      <div class="yellow-card"><div class="big">1 балл<br>= 1 ₽</div><p>Оплачивайте баллами следующие заказы. Деньгами баллы не выводятся.</p></div>
      <div class="soft-card">${rulesTable()}</div>
    </div>
  </section>

  <section class="wrap section">
    <div class="outline-card"><h2>Для кого клуб</h2><p>Для заводчиков, которые уже кормят нашими кормами или хотят попробовать.</p></div>
  </section>

  <section class="wrap section last">
    <div class="dark-cta">
      <h2>Регистрация за минуту</h2>
      <p>+${pts(RULES.registration)} баллов за заполненный профиль: город, питомник и породы.</p>
      <div class="btn-row center">
        <a href="/register" class="btn-cta">Зарегистрироваться <span aria-hidden="true">→</span></a>
        <a href="/login" class="btn-ghost-d">У меня есть аккаунт</a>
      </div>
    </div>
  </section>`;
}

function rulesTable() {
  return html`<table class="rules">
    <thead><tr><th>Действие</th><th class="r">Баллы</th></tr></thead>
    <tbody>
      <tr><td>Заполненный профиль при регистрации</td><td class="r">${pts(RULES.registration)}</td></tr>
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
  <div class="soft-card">${rulesTable()}</div>
  <p class="muted">Публикация, за которую начисляются баллы, является рекламой: в пост нужно добавить пометку «Реклама» и маркер (erid), который выдаст менеджер.</p>`;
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
    <label>Пароль* (не короче 6 символов)<input name="password" type="password" minlength="6" required></label>
    <label>Город<input name="city" value="${v.city || ''}"></label>
    <label>Название питомника<input name="kennel" value="${v.kennel || ''}"></label>
    <label>Породы (через запятую)<input name="breeds" value="${v.breeds || ''}"></label>
    <p class="hint">Заполните город, питомник и породы — получите ${pts(RULES.registration)} баллов.</p>
    <label class="check"><input type="checkbox" name="consent" required> <span>Согласен на обработку персональных данных и с <a href="/rules" target="_blank">правилами программы</a></span></label>
    <button class="btn-cta">Зарегистрироваться →</button>
  </form><p class="auth-alt">Уже есть аккаунт? <a href="/login">Войти</a></p></div>`;
}

function dashboard({ user, balance, orders, litters, reviews, invited, recent, link, qr }) {
  const sub = [user.kennel && `Питомник «${user.kennel}»`, user.breeds, user.city].filter(Boolean).join(' · ');
  return html`
  <div class="page-head">
    <div><h1 class="h1">Здравствуйте, ${user.name.split(' ')[0]}</h1>${sub ? html`<p class="sub">${sub}</p>` : ''}</div>
    <a href="/app/order" class="btn-cta">Сделать заказ <span aria-hidden="true">→</span></a>
  </div>
  <div class="stat-row">
    <a class="bal-card" href="/app/points"><span>Баллов на балансе</span><b>${pts(balance)}</b><span>1 балл = 1 ₽ · баллы не сгорают</span></a>
    <a class="stat-card" href="/app/order"><b>${orders}</b><span>${plural(orders, 'заказ', 'заказа', 'заказов')}</span></a>
    <a class="stat-card" href="/app/litters"><b>${litters}</b><span>${plural(litters, 'помёт', 'помёта', 'помётов')}</span></a>
    <a class="stat-card" href="/app/reviews"><b>${reviews}</b><span>${plural(reviews, 'отзыв', 'отзыва', 'отзывов')}</span></a>
    <a class="stat-card" href="/app/invite"><b>${invited}</b><span>${plural(invited, 'приглашённый', 'приглашённых', 'приглашённых')}</span></a>
  </div>
  <div class="act-grid">
    <a class="act" href="/app/litters"><span class="ic-s">${ICON.gift}</span><span><b>Зарегистрировать помёт</b><span>Наборы для щенков с ближайшим заказом</span></span></a>
    <a class="act" href="/app/reviews"><span class="ic-s">${ICON.play}</span><span><b>Отправить отзыв</b><span>+${pts(RULES.reviewVideo)} баллов за видео</span></span></a>
    <a class="act" href="/app/invite"><span class="ic-s">${ICON.invite}</span><span><b>Пригласить коллегу</b><span>+${pts(RULES.referrer)} за первый заказ друга</span></span></a>
  </div>
  <div class="dash-row">
    <div class="panel grow">
      <div class="panel-head"><h2 class="h3">Последние заказы</h2><a href="/app/order">Все заказы →</a></div>
      ${recent.length ? html`<div class="scroll"><table class="t plain"><thead><tr><th>№</th><th>Состав</th><th class="r">Сумма</th><th>Статус</th></tr></thead><tbody>
        ${recent.map(o => html`<tr><td><b>${o.id}</b></td><td>${o.items.map(i => html`${i.name} × ${i.qty}<br>`)}</td><td class="r"><b>${rub(o.total)}</b></td><td>${badge(o.status, ORDER_STATUS)}</td></tr>`)}
      </tbody></table></div>` : html`<p class="muted">Заказов пока нет. <a href="/app/order">Сделать первый заказ →</a></p>`}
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

// Для кого товар и в какую группу его поставить — по названию (подойдёт и для XML-выгрузки).
function petOf(p) {
  const n = (p.name || '').toLowerCase();
  if (/кош|кот/.test(n)) return 'cat';
  if (/соб|щен/.test(n)) return 'dog';
  return '';
}
const GROUPS = [['Сухой корм', /сух/i], ['Влажный корм', /влажн|консерв|пауч/i], ['Лакомства', /лакомств/i]];
function productGroups(products) {
  const out = GROUPS.map(([t]) => [t, []]).concat([['Другое', []]]);
  for (const p of products) {
    const i = GROUPS.findIndex(([, re]) => re.test(p.name));
    out[i < 0 ? out.length - 1 : i][1].push(p);
  }
  return out.filter(([, l]) => l.length);
}

function orderPage({ products, balance, orders }) {
  return html`<h1>Заказ</h1>
  <form method="post" action="/app/order" class="form wide-form" id="orderForm">
    <div class="seg" id="petFilter">
      <button type="button" class="on" data-pet="">Все</button><button type="button" data-pet="dog">Собаки</button><button type="button" data-pet="cat">Кошки</button>
    </div>
    <table class="t order-t"><tr><th>Товар</th><th class="r">Фасовка</th><th class="r">Цена</th><th>Кол-во</th></tr>
    ${productGroups(products).map(([title, list]) => html`<tr class="grp" data-grp="${title}"><td colspan="4">${title}</td></tr>
    ${list.map(p => html`<tr data-pet="${petOf(p)}" data-grp="${title}"><td><div class="prod">${p.image ? html`<img src="${p.image}" alt="" loading="lazy">` : ''}
        <span>${p.url ? html`<a href="${p.url}" target="_blank" rel="noopener">${p.brand} ${p.name}</a>` : html`${p.brand} — ${p.name}`}${p.sku ? html`<br><span class="muted">Арт. ${p.sku}</span>` : ''}</span></div></td>
      <td class="r">${p.pack || ''}</td><td class="r">${rub(p.price)}</td>
      <td><input type="number" min="0" max="999" name="qty_${p.id}" value="0" class="qty" data-price="${p.price}"></td></tr>`)}`)}
    </table>
    <p>Сумма: <b id="sum">0 ₽</b></p>
    <label>Списать баллов (на балансе ${pts(balance)})<input type="number" name="points" min="0" max="${balance}" value="0" id="pointsInput"></label>
    <p>К оплате: <b id="pay">0 ₽</b></p>
    <label>Адрес доставки*<textarea name="address" required rows="2"></textarea></label>
    <label>Комментарий<textarea name="comment" rows="2"></textarea></label>
    <button class="btn">Отправить заявку</button>
    <p class="muted">Менеджер подтвердит состав, доставку и сумму. Баллы резервируются сразу и вернутся, если заказ отменят.</p>
  </form>
  <script>
  (function(){var f=document.getElementById('orderForm'),bal=${raw(Number(balance))};
  function fmt(n){return new Intl.NumberFormat('ru-RU').format(n)+' ₽';}
  function upd(){var s=0;f.querySelectorAll('.qty').forEach(function(i){s+=(+i.value||0)*(+i.dataset.price);});
  var p=document.getElementById('pointsInput');var max=Math.min(bal,s);p.max=max;if(+p.value>max)p.value=max;
  document.getElementById('sum').textContent=fmt(s);document.getElementById('pay').textContent=fmt(s-(+p.value||0));}
  f.addEventListener('input',upd);upd();
  var seg=document.getElementById('petFilter');
  seg.addEventListener('click',function(e){var b=e.target.closest('button');if(!b)return;
    seg.querySelectorAll('button').forEach(function(x){x.classList.toggle('on',x===b);});var pet=b.dataset.pet;
    var shown={};f.querySelectorAll('tr[data-pet]').forEach(function(r){var v=!pet||!r.dataset.pet||r.dataset.pet===pet;r.hidden=!v;if(v)shown[r.dataset.grp]=1;});
    f.querySelectorAll('tr.grp').forEach(function(r){r.hidden=!shown[r.dataset.grp];});});
  })();
  </script>
  <h2>Мои заказы</h2>
  ${orders.length ? html`<table class="t"><tr><th>№</th><th>Дата</th><th>Состав</th><th>Сумма</th><th>Баллами</th><th>Статус</th></tr>
  ${orders.map(o => html`<tr><td>${o.id}</td><td>${date(o.created_at)}</td>
    <td>${o.items.map(i => html`${i.name} × ${i.qty}<br>`)}${o.manager_note ? html`<span class="muted">${o.manager_note}</span>` : ''}</td>
    <td>${rub(o.total)}</td><td>${pts(o.points_used)}</td><td>${badge(o.status, ORDER_STATUS)}</td></tr>`)}
  </table>` : html`<p class="muted">Заказов пока нет.</p>`}`;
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
    После публикации пришлите ссылку. Менеджер проверит и выдаст маркер рекламы (erid) — его нужно добавить в пост вместе с пометкой «Реклама».
    Видео — ${pts(RULES.reviewVideo)} баллов, текст или фото — ${pts(RULES.reviewText)}.
  </div>
  <form method="post" action="/app/reviews" class="form">
    <label>Ссылка на публикацию*<input name="url" type="url" required placeholder="https://"></label>
    <label>Соцсеть<select name="network">${NETWORKS.map(n => html`<option>${n}</option>`)}</select></label>
    <label>Товар<select name="product_id"><option value="">—</option>${products.map(p => html`<option value="${p.id}">${p.brand} — ${p.name}</option>`)}</select></label>
    <label>Формат<select name="kind"><option value="video">Видео</option><option value="text">Текст или фото</option></select></label>
    <button class="btn">Отправить на проверку</button>
  </form>
  <h2>Мои отзывы</h2>
  ${reviews.length ? html`<table class="t"><tr><th>Дата</th><th>Ссылка</th><th>Формат</th><th>erid</th><th>Статус</th></tr>
  ${reviews.map(r => html`<tr><td>${date(r.created_at)}</td><td><a href="${r.url}" target="_blank" rel="noopener">${r.network}</a></td>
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
  layout, landing, rulesPage, authForm, dashboard, orderPage, littersPage, reviewsPage, invitePage, pointsPage,
  badge, ORDER_STATUS, REVIEW_STATUS, LITTER_STATUS, BRAND,
};
