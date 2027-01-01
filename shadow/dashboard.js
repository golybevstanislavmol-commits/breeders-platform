'use strict';
const {randomUUID}=require('node:crypto');
const {html,frame,icon,tokenField}=require('./view').helpers;
const roles=require('./roles');
const shop=require('./shop');
const addresses=require('./shopAddresses');
const mail=require('./notificationEmail');

const cat=html`<img class="ll-cat" src="/brand/cat.svg" width="94" height="80" alt="">`;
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
const field=(label,key,value,optional=false)=>html`<label>${label}<input id="${key}" name="${key}" value="${value}" maxlength="80" ${optional?'':'required'}></label>`;
const {orderable}=require('./catalogPrice');
const customerProduct=(snapshot,id,role)=>snapshot?.products?.some(p=>p.id===id&&orderable(snapshot,p,role));
function invitation(entry,kennel){
  const sender=kennel?'Питомник «'+kennel+'» приглашает':'Приглашаем';
  return html`<button type="button" data-invite hidden aria-label="Поделиться приглашением · ${entry.title}">Поделиться приглашением</button>
    <details class="ll-invite"><summary>Текст приглашения</summary>
      <p>${sender} вас в клуб «ЛигаЛап»! Питомец — ${entry.title}. Чтобы вступить в клуб, подайте заявку владельца питомца.</p>
      <a href="/application?kind=owner">Ссылка на заявку для семьи</a>
    </details>
    <small class="ll-invite-status" role="status"></small>`;
}
function settings(profile,data,snapshot,cityNonce,error,addressState,contact){
  const owner=profile.role==='owner',token=tokenField(profile.token);
  const recordTitle=owner?'Календарь ухода':'Приглашённые семьи';
  const title=owner?'Мой питомец':'Мой питомник';
  return frame(title,html`<div class="ll-dash"><h1>${title}</h1>
    ${profile.actingCustomer&&html`<p class="ll-hint">Изменения профиля, избранного, корзины и черновики заказов сохраняются до выхода из этого кабинета. Клиент их не увидит.</p>`}
    ${error&&html`<p role="alert">${error}</p>`}
    <form class="panel" method="post" action="/profile">${token}
      ${field(owner?'Кличка':'Название питомника','name',data.name)}
      ${field('Порода','breed',data.breed,true)}
      <button name="action" value="save">Сохранить</button>
    </form>
    ${addresses.section(profile,addressState)}
    <section class="ll-notifications" id="notifications"><h2>Уведомления</h2>
      <form class="panel" method="post" action="/profile#notifications">${token}
        <input type="hidden" name="revision" value="${contact?.revision||'none'}">
        ${contact?.error&&html`<p role="alert">${contact.error}</p>`}
        ${mail.field(contact?.email||'')}
        <button name="action" value="notification-email">Сохранить email</button>
      </form>
    </section>
    <section id="records"><h2>${recordTitle}</h2>
      ${owner?html`<p>События видны в кабинете. Автоматических напоминаний по СМС и email нет.</p>`:html`<p>Сохраните приглашение и поделитесь им с семьёй. ЛигаЛап не отправляет сообщения автоматически.</p>`}
      ${data.entries.map(e=>html`<form class="ll-event" method="post" action="/profile#records">
        ${token}<input type="hidden" name="id" value="${e.id}">
        <div><b>${e.title}</b>${owner&&html`<small>${dateLabel(e.day)+(e.done?' · Выполнено':'')}</small>`}</div>
        ${owner&&html`<button class="quiet" name="action" value="toggle">${e.done?'Вернуть':'Готово'}</button>`}
        <button class="quiet" name="action" value="remove">Удалить</button>
        ${!owner&&invitation(e,data.name)}</form>`)}
      ${!owner&&data.entries.length>0&&cityNonce&&html`<script src="/invitationClient.js" nonce="${cityNonce}" defer></script>`}
      <form class="panel" method="post" action="/profile#records">${token}
        ${field(owner?'Событие':'Кличка питомца','title','')}
        ${owner&&html`<label>Дата<input name="day" type="date" required></label>`}
        <button name="action" value="add">${owner?'Добавить событие':'Сохранить приглашение'}</button>
      </form></section>
  </div>`,profile.token,false,profile.role,shop.navigation(profile,snapshot,'/profile',cityNonce));
}
const text=v=>typeof v==='string'&&v.trim().length<=80&&!/[<>\x00-\x1f]/.test(v)?v.trim():'';
function update({profile,data,snapshot,b}){
  const owner=profile.role==='owner';
  if(b.action==='save'&&text(b.name)){
    for(const key of ['name','breed'])data[key]=text(b[key]);
    return '/account';
  }
  if(b.action==='favorite'&&typeof b.id==='string'&&/^[1-9]\d{0,9}$/.test(b.id)&&Number(b.id)<=2147483647){
    const id=Number(b.id),found=data.favorites.includes(id);
    // Only forms loaded before the rollout still request a toggle.
    const state=b.favoriteState===undefined?(found?'0':'1'):b.favoriteState;
    if(state!=='0'&&state!=='1')return null;
    if(state==='1'&&!found){
      if(data.favorites.length>=100||!customerProduct(snapshot,id,profile.role))return null;
      data.favorites.push(id);
    }
    if(state==='0'&&found)data.favorites=data.favorites.filter(k=>k!==id);
    return '/favorites';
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
function show({path,profile,post,b,store,snapshot,applicationBox,send,redirect,index,phoneNonce,cityNonce,notification,partial,trials,orderViewer}){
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
    if(!post||b.action!=='favorite')addresses.seed(data);
    const contact={email:notification?.get(),revision:notification?.revision()};
    const render=(error,addressState)=>settings(profile,data,snapshot,cityNonce,error,addressState,contact);
    if(post){
      if(b.action==='notification-email'){
        if(!notification||typeof b.email!=='string'||!b.revision)return send(400);
        const email=mail.parse(b.email);
        if(email===null){
          contact.error=mail.error;
          contact.email=b.email;
          return send(422,render());
        }
        if(!notification.set(email,b.revision)){
          contact.error='Email изменился в другой вкладке. Проверьте адрес и сохраните ещё раз.';
          return send(409,render());
        }
        return redirect('/profile#notifications');
      }
      if(b.action?.startsWith('address-')){
        const state=addresses.update(data,b);
        if(state.to)return redirect(state.to);
        return send(state.error?422:200,render(null,state));
      }
      const next=update({profile,data,snapshot,b});
      if(!next){
        addresses.seed(data);
        return send(422,render('Проверьте поля и наличие товара. Можно сохранить до 100 записей.'));
      }
      profile.favorites=data.favorites;
      return redirect(next);
    }
    return send(200,render());
  }
  const content=require('./home').home({profile,store,index,snapshot,applicationBox,phoneNonce,partial,trials,orderViewer});
  return send(200,frame('Мой кабинет',content,token,false,role,{...shop.navigation(profile,snapshot,'/account',cityNonce),home:true}));
}
module.exports={show};
