'use strict';
const {randomUUID}=require('node:crypto');
const {html,frame,rub,icon,tokenField}=require('./view').helpers;
const {thumb,countText}=require('./catalogView');
const roles=require('./roles');
const shop=require('./shop');
const {summary}=require('./cabinets');

const cat=html`<img class="ll-cat" src="/brand/cat.svg" width="94" height="80" alt="">`;
function mast(path,shape,label,title,description){
  return html`<a class="ll-mast" href="${path}"><div><small>${label}</small><strong>${title}</strong>
    <span>${description}</span></div>${shape==='cat'?cat:html`<span class="ll-bubble">${icon(shape,29)}</span>`}</a>`;
}
function links(entries){
  return html`<div class="ll-links">${entries.filter(Boolean).map(([path,shape,name,description])=>html`
    <a href="${path}"><span class="ll-tile">${icon(shape,21)}</span>
    <span><b>${name}</b>${description&&html`<small>${description}</small>`}</span>${icon('chevron-right',18)}</a>`)}</div>`;
}
const labels={pending:'На рассмотрении',approved:'Одобрена',rejected:'Отклонена'};
function staff(profile,store,applicationBox){
  const {role,defaultsSaved}=profile;
  delete profile.defaultsSaved;
  const {recent,total,issues}=summary(store);
  const discrepancy=issues.find(i=>i.invoice);
  const latest=recent[0];
  const admin=role==='admin',lead=role==='lead';
  const submission=applicationBox?.get();
  const focus=admin?(discrepancy?
    mast('/orders/'+discrepancy.id+'#invoice','git-compare-arrows','Документы 1С','Сверить заказ № '+discrepancy.id,'Сумма счёта отличается от заказа'):
    mast('/cjm','git-compare-arrows','Документы 1С','Сверка с 1С','Проверить данные сайта и 1С')):
    lead?mast('/team','users','Заказы отдела','Всего заказов · '+total,'Сводка по статусам'):
      mast('/manager/v2-orders','circle-plus','Работа с клиентом','Создать заказ','Подобрать товары и серии');
  return html`${defaultsSaved&&html`<p class="ll-hint" role="status">Настройки заказов сохранены.</p>`}${focus}
    ${admin&&require('./actingView').shortcut(profile.token)}
    <h2>Разделы</h2>
    ${links([
      roles.manager(role)&&['/profile','settings','Настройки заказов','Склад и менеджер 1С по умолчанию'],
      ['/','list-ordered','Общий архив','Поиск по клиенту, номеру сайта или 1С'],
      admin&&profile.hasArchive&&['/history/review','users','Связать с клиентами','Проверить совпадения и разделить заказы'],
      profile.hasArchive&&roles.allowed(role,'/history/report',false)&&['/history/report','list-ordered','Продажи по менеджерам','По данным в заказах'],
      ['/applications','clipboard-list','Заявки в клуб',labels[submission?.status]||'Проверить анкеты'],
      admin&&['/team','users','Заказы отдела','Сводка по статусам'],
      admin&&['/cjm','git-compare-arrows','Сверка CJM','Рабочие заказы и интеграции'],
      admin&&['/roles','shield-check','Управление доступом','Выдать или отозвать пароль Shadow']
    ])}
    ${latest&&html`<div class="heading"><h2>Последний заказ</h2><a href="/">Все заказы</a></div>
      <a class="panel ll-recent" href="/orders/${latest.id}"><b>Заказ № ${latest.id}</b><strong>${latest.amount}</strong>
        <small>${latest.label}</small>${icon('chevron-right',18)}</a>`}
    <a class="ll-cta" href="/manager/v2-orders">${icon('plus')} Создать заказ</a>`;
}
function shopAccount(profile,data,snapshot){
  const owner=profile.role==='owner',order=shop.last(profile),count=shop.size(profile);
  const mirrored=order?.mirrored,history=require('./customerHistory');
  const club=owner?mast('/profile','cat','Мой питомец',data.name||'Добавить питомца',data.breed||'Порода и календарь ухода'):
    mast('/profile','house','Мой питомник',data.name||'Добавить питомник',[data.breed,data.city].filter(Boolean).join(' · ')||'Название, порода и город');
  const next=data.entries.find(x=>!x.done);
  return html`${profile.readOnly&&mirrored&&html`<p class="ll-hint">Показана история заказов клиента. Корзина и избранное с рабочего сайта не переносятся.</p>`}${club}
    <div class="heading"><h2>Последний заказ</h2><a href="/purchases">Все заказы ${icon('chevron-right',15)}</a></div>
    <section class="panel ll-last">${order?html`
      ${mirrored&&html`<small>${history.source(order)} · ${require('./view').helpers.time(order.date)}</small>`}
      <div class="heading"><h3>Заказ № ${order.number}</h3><strong>${rub(order.total)}</strong></div>
      <div class="heading"><div><span class="tag">${mirrored?order.statusLabel:'Создан в Shadow'}</span><small>${order.receiving}</small></div>
        <div class="ll-photos">${order.items.slice(0,2).map(i=>{
          const product=snapshot?.products?.find(p=>p.id===i.id&&p.sku===i.sku&&(!i.pack||p.pack===i.pack));
          return product?thumb(html,product):null;
        })}</div></div>
      ${!profile.readOnly&&(!mirrored||order.canRepeat)&&html`<form action="/cart" method="post">${tokenField(profile.token)}
        <input type="hidden" name="kind" value="${profile.role}">
        ${history.repeatFields(order)}
        <button class="quiet" name="action" value="${mirrored?'repeatPurchase':'repeat'}">${icon('rotate-ccw',17)} Повторить заказ</button>
      </form>`}`:html`<h3>Покупок пока нет</h3><p>Здесь появится ваш последний заказ.</p>`}</section>
    ${links([
      owner?['/profile#records','calendar-days','Календарь ухода',next?dateLabel(next.day)+' · '+next.title:'Добавить событие']:
        ['/profile#records','users','Приглашённые семьи','Черновики приглашений · '+data.entries.length],
      ['/profile#favorites','heart','Избранное','Сохранено товаров · '+data.favorites.length],
      ['/cart','shopping-basket','Корзина',count?countText(count):'Пока пуста'],
      ['/profile','settings','Настройки',owner?'Питомец и адрес получения':'Питомник и адрес получения']
    ])}
    <a class="ll-cta" href="/catalog">${icon('shopping-bag',18)} Открыть каталог</a>`;
}
function applicant(box){
  const saved=box.get();
  return html`${mast('/application',saved?'clock-3':'file-text','Вступление в клуб',labels[saved?.status]||'Заполнить анкету',
    saved?[saved.kind==='breeder'?'Заводчик':'Владелец',saved.city].join(' · '):'Подайте заявку на вступление')}
    ${links([['/application','file-text','Моя заявка',saved?'Данные и решение':'Перейти к заполнению'],['/club','house','Главная','О клубе ЛигаЛап']])}`;
}
function club(profile,submitted){
  const option=(kind,shape,label,detail)=>html`<button type="submit" name="kind" value="${kind}">
    <span class="ll-tile">${icon(shape,21)}</span>
    <span><b>${label}</b><small>${detail}</small></span>${icon('chevron-right',18)}</button>`;
  return frame('Клуб ЛигаЛап',html`<div class="ll-dash">
    <section class="ll-hero"><b>КЛУБ ЛИГАЛАП</b><h1>Всё для питомца<br>в одном месте</h1>
      <p>Клуб для заводчиков и владельцев кошек и собак</p>${cat}</section>
    ${submitted?html`<a class="ll-cta" href="/application">Моя заявка</a>`:html`
      <h2>Для кого вы покупаете?</h2>
      <form class="ll-links" method="post" action="/club">${tokenField(profile.token)}
        ${option('breeder','paw-print','Я заводчик','Заказываю для питомника')}
        ${option('owner','heart','Я владелец','Покупаю для своего питомца')}
      </form><a class="ll-cta" href="/application">Вступить в клуб</a>`}</div>`,profile.token,false,profile.role);
}
const dateLabel=day=>day.split('-').reverse().join('.');
const field=(label,key,value,optional=false)=>html`<label>${label}<input name="${key}" value="${value}" maxlength="80" ${optional?'':'required'}></label>`;
const customerProduct=(snapshot,id,role)=>snapshot?.products?.find(p=>p.id===id&&p.linked&&p[role]>0);
function settings(profile,data,snapshot,error){
  const owner=profile.role==='owner',token=tokenField(profile.token);
  const recordTitle=owner?'Календарь ухода':'Приглашённые семьи';
  const title=owner?'Мой питомец':'Мой питомник';
  return frame(title,html`<div class="ll-dash"><a href="/account">← Мой кабинет</a><h1>${title}</h1>
    <p class="ll-hint">${profile.readOnly||profile.shop?.history?.[0]?.mirrored?
      'Показаны доступные сведения из заказов. Данные питомцев и избранное с рабочего сайта не переносятся.':
      'Профиль для проверки в Shadow. Сведения не передаются на рабочий сайт. Используйте вымышленные данные.'}</p>
    ${error&&html`<p role="alert">${error}</p>`}
    <form class="panel" method="post" action="/profile">${token}
      ${field(owner?'Кличка':'Название питомника','name',data.name)}
      ${field('Порода','breed',data.breed,true)}
      ${field('Город','city',data.city,true)}
      ${field('Адрес до дома','street',data.street,true)}
      <button name="action" value="save">Сохранить</button>
    </form>
    <section id="records"><h2>${recordTitle}</h2>
      ${!owner&&html`<p>В теневой версии сохраняются только черновики. Сообщения семьям не отправляются.</p>`}
      ${data.entries.map(e=>html`<form class="ll-event" method="post" action="/profile#records">
        ${token}<input type="hidden" name="id" value="${e.id}">
        <div><b>${e.title}</b><small>${owner?dateLabel(e.day)+(e.done?' · Выполнено':''):'Черновик'}</small></div>
        ${owner&&html`<button class="quiet" name="action" value="toggle">${e.done?'Вернуть':'Готово'}</button>`}
        <button class="quiet" name="action" value="remove">Удалить</button></form>`)}
      <form class="panel" method="post" action="/profile#records">${token}
        ${field(owner?'Событие':'Кличка питомца','title','')}
        ${owner&&html`<label>Дата<input name="day" type="date" required></label>`}
        <button name="action" value="add">${owner?'Добавить событие':'Сохранить приглашение'}</button>
      </form></section>
    <section id="favorites"><h2>Избранное</h2>
      ${!data.favorites.length&&html`<p>Добавьте товар в избранное из его карточки.</p>`}
      ${data.favorites.map(id=>{
        const p=customerProduct(snapshot,id,profile.role);
        return html`<form class="ll-event" action="/profile" method="post">
          ${token}<input type="hidden" name="id" value="${id}">
          ${p?html`<a href="/catalog?kind=${profile.role}&amp;id=${id}">${p.name} · ${p.pack}</a>`:html`<span>Товар недоступен</span>`}
          <button class="quiet" name="action" value="favorite">Убрать</button></form>`;
      })}
      <p><a href="/catalog">Открыть каталог</a></p></section></div>`,profile.token,false,profile.role,shop.size(profile));
}
const text=v=>typeof v==='string'&&v.trim().length<=80&&!/[<>\x00-\x1f]/.test(v)?v.trim():'';
function update({profile,data,snapshot,b}){
  const owner=profile.role==='owner';
  if(b.action==='save'&&text(b.name)){
    for(const key of ['name','breed','city','street'])data[key]=text(b[key]);
    return '/account';
  }
  if(b.action==='favorite'&&/^[1-9]\d{0,9}$/.test(b.id)){
    const id=Number(b.id),found=data.favorites.includes(id);
    if(found)data.favorites=data.favorites.filter(k=>k!==id);
    else if(data.favorites.length<100&&customerProduct(snapshot,id,profile.role))data.favorites.push(id);
    else return null;
    return '/profile#favorites';
  }
  if(b.action==='add'&&text(b.title)&&data.entries.length<100){
    const day=owner?b.day:'';
    if(owner&&(!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||new Date(day).toISOString().slice(0,10)!==day))return null;
    data.entries.push({id:randomUUID(),title:text(b.title),day,done:false});
    if(owner)data.entries.sort((a,b)=>a.day.localeCompare(b.day));
    return '/profile#records';
  }
  const entry=data.entries.find(e=>e.id===b.id);
  if(!entry)return null;
  if(b.action==='remove')data.entries=data.entries.filter(e=>e!==entry);
  else if(b.action==='toggle'&&owner)entry.done=!entry.done;
  else return null;
  return '/profile#records';
}
function show({path,profile,post,b,store,snapshot,applicationBox,send,redirect,index,phoneNonce}){
  const {role,token}=profile;
  if(!roles.allowed(role,path,post))return send(403);
  if(path==='/club'){
    if(!post)return send(200,club(profile,applicationBox.get()));
    if(!roles.shopper(b.kind))return send(422);
    profile.intended=b.kind;
    return redirect('/application');
  }
  if(path==='/profile'){
    const data=profile.personal;
    if(!data)return send(403);
    if(post){
      const next=update({profile,data,snapshot,b});
      if(!next)return send(422,settings(profile,data,snapshot,'Проверьте поля и наличие товара. Можно сохранить до 100 записей.'));
      profile.favorites=data.favorites;
      return redirect(next);
    }
    return send(200,settings(profile,data,snapshot));
  }
  const desktop=require('./desktopHome').home({profile,store,index,applicationBox,phoneNonce,links,labels,defaultsSaved:profile.defaultsSaved});
  const content=roles.shopper(role)?shopAccount(profile,profile.personal,snapshot):
    roles.staff(role)?staff(profile,store,applicationBox):applicant(applicationBox);
  return send(200,frame('Мой кабинет',html`<div class="ll-dash ll-mobile-home"><h1>Мой кабинет</h1>${content}</div>${desktop}`,token,false,role,shop.size(profile)));
}
module.exports={show};
