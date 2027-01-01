'use strict';
// The list projection is the source for the header, delivery and settlement.
// All amounts below are integer kopecks. Extra fields are supplied by the
// authorised handler, never fetched by the renderer or inferred from the URL.
const {html,rub,time}=require('./view').helpers;
const {base}=require('./v2Checkout');
const {productUrl,thumb}=require('./catalogView');
const present=v=>v!=null&&v!==''&&v!==false;
function pairs(entries){
  const data=entries.filter(([,v])=>present(v));
  return data.length?html`<dl>${data.map(([label,value])=>html`<dt>${label}</dt><dd>${value}</dd>`)}
    </dl>`:'';
}
function products(lines,staff=false,{snapshot,entry,kind=entry?.row?.order?.details?.kind,publicPage=false}={}){
  const match=require('./catalog').ready(snapshot)&&require('./deskRepeat').matcher(snapshot);
  return html`<ul class="products">${lines.map((l,i)=>{
    const raw=entry?.lines?.[i]||l;
    const product=!staff&&!entry&&!publicPage?l.product:match&&match.product(raw,entry?.origin==='archive',staff);
    const link=!publicPage&&productUrl(kind,product?.id);
    const name=[l.brand&&!String(l.name).startsWith(l.brand)&&l.brand,l.name||l.sku||'Товар'].filter(Boolean).join(' · ');
    const qty=l.qty==null?'—':l.qty;
    const sum=Object.hasOwn(l,'sum')?l.sum:l.cash??(l.unit!=null&&l.qty!=null?l.unit*l.qty:null);
    const description=html`${thumb(html,product||{},publicPage||!!product?.original)}
        <div><strong>${name}</strong>
          <small>${[l.sku&&'Арт. '+l.sku,l.pack,l.cancelled&&'Отменено'].filter(Boolean).join(' · ')}</small>
          ${l.supply>0&&html`<small>Под обеспечение · ${l.supply} шт.</small>`}
          ${staff&&l.seriesChoice?.length>0&&html`<small>Выбрано по сериям · ${l.seriesChoice.reduce((s,p)=>s+p.packs,0)} шт.</small>`}
          ${staff&&l.seriesText&&html`<small>${l.seriesText}</small>`}
          ${staff&&(l.manual||l.manualPrice)&&html`<small>Цена назначена менеджером</small>`}
          ${l.stockText}</div>`;
    return html`<li>
      ${link?html`<a class="oc-product" href="${link}">${description}</a>`:html`<div class="oc-product">${description}</div>`}
      <span>${l.unit!=null?html`${qty} × ${rub(l.unit)}`:html`${qty} шт.`}</span><strong>${l.unpriced?'Цену назначит менеджер':rub(sum)}</strong></li>`;
  })}</ul>`;
}
function repeat(key,subject){
  const query=subject?'&subject='+subject:'';
  return html`<a class="primary" href="${base}/new?repeat=${key}${query}">Повторить заказ</a>`;
}
const day=value=>/^\d{4}-\d\d-\d\d$/.test(value)?value.split('-').reverse().join('.'):value;
function render(p,{title,kind,staff=false,admin=false,prior,snapshot,items=[],actions,badges,notices,edit,token,customer=[],delivery=[],
    deliveryNote,processing=[],instructions,extra,price=[],goods,fee,settlement,payment,below,amount,meta,unavailable=false}={}){
  const source=p.entry?.row?.order;
  const notes=unavailable?{}:source?require('./actingCustomer').customerNotes(source,staff):p;
  const fields=[['Комментарий к заказу',notes.orderNote],['Для курьера',notes.addr_note],['Пожелания по времени',notes.wish]];
  const seen=new Set();
  function unique(value){
    const s=typeof value==='string'&&value.trim();
    if(!s||seen.has(s))return '';
    seen.add(s);
    return s;
  }
  delivery=delivery.concat(fields.map(([label,value])=>[label,unique(value)]));
  if(staff&&!unavailable&&instructions)processing=[...processing,['Комментарий для 1С',unique(instructions.order)],
    ['Для доставки',unique(instructions.delivery)]];
  const pickup=p.method==='Самовывоз',hasDelivery=!!(p.method||p.due||p.address||delivery.some(([,v])=>present(v)));
  const destination=pickup?'Пункт выдачи':'Адрес';
  const handling=staff&&pairs([['Склад',p.warehouse],[p.ownerOnly?'Ответственный за клиента':'Менеджер 1С',p.manager],...processing]);
  const buyer=staff&&pairs([['Покупатель',p.name],['Питомник',p.kennel&&p.kennel!==p.name?p.kennel:null],['Телефон',p.phone],...customer]);
  const deliveryFields=pairs([[destination,p.address],[p.requested?'Желаемая дата · на согласовании':'Дата получения',day(p.due)],...delivery]);
  const total=p.pendingPrice?(p.total?'Товары с ценой':'Итого'):p.provisional?'Итого без доставки':'Итого';
  const shipping=p.provisional?'Не согласована. Уточнит менеджер':fee==null?null:fee?rub(fee):'Бесплатно';
  return html`<article class="order-card">
    <a class="back" href="${staff?'/':'/purchases'}">← Все заказы</a>
    <div class="heading oc-title"><div><h1>${title||'Заказ № '+p.number}</h1>
      ${p.date&&html`<small>Создан · ${time(p.date)}</small>`}${meta}</div>
      <div class="actions"><span class="tag ${p.tone==='cancelled'?'warn':'syncing'}">${p.status}</span>${badges}</div></div>
    ${notices}
    ${actions&&html`<div class="oc-main-actions">${actions}</div>`}
    ${edit&&require('./orderChangeView').actions(edit,token,admin)}
    <div class="columns"><div class="oc-body">
      <section class="panel"><h2>Состав заказа</h2>
        ${items.length?products(items,staff,{snapshot,entry:p.entry,kind}):html`<p>Состав не сохранён</p>`}</section>
      ${(buyer||hasDelivery||extra||unavailable)&&html`<section class="panel">
        <h2>${staff?'Покупатель и доставка':'Получение'}</h2>
        ${unavailable?html`<p>Связь с клиентом запрещена.</p>`:html`${buyer}
          ${p.method&&html`<h3>${p.method}</h3>`}${deliveryFields}${deliveryNote&&html`<p>${deliveryNote}</p>`}${extra}`}
      </section>`}
      ${handling&&html`<section class="panel"><h2>Обработка заказа</h2>${handling}</section>`}
    </div><aside class="oc-side"><section class="panel">
      <h2>Сумма заказа</h2>${pairs([['Товары',goods==null||p.pendingPrice?null:rub(goods)],[pickup?'Самовывоз':'Доставка',shipping],...price])}
      <div class="entry oc-total"><strong>${total} · ${p.pendingPrice&&!p.total?'Цена уточняется':amount??rub(p.total)}</strong></div>
      <h3>Оплата</h3>${pairs([['Способ оплаты',p.payLabel||p.payMethod||'Не указан'],['Статус оплаты',p.pay||'Нет данных']])}
      ${settlement}${payment}
    </section></aside></div>${below}
    ${staff&&require('./orderChangeView').timeline(edit,admin&&prior)}
  </article>`;
}
function purchase(order,{actions,title,kind}){
  return render({...order,method:order.method||order.receiving,status:order.statusLabel,
    payLabel:order.payLabel||order.payMethod||order.payment},{
    title,kind,below:actions,items:order.items,fee:order.fee,
    goods:order.fee!=null&&order.total!=null?order.total-order.fee:null});
}
module.exports={render,purchase,products,pairs,repeat};
