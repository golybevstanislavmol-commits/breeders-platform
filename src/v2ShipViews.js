'use strict';

const {html,rub}=require('./html');
const {moscowDay}=require('./delivery/runs');
const {addressLabel,contactsList}=require('./services/v2/ship');
const {onecForms}=require('./paymentMethods');

const day=date=>date?.split('-').reverse().join('.');
const money=n=>rub(n/100);
const option=(val,current,label)=>html`<option value="${val}" ${String(val)===String(current)&&'selected'}>${label}</option>`;
const recalc=label=>html`<button class="btn small ghost" type="submit" formnovalidate name="action" value="recalc">${label}</button>`;
const contact=(value,staff=false)=>html`<label>${staff?'Как связаться с покупателем':'Как с вами связаться'}<select name="contact">
  ${Object.entries(contactsList).map(([key,label])=>option(key,value,label))}</select></label>`;
const kennel=(items,id)=>items.length?html`<label>Питомник<select name="kennelId">
  ${option('',id,'Общий заказ')}${items.map(k=>option(k.id,id,k.title))}</select></label>`:'';
const addressInput=(a={},suggest=false,staff=false)=>html`<label>Город или область и населённый пункт<input name="city" ${suggest&&html`list="ship-cities"`} maxlength="120" value="${a.city}"></label>
  <label>Улица и дом<input name="street" maxlength="300" value="${a.street}"></label>
  <div data-address-hints hidden>
    <button type="button" class="btn small ghost">Проверить адрес</button>
    ${!staff&&html`<small>Можно вставить в поле улицы полный адрес с городом. Выберите вариант, чтобы подставить его в форму.</small>`}
    <div role="status"></div><div class="form" data-options></div>
  </div>
  <label>Квартира<input name="flat" maxlength="40" value="${a.flat}"></label>
  <label>Подъезд<input name="entrance" maxlength="40" value="${a.entrance}"></label>
  <label>Этаж<input name="floor" maxlength="20" value="${a.floor}"></label>
  <label>Домофон<input name="intercom" maxlength="40" value="${a.intercom}"></label>`;
const recipientInputs=(name,tel)=>html`<label>Имя получателя<input name="recipientName" maxlength="120" value="${name}"></label>
  <label>Телефон получателя<input name="recipientPhone" type="tel" maxlength="32" value="${tel}"></label>`;

function summary(d,q){
  const s=q.snapshot;
  return html`<section class="panel" aria-live="polite">
    <h3>${s.method==='pickup'?'Самовывоз':'Доставка'}${s.city&&' · '+s.city}</h3>
    ${s.method==='pickup'?html`<p>${q.complete?'Вся партия есть в пункте.':'Срок согласует менеджер.'}
      Дождитесь сообщения «Можно забирать».</p>${s.desiredDate&&html`<p>Желаемый день · ${day(s.desiredDate)}</p>`}`:
      q.remainingMin?html`<p>До минимума ещё ${money(q.remainingMin)}</p>
        <a href="/app/shop">Добавить товары</a> ${d.points.length>0&&html`· <a href="/app/checkout">Выбрать самовывоз</a>`}`:
      q.feeCents==null?html`<p>Дату и стоимость согласует менеджер</p><strong>Без доставки</strong>`:
      html`<p>${s.date?day(s.date)+(s.interval?' · '+s.interval:''):'Дату согласует менеджер'}</p>`}
    ${q.feeCents!=null&&!q.remainingMin&&html`<p>Стоимость · ${q.feeCents?money(q.feeCents):'Бесплатно'}</p>`}
    ${q.remainingFree>0&&html`<label>До бесплатной доставки ещё ${money(q.remainingFree)}
      <progress max="${d.route.freeFrom*100}" value="${d.route.freeFrom*100-q.remainingFree}"></progress></label>
      <a href="/app/shop">Добавить товары</a>`}
  </section>`;
}

function deskAddresses(d){
  // History is not an address-book entry. Only pass the fields needed for
  // this order, never a historical id or a previous courier instruction.
  const button=(a,prior)=>html`<button class="df-address" type="button" data-desk-address="${JSON.stringify({
    city:a.city,street:a.street,flat:a.flat,entrance:a.entrance,floor:a.floor,intercom:a.intercom,
    ...(prior?{}:{id:a.id,comment:a.note})
  })}">
    <span class="df-info"><b>${[a.city,a.street,a.flat&&'кв. '+a.flat].filter(Boolean).join(', ')}</b>
      <small>${[prior?'Прошлый заказ':'Адресная книга',a.label].filter(Boolean).join(' · ')}</small></span>
    <span class="df-address-action">Подставить</span>
  </button>`;
  const rows=[...d.addresses.map(a=>button(a,false)),...(d.priorAddresses||[]).map(a=>button(a,true))];
  return html`<div data-desk-addresses ${d.shadow&&'data-shadow'} hidden>
    ${rows.length>0&&html`<div id="df-addresses" role="group" aria-labelledby="df-address-title">
      <b id="df-address-title">Адреса клиента</b>
      <div id="df-address-list">${rows.slice(0,3)}
        ${rows.length>3&&html`<details><summary>Другие адреса · ${rows.length-3}</summary>${rows.slice(3)}</details>`}
      </div>
      <button type="button" class="df-link" data-clear-address>Новый адрес</button>
    </div>`}
    <div class="df-address-paste">
      <label>Адрес одной строкой<input id="df-full-address" autocomplete="off" maxlength="520"
        placeholder="Город, улица, дом" aria-describedby="df-address-result"></label>
      <button id="df-parse-address" type="button">Разобрать</button>
    </div>
    <small role="status" id="df-address-result"></small>
  </div>`;
}

function fields(d,q,{staff=false}={}){
  const pickup=d.method==='pickup';
  const destination=encodeURIComponent([d.point?.city,d.point?.address].join(', '));
  const run=x=>html`<label class="check"><input type="radio" name="date" value="${x.date}" ${q.snapshot.date===x.date&&'checked'}>
    ${day(x.date)}${x.interval&&' · '+x.interval}</label>`;
  return html`<div class="form" data-ship>
    <h2>Получение</h2>
    <label>Способ<select name="method">${option('delivery',d.method,'Курьером')}
      ${(d.points.length>0||pickup)&&option('pickup',d.method,'Самовывоз')}</select></label>
    ${kennel(d.kennels,d.kennelId)}<input type="hidden" name="kennelBase" value="${d.kennelId}">
    <div class="form" data-delivery ${pickup&&'hidden'}>
      <label>Адрес<select name="addressId">
      ${d.addresses.map(a=>option(a.id,d.addressId,[a.label,addressLabel(a)].filter(Boolean).join(' · ')))}${option('new',d.addressId,'Новый адрес')}</select></label>
      <input type="hidden" name="addressBase" value="${d.addressId}">
      ${staff?html`${deskAddresses(d)}<div class="df-addr">${addressInput(d.address,false,true)}</div>`:addressInput(d.address,true)}
      <datalist id="ship-cities">${d.citySuggestions?.map(city=>html`<option value="${city}"></option>`)}</datalist>
      <small>Подсказки по зонам доставки и сохранённым адресам. Для одноимённых городов укажите область.</small>
      <label>Подсказка курьеру<textarea name="comment" maxlength="500">${d.comment}</textarea></label>
      <p>Изменение подсказки действует только на этот заказ.</p>
      ${q.dates.length>0&&html`<fieldset><legend>Дата доставки</legend>
        ${q.dates.slice(0,3).map(run)}
        ${q.dates.length>3&&html`<details ${q.dates.slice(3).some(x=>x.date===q.snapshot.date)&&'open'}><summary>Другие даты</summary>
          ${q.dates.slice(3).map(run)}</details>`}
        <label class="check"><input type="radio" name="date" value="manager" ${d.date==='manager'&&'checked'}> Согласовать другую дату с менеджером</label>
      </fieldset>`}
      <label>Пожелания по времени<input name="wish" maxlength="300" value="${d.wish}"></label>
      <p>Менеджер уточнит, возможна ли доставка в это время.</p>
    </div>
    <div class="form" data-pickup ${!pickup&&'hidden'}>
      <label>Пункт выдачи<select name="point">${d.points.map(p=>option(p.point,d.point?.point,p.city+' · '+p.address))}</select></label>
      ${d.point&&html`<p>${d.point.address} · ${d.point.hours}</p>
        <p><a href="https://yandex.ru/maps/?text=${destination}" target="_blank" rel="noreferrer">Показать на карте</a>
        · <a href="https://yandex.ru/maps/?rtext=~${destination}" target="_blank" rel="noreferrer">Построить маршрут</a></p>`}
      <label>Желаемый день<input type="date" name="desiredDate" min="${moscowDay()}" value="${d.desiredDate}"></label>
    </div>
    ${recalc('Обновить условия получения')}
    <h2>Контакты</h2>
    <label>Кто получит заказ<select name="recipient">${option('me',d.recipient,staff?'Покупатель':'Я')}
      ${d.recipients.map(r=>option(r.id,d.recipient,r.name+' · '+r.phone))}
      ${option('other',d.recipient,'Другой человек')}</select></label>
    <div data-other ${d.recipient!=='other'&&'hidden'}>
      ${recipientInputs(d.recipient==='other'&&d.recipientName,d.recipient==='other'&&d.recipientPhone)}
      ${!staff&&html`<label class="check"><input type="checkbox" name="saveRecipient" value="1" ${d.saveRecipient&&'checked'}> Сохранить получателя</label>`}
    </div>
    ${contact(d.contact,staff)}
    <h2>Оплата</h2>
    ${d.payments.map(p=>html`<label class="check"><input type="radio" name="payment" value="${p.key}" data-receipt="${p.receipt?'1':'0'}"
      ${p.key===d.payment?.key&&'checked'}> ${staff?html`<span>${p.label}<small>${p.hint}</small></span>`:
        html`${p.label}<br><small>${p.hint}</small>`}</label>`)}
    <p data-payment-warning aria-live="polite">${q.warn&&'Получателю потребуется оплатить заказ'}</p>
    ${summary(d,q)}
  </div><script src="/v2Ship.js" defer></script>
    ${staff&&html`<link rel="stylesheet" href="/deliveryCheckout.css">
      <script src="/deskAddress.js" defer></script><script src="/deliveryCheckout.js" defer></script>`}
    ${(staff||!d.shadow)&&html`<script src="/v2Address.js" defer></script>`}`;
}

function addressBook({prefs,addresses,kennels,recipients}){
  const form=(action,content,label)=>html`<form method="post" class="form panel"><input type="hidden" name="action" value="${action}">
    ${content}<button class="btn">${label}</button></form>`;
  return html`<h1>Контакты и адреса</h1><a href="/app/checkout">К оформлению заказа</a>
    ${form('contact',contact(prefs.contact),'Сохранить способ связи')}
    <h2>Адреса доставки</h2>
    <p>Изменения в адресной книге не затрагивают оформленные заказы.</p>
    ${addresses.map(a=>html`<details class="panel"><summary>${a.label||'Адрес'} · ${addressLabel(a)}</summary>
      ${form('update',html`<input type="hidden" name="id" value="${a.id}">
      <input type="hidden" name="stamp" value="${require('./services/v2/ship').addressStamp(a)}">
      <label>Название<input name="label" maxlength="80" value="${a.label}"></label>${addressInput(a)}<label>Подсказка курьеру<textarea name="note" maxlength="500">${a.note}</textarea></label>
      <label class="check"><input type="checkbox" name="main" value="1" ${(prefs.primary_id||addresses[0].id)===a.id&&'checked'}> Основной адрес</label>
      ${kennel(kennels,kennels.find(k=>k.address_id===a.id)?.id)}`,'Сохранить')}
      ${form('removeAddress',html`<input type="hidden" name="id" value="${a.id}">
        <input type="hidden" name="stamp" value="${require('./services/v2/ship').addressStamp(a)}">
        <label class="check"><input type="checkbox" name="confirm" value="1" required> Удалить этот адрес вместе с привязками к питомникам и выбором основного адреса</label>`,'Удалить адрес')}
      </details>`)}
    ${form('address',html`<h3>Новый адрес</h3><label>Название<input name="label" maxlength="80"></label>${addressInput()}
      <label>Подсказка курьеру<textarea maxlength="500" name="note"></textarea></label>
      ${kennel(kennels)}<label class="check"><input type="checkbox" name="main" value="1"> Сделать основным</label>`,'Добавить адрес')}
    <h2>Получатели</h2>
    ${recipients.map(r=>form('forget',html`<input type="hidden" name="id" value="${r.id}"><p>${r.name} · ${r.phone}</p>`,'Удалить из списка'))}
    ${form('recipient',recipientInputs(),'Добавить получателя')}<script src="/v2Address.js" defer></script>`;
}
function admin(cfg){
  const post=(action,fields,label)=>html`<form class="form panel" method="post">
    <input type="hidden" name="revision" value="${cfg.revision}">
    <input type="hidden" name="action" value="${action}">${fields}
    <button class="btn">${label}</button></form>`;
  const payment=p=>post('payment',html`<input type="hidden" name="key" value="${p.key}">
    <label>Способ оплаты<input required maxlength="80" name="label" value="${p.label}"></label>
    <label>Подсказка<input maxlength="180" name="hint" value="${p.hint}"></label>
    <label>Форма оплаты в 1С<select name="form">${Object.entries(onecForms).map(([k,v])=>option(k,p.form??'',v))}</select></label>
    <label class="check"><input type="checkbox" name="receipt" value="1" ${p.receipt&&'checked'} ${p.key==='online'&&'disabled'}> Принимать при получении</label>
    <label class="check"><input type="checkbox" name="owner" value="1" ${p.owner&&'checked'}> Владельцы</label>
    <label class="check"><input type="checkbox" name="breeder" value="1" ${p.breeder&&'checked'}> Заводчики</label>`,
    p.key?'Сохранить оплату':'Добавить оплату');
  const point=p=>post('point',html`<input type="hidden" name="point" value="${p.point}">
    <label>Город<input required name="city" value="${p.city}"></label>
    <label>Адрес пункта<input required name="address" value="${p.address}"></label>
    <label>Часы работы<input required name="hours" value="${p.hours}"></label>
    <label>GUID склада, по умолчанию из настроек города<input name="warehouse" value="${p.warehouse}"></label>
    <label class="check"><input type="checkbox" name="enabled" value="1" ${p.enabled&&'checked'}> Доступен для выдачи</label>`,
    p.point?'Сохранить пункт':'Добавить пункт');
  return html`<h1>Получение и оплата</h1><h2>Способы оплаты</h2>
    ${cfg.payments.map(payment)}${payment({})}
    <h2>Самовывоз</h2>${cfg.points.map(point)}${point({})}
    <h2>Расписание</h2><a href="/admin/delivery">Зоны и базовое расписание</a>
    ${cfg.calendar.map(r=>html`<p>${r.zone} · ${day(r.date)} · ${r.full?'Рейс заполнен':r.slot||'Без интервала'}</p>`)}
    ${post('run',html`<label>Маршрут<select name="zone">
      ${cfg.config.zones.filter(z=>z.active).map(z=>option(z.id,null,z.name))}</select></label>
      <label>Дата<input type="date" name="date" min="${moscowDay()}" required></label>
      <label>Интервал<input name="interval" placeholder="10:00–14:00"></label>
      <label class="check"><input type="checkbox" name="full" value="1"> Рейс заполнен</label>`,'Сохранить расписание')}`;
}

module.exports={summary,fields,addressBook,admin};
