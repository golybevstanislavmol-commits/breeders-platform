'use strict';
const {html,frame,tokenField,time,rub}=require('./view').helpers;
const {stats,project,phoneSet}=require('./history');
const roles=require('./roles');
const field=(k,v)=>html`<input type="hidden" name="${k}" value="${v}">`;
const {path,number}=require('./staffOrder');
const label=e=>e.automatic?'Связан по телефону':e.uid?'Связан с профилем':e.decided?'Отдельно':
  e.choice?'Данные изменились':e.needsReview?'Ждёт проверки':'Без профиля';
const total=e=>e.total==null&&e.order?.currency?e.order.total+' '+e.order.currency:rub(e.total);
const formatDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeZone:'Europe/Moscow'});
const date=v=>v&&Number.isFinite(Date.parse(v))?formatDate.format(new Date(v)):'—';
const join=a=>a.filter(Boolean).join(' · ');
function summary(list){
  const s=stats(list);
  if(!list.length)return '';
  return html`<section class="panel ll-h-summary"><h2>Покупки</h2>
    <div>${[['Покупок',s.count],['На сумму',rub(s.total)],['Средний чек',rub(s.average)],
      ['Последняя покупка',date(s.last)],['Обычно раз в',s.gap?s.gap+' дн.':'—'],
      ['Следующая покупка',date(s.next)]].map(([k,v])=>html`<div><small>${k}</small><b>${v}</b></div>`)}</div>
    ${s.favorites.length>0&&html`<h3>Любимые товары</h3>${s.favorites.map(x=>html`<p>${x.name} · ${x.qty} шт.</p>`)}`}
    <details><summary>Как считаем</summary><p>Учитываем подтверждённые и проведённые заказы в рублях. Отмены и дубли исключаем. Дата следующей покупки приблизительная. Берём медиану интервалов между днями покупок.</p></details></section>`;
}
function controls({direct},role){
  return html`${roles.allowed(role,'/history/report',false)&&html`<div class="ll-h-bar"><div class="actions">
      <a href="/history/report">Продажи по менеджерам</a>
      ${role==='admin'&&html`<a href="/history/review">Связать с клиентами</a>`}</div></div>`}
    ${direct&&(direct.state!=='ok'||direct.partial)&&html`<p role="status">${direct.state!=='ok'?'Не удалось обновить историю заказов. Показаны последние сохранённые данные.':'История заказов обновлена частично.'}</p>`}`;
}
function row(e){
  const o=e.order;
  return html`<li><a class="order-row" href="${path(e)}">
    <span class="ref">Заказ № ${o.num}<small>${time(o.date)}</small></span>
    <span>${o.name||o.kennel||'Без имени'}<small>${o.primary||o.phones[0]}</small></span>
    <span>${e.statusLabel}<small>${o.warehouse}</small></span>
    <span class="amount">${total(e)}</span>
    <span><span class="tag">${label(e)}</span></span>
    <span class="updated ll-h-assignee">Менеджер<small>${e.manager||'Не указан'}</small></span>
  </a></li>`;
}
function details(e,index){
  const o=e.order,c=index.contacts.get(o.primary);
  return html`<div class="ll-h-id">
    <b>${o.name||'Имя не указано'}</b>
    <span>${join(o.phones)||'Телефон не указан'}</span>
    ${o.kennel&&html`<span>Питомник · ${o.kennel}</span>`}
    <span>${join([o.city,o.street])}</span>
    ${c&&html`<small>Контакт · ${join([c.name,c.kennel,c.city,c.street])||c.phone}</small>`}
    ${o.shared&&html`<small class="alert">Несколько номеров. Проверьте, кто покупатель и кто получатель.</small>`}
  </div>`;
}
function identity(u){
  return html`<div class="ll-h-id"><b>${u.name||u.kennel||'Без имени'}${u.id?' · № '+u.id:''}</b>
    ${u.guest?html`<small>Гостевая карточка · личный вход закрыт</small>`:html`<small>Зарегистрированный клиент</small>`}
    <span>${u.phone}</span><span>${join([u.kennel,u.city,roles.title(u.role)])}</span>
    ${u.verified?.length>0&&html`<small>Подтверждённые номера · ${join(u.verified)}</small>`}</div>`;
}
function evidence(e,u,index){
  const o=e.order;
  const same=(a,b)=>a&&b&&a.trim().toLowerCase()===b.trim().toLowerCase();
  const phone=o.phones.some(p=>phoneSet(u).includes(p));
  const matches=[phone&&(o.phones.some(p=>u.verified?.includes(p))?'подтверждённый телефон':'телефон'),
    same(o.name,u.name)&&'имя',same(o.kennel,u.kennel)&&'питомник',same(o.city,u.city)&&'город'].filter(Boolean);
  const differs=[!phone&&'телефон',o.name&&u.name&&!same(o.name,u.name)&&'имя',
    o.kennel&&u.kennel&&!same(o.kennel,u.kennel)&&'питомник',o.city&&u.city&&!same(o.city,u.city)&&'город'].filter(Boolean);
  const history=index.forUser(u.id);
  return html`${identity(u)}
    <p>${matches.length?'Совпадает · '+join(matches):'Совпадений нет'}</p>
    ${differs.length>0&&html`<p class="alert">Различается · ${join(differs)}</p>`}
    <a href="/history/u${u.id}">История · ${history.length}</a>
    ${history.slice(0,2).map(r=>html`<small>№ ${r.number} · ${date(r.date)} · ${total(r)} · ${r.lines[0]?.name}</small>`)}`;
}
function timeline(list,compare=false,staff=false){
  return html`<div class="ll-h-list">${list.map(e=>html`<a href="${path(e)+(compare?'/compare':'')}">
    <span>№ ${staff?number(e):e.number} · ${date(e.date)}
      <small>${e.origin==='v2'?e.statusLabel:project(e).statusLabel}${compare&&' · '+label(e)}${compare&&e.override?' · Отдельное решение':''}</small>
      <small>${join([e.order?.city,e.order?.street,e.lines[0]?.name])}</small></span><b>${total(e)}</b>
    </a>`)}</div>`;
}
function find(action,token,q){
  return html`<form action="${action}" method="post" class="ll-h-find" role="search" autocomplete="off">
    ${tokenField(token)}<input type="search" aria-label="Найти клиента" name="q" value="${q}" placeholder="Поиск клиента" maxlength="120" data-phone="search" required><button>Найти</button><small>Телефон, имя, питомник или номер заказа</small></form>`;
}
function compare(e,index,token,q,snapshot){
  const group=index.groups.get(e.group),available=group.filter(x=>!x.override);
  const people=q?index.search(q):index.candidates(e);
  function decide(u,scope){
    const many=scope==='group';
    const title=many?'группу ('+available.length+')':'только № '+e.number;
    if(many&&(e.single||!available.length))return '';
    const old=many?available.find(x=>x.uid)?.uid:e.uid;
    const act=u?(old&&old!==u.id?'Перенести':'Связать'):old?'Отвязать':'Оставить отдельно';
    return html`<form method="post" action="/history/confirm">
      ${tokenField(token)}${field('proof',index.proof(e,scope,u))}${field('ref',e.ref)}${field('scope',scope)}
      ${u&&field('uid',u.id)}<button name="action" value="${u?'link':'separate'}" class="${many&&u?'':'quiet'}">${act} ${title}</button></form>`;
  }
  return html`<a href="/history/review">← К проверке</a><h1>Связать или разделить</h1>
    <p>В зарегистрированном кабинете клиент увидит выбранные вами заказы. Гостевые карточки видны только сотрудникам. Решение можно изменить здесь же.</p>
    <div class="ll-h-pair"><div>
      <section class="panel"><small>${label(e)}</small>
        <h2><a href="${path(e)}">№ ${e.number}</a> · ${total(e)}</h2><p>${time(e.date)} · ${e.statusLabel}</p>
        ${details(e,index)}
        ${e.choice&&html`<p>${e.uid?html`<a href="/history/u${e.uid}">${index.cards.get(e.uid).name} · № ${e.uid}</a>`:label(e)}
          <small>Администратор № ${e.choice.actor} · ${time(e.choice.at)}</small></p>`}
        <details><summary>Состав заказа · ${e.lines.length}</summary><div class="order-card">${require('./orderCard').products(project(e).items,true,{snapshot,entry:e})}</div></details>
        ${e.single?html`<p>По этим данным можно подтвердить только один документ.</p>`:
        html`<h3>Группа · ${group.length}</h3>
          <p>Решение для группы действует на заказы с тем же телефоном, именем и питомником, включая будущие. Отдельные решения сохраняются.</p>
          <details><summary>Проверить заказы группы</summary>${timeline(group,true)}</details>`}
        ${e.override&&!e.single&&html`<p>Для этого заказа действует отдельное решение. Чтобы изменить его, выберите действие «только № ${e.number}».</p>`}
        <div class="ll-h-buttons">${decide(undefined,'order')}${decide(undefined,'group')}</div>
      </section></div>
      <section class="panel"><h2>Профиль клиента</h2>${find(path(e)+'/compare',token,q)}
        ${q&&html`<a href="${path(e)}/compare">Вернуться к подсказкам</a>`}
        ${!people.length&&html`<p>${q?'Нет подходящих профилей.':'По телефону профиля нет. Найдите покупателя по имени или другому номеру.'}</p>`}
        ${people.length>1&&html`<p class="alert">Найдено несколько профилей. Сверьте данные перед выбором.</p>`}
        ${people.map(u=>html`<div class="ll-h-candidate">${evidence(e,u,index)}
          <div class="ll-h-buttons">${decide(u,'group')}${decide(u,'order')}</div></div>`)}
      </section></div>`;
}
function archive(e,index,session,q,snapshot){
  const card=require('./orderCard'),o=e.order,group=index.groups.get(e.group);
  const receipt=require('./staffOrder').project(e,index),policy=require('./orderActions').archive(e);
  const {subject}=receipt;
  const actions=html`${subject&&html`<a href="/history/${subject}">История клиента · ${receipt.name||receipt.phone}</a>`}
    ${session.role==='admin'&&html`<a href="${path(e)}/compare">Связать или разделить</a>`}
    ${policy.canRepeat&&(subject?card.repeat(e.ref,subject):html`<details ${q&&'open'}><summary>Повторить заказ</summary>
      <p>Выберите покупателя только для нового заказа. Исходный заказ в его истории не появится.</p>
      ${find(path(e),session.token,q)}
      ${q&&index.search(q).map(person=>html`<div class="ll-h-candidate">${identity(person)}${card.repeat(e.ref,'u'+person.id)}</div>`)}
      ${q&&!index.search(q).length&&html`<p>Профиль не найден</p>`}</details>`)}`;
  return card.render(receipt,{
    staff:true,snapshot,items:project(e).items,actions,amount:total(e),
    notices:session.role==='admin'&&e.duplicate&&html`<p>Учтён в истории один раз · <a href="/orders/${e.duplicate}">Заказ № ${e.duplicate}</a></p>`,
    extra:html`${session.role==='admin'&&html`<small>${subject.startsWith('c')?'Гостевая карточка':label(e)}</small>`}${o.shared&&html`<small class="alert">Несколько номеров. Проверьте, кто покупатель и кто получатель.</small>`}`,
    customer:[['Другие телефоны',join(o.phones.filter(p=>p!==receipt.phone))]],
    settlement:o.payment?.state==='partial'&&html`<p>Внесено · ${rub(Math.round(o.payment.paid*100))} · Остаток · ${rub(Math.round(o.payment.due*100))}</p>`,
    below:session.role==='admin'&&group.length>1&&html`<details class="panel"><summary>Связанные документы · ${group.length}</summary>
      <p>Заказы с тем же телефоном, именем и питомником. У каждого заказа может быть своя привязка.</p>
      ${timeline(group,false,true)}</details>`
  });
}

function documentPair({pair,entry,site,proof,decision},token){
  return html`<article class="panel">
    <h2><a href="${path(site)}">Заказ № ${site.number}</a> · <a href="${path(entry)}/compare">Документ № ${entry.number}</a></h2>
    <p>${entry.order.name||entry.order.kennel||'Покупатель'} · ${total(entry)}</p>
    <p>Заказ · ${time(site.date)} · ${site.manager||'Без менеджера'}<br>
       Документ · ${time(entry.date)} · ${entry.manager||'Без менеджера'}</p>
    <details><summary>Состав</summary>${entry.lines.filter(l=>!l.cancelled).map(l=>html`<p>${l.name} · ${l.sku} · ${l.pack>0?l.pack:l.qty} шт.</p>`)}</details>
    ${decision&&html`<p>${decision.action==='merge'?'Объединены':'Разные заказы'} · Администратор № ${decision.actor} · ${time(decision.at)}</p>`}
    <form class="actions" method="post" action="/history/confirm">${tokenField(token)}
      ${field('scope','document')}${field('ref',entry.ref)}${field('pair',pair)}${field('proof',proof)}
      ${decision?html`<button name="action" value="undo" class="quiet">Отменить решение</button>`:
        html`<button name="action" value="merge">Это один заказ</button><button class="quiet" name="action" value="distinct">Разные заказы</button>`}
    </form>
  </article>`;
}
function review(index,token,filter,page,q){
  const conflicts=[...index.users.values()].filter(u=>u.roleConflict);
  const documents=filter==='documents';
  const pairs=[...index.documentPairs.values()];
  const pendingPairs=pairs.filter(p=>!p.decision).length;
  const queue={many:[],one:[],none:[]},chosen=[];
  const waiting=filter==='matches'||Object.hasOwn(queue,filter);

  for(const rows of index.groups.values()){
    const pending=rows.find(v=>!v.duplicate&&v.needsReview);
    if(pending){
      const n=index.candidates(pending).length;
      queue[n>1?'many':n?'one':'none'].push(pending);
    }
    if(!waiting){
      const e=rows.find(v=>!v.duplicate&&(filter==='all'||(filter==='linked'?v.uid:!v.uid&&v.decided)));
      if(e)chosen.push(e);
    }
  }
  const matches=queue.many.concat(queue.one,queue.none);
  const groups=documents?pairs.sort((a,b)=>Number(!!a.decision)-Number(!!b.decision)):waiting?(filter==='matches'?matches:queue[filter]):chosen;
  const pages=Math.ceil(groups.length/30);
  const url=n=>'/history/review?filter='+filter+'&page='+n;
  return html`<a href="/">← Все заказы</a><h1>Связать с клиентами</h1>
    <p>Если в заказе один телефон и он совпадает с одним профилем, заказ сразу попадает в историю клиента. Здесь можно проверить спорные случаи и исправить связь.</p>
    ${conflicts.length>0&&html`<details class="panel"><summary>Проверить роль клиента · ${conflicts.length}</summary>
      <p>В старых заказах встречаются обе роли. Сохранена роль действующего входа.</p>
      ${conflicts.map(u=>html`<p><a href="/history/u${u.id}">${u.name||u.phone} · № ${u.id}</a> · ${roles.title(u.role)}</p>`)}
    </details>`}
    ${find('/history/review',token,q)}
    ${q&&html`<section class="panel"><h2>Профили</h2>${index.search(q).map(u=>html`<p><a href="/history/u${u.id}">${u.name} · ${u.phone} · ${u.guest?'Гостевая карточка':'Зарегистрирован'}</a></p>`)}
      <h2>Заказы для сверки</h2>${timeline(index.list(q,1,'archive').rows,true)}
      <a href="/history/review">Сбросить поиск</a></section>`}
    <div class="ll-h-bar"><nav aria-label="Проверка заказов">
      ${Object.entries({matches:'На проверке · '+matches.length,documents:'Похожие заказы · '+pendingPairs,linked:'Связанные',separate:'Отдельные',all:'Все'}).map(([k,name])=>
        html`<a href="/history/review?filter=${k}&amp;page=1" aria-current="${k===filter?'page':'false'}">${name}</a>`)}
    </nav></div>
    ${waiting&&html`<div class="ll-h-bar"><nav aria-label="Совпадения по телефону">
      ${Object.entries({many:'Несколько кандидатов',one:'Один кандидат',none:'Нет профиля'}).map(([k,name])=>
        html`<a href="/history/review?filter=${k}&amp;page=1" aria-current="${k===filter?'page':'false'}">${name} · ${queue[k].length}</a>`)}
    </nav></div>`}
    ${documents?html`<p>Совпало пар · ${pairs.length}. Ожидают решения · ${pendingPairs}.</p>
      <p>Совпали клиент, день, сумма и состав. До подтверждения обе покупки учитываются отдельно. Решение не меняет клиента.</p>
      ${groups.slice((page-1)*30,page*30).map(pair=>documentPair(pair,token))}`:
      html`<p>Групп и отдельных документов · ${groups.length}</p>
    <div class="ll-h-list">${groups.slice((page-1)*30,page*30).map(e=>html`<a href="${path(e)}/compare">
      <span>${e.order.name||e.order.kennel||e.order.primary||'Без имени'}
      <small>${join([e.order.primary,e.order.city,e.order.kennel])}</small>
      <small>№ ${e.number} · ${date(e.date)} · Заказов в группе · ${index.groups.get(e.group).filter(v=>!v.duplicate).length}</small></span>
      <span>${label(e)}<small>Профилей · ${index.candidates(e).length}</small></span></a>`)}</div>`}
    ${pages>1&&html`<nav class="pager">${page>1&&html`<a href="${url(page-1)}">Назад</a>`} ${page} из ${pages} ${page<pages&&html`<a href="${url(page+1)}">Далее</a>`}</nav>`}`;
}
function reportUrl({from,to},page){
  const query=new URLSearchParams();
  if(from){query.set('from',from);query.set('to',to)}
  if(page)query.set('unassigned',page);
  return '/history/report'+(query.size?'?'+query:'')+(page?'#without':'');
}
function missingOrders(index,entries,range,role){
  const {headers,order}=require('./staffView'),{project}=require('./staffList');
  const pages=Math.ceil(entries.length/30),page=Math.min(range.page,pages);
  return html`<section id="without" class="sl"><div class="heading"><h2>Без менеджера 1С · ${entries.length}</h2>
    <a href="${reportUrl(range)}">Скрыть заказы</a></div>
    ${entries.length?html`<div class="sl-panel">${headers('orders')}
      <ul>${entries.slice((page-1)*30,page*30).map(e=>order(project(e,index,role)))}</ul>
      ${pages>1&&html`<nav class="pager">${page>1&&html`<a href="${reportUrl(range,page-1)}">Назад</a>`}
        ${page} из ${pages} ${page<pages&&html`<a href="${reportUrl(range,page+1)}">Далее</a>`}</nav>`}
    </div>`:html`<p>Заказов без менеджера нет.</p>`}
  </section>`;
}
function report(index,range={},role,partial){
  const {summary,presets}=require('./historyReport');
  const missing=[];
  const {orders,withManager,sales,total,rows}=summary(index,range,missing);
  const count=new Intl.NumberFormat('ru-RU');
  const metric=(label,value,href)=>html`<div><dt>${label}</dt><dd>${href?
    html`<a class="ll-h-missing" href="${href}" aria-label="Заказы без менеджера · ${value}">${count.format(value)}</a>`:count.format(value)}</dd></div>`;
  const {from,to}=range;
  const periods=presets(),selected=periods.find(p=>p.from===from&&p.to===to);
  return html`<a href="/">← Все заказы</a><h1>Продажи по менеджерам</h1>
    ${partial&&html`<p role="status">Часть заказов временно недоступна. В отчёте учтены только загруженные заказы.</p>`}
    <div class="ll-h-bar"><nav aria-label="Период отчёта">${periods.map(p=>
      html`<a href="${reportUrl(p)}" aria-current="${selected===p?'page':'false'}">${p.name}</a>`)}</nav></div>
    <form class="ll-h-range" action="/history/report" method="get">
      <label>С<input type="date" name="from" value="${from}" required></label>
      <label>По<input type="date" name="to" value="${to}" required></label>
      <button>Показать</button>
    </form>
    <p>По дате заказа, обе даты включительно. Время московское.</p>
    <div class="ll-h-report">
      <section class="panel"><div class="heading"><h2>Заказы</h2><strong>Всего · ${count.format(orders)}</strong></div>
        <dl>${metric('С менеджером 1С',withManager)}${metric('Без менеджера',missing.length,missing.length>0&&reportUrl(range,range.page||1))}
          ${metric('В продажах',sales)}${metric('Вне продаж',orders-sales)}</dl>
      </section>
      <section class="panel"><div class="heading"><h2>Оборот ${from?'за период':'за всё время'}</h2><strong>${rub(total)}</strong></div>
        <p>Учитываем подтверждённые, отгруженные, доставленные и проведённые заказы в рублях. Отмены и дубли исключаем.</p>
      </section>
    </div>
    ${range.page>0&&missingOrders(index,missing,range,role)}
    <section class="panel ll-h-managers">
      <h2>Менеджеры 1С</h2>
      <p>Менеджера берём из заказа. В число заказов входят и те, которые не вошли в оборот.</p>
      ${rows.length?html`<table aria-label="Заказы и продажи по менеджерам">
        <thead><tr><th scope="col">Менеджер 1С</th><th scope="col">Заказы</th>
          <th scope="col">Продажи</th><th scope="col">Оборот</th></tr></thead>
        <tbody>${rows.map(m=>html`<tr>
          <th scope="row">${m.name}</th>
          <td><small aria-hidden="true">Заказы</small>${count.format(m.orders)}</td>
          <td><small aria-hidden="true">Продажи</small>${count.format(m.archive+m.site)}</td>
          <td><small aria-hidden="true">Оборот</small><strong>${rub(m.total)}</strong></td>
        </tr>`)}</tbody>
      </table>`:html`<p>Заказов пока нет.</p>`}
    </section>`;
}
function customer(u,index,session,members,buyer,trials,snapshot){
  const entries=u.id?index.forUser(u.id):u.orders;
  const {queue,project,newest}=require('./staffList'),view=require('./staffView');
  const drafts=queue({...index,visible:[]},trials,session.role).rows
    .filter(e=>u.id?e.uid===u.id:e.contact?.subject===u.subject);
  const rows=entries.concat(drafts).map(e=>project(e,index,session.role)).sort(newest);
  const hints=u.id&&session.role==='admin'?[...index.groups.values()].map(rows=>
    rows.find(e=>!e.duplicate&&e.needsReview&&index.candidates(e).includes(u))).filter(Boolean):[];
  return html`<a class="back" href="/clients">← К клиентам</a>
    <div class="heading"><h1>История клиента</h1>
      ${buyer&&html`<a class="new-order" href="/manager/v2-orders/new?subject=${u.id?'u'+u.id:u.subject}">${buyer.pending?'Создать заявку':'Создать заказ для клиента'}</a>`}</div>
    ${identity(u)}
    ${u.roleConflict&&session.role==='admin'&&html`<p class="alert">Проверьте роль клиента. В истории есть покупки владельца и заводчика. Сейчас для входа используется роль «${roles.title(u.role)}».</p>`}
    <p>Ответственный за клиента · <b>${require('./staffAssignment').client(index,u)?.name||'Не назначен'}</b></p>
    ${u.id&&session.role==='admin'&&html`<form method="post" action="/preview" class="ll-h-buttons">${tokenField(session.token)}
        ${field('action','start')}${field('subject','u'+u.id)}${(u.role?[u.role]:['owner','breeder']).map(r=>
          html`<button class="quiet" name="role" value="${r}">Посмотреть кабинет · ${roles.title(r)}</button>`)}</form>
        ${u.guest?html`<p>Пароль гостю выдать нельзя. После регистрации сравните карточки и перенесите заказы в подтверждённый профиль.</p>`:members.panel(u,session)}
        ${hints.length>0&&html`<details class="panel"><summary>Проверить совпадения · ${hints.length}</summary>${timeline(hints,true)}</details>`}`}
    ${summary(entries)}<h2>Заказы · ${rows.length}</h2>
    ${rows.length?html`<div class="sl sl-personal"><div class="sl-panel">${view.headers('orders',{personal:true})}
      <ul>${rows.map(p=>view.order(p,{personal:true,snapshot}))}</ul></div></div>`:html`<p>Заказов пока нет.</p>`}`;
}
function handle({history,staffIndex,partial,trials,catalog,session,path:route,post,b,send,redirect,members,phoneNonce,clientFor,current}){
  if(!roles.staff(session.role))return send(403);
  const reportRoute=route==='/history/report'||route.startsWith('/history/report?');
  if(reportRoute&&!roles.allowed(session.role,'/history/report',post))return send(403);
  const admin=!session.admin&&session.role==='admin'&&session.identity.role==='admin';
  const base=history.current(),index=staffIndex||base,token=session.token;
  const page=(title,body,code=200,tab='orders')=>send(code,frame(title,html`<div class="ll-history">${body}
    ${phoneNonce&&html`<script nonce="${phoneNonce}" src="/deskPhone.js" defer></script>`}</div>`,token,false,session.role,0,tab));
  if(!index)return page('История заказов',html`<p>Обновляем историю. Попробуйте снова через минуту.</p><a href="/">К заказам</a>`,503);
  const q=b?.q?.trim()||'';
  if(q.length>120)return send(400);
  if(post&&route==='/history/access')return admin?members.manage({session,b,send,redirect}):send(403);
  if(post&&route==='/history/confirm'){
    if(!admin)return send(403);
    if(!index.decide(b,session.identity))return page('Повторная проверка',html`<p>Данные изменились. Сверьте профиль и заказ ещё раз.</p><a href="/history/review">Вернуться к проверке</a>`,409);
    history.changed();
    return redirect(b.scope==='document'?'/history/review?filter=documents&page=1':'/history/'+b.ref+'/compare');
  }
  if(reportRoute){
    const range=require('./historyReport').period(route.slice('/history/report'.length));
    if(!range)return page('Период отчёта',html`<p role="alert">Укажите обе даты. Начальная дата должна быть не позже конечной.</p><a href="/history/report">Вернуться к отчёту</a>`,400);
    return page('Продажи по менеджерам',report(index,range,session.role,partial));
  }
  const reviewRoute=route.match(/^\/history\/review(?:\?filter=(matches|pending|many|one|none|separate|linked|all|documents)&page=([1-9]\d{0,5}))?$/);
  if(reviewRoute)return admin?page('Связать с клиентами',review(index,token,reviewRoute[1]==='pending'?'matches':reviewRoute[1]||'matches',Number(reviewRoute[2]||1),q)):send(403);
  const person=route.match(/^\/history\/([uc][1-9]\d{0,9})$/);
  async function profile(key){
    const find=idx=>key.startsWith('u')?idx.cards.get(Number(key.slice(1))):
      require('./clients').directory(idx).find(c=>c.subject===key);
    const initial=find(index);
    if(!initial)return send(404);
    // The directory may have changed since history was built. Resolve the same
    // subject the order form will open, including an explicitly linked guest.
    let buyer;
    if(clientFor){
      try{buyer=await clientFor(key)}catch{/* History remains readable if the lookup fails. */}
      if(current&&!current())return send(403);
    }
    const fresh=history.current(),latest=fresh===base?index:fresh;
    if(!latest)return send(503);
    const u=index===latest?initial:find(latest);
    if(!u)return send(404);
    const canOrder=require('./clients').available(u,buyer);
    return page('История клиента',html`${partial&&html`<p role="status">Часть заказов временно недоступна.</p>`}${customer(u,latest,session,members,canOrder&&buyer,trials,catalog?.())}`,200,'clients');
  }
  if(person&&!post)return profile(person[1]);
  const detail=route.match(/^\/history\/([ad][1-9]\d{0,15})(\/compare)?$/);
  const e=detail&&index.byId.get(detail[1]);
  if(!e||e.origin!=='archive')return send(404);
  if(detail[2])return admin?page('Проверка покупателя',compare(e,index,token,q,catalog?.())):send(403);
  if(e.duplicate&&!post)return redirect('/orders/'+e.duplicate);
  return page('Карточка заказа',archive(e,index,session,q,catalog?.()));
}
module.exports={handle,controls,row,compare,archive,report};
