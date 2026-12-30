'use strict';
const {randomUUID}=require('node:crypto');
const {html,frame,icon,tokenField}=require('./view').helpers;
const roles=require('./roles');
const shop=require('./shop');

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
const customerProduct=(snapshot,id,role)=>snapshot?.products?.find(p=>p.id===id&&p.linked&&p[role]>0);
function settings(profile,data,snapshot,availability,cityNonce,error){
  const owner=profile.role==='owner',token=tokenField(profile.token);
  const warehouse=profile.warehouses?.find(w=>w.id===profile.orderWarehouse);
  const recordTitle=owner?'Календарь ухода':'Приглашённые семьи';
  const title=owner?'Мой питомец':'Мой питомник';
  return frame(title,html`<div class="ll-dash"><a href="/account">← Мой кабинет</a><h1>${title}</h1>
    <p class="ll-hint">${profile.actingCustomer?
      'Изменения профиля, избранное, корзина и пробные заказы сохраняются до выхода из этого кабинета в Shadow. Клиент их не увидит.':
      profile.readOnly||profile.shop?.history?.[0]?.mirrored?
      'Показаны доступные сведения из заказов. Данные питомцев и избранное с рабочего сайта не переносятся.':
      'Профиль для проверки в Shadow. Сведения не передаются на рабочий сайт. Используйте вымышленные данные.'}</p>
    ${error&&html`<p role="alert">${error}</p>`}
    ${require('./shopCity').picker(profile,'/profile',cityNonce)}
    <form class="panel" method="post" action="/profile">${token}
      ${field(owner?'Кличка':'Название питомника','name',data.name)}
      ${field('Порода','breed',data.breed,true)}
      ${field('Населённый пункт доставки','city',data.city,true)}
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
          <input type="hidden" name="favoriteState" value="0">
          ${p?html`<div><a href="/catalog?kind=${profile.role}&amp;id=${id}">${p.name} · ${p.pack}</a>
            ${warehouse&&require('./storefront').stock(p,availability?.stocks,warehouse)}</div>`:html`<span>Товар недоступен</span>`}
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
function show({path,profile,post,b,store,snapshot,availability,applicationBox,send,redirect,index,phoneNonce,cityNonce}){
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
      if(!next)return send(422,settings(profile,data,snapshot,availability,cityNonce,'Проверьте поля и наличие товара. Можно сохранить до 100 записей.'));
      profile.favorites=data.favorites;
      return redirect(next);
    }
    return send(200,settings(profile,data,snapshot,availability,cityNonce));
  }
  const content=require('./home').home({profile,store,index,snapshot,applicationBox,phoneNonce,cityNonce});
  return send(200,frame('Мой кабинет',content,token,false,role,shop.size(profile)));
}
module.exports={show};
