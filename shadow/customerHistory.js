'use strict';
// Only display the projection prepared for this customer. A reference posted
// by the browser must never be used to look up an order in a shared store.
const {html,tokenField,icon}=require('./view').helpers;
const {eligible}=require('./orderActions');
const {paymentLabel}=require('../src/paymentMethods');
const warehouseLabel=require('../src/warehouseLabel');
const title=order=>(order.mirrored?'Заказ № ':'Черновик заказа № ')+(order.displayNumber||order.number);
const status=order=>order.mirrored?order.statusLabel:'Не отправлен';
const stamp=r=>Date.parse(r.date)||0;
function purchases(session,{drafts=false}={}){
  const rows=session.purchases===undefined?session.shop?.history:session.purchases;
  const visible=(rows||[]).filter(r=>r.mirrored);
  if(drafts&&!session.readOnly)visible.push(...(session.shop?.history||[]).filter(r=>!r.mirrored));
  return visible.sort((a,b)=>stamp(b)-stamp(a));
}
function valid(order){
  return order?.mirrored===true&&typeof order.ref==='string'&&
    (order.origin==='archive'?/^[ad][1-9]\d{0,15}$/.test(order.ref):
      order.origin==='pricing'?/^q[0-9a-f-]{36}$/.test(order.ref):order.origin==='v2'?/^v[1-9]\d{0,18}$/.test(order.ref):order.origin==='site'&&/^[1-9]\d{0,14}$/.test(order.ref));
}
const reference=r=>r.mirrored?r.ref??String(r.number):'t'+r.number;
const refFromPath=path=>/^\/purchases\?order=([advt]?[1-9]\d{0,18}|q[0-9a-f-]{36})$/.exec(path)?.[1];
const path=r=>r.origin==='v2'?r.path:'/purchases?order='+reference(r);
function find(session,ref){
  if(typeof ref!=='string')return null;
  const matches=purchases(session,{drafts:true}).filter(r=>reference(r)===ref);
  return matches.length===1?matches[0]:null;
}
function forRepeat(session,ref){
  if(session.readOnly||typeof ref!=='string'||!Array.isArray(session.purchases))return null;
  const matches=session.purchases.filter(order=>order.ref===ref);
  const order=matches.length===1&&matches[0];
  return valid(order)&&Array.isArray(order.reorder)&&order.reorder.length?order:null;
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
  if(Object.hasOwn(item,'photoId'))return catalog.get(item.photoId)||null;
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
function repeatItem(row){
  // Historical item names may already include the full package label.
  const name=String(row.name||row.sku||'Товар').trim(),{pack,sku}=row.p||row;
  const showPack=pack&&!name.endsWith('('+pack+')')&&!name.endsWith(' · '+pack);
  return html`<li>${name}${showPack&&html` · ${pack}`}${sku&&sku!==name&&html` · Арт. ${sku}`}</li>`;
}
function actions(session,order,snapshot,mode='card'){
  if(!order||session.readOnly||order.mirrored&&!valid(order))return '';
  const ready=snapshot?.readOnly&&!snapshot.stale;
  const plan=ready&&mode==='card'&&(!order.mirrored||order.reorder?.length)?
    require('./shop').previewRepeat(session,order,snapshot):null;
  const missing=plan?.skipped.length?html`<div class="shop-repeat-missing">Не перенесём в корзину
    <ul>${plan.skipped.map(repeatItem)}</ul></div>`:'';
  if(!ready||order.mirrored&&!repeatable(session,order)||plan?.count===0){
    if(mode!=='card')return '';
    if(!ready)return html`<p>Обновляем каталог. Повтор заказа будет доступен позже.</p>`;
    const brands=new Set(snapshot.products?.map(p=>p.brand));
    return html`${missing}<p>Нет доступных товаров для повтора. ${replacement(session.role,brands,order.reorder)}</p>`;
  }
  // One preview, in the order itself. Links from the dashboard and history
  // jump to it without posting an unreviewed basket or pricing every order.
  if(mode!=='card')return html`<a class="ll-again" href="${path(order)}#repeat"
    aria-label="Повторить заказ № ${order.displayNumber||order.number}">${icon('rotate-ccw',18)} Повторить</a>`;
  return html`<form class="shop-repeat" id="repeat" method="post" action="/cart">
    ${tokenField(session.token)}<input type="hidden" name="kind" value="${session.role}">${repeatFields(order)}
    ${plan&&html`<div class="shop-repeat-plan">Доступно для повтора · ${plan.count} из ${plan.total}
      ${plan.pending.length?html`
        ${plan.amount&&html`<strong>Сумма позиций с ценой (${plan.priced}) · ${plan.amount}</strong>`}
        <div class="shop-repeat-pending">Добавим без цены · ${plan.pending.length}
          <ul>${plan.pending.map(repeatItem)}</ul>Цену уточнит менеджер.</div>`:
        html`<strong>${plan.amount?html`Товары в корзине после повтора · ${plan.amount}. Доставку рассчитаем при оформлении.`:'Сумму нужно проверить в корзине'}</strong>`}
      ${plan.hasCart&&html`<small>Для одинаковой фасовки оставим большее количество. Остальные товары в корзине сохранятся.</small>`}
      ${missing}</div>`}
    <button name="action" value="${order.mirrored?'repeatPurchase':'repeat'}">Повторить заказ</button>
    ${!plan?.pending.length&&html`<small>Перенесём доступные товары в корзину по текущим ценам.</small>`}
  </form>`;
}
function items(order,snapshot){
  const catalog=new Map(snapshot?.products?.map(p=>[p.id,p]));
  return order.items.map(item=>{
    const product=productFor(order,item,catalog);
    // No package keys, series identifiers or technical fields from a draft.
    const {name,sku,qty,unit,cancelled}=item;
    return {name,sku,qty,unit,cancelled,unpriced:item.unpriced,pack:item.pack||product?.pack,
      sum:unit==null&&item.unpriced?null:order.mirrored?item.sum:qty*unit,
      stockText:!order.mirrored&&require('./shop').stockText(item,order.point),
      product};
  });
}
function display(order){
  const base={...order,path:path(order),title:title(order),status:status(order),statusLabel:status(order)};
  if(order.mirrored)return {...base,method:order.method||order.receiving,
    payMethod:order.payMethod||order.payment};
  const method=order.paymentLabel||paymentLabel(order);
  return {...base,tone:'draft',ref:reference(order),method:order.receiving,
    warehouse:warehouseLabel(order.orderWarehouse),payMethod:method,payLabel:method,
    fee:order.feeCents,provisional:order.feeCents===null};
}
function card(session,order,kind,snapshot){
  return require('./orderCard').purchase({...display(order),items:items(order,snapshot)},
    {kind,title:title(order),actions:actions(session,order,snapshot)});
}
function view(session,kind,snapshot,partial){
  const rows=purchases(session,{drafts:true});
  const list=require('./staffView');
  return html`<section class="sl sl-shopper"><h1>Мои заказы</h1>
    ${partial&&html`<p role="status">Часть заказов временно недоступна. Обновите страницу позже.</p>`}
    ${rows.some(r=>!r.mirrored)&&html`<p>Черновики доступны до выхода из кабинета или завершения сеанса.</p>`}
    ${rows.length?html`<div class="sl-panel">${list.headers('orders',{shopper:true})}
      <ul>${rows.map(r=>list.order(display(r),{shopper:true,actions:actions(session,r,snapshot,'list')}))}</ul></div>`:
      !partial&&html`<section class="panel"><h2>Заказов пока нет</h2>
        <p><a href="/catalog?kind=${kind}">В каталог</a></p></section>`}
  </section>`;
}
module.exports={title,status,purchases,find,path,refFromPath,forRepeat,eligible,repeatable,repeatFields,productFor,replacement,items,actions,view,card};
