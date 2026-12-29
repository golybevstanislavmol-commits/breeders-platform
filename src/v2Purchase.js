'use strict';
const {html,rub,pts}=require('./html');
const {ICON,plural}=require('./views');
const {memberLabel}=require('./http/clubAccess');
const {moscowDay}=require('./delivery/runs');
const {addressLabel,contactsList}=require('./services/v2/ship');
const {summary}=require('./v2ShipViews');
const money=value=>rub(value/100);
const section=(title,body,attrs='')=>html`<section class="panel co-sec" ${attrs}>
  <h2 class="co-h"><span class="co-n" aria-hidden="true"></span>${title}</h2>${body}</section>`;
function radio(name,value,active,title,hint='',attrs=''){
  return html`<label class="co-opt"><input type="radio" name="${name}" value="${value}"
    ${String(value)===String(active)&&'checked'} ${attrs}><span class="co-opt-body">
    <b>${title}</b>${hint&&html`<span class="muted">${hint}</span>`}</span></label>`;
}
const recalc=html`<button type="submit" class="link" name="action" value="recalc" formnovalidate>Пересчитать итог</button>`;

function destination(d,editingId){
  const a=d.address;
  const address=(key,label,max=40,mode='numeric')=>html`<label>${label}<input name="${key}" maxlength="${max}"
    value="${a[key]}" inputmode="${mode}"></label>`;
  const saved=d.addresses.find(r=>String(r.id)===d.addressId);
  const editing=saved&&(editingId===d.addressId||Object.keys(a).some(key=>a[key]!==saved[key]));
  const point=encodeURIComponent([d.point?.city,d.point?.address].join(', '));
  return section('Способ получения',html`
    <div class="co-opts two">
      ${radio('method','delivery',d.method,'Курьером','По адресу')}
      ${(d.points.length||d.method==='pickup')?radio('method','pickup',d.method,'Самовывоз','Бесплатно'):''}
    </div>
    ${d.kennels.length>0&&html`<label>Питомник<select name="kennelId"><option value="">Общий заказ</option>
      ${d.kennels.map(k=>html`<option value="${k.id}" ${k.id===d.kennelId&&'selected'}>${k.title}</option>`)}
      </select></label>`}
    <input type="hidden" name="kennelBase" value="${d.kennelId}">
    <div data-delivery class="co-courier" ${d.method==='pickup'&&'hidden'}>
      ${d.addresses.length?html`<div class="co-opts addr-list">
        ${d.addresses.map(r=>html`<div class="addr-item">
           ${radio('addressId',r.id,d.addressId,html`${r.label&&html`<span class="addr-label">${r.label}</span>`} ${addressLabel(r)}`,r.note)}
           <button class="addr-edit" type="button" data-address="${r.id}" hidden>Изменить</button>
         </div>`)}
        ${radio('addressId','new',d.addressId,'+ Новый адрес')}
      </div>`:html`<input type="hidden" name="addressId" value="new">`}
      <input type="hidden" name="addressBase" value="${d.addressId}">
      <input type="hidden" name="editAddress" value="">
      <div class="addr-new" data-edited="${editing?'1':'0'}">
        ${!saved&&html`<label class="a-label">Название адреса · необязательно
          <input name="addressLabel" maxlength="80" value="${d.addressLabel}" list="coLabels" placeholder="Дом, питомник, работа…">
          <datalist id="coLabels"><option>Дом</option><option>Питомник</option><option>Работа</option><option>Дача</option></datalist></label>`}
        <label class="a-city">Населённый пункт<input name="city" value="${a.city}" maxlength="120"
          list="ship-cities" autocomplete="address-level2" placeholder="Город, посёлок или деревня"></label>
        <datalist id="ship-cities">${d.citySuggestions.map(city=>html`<option value="${city}"></option>`)}</datalist>
        <label class="a-street">Улица и дом<input name="street" value="${a.street}" maxlength="300"
          autocomplete="address-line1" placeholder="Ленина, 5"></label>
        <div data-address-hints hidden>
          <button class="link" type="button">Проверить адрес</button>
          <div role="status"></div><div data-options></div>
        </div>
        ${address('flat','Кв. / офис') }${address('entrance','Подъезд')}${address('floor','Этаж',20)}${address('intercom','Домофон',40,'text')}
        ${saved&&html`<div class="addr-act"><button type="button" class="link" data-cancel-address hidden>Отменить изменения</button>
          <a href="/app/checkout/addresses" target="_blank" rel="noopener">Изменить или удалить в адресной книге</a></div>`}
      </div>
      <label>Подсказка курьеру<input name="comment" maxlength="500" value="${d.comment}" placeholder="Например, въезд со двора"></label>
      ${saved&&html`<small class="muted">Подсказка для этого заказа не заменит сохранённую.</small>`}
    </div>
    <div data-pickup class="co-courier" ${d.method!=='pickup'&&'hidden'}>
      <fieldset class="pickup-choice">
        <legend>Склад самовывоза</legend>
        <div class="co-opts">${d.points.map(p=>radio('point',p.point,d.point?.point,p.city,html`
          <span class="pickup-address">${p.address}</span>
          ${p.hours&&html`<span class="pickup-hours">${p.hours}</span>`}`))}</div>
      </fieldset>
      <div data-sync="point">${d.point&&html`
        <p><a href="https://yandex.ru/maps/?text=${point}" target="_blank" rel="noreferrer">Показать на карте</a>
        · <a href="https://yandex.ru/maps/?rtext=~${point}" target="_blank" rel="noreferrer">Построить маршрут</a></p>`}</div>
      <label>Желаемый день<input name="desiredDate" type="date" min="${moscowDay()}" value="${d.desiredDate}"></label>
    </div>
    ${recalc}`);
}
function schedule(d,q){
  const run=x=>radio('date',x.date,q.snapshot.date,x.date.split('-').reverse().join('.'),x.interval);
  return section('Когда доставить',html`
    <div data-sync="dates">${q.dates.length?html`<div class="chips-r">${q.dates.slice(0,3).map(run)}</div>
      ${q.dates.length>3&&html`<details ${q.dates.slice(3).some(x=>q.snapshot.date===x.date)&&'open'}>
        <summary>Другие даты</summary><div class="chips-r">${q.dates.slice(3).map(run)}</div></details>`}
      ${radio('date','manager',d.date,'Согласовать другую дату с менеджером')}`:
      html`<span class="muted">${d.address.city&&d.address.street?'Дату доставки согласует менеджер.':'Укажите адрес для расчёта доставки.'}</span>`}</div>
    <label>Пожелания по времени<input name="wish" maxlength="300" value="${d.wish}" placeholder="Например, после 15 часов"></label>
    <small class="muted">Менеджер уточнит, возможна ли доставка в это время.</small>`,
    html`data-delivery ${d.method==='pickup'&&'hidden'}`);
}
function contacts(d,user){
  return section('Получатель',html`
    <div class="chips-r">${radio('recipient','me',d.recipient,'Я')}
      ${radio('recipient','other',d.recipient,'Другой человек')}</div>
    ${d.recipients.length>0&&html`<div class="co-opts">${d.recipients.map(r=>radio('recipient',r.id,d.recipient,r.name,r.phone))}</div>`}
    <div class="co-grid">
      <label>Ваше имя<input value="${user.name}" readonly></label>
      <label>Ваш телефон<input type="tel" value="${user.phone}" readonly></label>
    </div>
    <div class="who-other" data-other ${d.recipient!=='other'&&'hidden'}>
      <p class="muted small">Менеджер согласует заказ с вами. Укажите, кто получит товар.</p>
      <div class="co-grid">
        <label>Имя получателя<input name="recipientName" maxlength="120" autocomplete="off" value="${d.recipient==='other'&&d.recipientName}"></label>
        <label>Телефон получателя<input type="tel" name="recipientPhone" maxlength="32" autocomplete="off" placeholder="+7" value="${d.recipient==='other'&&d.recipientPhone}"></label>
      </div>
      <label class="cbx"><input type="checkbox" name="saveRecipient" value="1" ${d.saveRecipient&&'checked'}><span class="cbx-box"></span>Сохранить получателя</label>
    </div>
    <div class="co-contact"><b>Как с вами связаться</b><div class="chips-r">
      ${Object.entries(contactsList).map(([k,v])=>radio('contact',k,d.contact,v))}</div></div>`);
}
function points(l){
  return html`<div class="co-pts">
     <label class="co-switch"><input type="checkbox" id="usePts" ${l.redeem>0&&'checked'}>
       <span class="co-tgl" aria-hidden="true"></span><span>Списать баллы
       <span class="muted">Доступно ${pts(l.maxRedeem)} из ${pts(l.balance)} · до ${l.limitBps/100}% заказа</span></span></label>
     <div class="pts-row"><input type="number" name="redeem" min="0" step="1" inputmode="numeric"
       max="${l.maxRedeem}" value="${l.redeem}" aria-label="Сколько баллов списать">
       <button class="btn small ghost" type="button" data-max-points>Все ${pts(l.maxRedeem)}</button></div>
     ${recalc}
   </div>`;
}

module.exports=function purchase(m,notices,lines){
  const {ctx,d,quote:q,details,items,loyalty:l,total,choices}=m;
  const count=items.reduce((n,p)=>n+p.qty,0);
  const caption=details.feeCents===null?'Без доставки':'Итого';
  const photos=require('./v2ShopViews').photos;
  const selected=new Map(m.inv.selected.map(p=>[p.id,p]));
  const thumbnail=i=>{
    const src=selected.has(i.id)&&photos(selected.get(i.id))[0];
    return html`<span class="co-th" title="${i.name} × ${i.qty}">${src?html`<img src="${src}" alt="${i.name}">`:ICON.bag}
      ${i.qty>1&&html`<i>${i.qty}</i>`}</span>`;
  };
  return html`<link rel="stylesheet" href="/pickup.css"><link rel="stylesheet" href="/v2Ord.css"><link rel="stylesheet" href="/v2Purchase.css">
    <a href="/app/cart" class="back-link">← Вернуться в корзину</a>
    <h1 class="h1">Оформление заказа</h1><p class="muted">${memberLabel(ctx.iam.kind)} · ${ctx.user.name}</p>
    <form method="post" action="/app/checkout" id="co" class="cart co" data-checkout>
      <input type="hidden" name="attempt" value="${m.token}">
      <div class="co-main">
        ${notices}
        ${destination(d,m.b.editAddress)}
        ${schedule(d,q)}
        <div data-sync="summary">${summary(d,q)}</div>
        ${contacts(d,ctx.user)}
        ${section('Оплата',html`<div class="co-opts">${d.payments.map(p=>radio('payment',p.key,d.payment?.key,p.label,p.hint,
          html`data-receipt="${p.receipt?'1':'0'}"`))}</div>
          <p data-payment-warning role="status">${q.warn&&'Получателю потребуется оплатить заказ'}</p>`)}
        ${section('Комментарий к заказу',html`<textarea rows="2" maxlength="500" aria-label="Комментарий к заказу" name="orderNote" placeholder="Например, позвонить за час">${d.orderNote}</textarea>`)}
      </div>
      ${choices?html`<input type="hidden" name="redeem" value="${/^\d+$/.test(m.b.redeem)?m.b.redeem:l.redeem}">`:html`
      <aside class="panel cart-sum co-sum">
        <div data-sync="items">
          <div class="co-items"><div class="co-thumbs">${items.slice(0,5).map(thumbnail)}
            ${items.length>5&&html`<span class="co-th more">+${items.length-5}</span>`}</div>
            <a href="/app/cart" class="small">Изменить</a></div>
          <details><summary>Состав заказа · ${count} шт.</summary>${lines(items)}</details>
          ${items.filter(i=>i.autoGift).map(i=>html`<p>${i.name} · ${i.pack} · ${i.autoGift} шт. бесплатно
            <button class="link" name="action" value="skip-gift-${i.id}" formnovalidate>Отказаться от подарка</button></p>`)}
          ${details.declinedGifts?.length>0&&html`<button class="link" name="action" value="restore-gifts" formnovalidate>Вернуть доступные подарки</button>`}
        </div>
        <div data-sync="points">${l.maxRedeem>0?points(l):html`<input type="hidden" name="redeem" value="0">`}</div>
        <div data-sync="totals">
          <div class="sum-line"><span>Товары, ${count} шт.</span><b>${money(details.gross)}</b></div>
          ${details.discount>0&&html`<div class="sum-line minus-line"><span>Скидка</span><b>−${money(details.discount)}</b></div>`}
          ${l.redeem>0&&html`<div class="sum-line minus-line"><span>Баллами</span><b>−${rub(l.redeem)}</b></div>`}
          <div class="sum-line"><span>${d.method==='pickup'?'Самовывоз':'Доставка'}</span><b>${details.feeCents===null?'По согласованию':details.feeCents?money(details.feeCents):'Бесплатно'}</b></div>
          <div class="sum-line total"><span>${caption}</span><b id="pay">${money(total)}</b></div>
          ${l.earned>0&&html`<div class="earn-box"><b>+${pts(l.earned)} ${plural(l.earned,'балл','балла','баллов')}</b> после оплаты и получения</div>`}
        </div>
        <div role="status" data-progress></div>
        <button class="btn-cta" id="coSubmit" name="action" value="submit">Подтвердить заказ</button>
        <p class="muted small">Менеджер проверит наличие и согласует с вами получение заказа и итоговую сумму.</p>
      </aside>
      <div class="buybar" id="buybar">
        <div class="bb-sum" data-sync="bar"><b id="barTotal">${money(total)}</b><span class="muted">${caption}</span></div>
        <button name="action" value="submit" class="btn-cta">Подтвердить</button>
      </div>`}
    </form>
    <script src="/v2Address.js" defer></script><script src="/v2Purchase.js" defer></script><script src="/v2Ord.js" defer></script>`;
};
