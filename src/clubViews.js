const { html } = require('./html');
const { brandIcons } = require('./brandIcons');
const { isStaff, isLead } = require('./department');

function navigation(req) {
  const u = req.user;
  if(!u) return html`<a href="/rules">Как вступить</a><a class="btn small" href="/login">Войти</a>`;
  if(u.is_admin || isStaff(u)) return html`${isStaff(u) && html`<a href="/manager/applications">Заявки</a>`}
    <a href="/manager/v2-orders">Заказы</a><a href="/manager/v2-orders/create">Создать заказ</a><a href="/manager/crm">Отдел</a><a href="/manager/repeat">Повторы</a><a href="/manager/v2-kits">Наборы</a><a href="/manager/catalog">Каталог</a><a href="/manager/sku">Остатки</a>
    ${isStaff(u)&&html`<a href="/manager/profile">Профиль</a>`}
    <a href="/manager/v2-contacts">${u.is_admin||isLead(u)?'Контакты':'Мой контакт'}</a>
    ${(u.is_admin || isLead(u)) && html`<a href="/manager/v2-notifications">Уведомления</a><a href="/manager/applications/settings">Срок проверки</a><a href="/manager/terms">Акции</a>`}
    ${u.is_admin && html`<a href="/admin/home">Модерация</a><a href="/admin/kits">Мой малыш</a><a href="/admin/exchange">Тестовый обмен</a><a href="/admin/shipping">Доставка</a><a href="/admin/levels">Уровни</a><a href="/admin/sku">Товары</a><a href="/admin/iam-sms">Тестовые коды</a><a href="/admin">Администрирование</a>`}
    ${isLead(u) && html`<a href="/manager/identity">Номера</a><a href="/manager/attribution">Проверка питомников</a>`}`;
  const m = req.iam;
  return html`${m && m.status !== 'denied' && html`<a href="/app/shop">Каталог</a><a href="/app/cart">Корзина</a>`}
    ${m?.status==='approved' && (m.kind==='owner' ? html`<a href="/app/home/pets">Мои питомцы</a>` :
       html`<a href="/app/invitations">Пригласить владельца</a><a href="/app/home/colleague">Пригласить коллегу</a>
        <a href="/app/home/kennels">Мой питомник</a><a href="/app/site">Редактор питомника</a>
        <a href="/app/site/inquiries">Заявки питомника</a><a href="/app/site/calendar">Календарь питомника</a>
        <a href="/app/profile/litters">Помёты и наборы</a><a href="/app/home/promotions">Акции клуба</a>`)}
    ${m?.status==='approved' && html`<a href="/app/home">Кабинет</a><a href="/app/orders">Заказы</a><a href="/app/reviews">Отзывы</a><a href="/app/orders/notifications">Уведомления</a><a href="/app/checkout/addresses">Адреса</a><a href="/app/profile/level">Уровень и баллы</a>`}
    <a href="/app/profile">Профиль</a>`;
}

function show(req,res,title,body,flash) {
  const u = req.user;
  const front = req.path === '/';
  const storeNav=require('./v2StoreNav');
  const shop=storeNav.active(req)&&storeNav.navigation(req,navigation(req));
  res.send(String(html`<!doctype html><html lang="ru"><head>
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="robots" content="noindex,nofollow"><meta name="referrer" content="${req.path.startsWith('/invite/')?'strict-origin':'same-origin'}" >
    <title>${title || 'Клуб'} · ЛигаЛап</title>${brandIcons}
    <link rel="stylesheet" href="/style.css?v=88"><link rel="stylesheet" href="/club.css?v=2">
    ${front&&html`<link rel="stylesheet" href="/v2Landing.css?v=1">`}
    ${shop&&html`<link rel="stylesheet" href="/v2Store.css?v=1"><script src="/v2Store.js?v=1" defer></script>`}
    </head><body class="${front?'public club-landing':shop?'iam in-app v2-store':'iam'}">
    <aside class="iam-test">Тестовый стенд · Используйте вымышленные данные. Сообщения и платежи отключены.</aside>
    ${front?require('./v2Landing').header(!!u):shop?shop.header:html`<header class="wrap iam-top"><a href="/" class="iam-brand" aria-label="ЛигаЛап, главная"><img src="/brand/ligalap.svg" alt="ЛигаЛап"></a>
    ${u&&html`<div class="iam-short">
    ${isStaff(u)||u.is_admin?html`<a href="/manager/v2-orders">Заказы</a><a href="/manager/v2-orders/create">Создать</a>`:
      req.iam&&req.iam.status!=='denied'&&html`<a href="/app/shop">Каталог</a><a href="/app/cart">Корзина</a>`}</div>
    <details class="iam-menu"><summary>Меню</summary></details>`}
    <nav aria-label="Клуб">${navigation(req)}${u && html`<form method="post" action="/logout"><button class="link">Выйти</button></form>`}</nav></header>`}
    <main class="${front?'club-front':'wrap iam-page'}">${flash && html`<div role="status" class="flash ${flash.type}">${flash.text}</div>`}
      ${req.clubStatus}
      ${shop&&!/^\/app\/shop\/?$/i.test(req.path)&&require('./v2ShopFilters').search(undefined,req.iam)}
      ${body}
    </main>
    <footer class="wrap iam-footer">${!front&&html`<a href="/">Главная</a>`}<a href="/rules">Условия вступления</a><a href="/help">Задать вопрос</a></footer>
    ${shop&&shop.mobile}
    </body></html>`));
}

function family(){
  return html`<section class="panel iam-copy"><h1>Новым владельцам</h1>
    <p>Откройте ссылку от заводчика и подтвердите телефон. Если заводчик рекомендовал корм, вы увидите его в каталоге.</p>
    <h2>Нет приглашения</h2><p>Укажите питомник или имя заводчика и расскажите о питомце. Заявку на вступление проверит команда ЛигиЛап.</p>
    <a class="btn" href="/join/owner">Подать заявку</a><p>Хотите узнать, свободен ли малыш? Напишите на странице питомника. Это сообщение получит только питомник.</p></section>`;
}
function rules(){
  return html`<section class="panel iam-copy"><h1>Как вступить в ЛигуЛап</h1>
    <h2>Заводчикам</h2><p>Подтвердите телефон и укажите имя, город, породы и название питомника или ссылку на его страницу.
    Если вы уже покупали у нас, <a href="/join/returning">проверим прежнее участие</a>.</p>
    <h2>Владельцам</h2><p>Если вы взяли щенка или котёнка у заводчика, <a href="/family">вступите по приглашению или подайте заявку</a>.</p>
    <p>Менеджер проверит заявку и при необходимости задаст вопрос. Вы сможете собрать корзину во время проверки. После одобрения увидите цены и сможете проверить свой выбор.</p>
    <p>Участие доступно этим двум группам. Если сомневаетесь, <a href="/help">задайте вопрос до подачи заявки</a>.</p>
    <a class="btn" href="/join/breeder">Подать заявку заводчика</a></section>`;
}
module.exports={show,family,rules};
