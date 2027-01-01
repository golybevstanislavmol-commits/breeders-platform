'use strict';
const {html,icon,tokenField,time}=require('./view').helpers;
const {repeatRef}=require('./deskRepeat');
const {summary,feed,amountOf}=require('./cabinets');
const roles=require('./roles');
const history=require('./customerHistory');
const desk=require('./v2Checkout');
const {productUrl,thumb}=require('./catalogView');

const labels={clarify:'Нужно уточнение',pending:'На рассмотрении',approved:'Одобрена',rejected:'Отклонена'};
function links(entries){
  return html`<div class="ll-links">${entries.filter(Boolean).map(([path,shape,name,description])=>html`
    <a href="${path}"><span class="ll-tile">${icon(shape,21)}</span>
    <span><b>${name}</b>${description&&html`<small>${description}</small>`}</span>${icon('chevron-right',18)}</a>`)}</div>`;
}

const dateLabel=value=>{
  const d=Date.parse(value);
  if(!Number.isFinite(d))return '—';
  const offset=Math.floor((Date.now()+10800000)/86400000)-Math.floor((d+10800000)/86400000);
  if(offset!==0&&offset!==1)return time(value);
  return (offset?'Вчера':'Сегодня')+', '+time(value).slice(-5);
};
const repeat=html`${icon('rotate-ccw',18)} Повторить`;
function entry({title,sub,url,amount,status,at,action,photos}){
  const color=/отмен|отклон/i.test(status)?'cancelled':/отгружен|доставлен/i.test(status)?'done':'waiting';
  const caption=html`<b>${title}</b><small>${sub}</small>`;
  return html`<li class="ll-order-line">
    <div class="ll-order-link">${action?html`<a href="${url}">${caption}</a>`:caption}${photos}</div>
    <strong>${amount}</strong><span class="ll-stage ${color}">${status}</span>
    <time title="${time(at)} МСК">${dateLabel(at)}</time>
    ${action||html`<a class="ll-more" href="${url}">Подробнее ${icon('chevron-right',15)}</a>`}
  </li>`;
}
function staffOrders(profile,recent,nonce){
  // Install the handler before the first interactive field. A deferred
  // script may arrive after Enter and leave a POST in the back stack.
  const {listKey}=require('./staffView');
  return html`<div class="ll-order-head"><h2>${roles.manager(profile.role)?'Мои заказы':'Последние заказы'}</h2>
    <form class="ll-find-order" data-key="${listKey(profile.token)}" action="/search" method="post" role="search" autocomplete="off">
      ${profile.hasArchive&&nonce&&html`<script nonce="${nonce}">
        document.currentScript.parentElement.addEventListener('submit',function(event){
          if(event.defaultPrevented)return;
          try{
            sessionStorage.setItem('ll-list-orders',JSON.stringify({k:this.dataset.key,at:Date.now(),lookup:this.elements.q.value}));
          }catch{return}
          event.preventDefault();
          location.assign('/');
        });
      </script>`}
      ${tokenField(profile.token)}<button aria-label="Найти заказ">${icon('search')}</button>
      <input type="search" name="q" data-phone="search" aria-label="Поиск заказов" maxlength="120" placeholder="Телефон, имя или № заказа">
    </form>${nonce&&html`<script src="/deskPhone.js" nonce="${nonce}" defer></script>`}
  </div>
  ${!recent.length&&html`<p>Здесь появятся новые заказы после обновления данных.</p>`}
  <ul>${recent.map(r=>{
    const e=r.entry,kind=e.row?.order?.details?.kind;
    // An unlinked document still needs an explicit choice on the card.
    const linked=e.origin==='site'?desk.buyerOf(e.row):r.subject&&(e.origin==='archive'||e.uid||e.contact);
    const key=linked&&repeatRef(e);
    const subject=e.origin==='archive'?'&subject='+r.subject:'';
    const sub=[r.number?'№ '+r.number:'Без номера',roles.shopper(kind)&&roles.title(kind),r.manager&&'Менеджер · '+r.manager].filter(Boolean).join(' · ');
    return entry({title:r.name||r.kennel||'Покупатель не указан',sub,
      url:r.path,amount:amountOf(r),at:r.date,status:r.status,
      action:key&&html`<a class="ll-again" href="${desk.base}/new?repeat=${key}${subject}">${repeat}</a>`});
  })}</ul>
  ${profile.role==='admin'&&require('./actingView').shortcut(profile.token)}`;
}
function ownOrders(profile,snapshot,partial){
  const recent=history.purchases(profile,{drafts:true}).slice(0,3);
  const catalog=recent.length?new Map(snapshot?.products?.map(p=>[p.id,p])):null;
  function photos(order){
    const products=order.items.slice(0,2).map(item=>history.productFor(order,item,catalog)).filter(Boolean);
    const packs=new Map(products.map(p=>[p.id,p]));
    return packs.size?html`<span class="ll-photos">${Array.from(packs.values(),p=>html`
      <a href="${productUrl(profile.role,p.id)}" aria-label="${[p.name,p.pack].filter(Boolean).join(' · ')}">${thumb(html,p)}</a>`)}</span>`:null;
  }
  return html`<div class="ll-order-head"><h2>Последние заказы</h2></div>
    ${profile.readOnly&&html`<p class="ll-hint">Показана история заказов клиента.</p>`}
    ${!recent.length&&!partial&&html`<div class="ll-first"><span class="ll-tile">${icon('package',27)}</span>
      <div><h3>Покупок пока нет</h3><p>Здесь можно будет посмотреть состав заказа и повторить покупку.</p></div></div>`}
    <ul>${recent.map(o=>entry({title:history.title(o),url:history.path(o),photos:photos(o),
      sub:o.method||o.receiving,
      at:o.date,status:history.status(o),
      amount:amountOf(o),
      action:history.actions(profile,o,snapshot,'home')}))}</ul>`;
}
function home({profile,store,index,snapshot,applicationBox,phoneNonce,partial,trials,orderViewer}){
  const {role,personal:data,defaultsSaved}=profile,staff=roles.staff(role),owner=role==='owner',admin=role==='admin';
  const saved=(staff||role==='applicant')&&applicationBox?.get();
  let shortcut,main,primary;
  if(staff){
    delete profile.defaultsSaved;
    const rows=feed(store,index,trials,role);
    const team=role==='lead'||admin?summary(store,index,trials,role,rows):null;
    const mismatch=admin&&team.issues.find(i=>i.invoice&&!i.cancelled);
    primary=['/manager/v2-orders','plus','Создать заказ'];
    const recent=admin?rows:rows.filter(r=>r.owner===orderViewer?.key);
    main=staffOrders(profile,recent.slice(0,3),phoneNonce);
    shortcut=[
      mismatch&&[mismatch.path+'#invoice','git-compare-arrows','Сверить заказ № '+mismatch.number,'Сумма счёта отличается от заказа'],
      (admin||role==='lead'&&profile.allowDiscounts!==false)&&['/admin/discounts','shopping-bag','Скидки на товары','Размер, сроки и история изменений'],
      admin&&profile.accessReviews!=null&&['/access/reviews','shield-check','Помощь со входом · '+profile.accessReviews,'Проверить обращения клиентов'],
      profile.reviewAccess===true&&['/applications','file-text','Новые клиенты · '+(profile.applicationCount??0),'Проверить анкеты и назначить менеджера'],
      profile.taskCount!=null&&['/tasks','clipboard-list','Задачи · '+profile.taskCount,'Первый контакт с клиентами'],
      profile.reviewAccess==null&&['/applications','clipboard-list','Заявки в клуб',labels[saved?.status]||'Проверить анкеты'],
      admin&&profile.hasEmployees&&['/admin/staff','users','Сотрудники','Менеджеры, права доступа и привязка к 1С'],
      admin&&profile.hasLogistics&&['/admin/delivery','map-pin','Логистика','Зоны, тарифы, рейсы и самовывоз'],
      admin&&['/admin/catalog-filters','sliders-horizontal','Фильтры и характеристики','Порядок, видимость и выделение в каталоге'],
      roles.manager(role)&&['/profile','settings','Настройки заказов','Склад и менеджер 1С по умолчанию'],
      team&&['/team','users','Заказы отдела','Всего заказов · '+team.total],
      profile.hasArchive&&roles.allowed(role,'/history/report',false)&&['/history/report','list-ordered','Продажи по менеджерам','По данным в заказах'],
      admin&&profile.hasArchive&&['/history/review','users','Связать с клиентами','Проверить совпадения в заказах'],
      admin&&['/cjm','git-compare-arrows','Сверка с 1С','Заказы и интеграции'],
      admin&&['/roles','shield-check','Тестовые кабинеты','Доступ к проверочным ролям']
    ];
  }else if(roles.shopper(role)){
    main=ownOrders(profile,snapshot,partial);
    primary=['/catalog','shopping-bag','Открыть каталог'];
    const next=data.entries.find(e=>!e.done);
    shortcut=[
      !owner&&profile.hasSites&&['/app/site','house','Сайты питомников','Сайты, животные, помёты и заявки'],
      ['/profile',owner?'paw-print':'settings',owner?'Мой питомец':'Профиль заводчика',
        [data.name,data.breed,data.city].filter(Boolean).join(' · ')||(owner?'Добавить питомца':'Добавить питомник')],
      owner?['/profile#records','calendar-days','Календарь ухода',next?next.day.split('-').reverse().join('.')+' · '+next.title:'Добавить событие']:
        ['/profile#records','users','Приглашённые семьи','Сохранено приглашений · '+data.entries.length],
      ['/profile#street','map-pin','Мои адреса','Адреса доставки'],
      ['/profile#notifications','settings','Уведомления','Email для заказов']
    ];
  }else{
    const sessionOnly=applicationBox?.sessionOnly;
    primary=['/application','file-text',saved?.status==='clarify'?'Уточнить анкету':saved?'Моя заявка':'Заполнить анкету'];
    const next=saved&&!sessionOnly&&({
      pending:'Заявку проверит главный менеджер. После одобрения вы сможете открыть каталог.',
      clarify:'Откройте анкету, внесите уточнения и отправьте её повторно.',
      rejected:'Откройте заявку, чтобы узнать причину решения.',
      approved:'Заявка одобрена. Войдите в кабинет покупателя по своему телефону.'
    })[saved.status];
    main=html`<h2>Вступление в клуб</h2><div class="ll-first"><span class="ll-tile">${icon(saved?'clock-3':'file-text',26)}</span>
      <div><h3>${sessionOnly&&saved?'Черновик анкеты':labels[saved?.status]||'Заявка ещё не подана'}</h3>
      <p>${saved?[roles.title(saved.kind),saved.city].filter(Boolean).join(' · '):'Выберите, для кого покупаете, и заполните анкету.'}</p>
      ${next&&html`<p>${next}</p>`}</div></div>`;
    shortcut=[];
  }
  if(profile.canSetPassword)shortcut.push(['/password','shield-check','Пароль для входа','Задать или изменить пароль']);
  const hasLinks=shortcut.some(Boolean);
  const logout=profile.token&&html`<form class="ll-account-exit" method="post" action="/logout">
    ${tokenField(profile.token)}<button type="submit" class="quiet">${icon('log-out',18)} Выйти</button>
  </form>`;
  return html`<div class="ll-home" data-home="${role}">
    ${profile.passwordSaved&&html`<p class="ll-hint" role="status">Пароль сохранён. На других устройствах потребуется войти заново.</p>`}
    ${partial&&html`<p class="ll-hint" role="status">Часть заказов временно недоступна.</p>`}
    ${defaultsSaved&&html`<p class="ll-hint" role="status">Настройки заказов сохранены.</p>`}
    <section class="ll-welcome"><h1>Мой кабинет</h1><p>Добрый день!</p>
      <a href="${primary[0]}">${icon(primary[1],22)} ${primary[2]}</a>
    </section>
    <div class="ll-home-columns"><section>${main}</section>
    ${(hasLinks||profile.contact)?html`<aside>
      ${profile.contact&&html`<h2>Ваш менеджер</h2><p>${profile.contact.name}
        ${profile.contact.phone&&html`<br><a href="tel:${profile.contact.phone}">${profile.contact.phone}</a>`}</p>`}
      ${hasLinks&&html`<h2>Быстрый доступ</h2>${links(shortcut)}`}
      ${logout}</aside>`:logout}</div>
  </div>`;
}
module.exports={home};
