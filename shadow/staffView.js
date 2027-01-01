'use strict';
const {html,frame,tokenField,rub,time,icon}=require('./view').helpers;
const {number,path}=require('./staffOrder');
const {productUrl,thumb}=require('./catalogView');
const {parse}=require('./deskPhone');
const {createHash}=require('node:crypto');
const join=a=>a.filter(Boolean).join(' · ');
const phone=p=>parse(String(p||''))?.display||p;
const day=v=>v?String(v).slice(0,10).split('-').reverse().join('.'):'';
const note=s=>s&&html`<small>${s}</small>`;
function identity(r,href,main=false){
 const name=r.name||r.kennel||'Без имени',kennel=r.kennel?.trim();
 const hasKennel=kennel&&kennel.toLowerCase()!==name.trim().toLowerCase();
 return html`<div class="sl-name">
    ${href?html`<a class="${main?'sl-target':'sl-person'}" href="${href}">${name}</a>`:html`<b>${name}</b>`}
    ${hasKennel&&html`<small class="sl-kennel">${kennel}</small>`}
    ${note(main?(hasKennel?'':r.role):phone(r.phone))}
 </div>`;
}
function headers(kind,{shopper=false,personal=false,byNumber=false}={}){
 const cols=kind==='clients'?['Клиент','Телефон и город',byNumber?'По номеру':'Последний заказ','Покупки','Ответственный','']:
   ['№ заказа',!shopper&&(personal?'Состав':'Клиент'),'Статус','Получение и склад',!shopper&&'Менеджер заказа','Оплата','Сумма',''];
 return html`<div class="sl-row sl-${kind} sl-labels">${cols.map((h,k)=>h!==false&&
   html`<span class="${k===4?'sl-manager':k===6?'sl-price':''}">${h}</span>`)}</div>`;
}
function order(r,{shopper=false,personal=false,actions,snapshot}={}){
 const first=personal&&r.entry.lines[0];
 const product=first&&require('./catalog').ready(snapshot)&&require('./deskRepeat').matcher(snapshot)
   .product(first,r.entry.origin==='archive',true);
 const href=product&&productUrl(r.entry.row?.order?.details?.kind,product.id);
 const item=personal&&html`${product&&thumb(html,product,product.original)}<b>${first?.name||'Состав не сохранён'}</b>`;
 const receive=join([r.method,r.due?(r.requested?'На согласовании · ':'')+day(r.due):r.active||r.method?'Дата не указана':'']);
 const title=r.title||(r.number?'№ '+r.number:'Без номера');
 return html`<li class="sl-row sl-orders">
   <div class="sl-id"><a class="sl-target" href="${r.path}">${title}</a>${note(time(r.date))}</div>
   ${personal?html`<div class="sl-name">${href?html`<a href="${href}">${item}</a>`:item}
     ${note(r.entry.lines.length>1&&'Ещё позиций · '+(r.entry.lines.length-1))}</div>`:
     !shopper&&identity(r,r.subject&&'/history/'+r.subject)}
   <div class="sl-state"><span class="sl-status" data-tone="${r.tone}">${r.status}</span>
    ${!shopper&&r.action&&html`<small class="sl-warning">${icon('triangle-alert',14)}${r.action}</small>`}</div>
   <div class="sl-delivery">
    ${receive&&html`<span>${icon('calendar-days',15)}${receive}</span>`}
    ${r.address&&html`<small class="sl-address">${icon('map-pin',15)}${r.address}</small>`}
    ${note(r.warehouse&&'Склад · '+r.warehouse)}
    ${!receive&&!r.address&&!r.warehouse&&html`<small>Нет данных о получении</small>`}
   </div>
   ${!shopper&&html`<div class="sl-manager">${r.manager?html`<span>${r.ownerOnly?'Ответственный за клиента':'Менеджер заказа'} · </span>${r.manager}`:html`<span class="sl-no-manager">Не указан</span>`}</div>`}
   <div class="sl-pay"><span title="${r.payLabel}">${r.payMethod}</span>${r.pay&&html`<small class="${r.pay==='Оплачен'?'sl-paid':''}">${r.pay}</small>`}</div>
   <div class="sl-price">${r.pendingPrice?html`${r.total?rub(r.total):'Цена уточняется'}${r.total>0&&note('Товары с ценой')}`:html`${rub(r.total)}${r.provisional&&note('Без доставки')}`}</div>
   ${shopper?html`<div class="sl-repeat">${actions}</div>`:html`<span class="sl-chevron">${icon('chevron-right',16)}</span>`}
 </li>`;
}
function client(u,buyer,showDate){
 const orders=u.matchedOrders||u.orders.slice(0,1),canOrder=require('./clients').available(u,buyer);
 return html`<li class="sl-row sl-clients">
   ${identity(u,'/history/'+u.subject,true)}
   <div class="sl-phone">${phone(u.phone)}${note(u.city)}</div>
   <div class="sl-last">${orders.length?html`${orders.map(e=>html`<a href="${path(e)}">№ ${number(e)}</a>
     ${note(time(e.date).split(',')[0])}`)}<small>Заказов · ${u.orders.length}</small>`:'Без заказов'}</div>
   <div class="sl-sales">${u.sales.count?html`<strong>${rub(u.sales.total)}</strong><small>Покупок · ${u.sales.count}</small>
     ${showDate&&note(time(u.sales.last).split(',')[0])}`:'Нет покупок'}</div>
   <div class="sl-manager">${u.manager?html`<span>Ответственный · </span>${u.manager}`:'Без ответственного'}</div>
   <div class="sl-add">${canOrder&&html`<a href="/manager/v2-orders/new?subject=${u.subject}" aria-label="${buyer.pending?'Создать заявку':'Создать заказ'} · ${u.name}">${icon('plus',17)}${buyer.pending?'Заявка':'Заказ'}</a>`}</div>
 </li>`;
}
function select(name,caption,choices,value){
 return html`<label class="sl-${name}">${name==='sort'&&icon('arrow-up-down',18)}
   <select name="${name}" aria-label="${caption}">${Object.entries(choices).map(([key,label])=>
    html`<option value="${key}" ${key===value&&'selected'}>${label}</option>`)}</select></label>`;
}
function drawer(m){
 const {state:{f,scope},choices,config}=m;
 const date=(key,label)=>html`<span class="sl-date"><input type="date" aria-label="${label}" data-date="${key}" value="${f[key]}"><span aria-hidden="true"></span></span>`;
 const group=k=>{
   if(scope==='mine'&&k==='owner'||!choices[k]?.size)return '';
   const entries=[...choices[k]].sort((a,b)=>a[1].localeCompare(b[1],'ru'));
   const large=entries.length>10;
   return html`<fieldset><legend>${config.facets[k]}</legend>
    ${large&&html`<input type="search" class="sl-find" placeholder="Найти" aria-label="Поиск · ${config.facets[k]}">`}
    <div class="sl-options ${large&&'sl-scroll'}">${entries.map(([value,label])=>
      html`<label><input type="checkbox" data-key="${k}" value="${value}" ${f[k]?.includes(value)&&'checked'}><span>${label}</span></label>`)}</div></fieldset>`;
 };
 return html`<dialog class="sl-dialog" aria-label="Фильтры">
  <div class="sl-bar"><h2>Фильтры</h2><button type="button" data-close aria-label="Закрыть фильтры">×</button></div>
  <div class="sl-inside">
   ${m.clients?Object.keys(choices).map(group):html`${group('status')}
    <fieldset><legend>Дата получения</legend><div class="sl-dates">
      ${[[m.today,'Сегодня'],[m.tomorrow,'Завтра']].map(([v,l])=>html`<button type="button" data-day="${v}" aria-pressed="${String(f.due===v)}">${l}</button>`)}
      ${date('due','Дата получения')}</div></fieldset>
    ${['payMethod','pay','method','warehouse','owner'].map(group)}
    <fieldset><legend>Создание заказа</legend><div class="sl-period"><label>С${date('from','Создан с')}</label><label>По${date('to','Создан по')}</label></div></fieldset>`}
  </div>
  <div class="sl-bar"><button type="button" data-clear>Сбросить</button>
    <button type="button" data-apply aria-live="polite">Показать · ${m.total}</button></div>
 </dialog>`;
}
function chips(m){
 const items=Object.entries(m.state.f).flatMap(([k,v])=>Array.isArray(v)?
   v.map((id,i)=>[k,i,m.choices[k].get(id)||'Недоступно']):[[k,0,({from:'С ',to:'По ',due:'Получение '})[k]+day(v)]]);
 return html`${items.length>0&&html`<div class="sl-chips">${items.map(([k,i,label])=>
   html`<button type="button" data-drop="${k}" data-index="${i}" aria-label="Снять фильтр ${label}">${label} ×</button>`)}
   ${items.length>1&&html`<button type="button" data-reset>Снять фильтры</button>`}</div>`}`;
}
function pager({state:{page},pages,total,size}){
 if(pages<=1)return '';
 const link=(v,label)=>html`<button name="page" value="${v}" ${v===page&&html`aria-current="page"`}>${label}</button>`;
 const start=Math.max(1,Math.min(page-1,pages-2));
 return html`<nav class="sl-pages" aria-label="Страницы"><span>${(page-1)*size+1}–${Math.min(page*size,total)} из ${total}</span><div>
  ${page>1&&link(page-1,'Назад')}${Array.from({length:Math.min(pages,3)},(_,i)=>link(start+i,start+i))}
  ${page<pages&&link(page+1,'Далее')}</div></nav>`;
}
const listKey=token=>createHash('sha256').update(token||'').digest('hex').slice(0,20);
const listScript=nonce=>nonce&&require('./uiAssets').scripts('/staffClient.js',nonce);
function list(m,{buyers,session,phoneNonce,status,direct,partial}){
 const {state:s,config,kind,clients,counts,rows,applications}=m,{role,token}=session;
 const title=clients?'Клиенты':'Заказы';
 const n=Object.values(s.f).reduce((a,x)=>a+(Array.isArray(x)?x.length:1),0);
 const prompt=clients?'Имя, телефон, питомник, город или № заказа':'№ заказа, имя, телефон, питомник или адрес';
 const key=listKey(token);
 return frame(title,html`<section class="sl" data-kind="${kind}" data-key="${key}">
 <form method="post" action="${clients?'/clients':'/search'}" role="search" autocomplete="off" data-page="${s.page}">
 <div data-meta>${tokenField(token)}<input type="hidden" name="filters" value="${JSON.stringify(s.f)}"><input type="hidden" name="tab" value="${s.tab}">
 <div class="sl-heading"><h1>${title}</h1>
 ${(m.mine||s.scope==='mine'||!clients&&role!=='admin')&&select('scope','Область просмотра',clients?{all:'Весь отдел',mine:'Мои клиенты'}:{mine:'Мои заказы',all:'Заказы отдела'},s.scope)}
 ${!clients&&html`<a class="new-order" href="/manager/v2-orders">${icon('plus',19)}Создать заказ</a>`}</div>
 ${partial&&html`<p role="status">Часть заказов временно недоступна. Обновите страницу позже.</p>`}
 ${role==='admin'&&status?.source==='error'&&html`<p role="alert">Показаны данные последней успешной синхронизации.</p>`}
 ${role==='admin'&&status?.failed>0&&html`<p role="alert">Не удалось обновить документы 1С · ${status.failed}. Сведения могут быть неполными.</p>`}
 </div>
 <div class="sl-panel">
  <div class="sl-tabs">${Object.entries(config.tabs).map(([k,t])=>html`<button type="submit" name="pick" value="${k}" aria-pressed="${String(s.tab===k)}">
    <span>${t}</span><b>${counts[k]}</b></button>`)}</div>
  <div class="sl-tools">
   <div class="sl-search">${icon('search',19)}
    <span data-entry><input type="search" name="q" value="${s.q}" maxlength="120" placeholder="${prompt}" aria-label="${prompt}"><button type="button" aria-label="Очистить поиск" data-empty ${!s.q&&'hidden'}>×</button></span></div>
   <button type="button" class="sl-filters">${icon('sliders-horizontal',18)}Фильтры${n>0&&html`<b>${n}</b>`}</button>
   ${select('sort','Сортировка',config.sorts,s.sort)}
   <noscript><button>Найти</button></noscript>
  </div>
  <div data-notice></div>
  <div data-results>${chips(m)}
  <div class="sl-count" role="status" data-total="${m.total}">Найдено · ${m.total}</div>
  ${rows.length?html`${headers(kind,{byNumber:!!rows[0].matchedOrders})}
    <ul>${rows.map(r=>clients?client(r,buyers.get(r.subject),s.tab==='idle'||s.sort==='idle'):order(r))}</ul>`:
   !clients&&s.scope==='mine'&&!m.mine?html`<div class="sl-none"><h2>Менеджер не определён</h2>
     ${session.identity?.live?html`<p>Проверьте привязку учётной записи с администратором.</p>`:
       html`<p><a href="/profile">Выберите менеджера 1С в настройках заказов</a>, чтобы видеть его заказы здесь.</p>`}</div>`:
   html`<div class="sl-none"><h2>Совпадений нет</h2>
     <p>${!clients&&s.scope==='mine'?'Измените условия поиска или выберите «Заказы отдела».':'Измените запрос или условия отбора.'}</p>
     ${!n&&(s.q||s.tab!=='all')&&html`<button type="button" data-all>Сбросить поиск</button>`}</div>`}
  ${pager(m)}</div>
 </div>
 ${drawer(m)}
 </form>
 <div data-extra>${!clients&&html`${require('./historyView').controls({direct},role)}
  ${applications?.length>0&&html`<details class="panel"><summary>Заявки без цен · ${applications.length}</summary>
    ${applications.map(r=>html`<p><a href="/manager/v2-orders/${r.id}">${r.buyer} · ${time(r.created)}</a></p>`)}</details>`}
  ${role==='admin'&&html`<div class="actions"><a href="/cjm#integrations">Проверка интеграций</a><a href="/cjm">Сверка CJM</a></div>`}`}
 </div></section>
 ${listScript(phoneNonce)}`,token,false,role);
}
module.exports={list,headers,order,listKey};
