'use strict';
const {randomUUID,createHash}=require('node:crypto');
const {isDeepStrictEqual}=require('node:util');
const {html,frame,rub,customerSections}=require('./view').helpers;
const {ADDR_FIELDS}=require('../src/checkoutFields');
const mail=require('./notificationEmail');
const {normalize}=require('./deskPhone');
const {moscowDay,validDay}=require('../src/delivery/runs');
const {isCustomPayment,paymentOption}=require('../src/paymentMethods');
const {stores}=require('../src/cities');
const warehouseLabel=require('../src/warehouseLabel');
const {picker,matchesPickup}=require('./shopCity');
const {balanceFor,productUrl,thumb,countText,catalogReturn}=require('./catalogView');
const {forCheckout}=require('./catalog');
const history=require('./customerHistory');

const kinds={owner:'Владелец',breeder:'Заводчик'};
const payments={qr_cash:'QR или наличные при получении',online:'Онлайн'};
const field=(name,value)=>html`<input type="hidden" name="${name}" value="${value}">`;
const validQty=n=>Number.isInteger(n)&&n>0&&n<=999;
const {canBuy,orderable,manual:manualPrice}=require('./catalogPrice');
const ready=s=>s?.readOnly===true&&!s.stale&&Array.isArray(s.products);
const text=s=>typeof s==='string'?s.trim():'';
const idOf=s=>typeof s==='string'&&/^[1-9]\d{0,9}$/.test(s)&&Number(s)<=2147483647?Number(s):0;
const limit=100;
function size(session,kind=session?.role){
  if(!Object.hasOwn(kinds,kind)||kind!==session?.role||kind!==session.shop?.kind)return 0;
  const rows=session.shop.lines;
  return rows?[...rows.values()].reduce((sum,p)=>sum+p.qty,0):0;
}
function last(session){
  if(!Object.hasOwn(kinds,session?.role)||session.shop&&session.role!==session.shop.kind)return null;
  const purchase=history.purchases(session,{drafts:true})[0];
  if(!purchase)return null;
  const {number,date,total,receiving,payment,repeatKey,items}=purchase;
  return {number,date,total,receiving,payment,repeatKey,
    ...(purchase.mirrored&&{mirrored:true,origin:purchase.origin,ref:purchase.ref,statusLabel:purchase.statusLabel,
      canRepeat:history.repeatable(session,purchase)}),
    items:items.map(({id,qty,unit,sku,name,brand,pack})=>({id,qty,unit,sku,name,brand,pack}))};
}
// Bind each line to the package actually sold. A recycled SKU, identical
// label or changed pack factor must never silently select a replacement.
function productIndex(snapshot,lines,addId,repeat){
  const index=new Map();
  if(!ready(snapshot))return index;
  const ids=new Set(lines.keys());
  if(addId)ids.add(addId);
  if(repeat?.mirrored){
    for(const row of repeat.reorder)if(history.eligible(row))ids.add(row.p.id);
  }else if(repeat)for(const row of repeat.items)ids.add(row.id);
  if(!ids.size)return index;
  const rows=new Map(snapshot.products.filter(p=>ids.has(p.id)).map(p=>[p.id,p]));
  // A linked pack excluded from the retail feed can be repeated for a
  // quote only when the same pack is also valid in the manager picker.
  if(rows.size<ids.size){
    for(const p of require('./deskLookup').catalog(snapshot))
      if(ids.has(p.id)&&!rows.has(p.id)&&p.manualPrice)rows.set(p.id,{...p,cover:p.image,repeatOnly:true});
  }
  for(const r of forCheckout(snapshot)){
    const p=rows.get(r.id);
    if(p)index.set(r.id,{...p,identity:[r.item,r.variant,r.unit,r.factor].join('/')});
  }
  return index;
}
function rowOf(p,kind,qty){
  return {id:p.id,sku:p.sku,name:p.name,brand:p.brand,pack:p.pack,identity:p.identity,
    ...(p.manualPrice?{unit:null,manualPrice:true}:{unit:p[kind]}),qty,cover:p.cover};
}
function samePack(p,row){
  return p&&['id','sku','pack','name','brand','identity'].every(k=>p[k]===row[k]);
}
function awaitingPrice(snapshot,kind,p,row){
  return row?.manualPrice===true&&row.unit===null&&manualPrice(snapshot,p,kind,true)&&samePack(p,row);
}
function priceCart(lines,snapshot,kind,products,stocks,orderWarehouse){
  const rows=[];
  let total=0,missing=false,changed=false,pending=0;
  for(const row of lines.values()){
    const p=products.get(row.id),ok=samePack(p,row)&&canBuy(snapshot,p,kind);
    const unit=ok?p[kind]:null;
    const unpriced=awaitingPrice(snapshot,kind,p,row);
    if(unpriced)pending++;
    missing||=!ok&&!unpriced;
    changed||=ok&&(unit!==row.unit||row.needsReview===true);
    const stock=ok||unpriced?balanceFor(stocks,p,orderWarehouse):null;
    rows.push({...row,cover:ok||unpriced?p.cover:null,current:unit,stock,orderWarehouse,unpriced,
      ...(ok&&p.discount&&{beforeDiscount:p.discount.before,discountPercent:p.discount.percent})});
    if(ok)total+=row.qty*unit;
  }
  const error=!rows.length?'Корзина пуста.':!ready(snapshot)?'Не удалось обновить каталог. Попробуйте позже.':
    missing?'Некоторые фасовки недоступны. Удалите их из корзины.':
    !Number.isSafeInteger(total)||total>=1e14?'Слишком большая сумма. Уменьшите количество упаковок.':
    changed?'Цена изменилась. Проверьте сумму перед оформлением.':'';
  return {rows,total,error,missing,changed,pending};
}
// Keep the stock snapshot with the reviewed city, including on trial
// receipts. Neither a courier address nor a pickup point sets this city.
function stockText({stock,qty,orderWarehouse},point,details=false){
  if(!stock)return '';
  const {counts,state}=stock;
  const at=(store,n)=>{
    const label=warehouseLabel(store);
    if(n==null)return html`<small>${label} · Наличие уточняется</small>`;
    if(n<qty)return html`<small class="shop-supply">${label} · ${n} шт. · Под обеспечение · ${qty-n} из ${qty} шт.</small>`;
    return (details||orderWarehouse)&&html`<small>${label} · ${n} шт.</small>`;
  };
  if(orderWarehouse)return at(orderWarehouse,stock.count);
  // Unconfigured sessions have no selected city. Never sum their balances.
  const missing=n=>html`<small class="shop-supply">Под обеспечение · ${n} из ${qty} шт.</small>`;
  const unknown=html`<small>Наличие уточняется</small>`;
  const i=stores.indexOf(point);
  if(i>=0&&counts)return counts[i]==null?unknown:counts[i]<qty?missing(qty-counts[i]):'';
  if(state==='no'){
    const empty=details&&counts&&html`<small>${stores.map(s=>warehouseLabel(s)+' · 0 шт.').join(' / ')}</small>`;
    return html`${empty}${missing(qty)}`;
  }
  if(!counts)return state==='unknown'?unknown:'';
  if(counts.every(n=>n==null))return unknown;
  return stores.map((store,j)=>at(store,counts[j]));
}
function summary(rows,total,kind,point,label='Итого'){
  return html`<ul class="shop-summary">${rows.map(p=>html`<li>${thumb(html,p)}
    <div><a href="${productUrl(kind,p.id)}">${p.name}</a>
      <small>${p.pack} · Арт. ${p.sku} · ${p.unpriced?p.qty+' шт.':p.qty+' × '+rub(p.unit)}</small>
      ${p.beforeDiscount&&html`<small><del>${rub(p.beforeDiscount)}</del> <b class="dc-saving">−${p.discountPercent}%</b></small>`}${stockText(p,point)}</div>
    <strong>${p.unpriced?'Цену назначит менеджер':rub(p.qty*p.unit)}</strong></li>`)}</ul>
    <div class="shop-total"><strong>${label}</strong><strong>${total?rub(total):'Цена уточняется'}</strong></div>`;
}
function stockNote(rows){
  const shortage=rows.reduce((n,p)=>{
    if(p.orderWarehouse)return n+(p.stock?.count==null?0:Math.max(0,p.qty-p.stock.count));
    return n+(p.stock?.state==='no'?p.qty:0);
  },0);
  if(shortage)return html`<p class="shop-note">Под обеспечение · ${countText(shortage)} из ${rows.reduce((n,p)=>n+p.qty,0)}. Срок уточнит менеджер.</p>`;
  if(rows.some(p=>p.stock?.counts?.some(n=>n!=null&&n<p.qty)))
    return html`<p class="shop-note">Количество зависит от склада. Недостающие упаковки пойдут под обеспечение.</p>`;
  return '';
}
function cartStock(p){
  if(p.stock?.state!=='yes'||!p.stock.counts)return stockText(p,null,true);
  return html`<details><summary>В наличии · По складам</summary>${stockText(p,null,true)}</details>`;
}
function totalBar({rows,total,pending},action){
  const label=pending&&total?'Сумма позиций с ценой':countText(rows.reduce((n,p)=>n+p.qty,0));
  return html`<div class="shop-bar">
    <div><small>${label}</small><strong>${pending&&!total?'Без цены':rub(total)}</strong></div>
    ${action}</div>`;
}
// An explicit acceptance is for the exact quote shown, even if the feed
// refreshes a second time before the buyer clicks.
const reviewOf=cart=>createHash('sha256').update(JSON.stringify(cart.rows.map(
  p=>[p.id,p.identity,p.qty,p.unit,p.current,p.needsReview===true]))).digest('base64url');
// Undo belongs to this session and expires per line. A new deletion
// must never revive a previously expired item or change the remaining order.
const undoLifetime=15*60*1000;
const undoClock=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',hour:'2-digit',minute:'2-digit'});
function pruneUndo(state){
  const undo=state.undo;
  if(!undo)return;
  const now=Date.now();
  for(const [id,item] of undo.removed)if(!(item.until>now))undo.removed.delete(id);
  if(!undo.removed.size)delete state.undo;
  else undo.order=undo.order.filter(id=>state.lines.has(id)||undo.removed.has(id));
}
function removeLine(state,line,remember){
  if(remember){
    const undo=state.undo??={order:[...state.lines.keys()],removed:new Map()};
    undo.removed.set(line.id,{line,key:randomUUID(),until:Date.now()+undoLifetime});
  }else delete state.undo;
  state.lines.delete(line.id);
}
function undoLine({line,key,until},hidden){
  return html`<li class="shop-removed" id="removed-${line.id}">
    <form method="post" action="/cart">${hidden}${field('id',line.id)}${field('key',key)}
      <span role="status"><b>Удалено · ${countText(line.qty)}</b>
        <small>${line.name} · ${line.pack} · Арт. ${line.sku}</small>
        <small>Можно вернуть до ${undoClock.format(until)} МСК</small></span>
      <button name="action" value="undo" aria-label="Вернуть в корзину, арт. ${line.sku}">Вернуть</button>
    </form>
  </li>`;
}
function cartView({cart,kind,hidden,undo}){
  const rows=new Map(cart.rows.map(row=>[row.id,row]));
  const lines=rows.size||undo?html`<section aria-label="Состав корзины"><ul class="shop-lines">${(undo?.order||[...rows.keys()]).map(id=>{
    const p=rows.get(id);
    if(!p)return undoLine(undo.removed.get(id),hidden);
    const description=html`${thumb(html,p)}
        <span><b>${p.brand}</b>${p.name}<small>${p.pack} · Арт. ${p.sku}</small></span>`;
    return html`
    <li class="panel" id="line-${p.id}">
      <a class="shop-description" href="${productUrl(kind,p.id)}">${description}</a>
      <div class="shop-stocks">${cartStock(p)}</div>
      <form method="post" action="/cart">${hidden}${field('id',p.id)}${field('expected',p.qty)}
        ${p.current?html`<div>
          ${p.unit!=null&&p.current!==p.unit&&p.unit!==p.beforeDiscount&&html`<small>Ранее в корзине · ${rub(p.unit)}</small>`}
          ${p.needsReview&&html`<small>Цена изменилась</small>`}
          <small>${p.beforeDiscount&&html`<del>${rub(p.beforeDiscount)}</del> `}${rub(p.current)} × ${p.qty}${p.beforeDiscount&&html` <b class="dc-saving">−${p.discountPercent}%</b>`}</small>
          <strong>${rub(p.current*p.qty)}</strong></div>`:p.unpriced?html`<div class="shop-pending">Без цены<small>Цену уточнит менеджер</small></div>`:
          html`<p class="alert">Недоступно для заказа</p>`}
        <button class="shop-save" name="action" value="save">Обновить</button>
        <div class="shop-step">
          <button name="action" value="less" aria-label="Уменьшить количество, арт. ${p.sku}">−</button>
          <input name="qty" type="number" min="0" max="999" step="1" inputmode="numeric"
            aria-label="Количество упаковок, арт. ${p.sku}" value="${p.qty}" required>
          <button name="action" value="more" aria-label="Увеличить количество, арт. ${p.sku}" ${p.qty===999&&'disabled'}>+</button>
        </div>
        <button class="shop-remove" name="action" value="remove" formnovalidate>Удалить</button>
      </form>
    </li>`;
  })}</ul></section>`:'';
  if(!rows.size)return html`${lines}<section class="panel"><h2>Корзина пуста</h2>
    <p>Выберите товар и фасовку в каталоге.</p><div class="actions"><a href="/catalog?kind=${kind}">Перейти в каталог</a></div></section>`;
  return html`${stockNote(cart.rows)}${lines}
    <a class="shop-more" href="/catalog?kind=${kind}">＋ Добавить товары</a>
    ${cart.pending>0&&html`<p class="shop-note">Без цены · ${cart.pending}. Можно заказать все товары. Менеджер назначит цены после оформления.</p>`}
    ${cart.error&&html`<p role="alert">${cart.error}</p>`}
    ${!cart.missing&&Number.isSafeInteger(cart.total)&&cart.total<1e14&&(!cart.error||cart.changed)&&
      totalBar(cart,cart.changed?html`<form method="post" action="/cart">${hidden}
        ${field('review',reviewOf(cart))}<button name="action" value="accept">Принять новые цены</button></form>`:
        html`<a href="/checkout" class="shop-buy" aria-label="Оформить заказ">К оформлению</a>`)}`;
}
const pickupFields=['point','address','city','hours','note'];
function pointsOf(entries=[],orderWarehouse){
  return entries.map(p=>Object.fromEntries(pickupFields.map(k=>[k,text(p[k])])))
    .filter(p=>p.point&&p.city&&matchesPickup(orderWarehouse,p));
}
function checkoutView({cart,kind,hidden,quote,values={},addresses=[],addressCity,email,working=false,nonce}){
  const {settings,points,configured}=quote;
  const count=countText(cart.rows.reduce((n,p)=>n+p.qty,0));
  const delivery=settings.delivery?.enabled||!configured?'':require('../src/checkoutFields').deliveryPrice(settings,'courier',0);
  const scripts=['deskPhone','checkoutAddress','deskAddress','deliveryCheckout'];
  return html`<link rel="stylesheet" href="/deskForm.css?v=25">
    <link rel="stylesheet" href="/deliveryCheckout.css?v=2">
    <link rel="stylesheet" href="/deskTheme.css?v=3">
    <div class="shadow-desk">
    <form method="post" action="/checkout" class="df" data-shop data-base="/checkout" autocomplete="off"
      data-pending="${cart.pending?1:0}" data-goods="${cart.total/100}" data-delivery="${delivery}" data-free="${settings.free_from}">
      ${hidden}${field('key',quote.key)}${field('expected_delivery','')}
      <div class="df-main">
        ${stockNote(cart.rows)}
        <details class="panel shop-composition">
          <summary>Состав · ${count}</summary>${summary(cart.rows,cart.total,kind,null,cart.pending?'Сумма позиций с ценой':'Товары')}
        </details>
        ${customerSections({...settings,addresses,addressVersion:quote.addressVersion,addressCity},points,values)}
        <section class="df-box"><h2>Контакты покупателя</h2>${mail.field(email)}
          <label>Комментарий к заказу<textarea name="comment" rows="2" maxlength="500"
            placeholder="Например, позвонить за час до приезда">${values.comment}</textarea></label>
        </section>
      </div>
      <aside class="df-box df-total">
        <h2>${cart.pending?'Предварительный расчёт':'Сумма заказа'}</h2>
        ${cart.pending>0&&html`<p>Менеджер назначит цены на ${cart.pending} поз. Итог с доставкой появится в «Моих заказах» без повторного подтверждения.</p>`}
        <div aria-live="polite">
          <div class="df-row"><span>${count}</span><b>${cart.total?rub(cart.total):'Цена уточняется'}</b></div>
          <div class="df-row" id="df-delivery-cost"><span id="df-method">Доставка</span><b id="df-fee"></b></div>
          <div class="df-row df-sum"><span id="df-caption">${cart.pending?'Сумма позиций с ценой':'Итого'}</span><strong id="df-amount">${cart.total?rub(cart.total):'Цена уточняется'}</strong></div>
        </div>
        ${!working&&html`<small class="desk-safety">Заказ не передаётся в обработку. Оплаты и резерва не будет.</small>`}
        <noscript>Для расчёта доставки и оформления включите JavaScript.</noscript>
        <button type="submit" class="df-submit" disabled>${working?'Оформить заказ':'Сохранить черновик'}</button>
        <a class="shop-back" href="/cart">Вернуться в корзину</a>
      </aside>
    </form>
    </div>
    ${nonce&&scripts.map(name=>html`<script src="/${name}.js?v=${name==='deliveryCheckout'?3:2}" nonce="${nonce}" defer></script>`)}
    ${nonce&&require('./uiAssets').scripts('/shopCheckout.js',nonce)}`;
}
function allowed(b,fields){
  return Object.keys(b).every(k=>k==='token'||k==='kind'||fields.includes(k));
}
function repeatPlan(state,order,snapshot,products,kind){
  const lines=new Map(state.lines),skipped=[];
  let changed=false;
  const rows=order.mirrored?order.reorder:order.items;
  for(const row of rows){
    const target=order.mirrored?row.p:row;
    const p=products.get(target?.id),line=lines.get(target?.id);
    // The server maps historical documents to today's packages. Recheck
    // their public identity and obtain prices only from this shopper's feed.
    const matched=order.mirrored?history.eligible(row)&&p&&target.sku===p.sku&&target.pack===p.pack:samePack(p,row);
    const manual=manualPrice(snapshot,p,kind,true)&&(!order.mirrored||target?.manualPrice===true);
    if(!validQty(row.qty)||!matched||!manual&&(target?.manualPrice||!canBuy(snapshot,p,kind))||
        line&&!samePack(p,line)||!line&&lines.size>=limit){
      skipped.push(row);
      continue;
    }
    changed||=!order.mirrored&&!manual&&row.unit!==p[kind];
    // Like V1, keep the larger quantity when this SKU is already in the cart.
    lines.set(p.id,rowOf(p,kind,Math.max(line?.qty||0,row.qty)));
  }
  return {lines,rows,skipped,changed};
}
function previewRepeat(session,order,snapshot){
  if(!require('./catalog').ready(snapshot))return null;
  const kind=session.role;
  const state=session.shop?.kind===kind?session.shop:{lines:new Map()};
  const products=productIndex(snapshot,state.lines,null,order);
  const {lines,rows,skipped}=repeatPlan(state,order,snapshot,products,kind);
  const cart=priceCart(lines,snapshot,kind,products);
  return {count:rows.length-skipped.length,total:rows.length,skipped,
    pending:cart.rows.filter(r=>r.unpriced),priced:cart.rows.length-cart.pending,
    amount:cart.error||!cart.total?null:rub(cart.total),hasCart:state.lines.size>0};
}
function repeatPurchase(state,order,snapshot,products,kind){
  const {lines,rows,skipped,changed}=repeatPlan(state,order,snapshot,products,kind);
  if(rows.length===skipped.length)return false;
  state.lines=lines;
  delete state.undo;
  if(!order.mirrored)order.repeatKey=randomUUID();
  delete state.quote;
  state.notice=html`<p class="shop-notice" role="status">Перенесено позиций из заказа № ${order.displayNumber||order.number} ·
    ${rows.length-skipped.length} из ${rows.length}.
    ${order.mirrored&&'Проверьте текущие цены и наличие перед оформлением.'}
    ${changed&&'Цены изменились. Проверьте новую сумму.'}
    ${skipped.length>0&&html`<small>Не добавлены · ${skipped.map(row=>row.sku||row.name||'Товар').join(', ')}.
      Проверьте фасовки и цены в каталоге или освободите место в корзине.</small>`}
    ${order.mirrored&&skipped.length>0&&history.replacement(kind,new Set(snapshot.products.map(p=>p.brand)),skipped)}
    </p>`;
  return true;
}
const addressKeys=ADDR_FIELDS.map(([k])=>k);
// Only project checkout fields that can be shown to a buyer. In particular
// do not store 1C payment bindings, routing notices or disabled payment text.
function customerSettings(raw){
  if(!raw)return {courier:true,courier_price:null,free_from:null,courier_note:'',
    slots:[],payments:Object.keys(payments),customPayments:[]};
  const customPayments=(raw.customPayments||[]).filter(p=>raw.payments.includes(p.key)&&isCustomPayment(p.key))
    .map(({key,label,hint})=>({key,label,hint}));
  const enabled=raw.payments.filter(key=>Object.hasOwn(payments,key)||customPayments.some(p=>p.key===key));
  if(!enabled.length)throw Error('payment_unavailable');
  return {payments:enabled,customPayments,courier:raw.courier!==false,courier_price:raw.courier_price,
    free_from:raw.free_from,courier_note:raw.courier_note,slots:raw.delivery?.enabled?[]:raw.slots||[],
    ...(!raw.delivery?.enabled&&Number.isInteger(raw.days)&&{days:raw.days}),
    ...(raw.delivery?.enabled&&{delivery:{enabled:true}})};
}
async function prepare(b,quote,cart,desk,personal){
  const {settings}=quote;
  if(!settings.payments.includes(b.payment))return {error:'Выберите способ оплаты.'};
  if(!['me','other',undefined].includes(b.who))return {error:'Проверьте получателя.'};
  const fields={method:b.method,payment:b.payment,recipient:b.who||'me',contact:'call',redeem:'0'};
  if(fields.recipient==='other'){
    const recipientPhone=normalize(b.r_phone,true),recipientName=text(b.r_name);
    if(!recipientName||recipientName.length>120||!recipientPhone)
      return {error:'Проверьте имя и телефон получателя, включая код страны.'};
    Object.assign(fields,{recipientName,recipientPhone});
  }
  for(const row of cart.rows)fields['qty_'+row.id]=String(row.qty);
  const pickup=b.method==='pickup';
  let point,destination,receiving;
  if(pickup){
    point=/^(0|[1-9]\d{0,3})$/.test(b.point)&&quote.points[Number(b.point)];
    if(!point)return {error:'Выберите пункт самовывоза.'};
    receiving=await desk?.options?.({form:true,customer:true});
    const points=pointsOf(receiving?.pickup,quote.orderWarehouse);
    if(!points.some(p=>pickupFields.every(k=>p[k]===point[k])))
      return {error:'Пункт самовывоза изменился. Выберите его заново.',refresh:true};
    fields.point='shadow-pickup';
  }else{
    if(b.method!=='delivery'||!settings.courier)return {error:'Выберите доступный способ получения.'};
    destination=require('./shopAddresses').checkout(personal,b,quote.addressVersion);
    if(destination.error)return destination;
    for(const name of addressKeys)fields[name]=destination.address[name]||'';
  }
  const date=pickup?'':b.date||'',slot=pickup?'':b.slot||'';
  if(date&&(!validDay(date)||date<moscowDay())||slot&&!settings.slots.includes(slot))
    return {error:'Проверьте дату и время доставки.'};
  let feeCents=pickup?0:null;
  if(quote.configured){
    const checks=receiving?.validate?receiving:desk.terms;
    const terms=await checks.validate({method:pickup?'pickup':'courier',payment:b.payment,date,slot,
      city:fields.city,street:fields.street,orderWarehouse:quote.orderWarehouse,expected_delivery:b.expected_delivery},
      cart.total/100,{customer:true,pending:!!cart.pending,pickup:quote.points,settings:{revision:quote.revision}});
    if(terms.error)return {error:terms.error};
    fields.payment=terms.workerPayment;
    feeCents=terms.fee==null?null:Math.round(terms.fee*100);
  }
  const total=cart.total+(feeCents??0);
  if(!Number.isSafeInteger(total)||total<cart.total||total>=1e14)return {error:'Проверьте стоимость доставки.'};
  return {fields,date,slot,feeCents,total,paymentLabel:quote.configured?paymentOption(settings,b.payment)[0]:payments[b.payment],
    ...(pickup?{point:point.point,receiving:'Самовывоз · '+warehouseLabel(point.point),
      pickup:{city:point.city,address:point.address,hours:point.hours}}:{destination,receiving:'Курьером · '+fields.city})};
}
async function handle({session,orderAccess,orders,role,kind,path,post,b,snapshot,availability,checkout,desk,sid,send,redirect,current,cityNonce,storage,cartUpdate,catalogAction,rememberAddress,notification,purchaseRef,partial}){
  const working=!!(orderAccess&&orders);
  const active=()=>current()&&Object.hasOwn(kinds,kind)&&role===kind&&session.role===kind&&
    (!session.shop||session.shop.kind===kind);
  if(!active()||post&&(session.readOnly||!b||!session.token||b.token!==session.token||b.kind!==kind))return send(403);
  const state=session.shop??={kind,lines:new Map(),history:[],sequence:0};
  if(path==='/cart')pruneUndo(state);
  const hidden=html`${field('token',session.token)}${field('kind',kind)}`;
  let currentCart;
  const page=(title,content,status=200,error='')=>active()?send(status,frame(title,html`<div class="shop">
    <div class="heading"><h1>${title}</h1></div>
    ${error&&html`<p role="alert">${error}</p>`}${content}</div>`,session.token,false,role,
      navigation(session,snapshot,title==='Корзина'?'/cart':'/checkout',cityNonce,currentCart))):send(403);
  if(!post&&path==='/purchases'){
    let body;
    if(purchaseRef!=null){
      const order=history.find(session,purchaseRef);
      if(!order)return send(404,'Заказ не найден.','text/plain');
      if(order.origin==='v2')return redirect(order.path);
      body=history.card(session,order,kind,snapshot);
    }else body=history.view(session,kind,snapshot,partial);
    return send(200,frame('Мои заказы',body,session.token,false,role,
      navigation(session,snapshot,purchaseRef?'/purchases?order='+purchaseRef:'/purchases',cityNonce)));
  }
  const repeatDocument=post&&path==='/cart'&&b.action==='repeatPurchase';
  const repeating=repeatDocument||post&&path==='/cart'&&b.action==='repeat';
  if(repeating&&!allowed(b,repeatDocument?['action','ref']:['action','id','key']))return send(400);
  const orderToRepeat=repeatDocument?history.forRepeat(session,b.ref):
    repeating&&state.history.find(row=>!row.mirrored&&row.number===idOf(b.id));
  if(repeatDocument&&!orderToRepeat)return send(403);
  const restoring=post&&path==='/cart'&&b.action==='undo';
  const products=productIndex(snapshot,state.lines,(path==='/cart/add'||restoring)&&idOf(b?.id),orderToRepeat);
  const {orderWarehouse}=session;
  const priced=()=>priceCart(state.lines,snapshot,kind,products,availability?.stocks,session.orderWarehouse);
  const cart=currentCart=priced();
  const showCart=(error,status=409)=>{
    currentCart=cartUpdate||orderWarehouse!==session.orderWarehouse?priced():cart;
    const nav=counts(session,snapshot,currentCart);
    const view=html`<div class="shop-cart" data-cart-count="${nav.cart}" data-cart-total="${nav.total}" data-warehouse="${session.orderWarehouse}">
      ${!post&&path==='/cart'&&state.lines.size>0&&state.notice}
      ${error&&html`<p role="alert">${error}</p>`}
      ${cartView({cart:currentCart,kind,hidden,undo:state.undo})}</div>`;
    if(cartUpdate)return active()?send(error?status:200,view.content):send(403);
    return page('Корзина',html`${view}
      ${cityNonce&&require('./uiAssets').scripts('/cartClient.js',cityNonce)}`,error?status:200);
  };
  if(!post&&path==='/cart'){
    const result=showCart();
    delete state.notice;
    return result;
  }
  if(state.busy||storage?.busy())return showCart('Заказ уже оформляется. Дождитесь результата.');
  if(repeating){
    if(!orderToRepeat||!repeatDocument&&(!b.key||b.key!==orderToRepeat.repeatKey))return showCart('Откройте «Мои заказы» и выберите заказ заново.');
    if(!ready(snapshot))return showCart('Не удалось обновить каталог. Попробуйте позже.',503);
    if(state.lines.size&&cart.error)return showCart('Перед повтором заказа проверьте корзину.');
    if(!repeatPurchase(state,orderToRepeat,snapshot,products,kind))
      return showCart(html`Не удалось перенести товары. Проверьте фасовки и цены в каталоге или освободите место в корзине.
        ${repeatDocument&&history.replacement(kind)}`);
    storage?.save();
    return redirect('/cart');
  }
  if(post&&(path==='/cart/add'||path==='/cart')){
    const add=path==='/cart/add';
    if(!allowed(b,add?['id','results','box','seenPrice']:restoring?['action','id','key']:b.action==='accept'?['action','review']:['action','qty','id','results','expected','box','seenPrice']))return send(400);
    // A displayed price is a warning signal only. Never copy it into
    // the cart, discount calculation, or the order.
    if(b.seenPrice!==undefined&&(!add&&!['less','more'].includes(b.action)||
      typeof b.seenPrice!=='string'||!/^(?:[1-9]\d{0,13})?$/.test(b.seenPrice)))return send(400);
    const results=b.results===undefined?null:catalogReturn(b.results,kind);
    if(b.results!==undefined&&(!results||!add&&!['less','more'].includes(b.action)))return send(400);
    const id=idOf(b.id),line=state.lines.get(id);
    // The browser can request a whole group, but only the current server
    // catalogue defines its size. Quantities everywhere else stay in pieces.
    let step=1;
    if(b.box!==undefined){
      if(!add&&!['more','less'].includes(b.action))return send(400);
      const p=products.get(id);
      if(!p?.boxSize||b.box!==String(p.boxSize)||!orderable(snapshot,p,kind)||
        line&&(!samePack(p,line)||line.unit!==p[kind]))
        return showCart('Фасовка изменилась. Обновите страницу товара.');
      step=p.boxSize;
    }
    if(!add&&!restoring&&b.action!=='accept'&&(cartUpdate||b.expected!==undefined)&&(!line||String(line.qty)!==b.expected))
      return showCart('Корзина уже изменилась. Проверьте количество.');
    if(add){
      const p=products.get(id);
      if(!p||!orderable(snapshot,p,kind))return showCart('Фасовка недоступна. Обновите каталог.');
      if(line&&(!samePack(p,line)||line.unit!==p[kind]))return showCart('Проверьте состав корзины.');
      const qty=(line?.qty||0)+step;
      if(!validQty(qty)||!line&&state.lines.size>=limit)return showCart('Слишком много товаров в корзине.',422);
      state.lines.set(id,rowOf(p,kind,qty));
      delete state.undo;
    }else if(restoring){
      const removed=state.undo?.removed.get(id),p=products.get(id);
      if(!removed||removed.key!==b.key||line||state.lines.size>=limit)
        return showCart('Корзина уже изменилась. Проверьте состав.');
      if(!awaitingPrice(snapshot,kind,p,removed.line)&&(!samePack(p,removed.line)||!canBuy(snapshot,p,kind)))
        return showCart('Не удалось вернуть эту фасовку. Проверьте её в каталоге.');
      // Keep the reviewed unit price. A feed change requires the normal
      // price confirmation before the restored cart may be checked out.
      state.lines.set(id,removed.line);
      state.undo.removed.delete(id);
      state.lines=new Map(state.undo.order.filter(i=>state.lines.has(i)).map(i=>[i,state.lines.get(i)]));
      if(!state.undo.removed.size)delete state.undo;
    }else if(b.action==='accept'){
      if(!cart.changed||cart.missing||b.review!==reviewOf(cart))return showCart('Цены или состав изменились. Проверьте корзину ещё раз.');
      for(const row of cart.rows)if(!row.unpriced){
        const saved=state.lines.get(row.id);
        saved.unit=row.current;
        delete saved.manualPrice;
        delete saved.needsReview;
      }
    }else if(line&&(b.action==='remove'||b.action==='save'&&b.qty==='0'))removeLine(state,line,true);
    else if(line&&['save','more','less'].includes(b.action)){
      if(!/^[1-9]\d{0,2}$/.test(b.qty))return showCart('Укажите от 1 до 999 упаковок.',422);
      const qty=Number(b.qty);
      if(b.action!=='save'&&line.qty!==qty)return showCart('Количество изменилось. Проверьте корзину.');
      const next=qty+(b.action==='more'?step:b.action==='less'?-step:0);
      if(next===0&&b.action==='less')removeLine(state,line,!catalogAction&&!results);
      else if(validQty(next))line.qty=next;
      else return showCart('Укажите от 1 до 999 упаковок.',422);
    }else return send(400);
    const updated=state.lines.get(id);
    if(updated?.unit!=null&&(add&&line?.needsReview||b.seenPrice!==undefined&&Number(b.seenPrice)<updated.unit))
      updated.needsReview=true;
    delete state.quote;
    delete state.notice;
    storage?.save();
    if(cartUpdate)return showCart();
    return redirect(results?results+'#product-'+id:'/cart');
  }
  if(path!=='/checkout')return send(404);
  if(cart.pending&&working&&!require('./orderChanges').prepared(orders)&&!orders?.health?.().enabled)
    return showCart('Оформление без цены временно недоступно. Корзина сохранена.');
  if(!checkout?.place)return showCart('Оформление временно недоступно.',503);
  if(cart.error)return showCart('Перед оформлением проверьте корзину.');
  const addresses=session.personal?.addresses||[];
  const addressCity=warehouseLabel(orderWarehouse)||session.personal?.city||'Москва';
  const initial=addresses.find(a=>a.city&&a.street);
  const email=post&&b.email!==undefined?b.email:notification?.get()||'';
  const defaults={addr:initial?.id||'new',city:session.personal?.city||addressCity,street:session.personal?.street||''};
  const showCheckout=(quote,error,status=422,values=post?b:defaults)=>page('Оформление заказа',html`
    ${checkoutView({cart,kind,hidden,quote,working,nonce:cityNonce,addresses,addressCity,email,values})}`,error?status:200,error);
  const reviewed=quote=>state.quote===quote&&quote.orderWarehouse===session.orderWarehouse&&(!storage||storage.current());
  const expired=()=>showCart('Форма устарела. Проверьте корзину и откройте оформление заново.');
  if(!post){
    // An unchanged review shared by two tabs must use a single submission key.
    // Never store form input in the session. The submitting tab supplies it.
    const currentReview=state.quote??={orderWarehouse};
    const quote={orderWarehouse,pending:!!cart.pending,addressVersion:session.personal?.addressVersion,working,
      contactRevision:notification?.revision(),cart:reviewOf(cart)};
    const unchanged=()=>!state.busy&&!storage?.busy()&&orderWarehouse===session.orderWarehouse&&
      (!storage||storage.current());
    try{
      const receiving=await desk?.options?.({form:true,customer:true});
      const points=pointsOf(receiving?.pickup,orderWarehouse);
      const raw=receiving?.settings??await desk?.terms?.settings();
      if(desk?.terms&&!raw)throw Error('missing_checkout_settings');
      Object.assign(quote,{points,settings:customerSettings(raw),configured:!!raw,revision:raw?.revision});
    }
    catch{
      if(unchanged()&&state.quote===currentReview)delete state.quote;
      return showCart('Не удалось загрузить способы получения. Попробуйте ещё раз.',503);
    }
    if(!active())return send(403);
    if(!unchanged()||!state.quote)return redirect('/cart');
    const {key,...previous}=state.quote;
    if(key&&isDeepStrictEqual(quote,previous))return showCheckout(state.quote);
    // A later tab may already have fetched different terms. Do not roll them back.
    if(state.quote!==currentReview)return redirect('/cart');
    if(!quote.settings.courier&&!quote.points.length){
      delete state.quote;
      return showCart('В выбранном городе нет доступных способов получения. Выберите другой город.');
    }
    state.quote={...quote,key:randomUUID()};
    return showCheckout(state.quote);
  }
  if(!allowed(b,['key','payment','method','point','expected_delivery','date','slot','who','r_name','r_phone','email','comment',
    'addr','addr_edit','addr_label','addr_note','addressVersion',...addressKeys]))return send(400);
  const quote=state.quote;
  if(!quote?.points||!quote.settings||quote.key!==b.key||quote.cart!==reviewOf(cart)||!reviewed(quote))return expired();
  const contact=mail.parse(b.email);
  if(contact===null)return showCheckout(quote,mail.error);
  const orderNote=text(b.comment).replace(/\r\n?/g,'\n');
  if(orderNote.length>500)return showCheckout(quote,'Сократите комментарий к заказу до 500 символов.');
  if(/[\0\ud800-\udfff]/u.test(orderNote))return showCheckout(quote,'Проверьте символы в комментарии к заказу.');
  state.busy=true;
  storage?.begin();
  try{
    const prepared=await prepare(b,quote,cart,desk,session.personal);
    if(!active())return send(403);
    if(!reviewed(quote))return expired();
    if(prepared.refresh)return showCart(prepared.error);
    if(prepared.stale){
      quote.addressVersion=session.personal?.addressVersion;
      const values={...b};
      for(const k of [...addressKeys,'addr_label','addr_note','addr_edit'])delete values[k];
      return showCheckout(quote,prepared.error,409,{...values,...defaults});
    }
    if(prepared.error)return showCheckout(quote,prepared.error);
    const owner=kind==='owner';
    const buyer={id:owner?2147483645:2147483646,kind,name:'Проверка',phone:owner?'+70000000002':'+70000000003',
      city:warehouseLabel(quote.orderWarehouse)||'Москва'};
    // The payment worker accepts only fully priced orders. Keep missing
    // amounts null until the same desk editor has validated all prices.
    const {order,problem}=cart.pending?{order:{details:{version:2,kind,recipientOther:prepared.fields.recipient==='other',
      recipientPhone:prepared.fields.recipientPhone},total:cart.total/100,
      items:cart.rows.map(({id,sku,name,pack,brand,qty,identity,unit,unpriced})=>
        ({id,sku,name,pack,brand,qty,unit,packKey:identity,...(unpriced?{unpriced:true}:{price:unit/100})}))}}:
      await checkout.place({snapshot,buyer,sessionID:sid,fields:prepared.fields,
      expectedCents:cart.total,pickup:prepared.pickup,token:session.token,customer:true});
    if(!active())return send(403);
    if(!reviewed(quote))return expired();
    if(!order)return showCheckout(quote,problem||'Проверьте сумму и способ получения.',409);
    const {fields,feeCents,date,slot,total,paymentLabel}=prepared;
    const recipientOther=fields.recipient==='other';
    if(recipientOther&&(!order.details?.recipientOther||order.details.recipientPhone!==fields.recipientPhone))
      return showCheckout(quote,'Проверьте телефон получателя и код страны.');
    const checked=new Map(order.items?.map(p=>[p.id,p]));
    if(order.points_used||order.details?.discount||order.items?.length!==cart.rows.length||
        Math.round(Number(order.total)*100)!==cart.total||
        cart.rows.some(p=>{
          const item=checked.get(p.id);
          return !item||item.qty!==p.qty||item.unit!==p.unit||item.sku!==p.sku||
            item.pack!==p.pack||item.manual||item.manualPrice||item.gift||item.redeemed||item.discount;
        }))return showCart('Изменился состав заказа. Проверьте корзину.');
    const remember=()=>{
      // An already accepted order must never be submitted twice if the
      // separate local profile store is temporarily unavailable.
      if(!active())return;
      if(contact){
        try{notification?.set(contact,quote.contactRevision)}
        catch{console.warn('shop_contact_save_failed')}
      }
      if(prepared.destination?.save&&!recipientOther){
        const {address,id}=prepared.destination;
        try{rememberAddress?.(quote.addressVersion,address,id)}
        catch{console.warn('shop_address_save_failed')}
      }
    };
    const notes={...(orderNote&&{orderNote}),
      ...(prepared.destination?.address.note&&{addr_note:prepared.destination.address.note})};
    let destination='/purchases';
    if(working){
      // Rebind the price simulation to the authenticated customer. Never
      // persist its placeholder phone, warehouse or synthetic shipping point.
      const id=orderAccess.identity.customerId??Number(orderAccess.customer?.subject.slice(1));
      const details={version:order.details?.version,kind:order.details?.kind,method:b.method,
        payment:b.payment,orderWarehouse:quote.orderWarehouse,feeCents,recipientOther,...notes};
      if(recipientOther)Object.assign(details,{recipientName:fields.recipientName,recipientPhone:fields.recipientPhone});
      if(prepared.pickup)Object.assign(details,{point:prepared.point,pickup_location:{...prepared.pickup,point:prepared.point}});
      else{
        Object.assign(details,{date,interval:slot});
        for(const name of addressKeys)details[name]=fields[name];
      }
      const record={items:order.items,total:total/100,details};
      if(cart.pending){
        Object.assign(details,{gross:cart.total,paymentLabel});
        // Keep the agreed price on priced lines when a manager later
        // completes the unpriced part of this same order.
        for(const line of record.items)if(!line.unpriced)
          require('./discountPrice').record(line,products.get(line.id)?.discount);
      }
      const created=await orders.submit({channel:'shop',session:orderAccess,key:storage?.orderKey??b.key,
        buyer:{id,kind},record,snapshot,current:()=>active()&&reviewed(quote)});
      destination=created.path;
    }else{
      state.history.unshift({number:++state.sequence,date:new Date().toISOString(),total,feeCents,paymentLabel,recipientOther,...notes,
        ...(cart.pending&&{pendingPrice:true}),
        items:cart.rows,orderWarehouse:quote.orderWarehouse,repeatKey:randomUUID(),point:prepared.point,receiving:[prepared.receiving,date,slot].filter(Boolean).join(' · '),payment:b.payment});
    }
    // Order submission has committed. Profile cleanup cannot turn success
    // into an instruction to submit the purchase again.
    remember();
    state.lines.clear();
    delete state.undo;
    delete state.quote;
    try{storage?.save({purchased:true})}
    catch{console.warn('shop_cart_cleanup_failed')}
    return active()?redirect(destination):send(403);
  }catch(e){
    if(e.public)return showCheckout(quote,e.message,409);
    return showCart('Оформление временно недоступно. Корзина сохранена.',503);
  }finally{delete state.busy;storage?.end()}
}
function counts(session,snapshot,priced){
  const cart=size(session);
  let total='';
  if(cart&&ready(snapshot)){
    const {lines}=session.shop;
    const quote=priced||priceCart(lines,snapshot,session.role,productIndex(snapshot,lines));
    if(!quote.error)total=quote.pending?(quote.total?'от '+rub(quote.total):'Без цены'):rub(quote.total);
  }
  return {cart,total,favorites:session?.favorites?.length||0};
}
// The same counts, city picker and catalogue search on each buyer page.
function navigation(profile,snapshot,returnTo,nonce,priced){
  const badges=counts(profile,snapshot,priced);
  if(!Object.hasOwn(kinds,profile.role))return badges;
  const tools=require('./storefront').searchTools({kind:profile.role,warehouseId:profile.orderWarehouse,
    city:picker(profile,returnTo)});
  const scripts=nonce&&html`${require('./shopCity').client(nonce)}
    <script defer src="/catalogClient.js" nonce="${nonce}"></script>`;
  return {...badges,tools,scripts};
}
module.exports={handle,size,last,counts,navigation,stockText,previewRepeat};
