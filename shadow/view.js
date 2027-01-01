'use strict';

// Only markup constructed here may bypass escaping, never fields from the mirror.
class Markup { constructor(content) { this.content = content; } }
const escaped = {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'};
function render(value) {
  if (value == null || value === false) return '';
  if (value instanceof Markup) return value.content;
  if (Array.isArray(value)) return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, c => escaped[c]);
}
function html(parts, ...values) {
  return new Markup(parts.reduce((s, text, i) => s + render(values[i-1]) + text, ''));
}
const statusNames = {new:'Новый', confirmed:'Подтверждён', warehouse:'Передан на склад',
  to_ship:'К отгрузке', prepared:'Подготовлен', partial:'Частично отгружен',
  shipped:'Отгружен', delivered:'Доставлен', cancelled:'Отменён'};
const sourceNames = {ready:'Данные получены', waiting:'Ожидание данных', error:'Ошибка чтения', syncing:'Обновление'};
const methods = {pickup:'Самовывоз', courier:'Курьер', delivery:'Доставка'};
const payments = {qr_cash:'QR или наличные', online:'Онлайн', card:'Карта', cash:'Наличные', qr:'QR', invoice:'Счёт'};
const label = (names, key) => Object.hasOwn(names, key) ? names[key] : key || '—';
const items = v => Array.isArray(v) ? v.filter(x => x && typeof x === 'object') : [];
const missing = v => v === '' || v == null;
const number = v => !missing(v) && Number.isFinite(Number(v));
const cents = v => number(v) ? Math.round(Number(v)*100) : null;
const money = new Intl.NumberFormat('ru-RU', {maximumFractionDigits:2});
const rub = v => number(v) ? money.format(v/100)+' ₽' : '—';
const v2 = o => Number(o.details?.version)===2;
const {amounts}=require('./amount');
const netCents=o=>amounts(o)?.total??null;
const clock = new Intl.DateTimeFormat('ru-RU', {dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});
const time = v => {
  if(!v&&v!==0)return '—';
  const at=new Date(v);
  return Number.isFinite(at.getTime())?clock.format(at):'—';
};
const tokenField = token => html`<input type="hidden" name="token" value="${token}">`;
const orderPath = id => /^[0-9]+$/.test(String(id)) ? '/orders/'+id : null;
const buyerOf = ({order,related}) => {
  const d = order.details || {}, saved = related?.buyer || {};
  if(saved.stopped||saved.unavailable)return {name:saved.name||'Контакт недоступен'};
  const who = d.buyer || (d.for_other || d.recipientOther ? {} : d);
  return {name:who.name || who.recipientName || saved.name, phone:d.buyer_phone || who.phone || who.recipientPhone || saved.phone, email:saved.email};
};

const roles=require('./roles');
const paths=require('./icons');
function icon(key,size=20){
  if(!Object.hasOwn(paths,key))throw Error('UNKNOWN_ICON');
  return html`<svg width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true">${new Markup(paths[key])}</svg>`;
}
function header(role,active,counts,tools){
  const outside=counts?.tools&&!tools;
  const logo=html`<img src="/brand/ligalap.svg?v=2" width="626" height="117" alt="ЛигаЛап">`;
  const bar=html`<header class="ll-head"><div class="ll-bar">
    ${role&&(!roles.shopper(role)||counts?.home)?html`<span class="ll-brand">${logo}</span>`:
      html`<a class="ll-brand" href="${role?'/catalog':'/'}" aria-label="ЛигаЛап">${logo}</a>`}
    ${tools||counts?.tools}
    ${nav(role,active,counts)}
    </div></header>`;
  return outside?html`<div class="ll-shop-head">${bar}</div>${counts.scripts}`:bar;
}
const links={
  account:['/account','circle-user-round','Кабинет'],catalog:['/catalog','layout-grid','Каталог'],
  favorites:['/favorites','heart','Избранное'],cart:['/cart','shopping-basket','Корзина'],purchases:['/purchases','package','Заказы'],
  create:['/manager/v2-orders','circle-plus','Создать'],orders:['/','package','Заказы'],
  clients:['/clients','users','Клиенты'],tasks:['/tasks','clipboard-list','Задачи'],profile:['/profile','settings','Настройки'],team:['/team','users','Отдел'],
  club:['/club','house','О клубе'],apply:['/application','file-text','Заявка']
};
function nav(role,active,counts={}){
  if(!roles.valid(role))return html``;
  const tabs=roles.shopper(role)?['catalog','favorites','account','purchases','cart','profile']:
    roles.staff(role)?['catalog','create','orders','clients','account',
      ...(active==='account'?[]:['tasks']),...(counts?.home?[]:[role==='admin'?'team':'profile'])]:
      counts?.home||active==='club'?['club','account']:['club','apply','account'];
  return html`<nav class="ll-nav" aria-label="Разделы"><div>${tabs.map(key=>{
    const [path,shape,label]=links[key];
    const cart=key==='cart';
    return html`<a href="${path}" aria-current="${key===active?'page':'false'}" data-section="${key}"
      ${cart&&html`aria-labelledby="ll-cart-label ll-cart-qty ll-cart-sum"`}><span>${icon(shape,21)}
      ${cart&&html`<sup id="ll-cart-qty" class="ll-cart-count">${counts.cart||''}</sup>`}
      ${key==='favorites'&&html`<sup class="ll-favorites-count">${counts.favorites||''}</sup>`}</span>${cart?html`<b id="ll-cart-label">${label}</b><small id="ll-cart-sum" class="ll-cart-total">${counts.total||''}</small>`:label}</a>`;
  })}</div></nav>`;
}
function activeTab(title){
  if(title.startsWith('Каталог'))return 'catalog';
  if(title.startsWith('Корзина')||title.startsWith('Оформление'))return 'cart';
  return ({'Клиенты':'clients','Мои заказы':'purchases','Заказы':'orders','Заказы отдела':'orders','Карточка заказа':'orders',
    'Вступление в клуб':'apply','Моя заявка':'apply','Клуб ЛигаЛап':'club','Создать заказ':'create'})[title]||'account';
}
// Versioned by the HTTP asset pipeline. Keep the optional font behaviour
// and load the stylesheet before painting the history controls.
const purchaseStyles=html`<link rel="preload" as="font" type="font/woff2" href="/brand/cyrillic.woff2" crossorigin>
<link rel="preload" as="font" type="font/woff2" href="/brand/latin.woff2" crossorigin>
<link rel="stylesheet" href="/purchases.css">`;
const favicon=html`<link rel="icon" href="/favicon.ico?v=2" type="image/x-icon">`;
const sharedStyles=html`<link rel="stylesheet" href="/style.css">`;
function frame(title, content, token, canCreate=false, role, counts, active=activeTab(title), head, embeddedHeader=false) {
  return html`<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex,nofollow"><meta name="referrer" content="same-origin">
<title>${title} · ЛигаЛап</title>${favicon}${head}${title==='Мои заказы'?purchaseStyles:sharedStyles}</head>
<body class="ll-page" data-view="${active}"><a class="skip" href="#content">К содержанию</a>
${!embeddedHeader&&header(role,currentSection(title,active,role),counts)}
${token&&!role&&html`<nav class="wrap actions"><a href="/">Заказы</a><a href="/catalog">Каталог</a><a href="/cjm">Сверка CJM</a></nav>`}
<main id="content" class="wrap">${content}</main>
${active!=='catalog'&&active!=='legal'&&!content?.content?.includes('href="/privacy"')&&require('./privacy').footer()}
</body></html>`.content;
}

function modeBadge(training) {
  if (training===true) return html`<span class="data-mode tag warn" data-mode="training">Данные для ознакомления</span>`;
  return '';
}

const phoneMask = nonce => nonce && html`<script src="/deskPhone.js" nonce="${nonce}" defer></script>`;

function login({error=false,training,catalogKind,review,resume,phoneNonce,working=false,identifier,intake=false,smsAccess=false}={}) {
  const retry=error&&identifier&&identifier.length<=80;
  const local=!working&&review&&review!=='admin',live=training===false,phoneOnly=review==='admin'||training===true;
  const staff=working&&(roles.manager(review)||catalogKind==='manager'||resume==='/admin/discounts');
  return frame('Вход',html`<section class="panel login">
    <div class="ll-bubble">${icon('user-round',26)}</div>
    <h1>${live?(review==='admin'?'Вход администратора':'Вход в ЛигаЛап'):'Закрытый доступ'}</h1>
    ${review&&html`<p class="catalog-destination">Кабинет · ${roles.title(review)}</p>`}
    ${resume==='/application?kind=owner'&&html`<p class="catalog-destination">Приглашение в ЛигаЛап · Войдите, чтобы открыть анкету владельца питомца. Если у вас уже есть роль, откроется ваш кабинет.</p>`}
    ${resume==='/favorites'&&html`<p class="catalog-destination">Избранное</p>`}
    ${resume==='/clients'&&html`<p class="catalog-destination">Клиенты</p>`}
    ${resume==='/profile'&&html`<p class="catalog-destination">Настройки профиля</p>`}
    ${resume==='/preview'&&html`<p class="catalog-destination">Выбор кабинета</p>`}
    ${resume&&/^\/admin\/(delivery|checkout)/.test(resume)&&html`<p class="catalog-destination">Логистика · Зоны, тарифы, рейсы и самовывоз</p>`}
    ${resume==='/admin/staff'&&html`<p class="catalog-destination">Сотрудники</p>`}
    ${resume==='/admin/catalog-filters'&&html`<p class="catalog-destination">Фильтры и характеристики каталога</p>`}
    ${resume==='/admin/discounts'&&html`<p class="catalog-destination">Скидки на товары</p>
      <p>Управление скидками доступно администратору и главному менеджеру.</p>`}
    ${resume==='/history/review'&&html`<p class="catalog-destination">Связать заказы с клиентами</p>`}
    ${resume==='/history/report'&&html`<p class="catalog-destination">Продажи по менеджерам</p>
      <p>Отчёт доступен только главному менеджеру и администратору.</p>`}
    ${catalogKind&&html`<p class="catalog-destination">${catalogKind==='manager'?'Заказ менеджера':catalogKind==='auto'?'Каталог':'Каталог · '+(catalogKind==='owner'?'Владелец':'Заводчик')}</p>`}
    ${modeBadge(training)}
    <p>${staff?'Введите логин сотрудника или привязанный телефон и пароль.':
        live?(local?'Введите пароль кабинета.':
        'Введите номер телефона и действующий пароль или логин и пароль кабинета.') :
        training===true?'Введите телефон и пароль администратора.':'Войдите для сверки заказов сайта и 1С.'}</p>
    <form method="post" action="/login">
      ${resume&&html`<input type="hidden" name="resume" value="${resume}">`}
      ${review&&html`<input type="hidden" name="role" value="${review}">`}
      ${catalogKind&&html`<input type="hidden" name="catalog" value="${catalogKind}">`}
      <label>${local?'Логин':review==='admin'||training?'Телефон администратора':staff?'Телефон или логин сотрудника':'Телефон или логин'}
        ${local?html`<input type="text" name="phone" value="${roles.loginName(review)}" readonly autocomplete="username" required>`:
        html`<input type="${phoneOnly?'tel':'text'}" name="phone" data-phone="${phoneOnly?'number':'login'}"
          ${phoneOnly&&html`inputmode="tel" placeholder="+7 (999) 000-00-00"`}
          ${retry&&html`value="${identifier}"`} autocomplete="username" autocapitalize="none" spellcheck="false" required>`}</label>
      <label>Пароль<input type="password" name="password" required autocomplete="current-password" ${retry&&'autofocus'}></label>
      ${error&&html`<p role="alert">Войти не удалось. Проверьте логин, пароль и выбранный кабинет.</p>`}
      <button ${live&&!catalogKind&&!resume&&html`name="start" value="account"`}>Войти</button>
    </form>${!local&&phoneMask(phoneNonce)}
    ${smsAccess&&!staff&&review!=='admin'&&html`<div class="cab-sms-entry"><strong>Уже покупали или забыли пароль?</strong>
      <a class="quiet" href="/access">Получить доступ по СМС</a></div>`}
    ${intake&&!staff&&review!=='admin'&&html`<a class="switch-roles" href="/application">Подать заявку на вступление в клуб</a>`}
  </section>`);
}
function chooser(working=false){
  const about={admin:'Доступы, архив и сверка с 1С',lead:'Сводка отдела и заказы менеджеров',
    manager:'Создание заказа и работа с клиентами',applicant:'Заявка на вступление в клуб',
    breeder:'Питомник и покупки для него',owner:'Питомец, календарь ухода и покупки'};
  return frame('Кабинеты',html`<h1>Кабинеты</h1>
    ${working?html`<p><a href="/login">Войти по телефону или логину сотрудника</a>. Ваш кабинет определится автоматически.</p>`:
      html`<p>Для каждого кабинета нужен свой логин. Доступ выдаёт администратор.</p>`}
    <div class="role-grid">${roles.names.map(key=>html`<a class="panel role-card" href="/roles/${key}">
      <b>${roles.title(key)}</b><small>${about[key]}</small><span>Войти →</span></a>`)}</div>`);
}

function orderStage(order){
  const stage=['new','confirmed','shipped'].includes(order.status)&&order.warehouse_status;
  return label(statusNames,stage&&Object.hasOwn(statusNames,stage)?stage:order.status);
}
function documentState(row){
  if(!row.ut||row.failed||row.pending||row.removed)return '';
  const doc=row.ut;
  if(doc.deleted)return 'Документ 1С помечен на удаление.';
  if(doc.totalCents!==0||!(netCents(row.order)>0))return '';
  const lines=items(doc.items);
  const reason=!lines.length?'В документе нет товарных строк.':
    lines.every(i=>i.cancelled)?'Все товарные строки отменены.':
    lines.every(i=>i.cancelled||i.amountCents===0)?'Действующие строки имеют нулевую сумму.':
    'Сумма действующих строк требует сверки.';
  return 'Сумма документа 1С равна нулю. '+reason+(doc.posted?'':' Документ не проведён.');
}
function auditBadge(row) {
  if (row.removed) return html`<span class="tag danger">Отсутствует на сайте</span>`;
  if (row.pending) return html`<span class="tag syncing">Ожидается сверка</span>`;
  if (row.failed) return html`<span class="tag danger">${row.ut ? 'Данные 1С устарели':'Ошибка чтения 1С'}</span>`;
  if (require('./replay/evidence').invoiceReason(row)==='amount')return html`<span class="tag warn">Сверить счёт</span>`;
  if (row.different) return html`<span class="tag warn">Расхождение</span>`;
  if (!row.ut) return html`<span class="tag">Нет сверки</span>`;
  return html`<span class="tag ready">Сумма совпадает</span>`;
}
function source(name, state) {
  const tone = {ready:'ready',error:'danger',syncing:'syncing',waiting:''};
  return html`<span class="tag ${Object.hasOwn(tone,state) ? tone[state] : ''}">${name} · ${label(sourceNames,state)}</span>`;
}
function orderLink(row,manager,diagnostics) {
  const create=manager&&require('./v2Checkout').pathFor(row);
  const path = orderPath(row.id), buyer = buyerOf(row);
  if(manager){
    const client=require('./v2Checkout').buyerOf(row)||buyer;
    return html`<li class="buyer-row"><div><strong>${client.name||'Без имени'}</strong>
      <small>${client.phone}</small></div>
      ${path&&html`<a href="${path}">Заказ № ${row.id}<small>${time(row.order.created_at)}</small></a>`}
      ${create?html`<a class="manager-create" href="${create}">Создать заказ для клиента</a>`:
        html`<small>Нет доступного профиля покупателя</small>`}</li>`;
  }
  return html`<li>${path && html`<a href="${path}" class="order-row">
    <span class="ref">Заказ № ${row.id}<small>${time(row.order.created_at)}</small></span>
    <span>${buyer.name || 'Без имени'}<small>${buyer.phone}</small></span>
    <span>${orderStage(row.order)}<small>${row.draft ? 'Есть черновик изменений' : label(methods,row.order.details?.method)}</small></span>
    <span class="amount">${rub(netCents(row.order))}</span>
    <span>${diagnostics&&auditBadge(row)}</span>
    <span class="updated">${time(row.changedAt)}<small>Версия ${row.revision}</small></span>
  </a>`}</li>`;
}

function list({status,rows,total,page=1,pageSize=30,q='',token,manager=false,trials,role,phoneNonce,unified,archiveWaiting}) {
  const empty = q ? 'По этому запросу заказы не найдены.' :
    status.source==='waiting' ? 'Заказы появятся после подключения базы данных.' :
    status.source==='error' ? 'Не удалось прочитать заказы. Проверьте подключение к базе данных.' :
    status.source==='syncing' ? 'Загружаем заказы.' : 'В этой выборке пока нет заказов.';
  const pages = Math.ceil(total/pageSize);
  const title=manager?'Создать заказ':'Заказы';
  const diagnostics=role==='admin'||!role&&status.training===true;
  const context=manager&&html`<input type="hidden" name="manager" value="1">`;
  const navigate = (title, target) => html`<form action="/search" method="post">
      ${tokenField(token)}${context}<input type="hidden" name="q" value="${q}">
      <button class="quiet" name="page" value="${target}">${title}</button></form>`;
  return frame(title,html`
    <div class="heading archive-head"><div><h1>${title}</h1>
      ${manager?html`<p>Выберите клиента по его прошлому заказу.</p>`:
        html`${modeBadge(status.training)}<p>${status.syncedAt ? 'Последняя синхронизация · '+time(status.syncedAt) : 'Данные ещё не загружены'}</p>`}</div>
      ${!manager&&roles.staff(role)&&html`<a class="new-order" href="/manager/v2-orders">Создать заказ</a>`}
      ${!manager&&(!role||role==='admin')&&html`<div class="actions"><a href="/cjm#integrations">Проверка интеграций</a><a href="/cjm">Сверка CJM · 27 задач</a>${source('Заказы',status.source)}${source('1С',status.onec)}</div>`}
    </div>
    ${status.source==='error' && status.syncedAt && html`<p role="alert">Обновить заказы не удалось. Показаны данные последней успешной синхронизации.</p>`}
    ${diagnostics&&status.failed > 0 && html`<p role="alert">Не удалось обновить документы 1С. Число затронутых заказов · ${status.failed}. Сведения по ним могут быть неполными или устаревшими.</p>`}
    ${trials?.length>0&&html`<details class="panel"><summary>Черновики заказов и заявок · последние ${trials.length}</summary>
      ${trials.map(r=>html`<p><a href="/manager/v2-orders/${r.id}">${r.buyer} · ${r.draft?'Заявка без цен':rub(cents(r.total))} · ${time(r.created)}</a></p>`)}</details>`}
    ${!manager&&diagnostics&&html`<section class="stats" aria-label="Сводка">
      <div>Заказов<strong>${unified?.total??status.count}</strong></div><div>Изменений<strong>${status.changes}</strong></div>
      <div>Расхождений<strong class="${status.different ? 'alert' : ''}">${status.different}</strong></div>
    </section>`}
    ${unified&&require('./historyView').controls(unified,role)}
    ${archiveWaiting&&html`<p role="status">Обновляем историю. Пока доступны не все заказы.</p>`}
    <section aria-label="Список заказов" class="panel grid">
      <form method="post" action="/search" class="search" role="search" autocomplete="off">
        ${tokenField(token)}${context}<input type="hidden" name="page" value="1">
        ${manager&&html`<label for="query">Найти клиента</label>`}
        <input id="query" name="q" type="search" data-phone="search" maxlength="120" value="${q}" aria-label="${manager?'Найти клиента':'Поиск заказов'}"
          placeholder="${manager?'Имя, телефон или № заказа':'Номер, имя, телефон или адрес'}">
        <button>Найти</button>${q && html`<a href="${manager?'/manager/v2-orders':'/'}">Сбросить</a>`}
      </form>
      ${phoneMask(phoneNonce)}
      ${q && html`<p class="found">Найдено · ${total}</p>`}
      ${rows.length ? html`${!manager&&html`<div class="order-row labels">
        <span>Заказ</span><span>Покупатель</span><span>Статус</span><span class="amount">Сумма</span><span>Проверка</span><span>Подробности</span>
      </div>`}<ul class="orders">${rows.map(row=>row.origin==='archive'?require('./historyView').row(row):orderLink(row,manager&&status.training===false,diagnostics))}</ul>` : html`<p class="empty">${empty}</p>`}
      ${pages>1 && html`<nav class="pager" aria-label="Страницы">
        ${page>1 && navigate('Назад',page-1)}<span>${page} из ${pages}</span>${page<pages && navigate('Далее',page+1)}
      </nav>`}
    </section>`,token,!manager&&status.training===false,role);
}

function fields(pairs) {
  return html`<dl>${pairs.filter(([,v]) => !missing(v)).map(([k,v]) => html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`;
}
function settlement(row) {
  const r = row.related || {}, u = r.ut_payment;
  const attempts = items(r.payments);
  if (!attempts.length && r.payment) attempts.push(r.payment);
  return html`${fields([['Зачтено в 1С',number(u?.paid) ? rub(u.paid) : null],
      ['Остаток в 1С',number(u?.due) ? rub(u.due) : null]])}
    ${attempts.map(p => html`<div class="entry">${fields([['Платёж',p.bank_number],['Состояние',p.bank_state || p.state],
      ['Сумма',rub(p.amount_kopecks)],['Возвращено',number(p.refunded_kopecks) ? rub(p.refunded_kopecks) : null],
      ['Дата оплаты',p.paid_at && time(p.paid_at)]])}</div>`)}
    ${items(r.points).map(p => html`<div class="entry">Баллы · ${p.amount} <small>${time(p.created_at)} · ${p.comment || p.reason}</small></div>`)}
  `;
}
function comparison(row,source=false) {
  const {order:o,related:r} = row;
  const ut=row.pending?null:row.ut;
  const {invoiceReason,reasons}=require('./replay/evidence');
  const problem=!row.pending&&invoiceReason(row);
  const net = netCents(o);
  return html`<section class="panel" id="reconcile"><div class="heading"><h2>${source?'Сверка исходного заказа с 1С':'Сверка с 1С'}</h2></div>
    ${fields([['Заказ в УТ',ut?.number || r?.ut?.number],[source?'Исходная сумма заказа':'Итого с учётом баллов и доставки',rub(net)],
      ['Документ 1С',rub(ut?.totalCents)],['Разница (1С − сайт)',!row.failed && net != null && number(ut?.totalCents) ? rub(ut.totalCents-net) : null],
      ['Статус в УТ',ut?.status],['Отгрузка',ut?.shippingDate?.slice(0,10)],['Версия 1С',ut?.version]])}
    ${problem&&html`<p role="alert">${reasons[problem]}. До сверки с бухгалтерией не запрашивайте оплату.</p>`}
    ${amounts(o)?.provisional && html`<p>Стоимость доставки пока неизвестна. Итог предварительный.</p>`}
    ${!v2(o)&&!row.failed&&amounts(o)?.fee>0&&amounts(o)?.goods===ut?.totalCents&&html`<p>Сумма документа совпадает с суммой товаров. На сайте доставка учтена отдельно.</p>`}
    ${row.failed && html`<p role="alert">${ut ? 'Обновить документ 1С не удалось. Суммы и статусы приведены по последней сохранённой копии.' : 'Не удалось прочитать документ 1С. Сверка пока недоступна.'}</p>`}
    ${row.pending&&html`<p>Заказ обновился. Ждём повторного чтения документа 1С.</p>`}
    ${!row.pending && !row.failed && !ut && html`<p>${r?.ut?.ref ? 'Документ 1С ещё не прочитан.' : 'У заказа пока нет связи с документом 1С.'}</p>`}
    ${ut && html`<p>${ut.deleted ? 'Документ помечен на удаление' : ut.posted ? 'Документ проведён' : 'Документ не проведён'}</p>`}
    ${items(ut?.items).length > 0 && html`<details class="entry">
      <summary>Строки документа 1С · ${ut.items.length}</summary>
      ${items(ut.items).map(i => html`<div class="entry">
        <b>Строка ${i.line} · ${rub(i.amountCents)}</b>${i.cancelled && ' · Отменена'}
        <small>Упаковок · ${i.packs} · Единиц · ${i.quantity}</small>
        <small>Товар · ${i.product}</small>
        ${i.warehouse && html`<small>Склад · ${i.warehouse}</small>`}
        ${i.series && html`<small>Серия · ${i.series}</small>`}
      </div>`)}
    </details>`}
    ${items(ut?.invoices).map(i => html`<div class="entry">Счёт № ${i.number} · ${rub(i.totalCents)}
      <small>${i.annulled || i.deleted ? 'Аннулирован' : i.posted ? 'Проведён' : 'Не проведён'}</small></div>`)}
  </section>`;
}
function experiment(row,token,error) {
  const path = orderPath(row.id), value = row.draft || row.order;
  const options = ['new','confirmed','shipped','delivered','cancelled'];
  return html`<section class="panel experiment"><h2>Черновик изменений</h2>
    <p>Черновик не меняет заказ и документы 1С. При обновлении заказа черновик сбросится.</p>
    ${row.draft && html`<div class="result"><b>Сохранённые изменения</b>
      ${fields([['Статус',label(statusNames,value.status)],['Сумма',rub(cents(value.total))],['Заметка',value.note]])}</div>`}
    ${error && html`<p role="alert">${error}</p>`}
    ${row.removed || !path ? html`<p>Изменения недоступны.</p>` : html`<form method="post" action="${path}/draft" autocomplete="off">
      ${tokenField(token)}<input type="hidden" name="revision" value="${row.revision}">
      <label>Статус<select name="status" required>
        ${!options.includes(value.status) && html`<option value="">Выберите статус</option>`}
        ${options.map(s => html`<option value="${s}"${value.status===s && html` selected`}>${statusNames[s]}</option>`)}
      </select></label>
      <label>${v2(row.order)?'Итог в рублях после списания баллов':'Сумма товаров в рублях до списания баллов'}<input name="total" inputmode="decimal" maxlength="13" pattern="[0-9]{1,10}([.,][0-9]{1,2})?" required value="${value.total}"></label>
      <label>Заметка<textarea rows="3" maxlength="500" name="note">${row.draft?.note}</textarea></label>
      <div class="actions"><button name="action" value="save">Сохранить черновик</button>
        ${row.draft && html`<button class="quiet" name="action" value="clear" formnovalidate>Сбросить</button>`}
      </div></form>`}
  </section>`;
}
function log(row,history) {
  const changes = items(row.events).sort((a,b) => Date.parse(b.created) - Date.parse(a.created));
  const versions = items(history).sort((a,b) => b.revision-a.revision);
  return html`
    ${changes.map(e => html`<article class="entry"><b>${time(e.created)}</b> · ${e.actor_name || (e.source==='onec'?'1С':'Сайт')}
      ${e.status && html`<p>${e.from_status && e.from_status!==e.status ? label(statusNames,e.from_status)+' → ' : ''}${label(statusNames,e.status)}</p>`}
      ${e.note && html`<p>${e.note}</p>`}
      ${items(e.changes).map(c => html`<div><b>${c.label}</b><small>${missing(c.from)?'—':c.from} → ${missing(c.to)?'—':c.to}</small></div>`)}
    </article>`)}
    ${versions.length>0 && html`<h3>Предыдущие версии копии</h3>`}${versions.map(h => html`<details class="entry">
      <summary>Версия ${h.revision} · ${time(h.changedAt)} · ${h.removed?'Отсутствует на сайте':label(statusNames,h.order.status)}</summary>
      ${fields([['После баллов',rub(netCents(h.order))],['Баллы',h.order.points_used],['Покупатель',buyerOf(h).name],
        ['Телефон',buyerOf(h).phone],['Адрес',h.order.address],['Статус склада',h.order.warehouse_status],
        ['Документ 1С',h.ut?.number],['Сумма 1С',rub(h.ut?.totalCents)],['Статус 1С',h.ut?.status]])}
      ${items(h.order.items).map(i => html`<p>${i.name || i.sku} · ${i.qty} × ${rub(cents(i.price))}</p>`)}
    </details>`)}
  `;
}
function invoicePanel(row,history,diagnostic){
  const d=require('./replay/discrepancy').discrepancy(row,history,diagnostic);
  if(!d)return '';
  const explain={
    changed:'Раньше суммы совпадали. Версия заказа изменилась, версия счёта осталась прежней.',
    edit:'В журнале есть изменение суммы товаров из 1С ровно на величину разницы.',
    cancelled:'Разница совпадает с суммой отменённых строк заказа.',
    partial:'В счёте отмечена частичная оплата. Проверьте график платежей.',
    unresolved:'По доступным версиям нельзя установить, какой документ изменили первым.'
  };
  const x=d.detail;
  return html`<section class="panel ll-invoice" id="invoice"><h2>Счёт и заказ в 1С</h2>
    <div class="ll-mast"><div><small>Разница в суммах</small><strong>${rub(Math.abs(d.delta))}</strong></div>${icon("git-compare-arrows",30)}</div>
    <p class="alert">Счёт на ${rub(Math.abs(d.delta))} ${d.delta>0?'больше':'меньше'} заказа.</p>
    ${fields([['Сайт с учётом доставки и баллов',rub(d.site)],['Заказ '+(d.number||'1С'),rub(d.order)],
      ['Счёт '+(d.invoice||'1С'),rub(d.bill)],['Активные строки',rub(d.active)],
      ['Оплачено по расчётам 1С',rub(d.paid)],['Остаток по расчётам 1С',rub(d.due)]])}
    <p>${explain[d.reason]}</p>
    ${d.notice?.[2]!=null&&html`<p class="${d.notice[2]!==d.order?'alert':''}">Указание курьеру при сверке · ${rub(d.notice[2])}.${d.notice[2]!==d.order?' Сумма отличается от заказа. Перед сбором нужна проверка.':''}</p>`}
    ${d.changed&&!d.traced&&html`<p>По записи журнала точный состав изменения не установлен.</p>`}
    ${d.traced&&html`<h3>Из чего сложилась разница</h3>${d.changed.items.map(([a,b,from,to,sku])=>
      html`<p>${sku?'Артикул '+sku:'Строка товара'} · ${a===b?a+' шт.':a+' → '+b+' шт.'} · ${rub(from)} → ${rub(to)} · изменение на ${rub(to-from)}</p>`)}
      <p>Изменения строк в сумме совпадают с разницей между документами.</p>`}
    ${x?.sales?.state==='verified'?html`<p>По строкам этого заказа в найденных реализациях · ${rub(x.sales.totalCents)}</p>
      ${x.sales.documents.map(s=>html`<p>Реализация № ${s.number} от ${s.date.slice(0,10)} · ${rub(s.amountCents)}</p>`)}`:
      html`<p>Сумма по реализациям не подтверждена.</p>`}
    ${d.changed&&html`<p>${time(d.changed.at)} · Товары ${rub(d.changed.goods[0])} → ${rub(d.changed.goods[1])}</p>`}
    ${d.cancelled.map(([line,qty,value])=>html`<p>Отменено · строка ${line} · ${qty} уп. · ${rub(value)}</p>`)}
    ${x?.state==='verified'?fields([['График заказа',rub(x.orderScheduleCents)],['График счёта',rub(x.invoiceScheduleCents)],
      ['Сумма скидок',rub(x.discountCents)],['НДС',rub(x.vatCents)],['Частичная оплата в счёте',x.partial?'Да':'Нет']]):
      html`<p>Сверка обоих графиков пока не подтверждена.</p>`}
    <p>Счёт сам по себе не подтверждает оплату. До выяснения расхождения не запрашивайте оплату повторно.</p>
  </section>`;
}
function detail({row,original=row,snapshot,edit,history=[],diagnostic,token,error,role,uid,staffEntry}) {
  const info=staffEntry||require('./staffOrder').project({row,origin:'site',lines:items(row.order.items),number:String(row.id),ref:String(row.id),total:netCents(row.order)});
  const admin=role==='admin'||!role,restricted=!admin;
  const o = row.order;
  const create=row.training===false&&require('./v2Checkout').pathFor(row);
  const hidden=row.related?.buyer?.stopped||row.related?.buyer?.unavailable;
  const card=require('./orderCard'),d=o.details||{},a=amounts(o),buyer=buyerOf(row);
  const repeat=edit?.canRepeat??require('./orderActions').canRepeat(o.items);
  const actions=html`${create&&html`<a href="${create}">Создать заказ для клиента</a>
    ${uid&&html`<a href="/history/u${uid}">История клиента</a>`}
    ${role==='admin'&&html`<form method="post" action="/preview">${tokenField(token)}
      <input type="hidden" name="q" value="№ ${row.id}">
      <button class="quiet" name="action" value="search">Посмотреть кабинет клиента</button></form>`}
    ${repeat&&card.repeat(row.id)}`}`;
  const notices=html`
    ${row.removed && html`<p role="alert">Заказ недоступен. Показана последняя сохранённая копия.</p>`}
    ${admin&&documentState(row)&&html`<p role="alert">${documentState(row)} Проверьте документ перед обработкой.</p>`}
  `;
  const meta=html`${modeBadge(row.training)}${!restricted&&row.revision!=null&&html`<small>Версия ${edit?.local?edit.version:row.revision} · ${time(edit?.history?.[0]?.at||row.changedAt)}</small>`}`;
  const other=d.recipientOther||d.for_other,seeDetails=!hidden&&(!restricted||edit?.modifiedContent);
  const body=card.render({...info,phone:buyer.phone||info.phone,address:o.address||d.address||info.address,
    manager:info.manager||d.managerName,date:info.date||o.created_at},{
    staff:true,admin,snapshot,items:require('./actingCustomer').purchase(o).items,actions,edit,token,notices,meta,
    badges:admin&&auditBadge(row),prior:admin&&!hidden&&(row.events?.length||history.length)?log(row,history):'',
    unavailable:hidden,customer:[['Почта',!restricted&&buyer.email]],
    delivery:[['Получатель',seeDetails&&other&&(d.recipientName||d.name)],
      ['Контакт получателя',seeDetails&&other&&(d.recipientPhone||d.phone)],['Интервал',d.interval||d.slot]],
    instructions:seeDetails&&d.onecNotes,
    processing:[['Статус склада',o.warehouse_status&&label(statusNames,o.warehouse_status)],
      ['Маршрут',!hidden&&(d.route||d.delivery?.route)],['Заметка менеджера',!hidden&&!restricted&&o.manager_note]],
    goods:a?.goods,fee:a?.fee,price:[['Списано баллов',Number(o.points_used)?o.points_used:null],
      ['В том числе повторный выезд',number(d.redeliveryCents)?rub(d.redeliveryCents):null]],
    settlement:!restricted&&settlement(row),below:!restricted&&html`
      ${invoicePanel(original,history,diagnostic)}
      <details class="panel oc-diagnostics" ${(original.different||original.failed||original.pending)&&'open'}>
        <summary>Сверка с 1С</summary>
        ${comparison(original,edit?.local)}
      </details>
      ${row.training===true&&!edit&&experiment(row,token,error)}`
  });
  return frame('Карточка заказа',body,token,row.training===false,role);
}
function registerSummary(a){
  const info=require('./replay/archiveReview').stats(a);
  if(!info)return '';
  return html`<p>Частичная оплата в архиве · ${info.partial}. Переплата · ${info.extra}. Требуют разбора корректировок или сторно · ${info.adjustment}.</p>
    ${info.batches>0&&html`<p>Проверка документов 1С · ${info.done} из ${info.batches} групп. Движения проверены по ${info.read} заказам, остатки подтверждены по ${info.checked}.</p>
      ${info.failed>0&&html`<p role="alert">Не завершено групп · ${info.failed}.</p>`}`}`;
}
const trials={
  'SKU-01':'Цена применяется в заданной группе. Если цены нет, итог заказа определит менеджер.',
  'PAY-04':'Если после оплаты итог вырос на копейку, к доплате остаётся одна копейка. При уменьшении она учитывается как переплата.',
  'PAY-05':'После сверки неоплаченной попытки доступно одно продление. Повторное использование и поздняя оплата не открывают новую попытку.',
  'PAY-06':'Повтор одного идентификатора не удваивает платёж. Две операции на равную сумму с разными идентификаторами учтены раздельно.',
  'MSG-01':'Отправка на условную почту разрешена только после подтверждения адреса и выбора цели.',
  'MSG-02':'При ошибке Telegram повторяется только этот канал. При неизвестном результате повторная отправка не запущена.',
  'MSG-04':'Получатель может получить СМС о готовности. Ссылка на оплату ему недоступна и при ручной отправке.',
  'RET-03':'Для физической передачи нужна приёмка. Подтверждённая недостача не требует передачи товара. Сверх купленного принять нельзя.',
  'RET-05':'Проверены полное совпадение и недобор одной единицы. При недоборе засчитывается только подтверждённое количество.',
  'RET-07':'Два идентификатора одной операции соответствуют одной выплате. Противоречивые привязки отклонены.',
  'RET-08':'Спор и неполная выплата не дают закрыть обращение. После разрешения спора и полной выплаты закрытие доступно.'
};
function archiveTask(a,id,t){
  const v=a?.review,x=t.trial;
  const movements=(v?.movements||[]).filter(m=>id==='PAY-04'?m.state==='partial'||m.multiple:
    id==='PAY-06'?m.state==='extra'||m.multiple:id.startsWith('RET-')&&(m.returnDocument||m.adjustment));
  return html`${id==='SKU-01'&&(v?.prices||[]).map(p=>html`<p>${p.number} · строк с действующим видом цены в справочнике 1С · ${p.confirmed} из ${p.lines}. Привязка к группе V2 требует отдельного подтверждения.</p>`)}
    ${movements.slice(0,3).map(m=>html`<p>${m.number} · ${m.returnDocument?'Возврат в движениях 1С. Приёмка и выплата проверяются отдельно.':m.adjustment?'Корректировка в движениях 1С. Причина требует проверки.':
      html`Сумма ${rub(m.totalCents)}, зачтено ${rub(m.paidCents)}, ${m.dueCents<0?'переплата':'остаток'} ${rub(Math.abs(m.dueCents))}. Платёжных документов · ${m.operations.length}. Это не подтверждает отдельные списания банка.`}</p>`)}
    ${x&&html`<h3>Пример расчёта · ${x.number}</h3>
      <p>Заказ на ${rub(x.totalCents)}.${id==='SKU-01'?' Цена единицы в архиве · '+rub(x.priceCents)+'.':''}
      ${id.startsWith('RET-')?' Строка · '+x.qty+' шт. на '+rub(x.amountCents)+'.':''}</p>
      <p>Условия смоделированы в копии. ${trials[id]}</p>`}`;
}
function historyPanel(h){
  if(!h)return '';
  const a=h.archive;
  return html`<section class="panel" id="history"><h2>История 11 задач</h2>
    <p>Предыдущих версий · ${h.versions}. Событий сайта · ${h.events}. Попыток оплаты · ${h.attempts}.</p>
    ${a?.available?html`<p>Архив 1С на ${time(a.at)} · заказов ${a.scanned}, с расчётами ${a.settlements}. Для проверки отобрано ${a.sample.length}.</p>`:
      html`<p>${a?.failed?'Ошибка чтения архива 1С.':'В этом источнике нет доступного архива 1С.'}</p>`}
    ${(h.errors>0||h.priorInvalid>0)&&html`<p role="alert">Ошибок проверки · ${h.errors}. Не разобрано версий · ${h.priorInvalid}.</p>`}
    ${registerSummary(a)}
    <p>Раскройте задачу, чтобы увидеть примеры. Подсказки помогают искать документы. Результат моделирования не подтверждает, что событие произошло.</p>
    ${h.disputes.map(d=>html`<p><a href="${orderPath(d.id)}">Заказ № ${d.id}</a> · ${rub(d.order)}, счёт · ${rub(d.bill)}. Разница · ${rub(d.delta)}.</p>`)}
  </section>`;
}
function historyTask(h,id){
  const t=h?.tasks[id];
  if(!t)return '';
  const labels=require('./replay/history').historyLabels,a=h.archive;
  const example=x=>html`<p><a href="${orderPath(x.id)}">№ ${x.id}</a> · версия ${x.revision} · ${labels[x.code]}</p>`;
  return html`<h3>Заказы и их история</h3>
    <p>Заказов с фактами · ${t.facts}. Из них с расхождениями · ${t.conflicts}. Подсказок · ${t.cues}.</p>
    ${t.examples.length>0&&html`<b>Факты сайта</b>${t.examples.map(example)}`}
    ${t.candidates.length>0&&html`<b>Требуют подтверждения</b>${t.candidates.map(example)}`}
    ${a?.matched?.[id]>0&&html`<p>Подтверждено в архиве 1С · ${a.matched[id]} · ${a.numbers[id].join(', ')}</p>`}
    ${a?.hints?.[id]?.count>0&&html`<p>Подсказки архива · ${a.hints[id].count} · ${a.hints[id].numbers.join(', ')}</p>`}
    ${archiveTask(a,id,t)}
    <p>Проверки прошлых версий · ${t.priorRuns}. На архивных заказах · ${t.archiveRuns}.</p>`;
}
function financialDifferences(diffs=[],links){
  if(!diffs.length)return '';
  const current=diffs.filter(d=>!d.cancelled),cancelled=diffs.filter(d=>d.cancelled);
  const rows=items=>items.map(v=>html`<p>${links([v.id])} · Сайт ${rub(v.site)} · Заказ 1С ${rub(v.total)} · Счёт ${rub(v.bill)}
    ${Object.hasOwn(v,'printed')&&html` · Указание курьеру ${rub(v.printed)}`}</p>`);
  return html`<article class="integration"><h3>Суммы для сверки</h3>
    <p>До запроса оплаты сверьте поступления и актуальную сумму. Прочерк означает, что однозначной суммы нет.</p>
    ${current.length>0&&html`<h4>Действующие заказы · ${current.length}</h4>${rows(current)}`}
    ${cancelled.length>0&&html`<h4>Отменённые заказы · ${cancelled.length}</h4>
      <p>Деньги по этим заказам собирать нельзя. Если сумма осталась в указании курьеру, проверьте отмену доставки.</p>
      ${rows(cancelled)}`}
  </article>`;
}
function stockComparison(data,changes=[]){
  const label=require('../src/warehouseLabel');
  const {productUrl}=require('./catalogView');
  const grouped=Map.groupBy(changes,change=>change.id);
  return html`<p>Копия каталога · ${time(data.catalogAt)}. Снимок остатков на витрине · ${data.latest?time(data.latest):'нет данных'}.</p>
    ${(data.missing>0||data.partial>0)&&html`<p>Если по складу нет данных, на витрине показываем 0. В сверке такой ноль не учитываем.</p>`}
    ${changes.length>0&&html`<details><summary>Изменения по складам · ${changes.length}</summary>
      <p>Количество упаковок в копии каталога и на витрине. Снимки сделаны в разное время. Изменения могут быть связаны с продажами и поставками.</p>
      ${Array.from(grouped.values(),rows=>{
        const [p]=rows;
        return html`<p>${p.sku?html`<a href="${productUrl('breeder',p.id)}">Арт. ${p.sku} ${p.pack}</a>`:html`Фасовка № ${p.id}`}
          ${rows.map(v=>html`<br>${label(v.warehouse)} · ${v.before} → ${v.after} шт.`)}</p>`;
      })}
    </details>`}`;
}
function integrationPanel(r,links){
  if(!r.integrations)return '';
  const {aggregate,labels}=require('./replay/integrations');
  const m=aggregate(r.integrations,r.research?.archive);
  const {C03,C08,S10,E03,E11}=m.scenarios||{};
  const desc={
    C14:[['directory','Всего профилей сайта'],['subscriptions','Чатов в профилях сайта'],['bindings','Привязок Mini App на сайте'],['permitted','Из них с действующим правом входа'],['profiles','Профилей в выборке заказов'],['chats','Привязан чат'],['linked','Есть привязка Mini App'],['eligible','Действующее разрешение на вход'],['sent','Заказы с записью отправки']],
    E01:[['linked','Связаны с 1С'],['posted','Проведены'],['billed','Один действующий счёт без расхождений по документу'],['invoiceIssues','Проверить счёт'],['amountIssues','Расходится итог сайта и 1С'],['cancelledIssues','Расхождения после отмены'],['feeGap','Разница равна доставке'],['unread','Ожидают чтения']],
    E02:[['attempts','Операций в истории'],['confirmed','Заказов с подтверждением оплаты'],['pendingReview','Операций на проверке']],
    E04:[['blocked','Повторная оплата заблокирована при проверке'],['switched','Способ изменён'],['afterClosure','Подтверждение пришло после срока или отзыва'],['unresolved','Нет окончательного ответа']],
    E05:[['edits','С изменением состава или суммы в журнале'],['candidate','Можно передать на сверку перед правкой'],['blocked','Правка приостановлена']],
    E06:[['read','Прочитано записей доставки'],['printed','С указанием суммы'],['different','Требуют сверки суммы'],['cancelledInstruction','Указана сумма к сбору после отмены'],['settled','Указание после полного зачёта'],['changedBalance','Сумма отличается от остатка'],['nonCash','Сбор при безналичной предоплате'],['aboveTotal','Сбор больше суммы заказа'],['matchesBill','Спорная сумма совпала со счётом'],['matchesSite','Спорная сумма совпала с сайтом'],['malformed','Неоднозначная строка'],['unverified','Нет подтверждённого остатка'],['legacyAlert','Предупреждения на сайте']],
    E07:[['paid','С банковским подтверждением'],['credited','С подтверждённым зачётом в 1С'],['refunded','С возвратом по операции банка'],['received','Подтверждена приёмка'],['payout','Подтверждена выплата по единице'],['movements','Архивных заказов с проверкой движений'],['returns','Из них с документом возврата']],
    E08:[['selected','В выборке'],['assigned','Точка указана'],['confirmed','Подтверждены адрес и привязка'],['missing','Без назначенной точки'],['stale','Нужна новая версия документа']],
    E12:[['sampled','Фасовок в заказах'],['fresh','Есть данные последнего обновления'],['partial','Из них только по части складов'],['missing','Нет данных ни по одному складу'],['invalidCopy','Неполные данные в копии каталога']]
  };
  return html`<section class="panel" id="integrations"><h2>Проверка интеграций</h2>
    <p>Заказы сайта · ${r.scanned}. В каждой строке своя выборка. Проверяются копии и данные чтения 1С. Новые платежи, сообщения и изменения документов не отправляются.</p>
    <details class="panel"><summary>Пять сценариев · данные прежнего сайта</summary>
      <p>В этом отчёте доступны только исходные данные.</p>
      ${C03&&html`<p>C03 · Подтверждённых дополнительных телефонов · ${C03.extra}. Проверенных групп с дополнительным номером · ${C03.reviewed}. Группа сама по себе не даёт права на просмотр.</p>`}
      ${C08&&html`<p>C08 · Заявок на наборы · ${C08.requests}. Связаны с заказом · ${C08.linked}. Без документа выдача неизвестна.</p>`}
      ${S10&&html`<p>S10 · Акций · ${S10.offers}. Включены · ${S10.enabled}. С отдельным подарком · ${S10.gifts}. Неизвестный тип · ${S10.unknown}.</p>`}
      ${E03&&html`<p>E03 · Частичных зачётов с остатком · ${E03.partial}. С признаками, исключающими смену оплаты · ${E03.held}. Для разрешения смены требуется проверка каждого поступления.</p>`}
      ${E11&&html`<p>E11 · Адресов в книгах · ${E11.addresses}. С городом, улицей и цифрами в адресе · ${E11.populated}. Существование дома не проверялось.</p>`}
    </details>
    ${financialDifferences(r.integrations.diffs,links)}
    ${m.errors>0&&html`<p role="alert">Некоторые проверки не завершились · ${m.errors}</p>`}
    ${Object.entries(labels).map(([id,[title,info]])=>{
      const data=m.cards[id],row=r.integrations.cards[id],s=data.direct;
      return html`<article class="integration" data-integration="${id}">
        <h3>${id} · ${title}</h3><p>${info}</p>
        <p><b>${data.checked?html`${id==='E12'?'Проверено фасовок':'Проверено заказов'} · ${data.checked}`:
          data.readError?'Проверка не завершена':'Нет данных для проверки'}</b>
          ${data.review>0&&html` · <strong class="alert">Требуют сверки · ${data.review}</strong>`}</p>
        <p>${desc[id].map(([key,name])=>html`<span>${name} · ${data[key]||0}</span>`)}</p>
        ${id==='E12'&&stockComparison(data,r.integrations.changes)}
        ${s&&html`<p>Сверка с копией каталога. Регистры 1С · ${s.registers}. Товаров в выборке · ${s.products}. Сверено пар товара и склада · ${s.pairs}.
          Совпадений · ${s.matched}. Отличий · ${s.different}. Недостаточно данных · ${s.unknown}. Время снимков может различаться.</p>`}
        ${['E06','E08','E12'].includes(id)&&html`<p>${data.at?'Прямое чтение 1С · '+time(data.at):data.readError?'Прямое чтение не удалось':'Прямое чтение ожидается при наличии связей с 1С'}</p>`}
        ${row.alerts.length>0&&html`<p>Проверить · ${links(row.alerts)}</p>`}
        ${row.ids.some(n=>!row.alerts.includes(n))&&html`<p>Примеры · ${links([...new Set(row.ids)].filter(n=>!row.alerts.includes(n)))}</p>`}
      </article>`;
    })}</section>`;
}
function cjm({report:r,status,token,role,stock,snapshot}){
  const tasks=require('./replay/tasks');
  const title='Сверка CJM · 27 задач';
  const links=ids=>ids.map(id=>orderPath(id)&&html`<a href="${orderPath(id)}">№ ${id}</a> `);
  const refused=/^HTTP[45]\d{2}$/.test(stock?.last)?stock.last.slice(4):null;
  const intro=html`<div class="heading"><h1>${title}</h1>${modeBadge(status.training)}</div>
    ${role==='admin'&&(stock||snapshot)&&html`<section aria-label="Источники данных">
      <h2>Источники данных</h2>
      <p>Остатки и серии · ${stock?.at?time(stock.at)+' МСК':'нет снимка'}
        ${refused?html`<strong role="alert">Чтение регистров 1С отклонено (HTTP ${refused})</strong>`:
          !stock?.fresh&&html`<strong role="alert">Обновление не подтверждено</strong>`}</p>
      <p>Оптовый прайс · ${snapshot?.pricesAt?time(snapshot.pricesAt)+' МСК':'дата обновления в 1С не подтверждена'}</p>
      <p>Характеристики XML · ${snapshot?.xmlAt?time(snapshot.xmlAt)+' МСК':'дата неизвестна'}
        ${snapshot?.xmlSource==='seed'&&' · встроенная копия'}
        ${snapshot?.xmlSource==='cache'&&' · сохранённая копия'}</p>
    </section>`}`;
  if(!r)return frame(title,html`${intro}<p>Сверка ещё не готова. Обновите страницу после загрузки заказов.</p>`,token,status.training===false,role);
  const all=Object.entries(r.tasks);
  const examples=all.filter(([,v])=>v.observed>0).length;
  const issues=all.filter(([,v])=>v.conflicts>0).length;
  return frame(title,html`${intro}
    <p>Срез сайта · ${time(r.stamp)} · Документы 1С прочитаны для ${r.read} из ${r.scanned} заказов.</p>
    ${(!status.readOnly||!status.matched||r.stamp!==status.syncedAt)&&html`<p role="alert">Сверка устарела. Показан предыдущий срез.</p>`}
    ${integrationPanel(r,links)}
    <section class="stats" aria-label="Итоги сверки">
      <div>Заказов в срезе<strong>${r.scanned}</strong></div>
      <div>Задач с фактами<strong>${examples} из ${all.length}</strong></div>
      <div>Задач с расхождениями<strong class="${issues?'alert':''}">${issues}</strong></div>
    </section>
    <p>В столбце «Факты» указано число заказов с подходящими данными. В столбце «Проверки» указано число проверенных копий. Расчёт не подтверждает оплату, доставку сообщения или проведение документа.</p>
    ${r.errors>0&&html`<p role="alert">Есть ошибки выполнения. Затронутые проверки требуют повтора.</p>`}
    ${r.invalid>0&&html`<p role="alert">Не удалось восстановить состав или сумму у ${r.invalid} заказов. ${links(r.invalidRows)}</p>`}
    ${r.issues.blocked>0&&html`<section class="panel"><h2>Проверить перед оплатой</h2>
      <p>Заказов с возможной блокировкой · ${r.issues.blocked}. Повторно прочитано из 1С · ${r.issues.rechecked}.</p>
      ${Object.entries(r.issues.reasons).map(([name,n])=>html`<p>${require('./replay/evidence').reasons[name]} · ${n}</p>`)}
      <p>Сверка показывает возможные блокировки. Она не меняет статус оплаты и документы 1С.</p>
    </section>`}
    ${historyPanel(r.research)}
    <section class="panel cjm">
      <div class="cjm-line labels"><span>Задача</span><span>Факты</span><span>Проверки</span><span>Расхождения</span></div>
      ${all.map(([id,t])=>{
        const [name,meaning]=tasks[id],ex=r.examples[id];
        return html`<details class="cjm-row" data-task="${id}">
          <summary><span class="cjm-line">
            <span>${id} · ${name}</span><span><small>Факты</small>${t.observed}</span>
            <span><small>Проверки</small>${t.runs}</span>
            <span class="${t.conflicts||t.errors?'alert':''}"><small>Расхождения</small>${t.errors?'Ошибка':t.conflicts||(!t.observed?'—':'0')}</span>
          </span></summary>
          <p>${meaning}</p>${historyTask(r.research,id)}
          ${!t.observed&&html`<p>Подходящих фактов в срезе нет.</p>`}
          ${ex.issues.length>0&&html`<p>Проверить вручную · ${links(ex.issues)}</p>`}
          ${ex.seen.length>0&&html`<p>Примеры · ${links(ex.seen)}</p>`}
          ${id==='CUT-02'&&html`<p>${r.matched?'Число заказов и сумма совпадают.':'Не удалось подтвердить итоги среза.'}</p>`}
          ${id==='CUT-04'&&html`<p>${r.recovered?'Восстановлено ключей без повторов · '+r.keys:'Восстановление не подтверждено.'}</p>`}
        </details>`
      })}
    </section>
    <p>Состояние заказов могло измениться с момента сверки.</p>`,token,status.training===false,role);
}
function currentSection(title,active,role){
  if(title.startsWith('Задачи'))return 'tasks';
  if(title.startsWith('Настройки')||title==='Мой питомец'||title==='Мой питомник')return roles.shopper(role)?'account':'profile';
  if(title==='Заказы отдела'&&role==='admin')return 'team';
  return active;
}
// Cross the template boundary only for the escaped, shared checkout partial.
const customerSections=(settings,points,values)=>new Markup(String(
  require('../src/deskForm').customerSections(settings,points,values)));
const helpers={html,favicon,phoneMask,customerSections,frame,rub,time,orderStage,statusNames,header,nav,icon,tokenField,auditBadge,buyerOf};
function catalog(options){
  const {token,canCreate,role,catalogNonce}=options;
  const storefront=require('./storefront');
  const content=storefront.render(options);
  const embedded=storefront.hasShopHeader(options);
  return frame(storefront.pageTitle(options),html`<div id="ll-catalog">${content}</div>`,token,canCreate,role,undefined,options.favoritesPage?'favorites':'catalog',
    catalogNonce&&html`<script nonce="${catalogNonce}">document.documentElement.classList.add('dc-init');
      setTimeout(()=>document.documentElement.classList.remove('dc-init'),4000)</script>
      ${roles.shopper(role)&&require('./shopCity').client(catalogNonce)}
      ${require('./uiAssets').scripts('/catalogPage.js',catalogNonce)}
      <script defer src="/catalogClient.js" nonce="${catalogNonce}"></script>`,embedded);
}
function logisticsFrame(title,body,token){
  return frame(title,new Markup(body),token,true,'admin',undefined,'account');
}
module.exports = {logisticsFrame,login,list,detail,cjm,catalog,helpers,html,frame,chooser};
