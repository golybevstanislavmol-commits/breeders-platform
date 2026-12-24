const { html, rub } = require('./html');
const utPayment = require('./utPaymentView');
const { ORDER_STATUS } = require('./views');
const { iso, day } = require('./analytics');
const { outcomes, labels } = require('./analyticsViews');
const { customerHistory, text } = require('./deskData');
const products = require('./orderProducts');
const { composeAddress } = require('./checkout');
const { cents } = require('./money');
const { isLead, currentStaff, eligible, teamView, ownerFilter, alternateBuyer } = require('./department');

const date = d => d.split('-').reverse().join('.');
const pageSize = 25;
const {fold,display} = require('./services/clientLabels');

// An archive contact and the guest attached to it have a single owner, by c<id>.
function contacts() {
  return `WITH latest AS (
  SELECT DISTINCT ON(subject) id,subject,manager,result
  FROM analytics_actions a ORDER BY subject,id DESC
), buyers AS (
  SELECT 'u'||u.id AS subject, CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END AS phone,
    u.name,u.kennel,u.city
  FROM users u WHERE NOT u.is_admin AND u.role='breeder' AND u.desk_contact_id IS NULL
  UNION ALL
  SELECT 'c'||c.id,c.phone,coalesce(nullif(trim(c.display_name),''),trim(g.name),''),coalesce(nullif(trim(c.kennel),''),g.kennel,''),coalesce(c.city,g.city)
  FROM archive_contacts c LEFT JOIN users g ON g.desk_contact_id=c.id AND g.desk_guest
  WHERE c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect)
), assigned AS (
  SELECT b.*,coalesce(l.id,0) id,l.result,l.manager,staff.name AS owner
  FROM buyers b LEFT JOIN latest l ON l.subject=b.subject
  LEFT JOIN users staff ON staff.id=l.manager
  WHERE ${currentStaff} AND ${eligible('b.subject','l.manager')}
)`;
}

function params(query,user) {
  const page = Math.max(1,Math.min(100000,parseInt(query.page,10)||1));
  const q = text(query.q), lead = isLead(user), team = teamView(user,query);
  // Одного фильтра по сотруднику или префикса +79 для поиска по отделу недостаточно.
  const needsSearch = team && !lead && (q.match(/\p{L}/gu)||[]).length<2 && q.replace(/\D/g,'').length<4;
  return { page:needsSearch?1:page, q, lead, team, needsSearch, owner:ownerFilter(user,query) };
}

function href({page,q,team,owner}, subject, history=1) {
  const search = new URLSearchParams();
  if (team) search.set('team','1');
  if (team && owner) search.set('owner',owner);
  if (q) search.set('q',q);
  if (page>1) search.set('page',page);
  if (history>1) search.set('history',history);
  return '/manager' + (subject?'/'+subject:'') + (search.size?'?'+search:'');
}

async function list(db,user,query,key=null) {
  const state = params(query,user);
  const digits = require('./input').phoneSearch(state.q) || '';
  const extra = /^7?\d{10}$/.test(digits) ? ' OR subject='+alternateBuyer('$3') : '';
  // Область доступа к карточке не зависит от фильтров списка.
  const {rows:[data]} = await db.query(`${contacts()}, matching AS (
    SELECT * FROM assigned
    WHERE NOT $7::boolean AND ($6='' OR coalesce(manager::text,'free')=$6)
      AND ($2='' OR strpos(${fold("concat_ws(' ',name,kennel,city)")},$2)>0
      OR ($3<>'' AND strpos(phone,$3)>0)${extra})
  )
  SELECT count(*)::int AS all,
    (SELECT count(*)::int FROM assigned WHERE manager IS NULL) AS free,
    ARRAY(SELECT row_to_json(s) FROM (
      SELECT u.id,u.name,count(p.subject)::int AS clients
      FROM users u LEFT JOIN assigned p ON p.manager=u.id
      WHERE u.role IN ('manager','lead_manager') AND NOT u.is_admin AND NOT u.desk_guest
      GROUP BY u.id ORDER BY u.name,u.id
    ) s) AS staff,
    (SELECT row_to_json(a) FROM assigned a WHERE subject=$4) AS selected,
    ARRAY(SELECT row_to_json(s) FROM matching s
      ORDER BY nullif(name,'') NULLS LAST, subject LIMIT ${pageSize} OFFSET $5) AS rows
  FROM matching`,[user.id??user,state.q.toLowerCase().replaceAll('ё','е'),digits,key,
    (state.page-1)*pageSize,state.team?state.owner:String(user.id??user),state.needsSearch]);
  return { ...state,...data,rows:data.rows.map(display),selected:data.selected&&display(data.selected),pages:Math.ceil(data.all/pageSize),
    teamOrder:state.team || data.selected?.manager!==user.id, viewerId:user.id };
}

async function profile(db,user,contact,query) {
  const history = Math.max(1,Math.min(100000,parseInt(query.history,10)||1));
  const [orders,actions,stats,addresses] = await Promise.all([
    customerHistory(db,user,contact,history),
    db.query(`SELECT a.result,a.owner_change,a.created,a.note,u.name AS owner FROM analytics_actions a
      JOIN users u ON u.id=a.manager
      WHERE a.subject=$1 AND (a.owner_change OR a.result<>'assigned') AND u.role IN ('manager','lead_manager') AND NOT u.is_admin AND NOT u.desk_guest
      ORDER BY a.id DESC LIMIT 30`, [contact.subject]),
    // The daily snapshot can predate today's reassignment. Hide aggregate
    // figures if a contributing archived contact is no longer in scope.
    db.query(`SELECT info - 'sales' AS client
      FROM jsonb_array_elements((SELECT summary->'clients' FROM analytics_daily ORDER BY day DESC LIMIT 1)) info
      WHERE info->>'key'=$1 AND NOT EXISTS (
        SELECT FROM verified_phones v JOIN archive_contacts c ON c.phone=v.phone
        LEFT JOIN LATERAL (SELECT manager FROM analytics_actions WHERE subject='c'||c.id ORDER BY id DESC LIMIT 1) l ON true
        WHERE 'u'||v.uid=$1 AND (c.disposition<>'customer' OR
          (${eligible("('c'||c.id)",'l.manager')}) IS NOT TRUE)
      ) LIMIT 1`, [contact.subject]),
    contact.result==='stop' ? [] : require('./services/clientAddresses').list(db,contact.subject),
  ]);
  const visible=orders.slice(0,10);
  const links=await products.resolve(db,visible.filter(o=>!o.archived).flatMap(o=>o.items),
    visible.filter(o=>o.archived).flatMap(o=>o.items));
  return { orders, links, history, actions:actions.rows, stats:stats.rows[0]?.client, addresses };
}

const clientStyles = html`<link rel="stylesheet" href="/managerClients.css?v=4">`;
const styles = html`<link rel="stylesheet" href="/desk.css?v=14">${clientStyles}`;
const name = a => a.name||'Контакт № '+a.subject.slice(1);

function rows(data) {
  return html`<section class="ds-orders mc-rows" aria-label="Клиенты">
    ${data.rows.map(a=>html`<a id="mc-${a.subject}" class="mc-row" href="${href(data,a.subject)}"
      aria-current="${data.selected?.subject===a.subject?'page':'false'}">
      <b>${name(a)} →</b>
      ${[a.kennelNames?.join(' · ')||a.kennel,a.city].filter(Boolean).join(' · ')}
      ${a.result==='stop'&&html`<small class="ds-warn">Не связываться</small>`}
      <small>${a.phone}</small>
      ${data.team&&html`<small class="${!a.manager&&'ds-attention'}">${a.owner?'Ответственный · '+a.owner:'Без ответственного'}</small>`}
    </a>`)}
  </section>`;
}

function scope(data) {
  const reset = { ...data,page:1,owner:'' };
  return html`<nav class="ds-filters mc-filters" aria-label="Область работы">
    <a href="${href({...reset,team:false})}" aria-current="${!data.team?'page':'false'}">Мои</a>
    <a href="${href({...reset,team:true})}" aria-current="${data.team&&data.owner!=='free'?'page':'false'}">Весь отдел</a>
    <a href="${href({team:true,owner:'free'})}" aria-current="${data.owner==='free'?'page':'false'}">
      Без ответственного <b>${data.free}</b></a>
  </nav>`;
}

function summary(data) {
  return html`<details class="mc-summary ds-orders"><summary>Загрузка менеджеров</summary>
    <div class="mc-staff mc-labels"><span>Сотрудник</span><span>Клиенты</span></div>
    ${data.staff.map(m=>html`<div class="mc-staff"><b>${m.name}</b>
      <a href="${href({team:true,owner:m.id})}" aria-label="${m.name+' · Клиенты · '+m.clients}">${m.clients}</a>
    </div>`)}
  </details>`;
}

function directory(data) {
  const title = data.team?'Клиенты отдела':'Мои клиенты';
  const teamQuery = data.team?'?team=1'+(data.owner?'&owner='+data.owner:''):'';
  return html`${styles}<div class="desk mc">
    <nav class="ds-nav"><a href="/manager/orders${teamQuery}">← Заказы магазина</a>
      <a href="/manager/orders/archive">Архив заказов</a></nav>
    <div class="ds-head"><h1>${title}</h1>
      <a class="ds-btn" href="/manager/orders/new${data.team?'?team=1':''}">＋ Создать заказ</a></div>
    ${scope(data)}
    ${data.team&&data.lead&&summary(data)}
    <form class="ds-search mc-search" method="get" action="/manager" autocomplete="off">
      ${data.team&&html`<input type="hidden" name="team" value="1">
        <select name="owner" aria-label="Ответственный менеджер">
          <option value="">Весь отдел</option>
          <option value="free" ${data.owner==='free'&&'selected'}>Без ответственного</option>
          ${data.staff.map(m=>html`<option value="${m.id}" ${data.owner===String(m.id)&&'selected'}>${m.name}</option>`)}
        </select>`}
      <input type="search" aria-label="Поиск клиента" name="q" value="${data.q}" maxlength="100" placeholder="Имя, телефон или питомник"
        ${data.team&&!data.lead&&html`required minlength="2"`} ${data.needsSearch&&html`aria-describedby="mc-search-help"`}>
      <button class="ds-btn">Найти</button>
      ${(data.q||data.owner)&&html`<a href="${href({...data,page:1,q:'',owner:''})}">Сбросить</a>`}
    </form>
    ${data.needsSearch?html`<p class="ds-tip" id="mc-search-help">Введите минимум 2 буквы или 4 цифры для поиска по отделу.</p>`
      :data.rows.length?rows(data):html`<section class="ds-box ds-empty">
      <h2>${data.q?'Совпадений нет':data.owner==='free'?'Все клиенты распределены':'Закреплённых клиентов пока нет'}</h2>
      ${data.lead?html`<a href="${href({team:true})}">Показать всех клиентов</a>`
        :!data.team&&html`<a href="${href({team:true,q:data.q})}">Искать по отделу</a>`}
    </section>`}
    ${(data.page>1||data.pages>1)&&html`<nav class="ds-pages" aria-label="Страницы">
      ${data.page>1&&html`<a href="${href({...data,page:data.page-1})}">← Назад</a>`}
      ${data.page<=data.pages&&html`<span>${data.page} из ${data.pages}</span>`}
      ${data.page<data.pages&&html`<a href="${href({...data,page:data.page+1})}">Дальше →</a>`}
    </nav>`}
  </div>`;
}

function contactControls(a,{lead,staff,assign},csrf) {
  const title=a.manager?'Сменить ответственного':'Назначить ответственного';
  const fields=html`<input type="hidden" name="token" value="${csrf}"><input type="hidden" name="last" value="${a.id}">`;
  const picker=lead&&html`<label>Ответственный менеджер<select name="manager" required>
    <option value="">Выберите сотрудника</option>
    ${staff.map(m=>html`<option value="${m.id}" ${m.id===a.manager&&'selected'}>${m.name}</option>`)}
  </select></label>`;
  const owner=lead&&html`<details class="mc-action" id="responsible" ${(!a.manager||assign)&&'open'}><summary>${title}</summary>
    <form method="post" class="ds-controls">
      ${fields}<input type="hidden" name="intent" value="owner">
      ${picker}
      <small>${a.result==='stop'?'Запрет на связь сохранится.':'Клиент и его заказы перейдут выбранному менеджеру.'}</small>
      <button class="ds-btn">${a.manager?'Передать клиента':'Назначить'}</button>
    </form>
  </details>`;
  if (a.result==='stop') return owner;
  if (!a.manager) return owner;
  return html`${owner}
  <details class="mc-action"><summary>Записать результат разговора</summary>
    <form method="post" class="ds-controls">
      ${fields}<input type="hidden" name="intent" value="contact">
      ${lead&&html`<input type="hidden" name="manager" value="${a.manager}">`}
      <label>Результат<select name="result">
        ${Object.entries(outcomes).filter(([k])=>k!=='assigned').map(([k,label])=>html`<option value="${k}">${label}</option>`)}
      </select></label>
      <label>Заметка о разговоре<textarea name="note" rows="2" maxlength="300"></textarea></label>
      <small>Снять отметку «Не связываться» сможет только администратор.</small>
      <button class="ds-btn">Сохранить результат</button>
    </form>
  </details>`;
}

function purchase(o,subject,team,links) {
  const unknown = o.method==='courier' && o.fee==null;
  const amount = (cents(o.total)-o.points_used*100+cents(o.fee||0))/100;
  const total = /руб|rub/i.test(o.currency)?rub(amount):amount.toLocaleString('ru-RU')+' '+o.currency;
  return html`<article class="mc-order">
    <div class="ds-pair">
      <div class="mc-id">
        ${!o.archived&&html`<a href="/manager/orders/${o.id}${team?'?team=1':''}">№ ${o.id} →</a>`}
        ${o.archived ? html`<a href="/manager/orders/archive/${o.id}?subject=${subject}">1С № ${o.num} →</a>` : o.num&&html`<b>1С № ${o.num}</b>`}
        ${o.archived&&html`<span>${o.status} · ${o.posted?'Проведён':'Не проведён'}</span>`}
        ${!o.archived&&html`<span class="ds-state ds-${o.status}">${ORDER_STATUS[o.status]}</span>`}
      </div>
      <b>${total}</b>
    </div>
    ${utPayment.render(o,{archive:o.archived})}
    <div>${o.items.map(i=>html`<div>${products.title(i,links?.get(i))} × ${o.archived&&i.pack>0?i.pack:i.qty}${i.cancelled?' · Отменено':''}</div>`)}</div>
    <div class="ds-pair">
      <small>${o.archived?'Архив 1С':o.by_staff?'Менеджер':'Сайт'} · ${o.stamp} МСК${unknown?' · без доставки':''}</small>
      ${o.can_repeat&&html`<a class="ds-repeat" href="/manager/orders/new?repeat=${o.archived?'a':''}${o.id}&subject=${subject}${team?'&team=1':''}">Повторить и изменить</a>`}
    </div>
  </article>`;
}

function addressBook(addresses,adminSubject) {
  if (!addresses?.length) return '';
  const list = rows => html`<ul>${rows.map(a=>html`<li>
    ${a.label&&html`<b>${a.label}</b>`}
    <span>${composeAddress(a)}</span>
    ${a.day&&html`<small>Последний заказ на этот адрес · ${a.day}</small>`}
  </li>`)}</ul>`;
  return html`${adminSubject&&clientStyles}
    <section class="mc-addresses${adminSubject?' panel':''}" aria-labelledby="mc-address-title">
      <div class="mc-address-head">
        <h2 id="mc-address-title">Адреса доставки · ${addresses.length}</h2>
        ${adminSubject&&html`<a class="btn small ghost" href="/admin/desk/new?subject=${adminSubject}">Оформить заказ</a>`}
      </div>
      <p class="muted">Перед отправкой уточните адрес у клиента.</p>
      ${list(addresses.slice(0,2))}
      ${addresses.length>2&&html`<details><summary>Другие адреса · ${addresses.length-2}</summary>
        ${list(addresses.slice(2))}</details>`}
    </section>`;
}

function card(data,{orders,links,history,actions,stats,addresses},csrf) {
  const a=data.selected, back=data.rows.find(r=>r.subject===a.subject)||data.rows[0];
  const ordersLink = h => href(data,a.subject,h)+'#mc-orders';
  return html`${styles}<div class="desk mc">
    <nav class="ds-nav">
      <a href="${href(data)}${back?'#mc-'+back.subject:''}">← Клиенты</a>
    </nav>
    <div class="mc-layout">
      <aside>${data.rows.length?rows(data):html`<a href="${href({team:data.team})}">${data.team&&!data.lead?'Поиск по отделу':'Все клиенты'} →</a>`}</aside>
      <section class="ds-box">
        <div class="ds-pair mc-top">
          <div><h1>${name(a)}</h1><small>${[a.kennelNames?.join(' · ')||a.kennel,a.city].filter(Boolean).join(' · ')}</small>
            ${a.result==='stop'?html`<span>${a.phone}</span><small class="ds-warn">Не связываться</small>`:html`<a href="tel:${a.phone}">${a.phone}</a>`}</div>
          <a class="ds-btn ds-soft" href="/manager/orders/new?subject=${a.subject}${data.teamOrder?'&team=1':''}">Оформить заказ</a>
        </div>
        <details class="mc-action"><summary>Изменить имя</summary>
          <form method="post" class="mc-rename" action="${href(data,a.subject+'/name',history)}">
            <input type="hidden" name="token" value="${csrf}">
            <input type="hidden" name="version" value="${data.nameVersion}">
            <label>Имя клиента<input type="text" name="name" value="${a.name||''}" maxlength="100" required autocomplete="off"></label>
            <button type="submit" class="ds-btn">Сохранить имя</button>
          </form>
        </details>
        <details class="mc-action"><summary>${!a.kennelNames?.length?'Добавить питомник':a.kennelNames.length===1?'Изменить питомник':'Изменить питомники'}</summary>
          <form method="post" class="mc-kennels" action="${href(data,a.subject+'/kennels',history)}">
            <input type="hidden" name="token" value="${csrf}">
            <input type="hidden" name="version" value="${data.kennelVersion}">
            <label>Название питомника<input type="text" name="kennel_names" value="${a.kennelNames?.join('; ')||''}" maxlength="150" required autocomplete="off" aria-describedby="mc-kennel-help"></label>
            <small id="mc-kennel-help">Несколько названий разделяйте точкой с запятой. Всего до 150 символов.</small>
            <button type="submit" class="ds-btn">Сохранить</button>
          </form>
        </details>
        <details class="mc-action"><summary>Данные клиента</summary>
          <form method="post" class="mc-profile" action="${href(data,a.subject+'/profile',history)}" autocomplete="off">
            <input type="hidden" name="token" value="${csrf}">
            <input type="hidden" name="version" value="${data.profileVersion}">
            <label>Город<input type="text" name="city" value="${data.fields.city||''}" maxlength="100"></label>
            <label>Адрес в профиле<textarea name="address" rows="2" maxlength="500" aria-describedby="mc-address-help">${data.fields.address||''}</textarea></label>
            <small id="mc-address-help">Изменения не затронут адреса в оформленных заказах.</small>
            <label>Породы<input type="text" name="breeds" value="${data.fields.breeds||''}" maxlength="200"></label>
            <label>Электронная почта<input type="email" name="email" value="${data.fields.email||''}" maxlength="200"></label>
            <button type="submit" class="ds-btn">Сохранить данные</button>
          </form>
        </details>
        ${a.result!=='stop'&&addressBook(addresses)}
        <h2>${a.manager?'Ответственный · '+a.owner:'Без ответственного'}</h2>
        ${(data.lead || data.viewerId===a.manager) && contactControls(a,data,csrf)}
        ${actions.length>0&&html`<details><summary>История контактов отдела</summary>
          ${actions.map(x=>html`<div class="ds-event"><b>${date(iso(day(+x.created)))} · ${x.owner_change?labels.owner:labels[x.result]}</b>
            <small>Ответственный · ${x.owner}</small>
            ${x.note&&(!x.owner_change||x.result==='owner')&&html`<p>${x.note}</p>`}</div>`)}
        </details>`}
        ${stats&&html`<details><summary>Статистика покупок</summary>
          <p>Последняя закупка · ${date(iso(stats.last))} · интервал ${stats.cycle??'—'} дн.</p>
          <p>В среднем за 30 дней · ${rub(Math.round(stats.rub))} · ≈ ${stats.kg.toFixed(1)} кг</p>
          <p>${stats.brands.map(x=>x[0]).join(' · ')}</p></details>`}
        <div class="ds-pair mc-heading" id="mc-orders"><h2>История заказов</h2>
          <a href="/manager/orders?view=all&subject=${a.subject}${data.teamOrder?'&team=1':''}">Заказы клиента →</a></div>
        ${!orders.length&&html`<p>Здесь пока нет заказов.</p>`}
        ${orders.slice(0,10).map(o=>purchase(o,a.subject,data.teamOrder,links))}
        ${(history>1||orders.length>10)&&html`<nav class="ds-pages" aria-label="История заказов">
          ${history>1&&html`<a href="${ordersLink(history-1)}">← Новее</a>`}
          ${orders.length>10&&html`<a href="${ordersLink(history+1)}">Старше →</a>`}</nav>`}
      </section>
    </div>
  </div>`;
}

module.exports = { list, profile, params, href, directory, card, addressBook };
