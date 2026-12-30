'use strict';
// Only display the projection prepared for this customer. A reference posted
// by the browser must never be used to look up an order in a shared store.
const {html,rub,time}=require('./view').helpers;
const origins={all:'Все',site:'Сайт',archive:'Архив 1С'};
const stamp=r=>Date.parse(r.date)||0;
function purchases(session){
  const rows=session.purchases===undefined?session.shop?.history:session.purchases;
  return (rows||[]).filter(r=>r.mirrored).sort((a,b)=>stamp(b)-stamp(a));
}
function source(order){
  return order.origin==='archive'?origins.archive:origins.site;
}
function valid(order){
  return order?.mirrored===true&&typeof order.ref==='string'&&
    (order.origin==='archive'?/^[ad][1-9]\d{0,15}$/.test(order.ref):order.origin==='site'&&/^[1-9]\d{0,14}$/.test(order.ref));
}
function forRepeat(session,ref){
  if(session.readOnly||typeof ref!=='string'||!Array.isArray(session.purchases))return null;
  const matches=session.purchases.filter(order=>order.ref===ref);
  const order=matches.length===1&&matches[0];
  return valid(order)&&Array.isArray(order.reorder)&&order.reorder.length?order:null;
}
function eligible(row){
  return row?.p&&!row.p.manualPrice&&!row.cancelled&&Number.isSafeInteger(row.qty)&&row.qty>0&&row.qty<=999;
}
function repeatable(session,order){
  return !session.readOnly&&valid(order)&&order.reorder?.some(eligible);
}
function repeatFields(order){
  return order.mirrored?html`<input type="hidden" name="ref" value="${order.ref}">`:
    html`<input type="hidden" name="id" value="${order.number}"><input type="hidden" name="key" value="${order.repeatKey}">`;
}
function replacement(kind,brands,rows=[]){
  // Never place historical labels in search URLs. Reuse only a known
  // storefront brand, and leave every substitution to the customer.
  const filters=new URLSearchParams({kind});
  const brand=rows[0]?.p?.brand;
  if(brand&&brands?.has(brand)&&rows.every(l=>l.p?.brand===brand))filters.set('brand',brand);
  return html`<a href="/catalog?${filters.toString()}">Подобрать замену в каталоге</a>`;
}
// Archive lines do not carry site IDs. Only associate a photo with a
// uniquely matched, public, current pack from the server's reorder list.
function productFor(order,item,catalog){
  if(!item.sku)return null;
  if(item.id){
    const p=catalog.get(item.id);
    return p&&item.sku===p.sku&&(!item.pack||item.pack===p.pack)?p:null;
  }
  if(item.cancelled)return null;
  const matches=order.reorder?.filter(l=>l.p&&l.p.sku===item.sku&&l.name===item.name);
  if(matches?.length!==1)return null;
  const target=matches[0].p,p=catalog.get(target.id);
  return p&&target.sku===p.sku&&target.pack===p.pack?p:null;
}
function view(session,kind,snapshot,hidden,filter,trials){
  const rows=purchases(session);
  const active=Object.hasOwn(origins,filter)?filter:'all';
  const selected=rows.filter(order=>active==='all'||(order.origin||'site')===active);
  const catalog=new Map(snapshot?.products?.map(p=>[p.id,p]));
  const brands=new Set(snapshot?.products?.map(p=>p.brand));
  function render(item,order){
    const p=productFor(order,item,catalog);
    const quantity=item.qty!=null&&item.qty+' шт.'+(item.unit!=null?' × '+rub(item.unit):'');
    return html`<li>${p&&require('./catalogView').thumb(html,p)}
      <div>${p?html`<a href="/catalog?kind=${kind}&amp;id=${p.id}">${item.name}</a>`:item.name}
        <small>${[item.pack||p?.pack,item.sku&&'Арт. '+item.sku,quantity].filter(Boolean).join(' · ')}</small>
        ${item.cancelled&&html`<small class="shop-supply">Позиция отменена</small>`}</div>
      <strong>${rub(item.sum)}</strong></li>`;
  }
  function card(order){
    return html`<article class="panel shop-history">
      <div class="heading"><div><small>${source(order)} · ${time(order.date)}</small><h2>Заказ № ${order.number}</h2></div>
        <span class="tag">${order.statusLabel}</span></div>
      ${(order.receiving||order.payment)&&html`<p>${[order.receiving,order.payment].filter(Boolean).join(' · ')}</p>`}
      ${order.items.length?html`<details class="shop-composition">
        <summary>Состав заказа · ${order.items.length}</summary>
        <ul class="shop-summary">${order.items.map(item=>render(item,order))}</ul></details>`:html`<p>Состав заказа недоступен</p>`}
      ${order.provisional?html`<p>Стоимость доставки уточняется</p>`:order.fee>0&&html`<p>Доставка · ${rub(order.fee)}</p>`}
      <div class="shop-total"><strong>${order.provisional?'Предварительно':'Итого'}</strong><strong>${rub(order.total)}</strong></div>
      ${!session.readOnly&&valid(order)&&(!snapshot?.readOnly||snapshot.stale?
        html`<p>Обновляем каталог. Повтор заказа будет доступен позже.</p>`:repeatable(session,order)?html`
        <form class="shop-repeat" method="post" action="/cart">
          ${hidden}${repeatFields(order)}
          <button name="action" value="repeatPurchase">Повторить заказ</button>
          <small>Перенесём доступные товары в корзину по текущим ценам.</small>
        </form>`:html`<p>Нет доступных товаров для повтора. ${replacement(kind,brands,order.reorder)}</p>`)}
    </article>`;
  }
  return html`${session.statistics&&html`<details class="shop-statistics">
      <summary>Статистика покупок</summary>${session.statistics}</details>`}
    ${trials&&html`<details class="shop-trials" ${trials.open&&'open'}><summary>Пробные заказы · ${trials.count}</summary>${trials.body}</details>`}
    <nav class="shop-sources" aria-label="Источник заказа">
      ${Object.entries(origins).map(([value,title])=>html`
        <a href="/purchases?source=${value}" ${value===active&&html`aria-current="page"`}>${title}</a>`)}
    </nav>
    ${selected.length?selected.map(card):html`<section class="panel"><h2>Заказов пока нет</h2>
      ${active==='all'?html`<p><a href="/catalog?kind=${kind}">В каталог</a></p>`:
        html`<p><a href="/purchases?source=all">Показать все заказы</a></p>`}</section>`}`;
}
module.exports={purchases,source,forRepeat,eligible,repeatable,repeatFields,productFor,replacement,view};
