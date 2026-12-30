'use strict';
const {html,icon,tokenField,rub,time,orderStage,buyerOf}=require('./view').helpers;
const {amounts}=require('./amount');
const {summary}=require('./cabinets');
const roles=require('./roles');
const history=require('./customerHistory');
const desk=require('./v2Checkout');
const shop=require('./shop');

const dateLabel=value=>{
  const d=Date.parse(value);
  if(!Number.isFinite(d))return '—';
  const offset=Math.floor((Date.now()+10800000)/86400000)-Math.floor((d+10800000)/86400000);
  if(offset!==0&&offset!==1)return time(value);
  return (offset?'Вчера':'Сегодня')+', '+time(value).slice(-5);
};
const repeat=html`${icon('rotate-ccw',18)} Повторить`;
function entry({title,sub,url,amount,status,at,action}){
  const color=/отмен|отклон/i.test(status)?'cancelled':/отгружен|доставлен/i.test(status)?'done':'waiting';
  return html`<li class="ll-order-line">
    <a class="ll-order-link" href="${url}"><b>${title}</b><small>${sub}</small></a>
    <strong>${amount}</strong><span class="ll-stage ${color}">${status}</span>
    <time title="${time(at)} МСК">${dateLabel(at)}</time>
    ${action||html`<a class="ll-more" href="${url}">Подробнее ${icon('chevron-right',15)}</a>`}
  </li>`;
}
function staffOrders(profile,index,store,nonce){
  // Use the same ordered, deduplicated view as the archive. Never persist this
  // index in a session, which can easily outlive several mirror refreshes.
  const recent=index?.visible?.slice(0,3)??summary(store).recent.slice(0,3).map(r=>({row:store.get(r.id)}));
  return html`<div class="ll-order-head"><h2>Последние заказы</h2>
    <form class="ll-find-order" action="/search" method="post" role="search" autocomplete="off">
      ${tokenField(profile.token)}<button aria-label="Найти заказ">${icon('search')}</button>
      <input type="search" name="q" data-phone="search" aria-label="Поиск заказов" maxlength="120" placeholder="Поиск по телефону, имени или № заказа">
    </form>${nonce&&html`<script src="/deskPhone.js" nonce="${nonce}" defer></script>`}
  </div>
  ${!recent.length&&html`<p>Здесь появятся новые заказы по мере обновления архива.</p>`}
  <ul>${recent.map(e=>{
    const url='/manager/v2-orders/new?repeat=';
    if(e.origin==='archive'){
      const canRepeat=e.uid&&index.cards.has(e.uid)&&e.lines.some(l=>!l.cancelled);
      return entry({title:e.order.name||e.order.kennel||'Покупатель не указан',sub:'№ '+e.number+' · Архив 1С',
        url:'/history/'+e.ref,amount:rub(e.total),at:e.date,status:e.statusLabel,
        action:canRepeat&&html`<a class="ll-again" href="${url+e.ref}&amp;subject=u${e.uid}">${repeat}</a>`});
    }
    const row=e.row;
    if(!row||row.removed)return '';
    const o=row.order,due=amounts(o);
    const kind=roles.shopper(o.details?.kind)?roles.title(o.details.kind):'Сайт';
    return entry({title:buyerOf(row).name||'Покупатель не указан',sub:'№ '+row.id+' · '+kind,
      url:'/orders/'+row.id,amount:due&&!due.provisional?rub(due.total):'Уточняется',at:o.created_at,status:orderStage(o),
      action:desk.buyerOf(row)&&o.items?.length>0&&html`<a class="ll-again" href="${url+row.id}">${repeat}</a>`});
  })}</ul>
  ${profile.role==='admin'&&require('./actingView').shortcut(profile.token)}`;
}
function ownOrders(profile){
  const real=history.purchases(profile);
  const trials=profile.readOnly?[]:(profile.shop?.history||[]).filter(r=>!r.mirrored);
  const recent=trials.concat(real).sort((a,b)=>Date.parse(b.date)-Date.parse(a.date)).slice(0,3);
  return html`<div class="ll-order-head"><h2>Последние заказы</h2><a href="/purchases">Все заказы ${icon('chevron-right',16)}</a></div>
    ${profile.readOnly&&html`<p>Просмотр истории клиента. Корзина и избранное с рабочего сайта не переносятся.</p>`}
    ${!recent.length&&html`<div class="ll-first"><span class="ll-tile">${icon('package',27)}</span>
      <div><h3>Покупок пока нет</h3><p>Здесь можно будет посмотреть состав заказа и повторить покупку.</p></div></div>`}
    <ul>${recent.map(o=>entry({title:'Заказ № '+o.number,sub:o.mirrored?history.source(o):'Теневой режим',url:'/purchases',
      at:o.date,status:o.mirrored?o.statusLabel:'Создан',amount:rub(o.total),
      action:!profile.readOnly&&(!o.mirrored||history.repeatable(profile,o))&&html`<form method="post" action="/cart">
        ${tokenField(profile.token)}<input type="hidden" name="kind" value="${profile.role}">${history.repeatFields(o)}
        <button class="ll-again" name="action" value="${o.mirrored?'repeatPurchase':'repeat'}">${repeat}</button></form>`}))}</ul>`;
}
function home({profile,store,index,applicationBox,phoneNonce,links,labels,defaultsSaved}){
  const {role,personal:data}=profile,staff=roles.staff(role),owner=role==='owner',admin=role==='admin';
  const saved=(staff||role==='applicant')&&applicationBox?.get();
  let shortcut,main,primary;
  if(staff){
    primary=['/manager/v2-orders','plus','Создать заказ'];
    main=staffOrders(profile,index,store,phoneNonce);
    shortcut=[
      ['/','package','Общий архив','Поиск по клиенту и номеру заказа'],
      ['/applications','clipboard-list','Заявки в клуб',labels[saved?.status]||'Проверить анкеты'],
      !admin&&['/profile','settings','Настройки заказов','Склад и менеджер 1С'],
      (role==='lead'||admin)&&['/team','users','Заказы отдела','Сводка по статусам'],
      profile.hasArchive&&roles.allowed(role,'/history/report',false)&&['/history/report','list-ordered','Продажи по менеджерам','По данным в заказах'],
      admin&&profile.hasArchive&&['/history/review','users','Связать с клиентами','Проверить совпадения в архиве'],
      admin&&['/cjm','git-compare-arrows','Сверка с 1С','Заказы и интеграции'],
      admin&&['/roles','shield-check','Управление доступом','Пароли кабинетов Shadow']
    ];
  }else if(roles.shopper(role)){
    main=ownOrders(profile);
    primary=['/catalog','shopping-bag','Открыть каталог'];
    const next=data.entries.find(e=>!e.done),count=shop.size(profile);
    shortcut=[
      ['/profile',owner?'paw-print':'house',owner?'Мой питомец':'Мой питомник',data.name||'Заполнить профиль'],
      owner?['/profile#records','calendar-days','Календарь ухода',next?next.day.split('-').reverse().join('.')+' · '+next.title:'Добавить событие']:
        ['/profile#records','users','Приглашённые семьи','Черновики приглашений · '+data.entries.length],
      ['/profile#favorites','heart','Избранное','Сохранено товаров · '+data.favorites.length],
      ['/cart','shopping-basket','Корзина',count?'В корзине · '+count+' шт.':'Пока пуста']
    ];
  }else{
    primary=['/application','file-text',saved?'Моя заявка':'Заполнить анкету'];
    main=html`<h2>Вступление в клуб</h2><div class="ll-first"><span class="ll-tile">${icon(saved?'clock-3':'file-text',26)}</span>
      <div><h3>${labels[saved?.status]||'Заявка ещё не подана'}</h3>
      <p>${saved?[roles.title(saved.kind),saved.city].filter(Boolean).join(' · '):'Выберите, для кого покупаете, и заполните анкету. Решение появится здесь.'}</p></div></div>`;
    shortcut=[['/application','clipboard-list','Моя заявка',saved?'Данные и решение':'Перейти к заполнению'],['/club','house','О клубе','Для владельцев и заводчиков']];
  }
  return html`<div class="ll-desktop-home" data-home="${role}">
    ${defaultsSaved&&html`<p class="ll-hint" role="status">Настройки заказов сохранены.</p>`}
    <section class="ll-welcome"><h1>Мой кабинет</h1><p>Добрый день!</p>
      <a href="${primary[0]}">${icon(primary[1],22)} ${primary[2]}</a>
    </section>
    <div class="ll-home-columns"><section>${main}</section>
    <aside><h2>Быстрый доступ</h2>${links(shortcut)}</aside></div>
  </div>`;
}
module.exports={home};
