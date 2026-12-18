const { html, rub } = require('./html');
const { ORDER_STATUS } = require('./views');
const { iso, day } = require('./analytics');
const { outcomes } = require('./analyticsViews');
const { customerHistory, text } = require('./deskData');
const { cents } = require('./money');

const today = () => iso(day(Date.now()));
const date = d => d.split('-').reverse().join('.');
const filters = { tasks: 'Все задачи', today: 'Сегодня и просрочено', later: 'Позже', undated: 'Без даты' };
const pageSize = 25;

// An archive contact and the guest attached to it have a single owner, by c<id>.
const contacts = `WITH latest AS (
  SELECT DISTINCT ON(subject) id,subject,manager,result,note,due
  FROM analytics_actions ORDER BY subject,id DESC
), assigned AS (
  SELECT l.id,l.subject,l.result,l.note,
    CASE WHEN l.result NOT IN ('stop','closed','returned') THEN l.due END AS due,
    coalesce(c.phone,CASE WHEN u.desk_guest THEN '+'||u.phone ELSE u.phone END) AS phone,
    coalesce(nullif(c.display_name,''),g.name,u.name,'') AS name,
    coalesce(c.kennel,u.kennel) AS kennel,coalesce(u.city,g.city) AS city
  FROM latest l
  JOIN users staff ON staff.id=l.manager AND staff.role='manager' AND NOT staff.is_admin
  LEFT JOIN archive_contacts c ON 'c'||c.id=l.subject
    AND (c.disposition='customer' OR (c.disposition='pending' AND NOT c.suspect))
  LEFT JOIN users g ON g.desk_contact_id=c.id AND g.desk_guest
  LEFT JOIN users u ON 'u'||u.id=l.subject AND NOT u.is_admin AND u.role='breeder' AND u.desk_contact_id IS NULL
  WHERE l.manager=$1 AND (c.id IS NOT NULL OR u.id IS NOT NULL)
)`;

async function dueCount(db, uid) {
  return (await db.query(`${contacts} SELECT count(*)::int AS n FROM assigned WHERE due <= $2`, [uid,today()])).rows[0].n;
}

function params(query) {
  const view = typeof query.view === 'string' && Object.hasOwn(filters,query.view) ? query.view : 'all';
  const page = Math.max(1,Math.min(100000,parseInt(query.page,10)||1));
  return { view, page, q:text(query.q) };
}

function href({view,page,q}, subject, history=1) {
  const search = new URLSearchParams();
  if (view!=='all') search.set('view',view);
  if (q) search.set('q',q);
  if (page>1) search.set('page',page);
  if (history>1) search.set('history',history);
  return '/manager' + (subject?'/'+subject:'') + (search.size?'?'+search:'');
}

async function list(db,uid,query,key=null) {
  const state = params(query), now = today();
  const digits = /^[+\d ().-]+$/.test(state.q) ? state.q.replace(/\D/g,'').replace(/^8(?=\d{10}$)/,'7') : '';
  // An assignment without a due date is actionable. A recorded result without a
  // next contact completes it while keeping the customer in the main directory.
  const {rows:[data]} = await db.query(`${contacts}, matching AS (
    SELECT *,CASE WHEN due<=$2 THEN 'today' WHEN due>$2 THEN 'later'
      WHEN result='assigned' THEN 'undated' END AS period
    FROM assigned
    WHERE $3='' OR strpos(translate(lower(concat_ws(' ',name,kennel,city)),
      'АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯё','абвгдеежзийклмнопрстуфхцчшщъыьэюяе'),$3)>0
      OR ($4<>'' AND strpos(phone,$4)>0)
  ), shown AS (
    SELECT * FROM matching WHERE $5='all' OR period=$5 OR ($5='tasks' AND period IS NOT NULL)
  )
  SELECT count(*)::int AS all,count(period)::int AS tasks,
    count(*) FILTER(WHERE period='today')::int AS today,
    count(*) FILTER(WHERE period='later')::int AS later,
    count(*) FILTER(WHERE period='undated')::int AS undated,
    (SELECT row_to_json(a) FROM assigned a WHERE subject=$6) AS selected,
    ARRAY(SELECT row_to_json(s) FROM shown s
      ORDER BY CASE WHEN $5<>'all' THEN due END NULLS LAST, name, subject
      LIMIT ${pageSize} OFFSET $7) AS rows
  FROM matching`,[uid,now,state.q.toLowerCase().replaceAll('ё','е'),digits,state.view,key,(state.page-1)*pageSize]);
  return { ...state,...data,now,pages:Math.ceil(data[state.view]/pageSize) };
}

async function profile(db,user,contact,query) {
  const history = Math.max(1,Math.min(100000,parseInt(query.history,10)||1));
  const [orders,actions,stats] = await Promise.all([
    customerHistory(db,user,contact,history),
    db.query(`SELECT result,created,note,due::text FROM analytics_actions
      WHERE subject=$1 AND manager=$2 ORDER BY id DESC LIMIT 30`, [contact.subject,user.id]),
    // The daily snapshot can predate today's reassignment. Hide aggregate
    // figures if a contributing archived contact is no longer in scope.
    db.query(`SELECT info - 'sales' AS client
      FROM jsonb_array_elements((SELECT summary->'clients' FROM analytics_daily ORDER BY day DESC LIMIT 1)) info
      WHERE info->>'key'=$1 AND NOT EXISTS (
        SELECT FROM verified_phones v JOIN archive_contacts c ON c.phone=v.phone
        WHERE 'u'||v.uid=$1 AND (c.disposition<>'customer' OR $2<>(
          SELECT manager FROM analytics_actions WHERE subject='c'||c.id ORDER BY id DESC LIMIT 1
        ))
      ) LIMIT 1`, [contact.subject,user.id]),
  ]);
  return { orders, history, actions:actions.rows, stats:stats.rows[0]?.client };
}

const styles = html`<link rel="stylesheet" href="/desk.css?v=2"><link rel="stylesheet" href="/managerClients.css?v=1">`;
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
      ${a.note?html`<span class="mc-note">${a.note}</span>`:data.view!=='all' && html`<span>${outcomes[a.result]}</span>`}
    </a>`)}
  </section>`;
}

function directory(data) {
  const tasks = data.view!=='all';
  return html`${styles}<div class="desk mc">
    <nav class="ds-nav"><a href="/manager/orders">← Заказы магазина</a>
      ${tasks?html`<a href="/manager">Мои клиенты</a>`:html`<a href="/manager?view=tasks">Задачи</a>`}</nav>
    <div class="ds-head"><h1>${tasks?'Задачи':'Мои клиенты'}</h1>
      <a class="ds-btn" href="/manager/orders/new">＋ Создать заказ</a></div>
    ${tasks&&html`<nav class="ds-filters mc-filters" aria-label="Срок контакта">
      ${Object.entries(filters).map(([view,label])=>html`<a href="${href({...data,view,page:1})}"
        aria-current="${data.view===view?'page':'false'}">${label} <b>${data[view]}</b></a>`)}
    </nav>`}
    <form class="ds-search mc-search" method="get" action="/manager" autocomplete="off">
      ${tasks&&html`<input type="hidden" name="view" value="${data.view}">`}
      <input type="search" aria-label="Поиск клиента" name="q" value="${data.q}" maxlength="100" placeholder="Имя, питомник или телефон">
      <button class="ds-btn">Найти</button>
      ${data.q&&html`<a href="${href({...data,page:1,q:''})}">Сбросить</a>`}
    </form>
    ${data.rows.length?rows(data):html`<section class="ds-box ds-empty">
      <h2>${data.q?'Совпадений нет':tasks?'Задач в этом списке пока нет':'Закреплённых клиентов пока нет'}</h2>
      ${data.q||tasks||data.page>1?html`<a href="/manager">Показать всех клиентов</a>`:
        html`<p>Администратор может назначить вас ответственным за клиента.</p>`}
    </section>`}
    ${(data.page>1||data.pages>1)&&html`<nav class="ds-pages" aria-label="Страницы">
      ${data.page>1&&html`<a href="${href({...data,page:data.page-1})}">← Назад</a>`}
      ${data.page<=data.pages&&html`<span>${data.page} из ${data.pages}</span>`}
      ${data.page<data.pages&&html`<a href="${href({...data,page:data.page+1})}">Дальше →</a>`}
    </nav>`}
  </div>`;
}

function task(a,now,csrf) {
  if (a.result==='stop') return html`<div class="ds-tip ds-warn">Не связываться · напоминания отключены</div>`;
  return html`<div class="ds-tip">
    <b>${a.due?when(a.due,now):a.result==='assigned'?'Без даты':'Нет запланированных контактов'}</b>
    <p>${a.note||outcomes[a.result]}</p>
  </div>
  <details class="mc-task"><summary>${a.due||a.result==='assigned'?'Записать результат':'Назначить контакт'}</summary>
    <form method="post" class="ds-controls">
      <input type="hidden" name="token" value="${csrf}"><input type="hidden" name="last" value="${a.id}">
      <label>Результат<select name="result">
        ${Object.entries(outcomes).map(([k,label])=>html`<option value="${k}" ${k==='call'?'selected':''}>${label}</option>`)}
      </select></label>
      <label>Следующий контакт<input type="date" name="due" min="${now}" value="${a.due>now?a.due:''}"></label>
      <label>Заметка о разговоре<textarea name="note" rows="2" maxlength="300" placeholder="Например, уточнить количество к пятнице"></textarea></label>
      <small>Чтобы завершить задачу, укажите результат и оставьте дату пустой. «В работе» сохранит задачу без даты.</small>
      <small>«Не связываться» отключит напоминания. Снять отметку сможет администратор.</small>
      <button class="ds-btn">Сохранить результат</button>
    </form>
  </details>`;
}

function purchase(o,subject) {
  const unknown = o.method==='courier' && o.fee==null;
  const amount = (cents(o.total)-o.points_used*100+cents(o.fee||0))/100;
  const total = /руб|rub/i.test(o.currency)?rub(amount):amount.toLocaleString('ru-RU')+' '+o.currency;
  const items = o.archived?o.items.filter(i=>!i.cancelled && i.qty>0):o.items;
  return html`<article class="mc-order">
    <div class="ds-pair">
      <div class="mc-id">
        ${!o.archived&&html`<a href="/manager/orders/${o.id}">№ ${o.id} →</a>`}
        ${o.num&&html`<b>1С № ${o.num}</b>`}
        ${!o.archived&&html`<span class="ds-state ds-${o.status}">${ORDER_STATUS[o.status]}</span>`}
      </div>
      <b>${total}</b>
    </div>
    <div>${items.map(i=>html`<div>${i.name||i.sku||'Товар'} × ${o.archived&&i.pack>0?i.pack:i.qty}</div>`)}</div>
    <div class="ds-pair">
      <small>${o.archived?'Архив 1С':o.by_staff?'Менеджер':'Сайт'} · ${o.stamp} МСК${unknown?' · без доставки':''}</small>
      <a class="ds-repeat" href="/manager/orders/new?repeat=${o.archived?'a':''}${o.id}&subject=${subject}">Повторить и изменить</a>
    </div>
  </article>`;
}

function card(data,{orders,history,actions,stats},csrf) {
  const a=data.selected, back=data.rows.find(r=>r.subject===a.subject)||data.rows[0];
  const ordersLink = h => href(data,a.subject,h)+'#mc-orders';
  const taskView=data.view!=='all';
  return html`${styles}<div class="desk mc">
    <nav class="ds-nav">
      <a href="${href(data)}${back?'#mc-'+back.subject:''}">← ${taskView?'Задачи':'Клиенты'}</a>
      ${taskView?html`<a href="/manager">Мои клиенты</a>`:html`<a href="/manager?view=tasks">Задачи</a>`}
    </nav>
    <div class="mc-layout">
      <aside>${data.rows.length?rows(data):html`<a href="/manager">Все клиенты →</a>`}</aside>
      <section class="ds-box">
        <div class="ds-pair mc-top">
          <div><h1>${name(a)}</h1><small>${[a.kennel,a.city].filter(Boolean).join(' · ')}</small>
            ${a.result!=='stop'&&html`<a href="tel:${a.phone}">${a.phone}</a>`}</div>
          <a class="ds-btn ds-soft" href="/manager/orders/new?subject=${a.subject}">＋ Новый заказ</a>
        </div>
        <h2>Следующий контакт</h2>
        ${task(a,data.now,csrf)}
        <details><summary>Моя история контактов</summary>
          ${actions.map(x=>html`<div class="ds-event"><b>${date(iso(day(+x.created)))} · ${outcomes[x.result]}</b>
            <p>${x.note}</p>${x.due&&html`<small>Следующий контакт · ${date(x.due)}</small>`}</div>`)}
        </details>
        ${stats&&html`<details><summary>Статистика покупок</summary>
          <p>Последняя закупка · ${date(iso(stats.last))} · интервал ${stats.cycle??'—'} дн.</p>
          <p>В среднем за 30 дней · ${rub(Math.round(stats.rub))} · ≈ ${stats.kg.toFixed(1)} кг</p>
          <p>${stats.brands.map(x=>x[0]).join(' · ')}</p></details>`}
        <div class="ds-pair mc-heading" id="mc-orders"><h2>История заказов</h2>
          <a href="/manager/orders?view=all&subject=${a.subject}">Заказы клиента →</a></div>
        ${!orders.length&&html`<p>Здесь пока нет заказов.</p>`}
        ${orders.slice(0,10).map(o=>purchase(o,a.subject))}
        ${(history>1||orders.length>10)&&html`<nav class="ds-pages" aria-label="История заказов">
          ${history>1&&html`<a href="${ordersLink(history-1)}">← Новее</a>`}
          ${orders.length>10&&html`<a href="${ordersLink(history+1)}">Старше →</a>`}</nav>`}
      </section>
    </div>
  </div>`;
}

module.exports = { dueCount, list, profile, params, href, directory, card };
