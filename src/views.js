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

function layout({ title, user, flash, body, wide }) {
  const nav = user ? html`
    <nav>
      <a href="/app">Кабинет</a>
      <a href="/app/order">Заказ</a>
      <a href="/app/litters">Помёты</a>
      <a href="/app/reviews">Отзывы</a>
      <a href="/app/invite">Пригласить</a>
      <a href="/app/points">Баллы</a>
      ${user.is_admin ? html`<a href="/admin" class="admin-link">Админка</a>` : ''}
      <form method="post" action="/logout" class="inline"><button class="link">Выйти</button></form>
    </nav>` : html`
    <nav><a href="/login">Войти</a><a href="/register" class="btn small">Присоединиться</a></nav>`;
  return html`<!DOCTYPE html>
<html lang="ru"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title ? title + ' — ' : ''}${BRAND}</title>
<link rel="stylesheet" href="/style.css">
</head><body>
<header class="top"><div class="wrap"><a href="${user ? '/app' : '/'}" class="logo">${BRAND}</a>${nav}</div></header>
<main class="wrap ${wide ? 'wide' : ''}">
${flash ? html`<div class="flash ${flash.type}">${flash.text}</div>` : ''}
${body}
</main>
<footer class="wrap foot">${BRAND} · проект kotmatros · <a href="/rules">Правила программы</a></footer>
</body></html>`;
}

function landing() {
  return html`
  <section class="hero">
    <h1>Всё для питомника — в одном месте</h1>
    <p class="lead">Заказывайте корм без звонков менеджерам, получайте наборы для щенков и баллы за то, что вы и так делаете.</p>
    <a href="/register" class="btn">Присоединиться</a>
  </section>
  <section class="cards4">
    <div class="card"><h3>Заказывайте</h3><p>Клац и консервы по цене для заводчиков. Оставили заявку — менеджер подтвердит и отправит.</p></div>
    <div class="card"><h3>Регистрируйте помёты</h3><p>Каждому щенку — стартовый набор в подарок, он приедет с ближайшим заказом.</p></div>
    <div class="card"><h3>Рассказывайте</h3><p>Сняли видео, как ваши собаки едят Клац? Выложите у себя и пришлите ссылку — начислим ${pts(RULES.reviewVideo)} баллов.</p></div>
    <div class="card"><h3>Приглашайте коллег</h3><p>Друг сделал первый заказ — вам ${pts(RULES.referrer)} баллов, ему ${pts(RULES.referralWelcome)}.</p></div>
  </section>
  <section class="block">
    <h2>Баллы</h2>
    <p>1 балл = 1 ₽. Оплачивайте баллами следующие заказы.</p>
  </section>
  <section class="block">
    <h2>Для кого</h2>
    <p>Для заводчиков, которые уже кормят нашими кормами или хотят попробовать. Мы не скрываем: платформу сделали производители Клац, чтобы работать с питомниками напрямую.</p>
  </section>
  <section class="hero small">
    <h2>Регистрация за минуту</h2>
    <p>+${pts(RULES.registration)} баллов за заполненный профиль</p>
    <a href="/register" class="btn">Зарегистрироваться</a>
  </section>`;
}

function rulesPage() {
  return html`<h1>Правила программы</h1>
  <p>1 балл = 1 ₽ скидки на товары платформы. Баллы не выводятся деньгами. Баллы начисляются после подтверждения менеджером.</p>
  <table class="t"><tr><th>Действие</th><th>Баллы</th></tr>
  <tr><td>Регистрация с заполненным профилем</td><td>${pts(RULES.registration)}</td></tr>
  <tr><td>Первый доставленный заказ</td><td>${RULES.firstOrderPercent}% от суммы</td></tr>
  <tr><td>Каждый следующий заказ</td><td>${RULES.nextOrderPercent}% от суммы</td></tr>
  <tr><td>Видеоотзыв в соцсетях (после модерации)</td><td>${pts(RULES.reviewVideo)}</td></tr>
  <tr><td>Текстовый отзыв или фото (после модерации)</td><td>${pts(RULES.reviewText)}</td></tr>
  <tr><td>Приглашённый сделал первый заказ — пригласившему</td><td>${pts(RULES.referrer)}</td></tr>
  <tr><td>Регистрация по приглашению — приглашённому</td><td>${pts(RULES.referralWelcome)}</td></tr>
  <tr><td>Регистрация помёта</td><td>Стартовый набор на каждого щенка</td></tr>
  </table>
  <p class="muted">Публикация, за которую начисляются баллы, является рекламой: в пост нужно добавить пометку «Реклама» и маркер (erid), который выдаст менеджер.</p>`;
}

function authForm({ mode, values = {}, ref }) {
  const v = values;
  if (mode === 'login') {
    return html`<div class="narrow"><h1>Вход</h1>
    <form method="post" action="/login" class="form">
      <label>Телефон<input name="phone" required value="${v.phone || ''}" placeholder="+7 900 000-00-00"></label>
      <label>Пароль<input name="password" type="password" required></label>
      <button class="btn">Войти</button>
    </form><p>Нет аккаунта? <a href="/register">Зарегистрироваться</a></p></div>`;
  }
  return html`<div class="narrow"><h1>Регистрация заводчика</h1>
  ${ref ? html`<p class="note">Вас пригласил коллега — после регистрации получите ${pts(RULES.referralWelcome)} баллов на первый заказ.</p>` : ''}
  <form method="post" action="/register" class="form">
    <input type="hidden" name="ref" value="${ref || ''}">
    <input type="hidden" name="src" value="${v.src || ''}">
    <label>Имя и фамилия*<input name="name" required value="${v.name || ''}"></label>
    <label>Телефон*<input name="phone" required value="${v.phone || ''}" placeholder="+7 900 000-00-00"></label>
    <label>Пароль* (не короче 6 символов)<input name="password" type="password" minlength="6" required></label>
    <label>Город<input name="city" value="${v.city || ''}"></label>
    <label>Название питомника<input name="kennel" value="${v.kennel || ''}"></label>
    <label>Породы (через запятую)<input name="breeds" value="${v.breeds || ''}"></label>
    <fieldset><legend>Соцсети (ссылки)</legend>
      <label>Telegram<input name="social_tg" value="${v.social_tg || ''}"></label>
      <label>VK<input name="social_vk" value="${v.social_vk || ''}"></label>
      <label>Instagram<input name="social_inst" value="${v.social_inst || ''}"></label>
      <label>Другое<input name="social_other" value="${v.social_other || ''}"></label>
      <label>Всего подписчиков (примерно)<input name="followers" type="number" min="0" value="${v.followers || ''}"></label>
    </fieldset>
    <p class="muted">Заполните город, питомник, породы и хотя бы одну соцсеть — получите ${pts(RULES.registration)} баллов.</p>
    <label class="check"><input type="checkbox" name="consent" required> Согласен на обработку персональных данных и с <a href="/rules" target="_blank">правилами программы</a></label>
    <button class="btn">Зарегистрироваться</button>
  </form><p>Уже есть аккаунт? <a href="/login">Войти</a></p></div>`;
}

function dashboard({ user, balance, orders, litters, reviews, invited }) {
  return html`<h1>Здравствуйте, ${user.name}</h1>
  <div class="stats">
    <a class="stat" href="/app/points"><b>${pts(balance)}</b><span>баллов на балансе</span></a>
    <a class="stat" href="/app/order"><b>${orders}</b><span>заказов</span></a>
    <a class="stat" href="/app/litters"><b>${litters}</b><span>помётов</span></a>
    <a class="stat" href="/app/reviews"><b>${reviews}</b><span>отзывов</span></a>
    <a class="stat" href="/app/invite"><b>${invited}</b><span>приглашённых</span></a>
  </div>
  <div class="cards4">
    <a class="card act" href="/app/order"><h3>Сделать заказ</h3><p>Оплатите часть баллами.</p></a>
    <a class="card act" href="/app/litters"><h3>Зарегистрировать помёт</h3><p>Наборы для щенков с ближайшим заказом.</p></a>
    <a class="card act" href="/app/reviews"><h3>Отправить отзыв</h3><p>+${pts(RULES.reviewVideo)} за видео.</p></a>
    <a class="card act" href="/app/invite"><h3>Пригласить коллегу</h3><p>+${pts(RULES.referrer)} за первый заказ друга.</p></a>
  </div>`;
}

function orderPage({ products, balance, orders }) {
  return html`<h1>Заказ</h1>
  <form method="post" action="/app/order" class="form wide-form" id="orderForm">
    <table class="t"><tr><th>Товар</th><th>Фасовка</th><th>Цена</th><th>Кол-во</th></tr>
    ${products.map(p => html`<tr><td>${p.brand} — ${p.name}</td><td>${p.pack}</td><td>${rub(p.price)}</td>
      <td><input type="number" min="0" max="999" name="qty_${p.id}" value="0" class="qty" data-price="${p.price}"></td></tr>`)}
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
  f.addEventListener('input',upd);upd();})();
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
  <p>Зарегистрируйте помёт — на каждого щенка положим стартовый набор в ближайший заказ.</p>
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
  <p>Коллега регистрируется по вашей ссылке и получает ${pts(RULES.referralWelcome)} баллов на первый заказ. Когда заказ доставлен — вам ${pts(RULES.referrer)} баллов.</p>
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
