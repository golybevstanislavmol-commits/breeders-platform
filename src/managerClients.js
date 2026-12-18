const { html, rub } = require('./html');
const { ORDER_STATUS } = require('./views');
const { iso, day, actionResult } = require('./analytics');
const { outcomes, labels } = require('./analyticsViews');
const { customerHistory, text } = require('./deskData');
const { composeAddress } = require('./checkout');
const { cents } = require('./money');
const { isLead, eligible, teamView, ownerFilter } = require('./department');

const today = () => iso(day(Date.now()));
const date = d => d.split('-').reverse().join('.');
const filters = { tasks: 'Все задачи', today: 'Сегодня и просрочено', later: 'Позже', undated: 'Без даты' };
const pageSize = 25;

// An archive contact and the guest attached to it have a single owner, by c<id>.
function contacts(lead) {
  return `WITH latest AS (
  SELECT DISTINCT ON(subject) id,subject,manager,${actionResult} AS result,note,due
  FROM analytics_actions a ORDER BY subject,id DESC
), buyers AS (
  SELECT 'u'||u.id AS subject, CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END AS phone,
    u.name,u.kennel,u.city
  FROM users u WHERE NOT u.is_admin AND u.role='breeder' AND u.desk_contact_id IS NULL
  UNION ALL
  SELECT 'c'||c.id,c.phone,coalesce(nullif(c.display_name,''),g.name,''),c.kennel,g.city
  FROM archive_contacts c LEFT JOIN users g ON g.desk_contact_id=c.id AND g.desk_guest
  WHERE c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect)
), assigned AS (
  SELECT b.*,coalesce(l.id,0) id,l.result,l.note,l.manager,staff.name AS owner,
    CASE WHEN l.result NOT IN ('stop','closed','returned') THEN l.due END AS due
  FROM buyers b LEFT JOIN latest l ON l.subject=b.subject
  LEFT JOIN users staff ON staff.id=l.manager
  WHERE ${lead ? `EXISTS(SELECT FROM users viewer WHERE viewer.id=$1 AND viewer.role='lead_manager' AND NOT viewer.is_admin)
    AND ${eligible('b.subject','l.manager')}` :
    "l.manager=$1 AND staff.role IN ('manager','lead_manager') AND NOT staff.is_admin"}
)`;
}

async function dueCount(db, user, team=false) {
  const department = team && isLead(user);
  return (await db.query(`${contacts(department)} SELECT count(*)::int AS n FROM assigned WHERE due <= $2`,
    [user.id??user,today()])).rows[0].n;
}

function params(query,user) {
  const view = typeof query.view === 'string' && Object.hasOwn(filters,query.view) ? query.view : 'all';
  const page = Math.max(1,Math.min(100000,parseInt(query.page,10)||1));
  return { view, page, q:text(query.q), lead:isLead(user), team:teamView(user,query), owner:ownerFilter(user,query) };
}

function href({view,page,q,team,owner}, subject, history=1) {
  const search = new URLSearchParams();
  if (team) search.set('team','1');
  if (team && owner) search.set('owner',owner);
  if (view!=='all') search.set('view',view);
  if (q) search.set('q',q);
  if (page>1) search.set('page',page);
  if (history>1) search.set('history',history);
  return '/manager' + (subject?'/'+subject:'') + (search.size?'?'+search:'');
}

async function list(db,user,query,key=null) {
  const state = params(query,user), now = today();
  const digits = /^[+\d ().-]+$/.test(state.q) ? state.q.replace(/\D/g,'').replace(/^8(?=\d{10}$)/,'7') : '';
  // Только явная открытая задача попадает в «Без даты». Закреплённый
  // клиент без задачи остаётся в справочнике.
  // Card access is checked against the whole allowed area. Filtering the list
  // to a colleague must neither grant nor remove access to a direct link.
  const {rows:[data]} = await db.query(`${contacts(state.lead)}, periods AS (
    SELECT *,CASE WHEN due<=$2 THEN 'today' WHEN due>$2 THEN 'later'
      WHEN result='assigned' THEN 'undated' END AS period
    FROM assigned
  ), matching AS (
    SELECT * FROM periods
    WHERE ($8='' OR coalesce(manager::text,'free')=$8)
      AND ($3='' OR strpos(translate(lower(concat_ws(' ',name,kennel,city)),
      'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё','абвгдеежзийклмнопрстуфхцчшщъыьэюяе'),$3)>0
      OR ($4<>'' AND strpos(phone,$4)>0))
  ), shown AS (
    SELECT * FROM matching WHERE $5='all' OR period=$5 OR ($5='tasks' AND period IS NOT NULL)
  )
  SELECT count(*)::int AS all,count(period)::int AS tasks,
    count(*) FILTER(WHERE period='today')::int AS today,
    count(*) FILTER(WHERE period='later')::int AS later,
    count(*) FILTER(WHERE period='undated')::int AS undated,
    ${state.lead ? `
    (SELECT count(*)::int FROM assigned WHERE manager IS NULL) AS free,
    ARRAY(SELECT row_to_json(s) FROM (
      SELECT u.id,u.name,count(p.subject)::int AS clients,count(p.period)::int AS tasks,
        count(*) FILTER(WHERE p.period='today')::int AS today
      FROM users u LEFT JOIN periods p ON p.manager=u.id
      WHERE u.role IN ('manager','lead_manager') AND NOT u.is_admin AND NOT u.desk_guest
      GROUP BY u.id ORDER BY u.name,u.id
    ) s) AS staff,` : ''}
    (SELECT row_to_json(a) FROM assigned a WHERE subject=$6) AS selected,
    ARRAY(SELECT row_to_json(s) FROM shown s
      ORDER BY CASE WHEN $5<>'all' THEN due END NULLS LAST, name, subject
      LIMIT ${pageSize} OFFSET $7) AS rows
  FROM matching`,[user.id??user,now,state.q.toLowerCase().replaceAll('ё','е'),digits,state.view,key,
    (state.page-1)*pageSize,state.team?state.owner:String(user.id??user)]);
  return { ...state,...data,now,pages:Math.ceil(data[state.view]/pageSize),
    teamOrder:state.team || (state.lead && data.selected?.manager!==user.id) };
}

async function profile(db,user,contact,query) {
  const history = Math.max(1,Math.min(100000,parseInt(query.history,10)||1));
  const [orders,actions,stats,addresses] = await Promise.all([
    customerHistory(db,user,contact,history),
    db.query(`SELECT ${actionResult} AS result,a.owner_change,a.created,a.note,a.due::text,u.name AS owner FROM analytics_actions a
      JOIN users u ON u.id=a.manager
      WHERE a.subject=$1 AND (a.manager=$2 OR ($3 AND u.role IN ('manager','lead_manager') AND NOT u.is_admin))
      ORDER BY a.id DESC LIMIT 30`, [contact.subject,user.id,isLead(user)]),
    // The daily snapshot can predate today's reassignment. Hide aggregate
    // figures if a contributing archived contact is no longer in scope.
    db.query(`SELECT info - 'sales' AS client
      FROM jsonb_array_elements((SELECT summary->'clients' FROM analytics_daily ORDER BY day DESC LIMIT 1)) info
      WHERE info->>'key'=$1 AND NOT EXISTS (
        SELECT FROM verified_phones v JOIN archive_contacts c ON c.phone=v.phone
        LEFT JOIN LATERAL (SELECT manager FROM analytics_actions WHERE subject='c'||c.id ORDER BY id DESC LIMIT 1) l ON true
        WHERE 'u'||v.uid=$1 AND (c.disposition<>'customer' OR
          ${isLead(user) ? `(${eligible("('c'||c.id)",'l.manager')}) IS NOT TRUE` : '$2<>l.manager'})
      ) LIMIT 1`, isLead(user) ? [contact.subject] : [contact.subject,user.id]),
    contact.result==='stop' ? [] : require('./services/clientAddresses').list(db,contact.subject),
  ]);
  return { orders, history, actions:actions.rows, stats:stats.rows[0]?.client, addresses };
}

const clientStyles = html`<link rel="stylesheet" href="/managerClients.css?v=3">`;
const styles = html`<link rel="stylesheet" href="/desk.css?v=3">${clientStyles}`;
const masked = phone => '+7 ··· ··· ' + phone.slice(-4,-2) + ' ' + phone.slice(-2);
const when = (due,now) => due===now?'Сегодня':due<now?'Просрочено · '+date(due):date(due);
const name = a => a.name||'Контакт № '+a.subject.slice(1);

function rows(data) {
  return html`<section class="ds-orders mc-rows" aria-label="${data.view==='all'?'Клиенты':'Задачи'}">
    ${data.rows.map(a=>html`<a id="mc-${a.subject}" class="mc-row" href="${href(data,a.subject)}"
      aria-current="${data.selected?.subject===a.subject?'page':'false'}">
      <span class="ds-pair"><b>${name(a)} →</b>
      ${a.due?html`<small class="${a.due<data.now?'ds-warn':''}">${when(a.due,data.now)}</small>`:
        data.view!=='all' && html`<small>Без даты</small>`}</span>
      ${[a.kennel,a.city].filter(Boolean).join(' · ')}
      <small class="${a.result==='stop'?'ds-warn':''}">${a.result==='stop'?'Не связываться':masked(a.phone)}</small>
      ${data.team&&html`<small class="${!a.manager&&'ds-attention'}">${a.owner?'Ответственный · '+a.owner:'Без ответственного'}</small>`}
      ${a.note?html`<span class="mc-note">${a.note}</span>`:data.view!=='all' && html`<span>${outcomes[a.result]}</span>`}
    </a>`)}
  </section>`;
}

function scope(data) {
  const reset = { ...data,page:1,owner:'' };
  return html`<nav class="ds-filters mc-filters" aria-label="Область работы">
    <a href="${href({...reset,team:false})}" aria-current="${!data.team?'page':'false'}">Мои</a>
    <a href="${href({...reset,team:true})}" aria-current="${data.team&&data.owner!=='free'?'page':'false'}">Весь отдел</a>
    <a href="${href({team:true,view:'all',owner:'free'})}" aria-current="${data.owner==='free'?'page':'false'}">
      Без ответственного <b>${data.free}</b></a>
  </nav>`;
}

function summary(data) {
  return html`<details class="mc-summary ds-orders"><summary>Загрузка менеджеров</summary>
    <div class="mc-staff mc-labels"><span>Сотрудник</span><span>Клиенты</span><span>Задачи</span><span>На сегодня и просрочено</span></div>
    ${data.staff.map(m=>html`<div class="mc-staff"><b>${m.name}</b>
      ${[['all','Клиенты',m.clients],['tasks','Задачи',m.tasks],['today','На сегодня и просрочено',m.today]].map(([view,label,n])=>html`
        <a href="${href({team:true,owner:m.id,view})}" aria-label="${m.name+' · '+label+' · '+n}">
          <span>${label}</span> ${n}</a>`)}
    </div>`)}
  </details>`;
}

function crossLink(data) {
  const tasks = data.view!=='all';
  return html`<a href="${href({view:tasks?'all':'tasks',team:data.team,owner:data.owner==='free'?'':data.owner})}">${tasks?(data.team?'Клиенты отдела':'Мои клиенты'):'Задачи'}</a>`;
}

function directory(data) {
  const tasks = data.view!=='all';
  const title = tasks?'Задачи':data.team?'Клиенты отдела':'Мои клиенты';
  const teamQuery = data.team?'?team=1'+(data.owner?'&owner='+data.owner:''):'';
  return html`${styles}<div class="desk mc">
    <nav class="ds-nav"><a href="/manager/orders${teamQuery}">← Заказы магазина</a>${crossLink(data)}</nav>
    <div class="ds-head"><h1>${title}</h1>
      <a class="ds-btn" href="/manager/orders/new${data.team?'?team=1':''}">＋ Создать заказ</a></div>
    ${data.lead&&scope(data)}
    ${data.team&&summary(data)}
    ${tasks&&html`<nav class="ds-filters mc-filters" aria-label="Срок контакта">
      ${Object.entries(filters).map(([view,label])=>html`<a href="${href({...data,view,page:1})}"
        aria-current="${data.view===view?'page':'false'}">${label} <b>${data[view]}</b></a>`)}
    </nav>`}
    <form class="ds-search mc-search" method="get" action="/manager" autocomplete="off">
      ${tasks&&html`<input type="hidden" name="view" value="${data.view}">`}
      ${data.team&&html`<input type="hidden" name="team" value="1">
        <select name="owner" aria-label="Ответственный менеджер">
          <option value="">Весь отдел</option>
          <option value="free" ${data.owner==='free'&&'selected'}>Без ответственного</option>
          ${data.staff.map(m=>html`<option value="${m.id}" ${data.owner===String(m.id)&&'selected'}>${m.name}</option>`)}
        </select>`}
      <input type="search" aria-label="Поиск клиента" name="q" value="${data.q}" maxlength="100" placeholder="Поиск клиента">
      <button class="ds-btn">Найти</button>
      ${(data.q||data.owner)&&html`<a href="${href({...data,page:1,q:'',owner:''})}">Сбросить</a>`}
    </form>
    ${data.rows.length?rows(data):html`<section class="ds-box ds-empty">
      <h2>${data.q?'Совпадений нет':tasks?'Задач в этом списке пока нет':data.owner==='free'?'Все клиенты распределены':'Закреплённых клиентов пока нет'}</h2>
      ${data.lead||data.q||tasks||data.page>1?html`<a href="${href({team:data.lead,view:'all'})}">Показать всех клиентов</a>`:
        html`<p>Попросите главного менеджера или администратора назначить вас ответственным.</p>`}
    </section>`}
    ${(data.page>1||data.pages>1)&&html`<nav class="ds-pages" aria-label="Страницы">
      ${data.page>1&&html`<a href="${href({...data,page:data.page-1})}">← Назад</a>`}
      ${data.page<=data.pages&&html`<span>${data.page} из ${data.pages}</span>`}
      ${data.page<data.pages&&html`<a href="${href({...data,page:data.page+1})}">Дальше →</a>`}
    </nav>`}
  </div>`;
}

function task(a,{now,lead,staff,assign},csrf) {
  const active=a.due||a.result==='assigned';
  const title=a.manager?'Сменить ответственного':'Назначить ответственного';
  const fields=html`<input type="hidden" name="token" value="${csrf}"><input type="hidden" name="last" value="${a.id}">`;
  const picker=lead&&html`<label>Ответственный менеджер<select name="manager" required>
    <option value="">Выберите сотрудника</option>
    ${staff.map(m=>html`<option value="${m.id}" ${m.id===a.manager&&'selected'}>${m.name}</option>`)}
  </select></label>`;
  const owner=lead&&html`<details class="mc-task" id="responsible" ${(!a.manager||assign)&&'open'}><summary>${title}</summary>
    <form method="post" class="ds-controls">
      ${fields}<input type="hidden" name="intent" value="owner">
      ${picker}
      <small>${a.result==='stop'?'Запрет на связь сохранится.':active?
        'Вместе с клиентом перейдут его заказы и текущая задача. Срок сохранится.':
        'Клиент и его заказы перейдут менеджеру. Новая задача не появится.'}</small>
      <button class="ds-btn">${a.manager?'Передать клиента':'Назначить'}</button>
    </form>
  </details>`;
  if (a.result==='stop') return html`<div class="ds-tip ds-warn">Не связываться · напоминания отключены</div>${owner}`;
  return html`${a.manager&&html`<div class="ds-tip">
    <b>${a.due?when(a.due,now):active?'Без даты':'Нет запланированных контактов'}</b>
    ${(a.note||outcomes[a.result])&&html`<p>${a.note||outcomes[a.result]}</p>`}
  </div>`}
  ${owner}
  <details class="mc-task"><summary>${!a.manager?'Назначить с задачей':active?'Записать результат или изменить задачу':'Поставить задачу или записать результат'}</summary>
    <form method="post" class="ds-controls">
      ${fields}<input type="hidden" name="intent" value="task">
      ${lead&&(a.manager?html`<input type="hidden" name="manager" value="${a.manager}">`:picker)}
      <label>Результат<select name="result">
        ${Object.entries(outcomes).map(([k,label])=>html`<option value="${k}" ${k===(lead?'assigned':'call')?'selected':''}>${label}</option>`)}
      </select></label>
      <label>Следующий контакт<input type="date" name="due" min="${now}" value="${a.due>now?a.due:''}"></label>
      <label>${lead?'Задача или заметка':'Заметка о разговоре'}<textarea name="note" rows="2" maxlength="300" placeholder="Например, уточнить количество к пятнице"></textarea></label>
      <small>Чтобы завершить задачу, укажите результат и оставьте дату пустой. «В работе» сохранит задачу без даты.</small>
      <small>«Не связываться» отключит напоминания. Снять отметку сможет администратор.</small>
      <button class="ds-btn">${lead?'Сохранить':'Сохранить результат'}</button>
    </form>
  </details>`;
}

function purchase(o,subject,team) {
  const unknown = o.method==='courier' && o.fee==null;
  const amount = (cents(o.total)-o.points_used*100+cents(o.fee||0))/100;
  const total = /руб|rub/i.test(o.currency)?rub(amount):amount.toLocaleString('ru-RU')+' '+o.currency;
  const items = o.archived?o.items.filter(i=>!i.cancelled && i.qty>0):o.items;
  return html`<article class="mc-order">
    <div class="ds-pair">
      <div class="mc-id">
        ${!o.archived&&html`<a href="/manager/orders/${o.id}${team?'?team=1':''}">№ ${o.id} →</a>`}
        ${o.num&&html`<b>1С № ${o.num}</b>`}
        ${!o.archived&&html`<span class="ds-state ds-${o.status}">${ORDER_STATUS[o.status]}</span>`}
      </div>
      <b>${total}</b>
    </div>
    <div>${items.map(i=>html`<div>${i.name||i.sku||'Товар'} × ${o.archived&&i.pack>0?i.pack:i.qty}</div>`)}</div>
    <div class="ds-pair">
      <small>${o.archived?'Архив 1С':o.by_staff?'Менеджер':'Сайт'} · ${o.stamp} МСК${unknown?' · без доставки':''}</small>
      <a class="ds-repeat" href="/manager/orders/new?repeat=${o.archived?'a':''}${o.id}&subject=${subject}${team?'&team=1':''}">Повторить и изменить</a>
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

function card(data,{orders,history,actions,stats,addresses},csrf) {
  const a=data.selected, back=data.rows.find(r=>r.subject===a.subject)||data.rows[0];
  const ordersLink = h => href(data,a.subject,h)+'#mc-orders';
  const taskView=data.view!=='all';
  return html`${styles}<div class="desk mc">
    <nav class="ds-nav">
      <a href="${href(data)}${back?'#mc-'+back.subject:''}">← ${taskView?'Задачи':'Клиенты'}</a>
      ${crossLink(data)}
    </nav>
    <div class="mc-layout">
      <aside>${data.rows.length?rows(data):html`<a href="${href({team:data.team,view:'all'})}">Все клиенты →</a>`}</aside>
      <section class="ds-box">
        <div class="ds-pair mc-top">
          <div><h1>${name(a)}</h1><small>${[a.kennel,a.city].filter(Boolean).join(' · ')}</small>
            ${a.result!=='stop'&&html`<a href="tel:${a.phone}">${a.phone}</a>`}</div>
          <a class="ds-btn ds-soft" href="/manager/orders/new?subject=${a.subject}${data.teamOrder?'&team=1':''}">Оформить заказ</a>
        </div>
        ${a.result!=='stop'&&addressBook(addresses)}
        <h2>${data.lead?(a.manager?'Ответственный · '+a.owner:'Без ответственного'):'Следующий контакт'}</h2>
        ${task(a,data,csrf)}
        ${actions.length>0&&html`<details><summary>${data.lead?'История контактов отдела':'Моя история контактов'}</summary>
          ${actions.map(x=>html`<div class="ds-event"><b>${date(iso(day(+x.created)))} · ${x.owner_change?labels.owner:labels[x.result]}</b>
            ${data.lead&&html`<small>Ответственный · ${x.owner}</small>`}
            ${x.note&&(!x.owner_change||x.result==='owner')&&html`<p>${x.note}</p>`}${!x.owner_change&&x.due&&html`<small>Следующий контакт · ${date(x.due)}</small>`}</div>`)}
        </details>`}
        ${stats&&html`<details><summary>Статистика покупок</summary>
          <p>Последняя закупка · ${date(iso(stats.last))} · интервал ${stats.cycle??'—'} дн.</p>
          <p>В среднем за 30 дней · ${rub(Math.round(stats.rub))} · ≈ ${stats.kg.toFixed(1)} кг</p>
          <p>${stats.brands.map(x=>x[0]).join(' · ')}</p></details>`}
        <div class="ds-pair mc-heading" id="mc-orders"><h2>История заказов</h2>
          <a href="/manager/orders?view=all&subject=${a.subject}${data.teamOrder?'&team=1':''}">Заказы клиента →</a></div>
        ${!orders.length&&html`<p>Здесь пока нет заказов.</p>`}
        ${orders.slice(0,10).map(o=>purchase(o,a.subject,data.teamOrder))}
        ${(history>1||orders.length>10)&&html`<nav class="ds-pages" aria-label="История заказов">
          ${history>1&&html`<a href="${ordersLink(history-1)}">← Новее</a>`}
          ${orders.length>10&&html`<a href="${ordersLink(history+1)}">Старше →</a>`}</nav>`}
      </section>
    </div>
  </div>`;
}

module.exports = { dueCount, list, profile, params, href, directory, card, addressBook };
