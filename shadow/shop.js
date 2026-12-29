'use strict';
const {randomUUID}=require('node:crypto');
const {html,frame,rub,time}=require('./view').helpers;
const {ADDR_FIELDS}=require('../src/checkoutFields');
const {stores}=require('../src/cities');
const warehouseLabel=require('../src/warehouseLabel');
const {balanceFor}=require('./catalogView');
const {forCheckout}=require('./catalog');

const kinds={owner:'Владелец',breeder:'Заводчик'};
const payments={qr_cash:'QR или наличные при получении',online:'Онлайн'};
const field=(name,value)=>html`<input type="hidden" name="${name}" value="${value}">`;
const productUrl=(kind,id)=>'/catalog?kind='+kind+'&id='+id;
const validQty=n=>Number.isInteger(n)&&n>0&&n<=999;
const canBuy=(snapshot,p,kind)=>p?.linked===true&&Number.isSafeInteger(p[kind])&&p[kind]>0&&
  (kind!=='owner'||!snapshot.priceState||snapshot.priceState==='ready');
const ready=s=>s?.readOnly===true&&!s.stale&&Array.isArray(s.products);
const text=s=>typeof s==='string'?s.trim():'';
const idOf=s=>typeof s==='string'&&/^[1-9]\d{0,9}$/.test(s)&&Number(s)<=2147483647?Number(s):0;
const limit=100;
function size(session,kind){
  const rows=session?.shop?.[kind]?.lines;
  return rows?[...rows.values()].reduce((sum,p)=>sum+p.qty,0):0;
}
// Bind each line to the package actually sold. A recycled SKU, identical
// label or changed pack factor must never silently select a replacement.
function productIndex(snapshot,lines,addId,repeat){
  const index=new Map();
  if(!ready(snapshot))return index;
  const ids=new Set(lines.keys());
  if(addId)ids.add(addId);
  if(repeat)for(const row of repeat.items)ids.add(row.id);
  if(!ids.size)return index;
  const rows=new Map(snapshot.products.filter(p=>ids.has(p.id)).map(p=>[p.id,p]));
  for(const r of forCheckout(snapshot)){
    const p=rows.get(r.id);
    if(p)index.set(r.id,{...p,identity:[r.item,r.variant,r.unit,r.factor].join('/')});
  }
  return index;
}
function rowOf(p,kind,qty){
  return {id:p.id,sku:p.sku,name:p.name,brand:p.brand,pack:p.pack,identity:p.identity,unit:p[kind],qty};
}
function samePack(p,row){
  return p&&['id','sku','pack','name','brand','identity'].every(k=>p[k]===row[k]);
}
function priceCart(lines,snapshot,kind,products,stocks){
  const rows=[];
  let total=0,missing=false,changed=false;
  for(const row of lines.values()){
    const p=products.get(row.id),ok=samePack(p,row)&&canBuy(snapshot,p,kind);
    const unit=ok?p[kind]:null;
    missing||=!ok;
    changed||=ok&&unit!==row.unit;
    rows.push({...row,current:unit,stock:ok?balanceFor(stocks,p):null});
    if(ok)total+=row.qty*unit;
  }
  const error=!rows.length?'Корзина пуста.':!ready(snapshot)?'Не удалось обновить каталог. Попробуйте позже.':
    missing?'Некоторые фасовки недоступны. Удалите их из корзины.':
    !Number.isSafeInteger(total)||total>=1e14?'Слишком большая сумма. Уменьшите количество упаковок.':
    changed?'Цена изменилась. Проверьте сумму перед оформлением.':'';
  return {rows,total,error,missing,changed};
}
// No warehouse is assigned to a basket or a courier delivery. Do not add
// balances across cities or infer a warehouse from an address.
function stockText({stock,qty},point,details=false){
  if(!stock)return '';
  const {counts,state}=stock;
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
  return stores.map((store,j)=>{
    const n=counts[j],label=warehouseLabel(store);
    if(n==null)return html`<small>${label} · Наличие уточняется</small>`;
    if(n<qty)return html`<small class="shop-supply">${label} · ${n} шт. · Под обеспечение · ${qty-n} из ${qty} шт.</small>`;
    return details&&html`<small>${label} · ${n} шт.</small>`;
  });
}
function summary(rows,total,kind,point){
  return html`<ul class="shop-summary">${rows.map(p=>html`<li>
    <div><a href="${productUrl(kind,p.id)}">${p.name}</a>
      <small>${p.pack} · Арт. ${p.sku} · ${p.qty} × ${rub(p.unit)}</small>${stockText(p,point)}</div>
    <strong>${rub(p.qty*p.unit)}</strong></li>`)}</ul>
    <div class="shop-total"><strong>Итого</strong><strong>${rub(total)}</strong></div>`;
}
function cartView({cart,kind,hidden}){
  if(!cart.rows.length)return html`<section class="panel"><h2>Корзина пуста</h2>
    <p>Выберите товар и фасовку в каталоге.</p><div class="actions"><a href="/catalog?kind=${kind}">Перейти в каталог</a></div></section>`;
  return html`<div class="shop-layout">
    <section class="panel" aria-label="Состав корзины"><ul class="shop-lines">${cart.rows.map(p=>html`<li>
      <div><small>${p.brand}</small><a href="${productUrl(kind,p.id)}">${p.name}</a>
        <small>${p.pack} · Арт. ${p.sku}</small>${stockText(p,null,true)}
        ${p.current?html`<p>${p.current!==p.unit&&html`<del>${rub(p.unit)}</del> `}${rub(p.current)} за упаковку</p>`:
          html`<p class="alert">Недоступно для заказа</p>`}</div>
      <form method="post" action="/cart">${hidden}${field('id',p.id)}
        <label>Упаковок<input name="qty" type="number" min="1" max="999" step="1" inputmode="numeric"
          aria-label="Количество упаковок, арт. ${p.sku}" value="${p.qty}" required></label>
        <button class="quiet" name="action" value="save">Обновить</button>
        <button class="shop-remove" name="action" value="remove" formnovalidate>Удалить</button>
      </form><strong>${p.current&&rub(p.current*p.qty)}</strong></li>`)}</ul></section>
    <aside class="panel"><h2>Ваш заказ</h2>
      ${!cart.missing&&Number.isSafeInteger(cart.total)&&html`<div class="shop-total">Итого <strong>${rub(cart.total)}</strong></div>`}
      ${cart.error&&html`<p role="alert">${cart.error}</p>`}
      ${cart.changed&&!cart.missing&&html`<form method="post" action="/cart">${hidden}
        <button name="action" value="accept">Принять новые цены</button></form>`}
      ${!cart.error&&html`<a href="/checkout" class="shop-buy">Оформить заказ</a>`}
      <a class="shop-back" href="/catalog?kind=${kind}">Продолжить покупки</a>
    </aside></div>`;
}
const pickupFields=['point','address','city','hours','note'];
async function pointsOf(desk){
  const entries=(await desk?.options?.())?.pickup||[];
  return entries.map(p=>Object.fromEntries(pickupFields.map(k=>[k,text(p[k])]))).filter(p=>p.point&&p.city);
}
function checkoutView({cart,kind,hidden,quote,values={}}){
  const delivery=!quote.points.length||values.method==='delivery';
  const option=(key,label)=>html`<label><input type="radio" name="method" value="${key}"
    ${(key==='delivery')===delivery&&'checked'}>${label}</label>`;
  return html`<form method="post" action="/checkout" class="shop-layout" autocomplete="off">
    ${hidden}${field('key',quote.key)}
    <div><section class="panel shop-receive">
      <h2>Получение</h2>
      <div class="shop-choices">${!!quote.points.length&&option('pickup','Самовывоз')}${option('delivery','Курьером')}</div>
      ${!!quote.points.length&&html`<div class="shop-pickup"><label>Пункт самовывоза<select name="point">
        ${quote.points.map((p,i)=>html`<option value="${i}" ${String(i)===values.point&&'selected'}>
          ${[p.point,p.city,p.address,p.hours,p.note].filter(Boolean).join(' · ')}</option>`)}
      </select></label></div>`}
      <div class="shop-delivery"><p>Укажите вымышленный адрес для проверки.</p>
        <div class="shop-address">${ADDR_FIELDS.map(([key,label,max])=>html`<label>${label}
          <input name="${key}" maxlength="${max}" value="${values[key]??(key==='city'?'Москва':'')}"></label>`)}</div>
      </div></section>
      <section class="panel"><h2>Оплата</h2>
        ${Object.entries(payments).map(([key,label])=>html`<label class="shop-payment">
          <input type="radio" name="payment" value="${key}" ${(values.payment||'qr_cash')===key&&'checked'}>${label}</label>`)}
        <p>Реальные платежи отключены.</p></section></div>
    <aside class="panel"><h2>Ваш заказ</h2>${summary(cart.rows,cart.total,kind)}
      <button>Подтвердить пробный заказ</button>
      <a class="shop-back" href="/cart">Вернуться в корзину</a>
    </aside></form>`;
}
function purchasesView(history,kind,hidden){
  if(!history.length)return html`<section class="panel"><h2>Покупок пока нет</h2>
    <p>Здесь появятся ваши пробные заказы из текущего сеанса.</p><p><a href="/catalog?kind=${kind}">В каталог</a></p></section>`;
  return html`<p>Покупки видны до выхода из кабинета или завершения сеанса.</p>
    ${history.map(r=>html`<article class="panel shop-history">
      <div class="heading"><h2>Пробный заказ № ${r.number}</h2><span class="tag ready">Создан</span></div>
      <p>${time(r.date)} · ${r.receiving} · ${payments[r.payment]}</p>${summary(r.items,r.total,kind,r.point)}
      <form class="shop-repeat" method="post" action="/cart">
        ${hidden}${field('id',r.number)}${field('key',r.repeatKey)}
        <button name="action" value="repeat">Повторить заказ</button>
        <small>Перенесём доступные товары в корзину по текущим ценам.</small>
      </form>
    </article>`)}`;
}
function allowed(b,fields){
  return Object.keys(b).every(k=>k==='token'||k==='kind'||fields.includes(k));
}
function repeatPurchase(state,order,snapshot,products,kind){
  const lines=new Map(state.lines),skipped=[];
  let changed=false;
  for(const row of order.items){
    const p=products.get(row.id),line=lines.get(row.id);
    if(!validQty(row.qty)||!samePack(p,row)||!canBuy(snapshot,p,kind)||
        line&&!samePack(p,line)||!line&&lines.size>=limit){
      skipped.push(row.sku||row.name);
      continue;
    }
    changed||=row.unit!==p[kind];
    // Like V1, keep the larger quantity when this SKU is already in the cart.
    lines.set(row.id,rowOf(p,kind,Math.max(line?.qty||0,row.qty)));
  }
  if(order.items.length===skipped.length)return false;
  state.lines=lines;
  order.repeatKey=randomUUID();
  delete state.quote;
  state.notice=html`<p class="shop-notice" role="status">Перенесено позиций из заказа № ${order.number} ·
    ${order.items.length-skipped.length} из ${order.items.length}.
    ${changed&&'Цены изменились. Проверьте новую сумму.'}
    ${skipped.length>0&&html`<small>Не добавлены · ${skipped.join(', ')}. Проверьте фасовки и цены в каталоге или освободите место в корзине.</small>`}
    </p>`;
  return true;
}
const addressKeys=ADDR_FIELDS.map(([k])=>k);
async function prepare(b,quote,cart,desk){
  if(!Object.hasOwn(payments,b.payment))return {error:'Выберите способ оплаты.'};
  const fields={method:b.method,payment:b.payment,recipient:'me',contact:'call',redeem:'0'};
  for(const row of cart.rows)fields['qty_'+row.id]=String(row.qty);
  if(b.method==='pickup'){
    const point=/^(0|[1-9]\d{0,3})$/.test(b.point)&&quote.points[Number(b.point)];
    if(!point)return {error:'Выберите пункт самовывоза.'};
    const points=await pointsOf(desk);
    if(!points.some(p=>pickupFields.every(k=>p[k]===point[k])))
      return {error:'Пункт самовывоза изменился. Выберите его заново.',refresh:true};
    fields.point='shadow-pickup';
    return {fields,point:point.point,receiving:'Самовывоз · '+point.point,pickup:{city:point.city,address:point.address,hours:point.hours}};
  }
  if(b.method!=='delivery')return {error:'Выберите способ получения.'};
  for(const [name,,max] of ADDR_FIELDS){
    fields[name]=text(b[name]);
    if(fields[name].length>max)return {error:'Проверьте длину полей адреса.'};
  }
  if(!fields.city||!fields.street)return {error:'Укажите населённый пункт, улицу и дом.'};
  return {fields,receiving:'Курьером · '+fields.city};
}
async function handle({session,role,kind,path,post,b,snapshot,availability,checkout,desk,sid,send,redirect,current}){
  const active=()=>current()&&Object.hasOwn(kinds,kind)&&(role===kind||role==='both'&&(session.kind||'breeder')===kind);
  if(!active()||post&&(!b||b.token!==session.token||b.kind!==kind))return send(403);
  session.shop??={};
  const state=session.shop[kind]??={lines:new Map(),history:[],sequence:0};
  const hidden=html`${field('token',session.token)}${field('kind',kind)}`;
  const page=(title,content,status=200,error='')=>active()?send(status,frame(title,html`<div class="shop">
    <div class="heading"><h1>${title}</h1><span class="tag">${kinds[kind]}</span></div>
    <p>Пробная покупка. Товар не резервируется, заказ не передаётся в 1С.</p>
    ${error&&html`<p role="alert">${error}</p>`}${content}</div>`,session.token,false,role)):send(403);
  if(!post&&path==='/purchases')return page('Мои заказы',purchasesView(state.history,kind,hidden));
  const repeating=post&&path==='/cart'&&b.action==='repeat';
  const orderToRepeat=repeating&&state.history.find(row=>row.number===idOf(b.id));
  const products=productIndex(snapshot,state.lines,path==='/cart/add'&&idOf(b?.id),orderToRepeat);
  const cart=priceCart(state.lines,snapshot,kind,products,availability?.stocks);
  const showCart=(error,status=409)=>page('Корзина',html`${state.notice}${cartView({cart,kind,hidden})}`,error?status:200,error);
  if(!post&&path==='/cart'){
    const result=showCart();
    delete state.notice;
    return result;
  }
  if(state.busy)return showCart('Заказ уже оформляется. Дождитесь результата.');
  if(repeating){
    if(!allowed(b,['action','id','key']))return send(400);
    if(!orderToRepeat||!b.key||b.key!==orderToRepeat.repeatKey)return showCart('Откройте «Мои заказы» и выберите заказ заново.');
    if(!ready(snapshot))return showCart('Не удалось обновить каталог. Попробуйте позже.',503);
    if(state.lines.size&&cart.error)return showCart('Перед повтором заказа проверьте корзину.');
    if(!repeatPurchase(state,orderToRepeat,snapshot,products,kind))
      return showCart('Не удалось перенести товары. Проверьте фасовки и цены в каталоге или освободите место в корзине.');
    return redirect('/cart');
  }
  if(post&&(path==='/cart/add'||path==='/cart')){
    const add=path==='/cart/add';
    if(!allowed(b,add?['id']:['action','qty','id']))return send(400);
    const id=idOf(b.id),line=state.lines.get(id);
    if(add){
      const p=products.get(id);
      if(!p||!canBuy(snapshot,p,kind))return showCart('Фасовка недоступна. Обновите каталог.');
      if(line&&(!samePack(p,line)||line.unit!==p[kind]))return showCart('Проверьте состав корзины.');
      const qty=(line?.qty||0)+1;
      if(!validQty(qty)||!line&&state.lines.size>=limit)return showCart('Слишком много товаров в корзине.',422);
      state.lines.set(id,rowOf(p,kind,qty));
    }else if(b.action==='accept'&&cart.changed&&!cart.missing){
      for(const row of cart.rows)state.lines.get(row.id).unit=row.current;
    }else if(line&&b.action==='remove')state.lines.delete(id);
    else if(line&&b.action==='save'){
      if(!/^[1-9]\d{0,2}$/.test(b.qty))return showCart('Укажите от 1 до 999 упаковок.',422);
      line.qty=Number(b.qty);
    }else return send(400);
    delete state.quote;
    return redirect('/cart');
  }
  if(path!=='/checkout')return send(404);
  if(!checkout?.place)return showCart('Оформление временно недоступно.',503);
  if(cart.error)return showCart('Перед оформлением проверьте корзину.');
  const showCheckout=(quote,error,status=422)=>page('Оформление заказа',
    checkoutView({cart,kind,hidden,quote,values:post?b:{}}),error?status:200,error);
  if(!post){
    // A simultaneous add, remove, or quantity update revokes this review,
    // even if loading the available pickup points is still in progress.
    const quote=state.quote={key:randomUUID()};
    try{quote.points=await pointsOf(desk)}
    catch{
      if(state.quote===quote)delete state.quote;
      return showCart('Не удалось загрузить способы получения. Попробуйте ещё раз.',503);
    }
    if(!active())return send(403);
    if(state.quote!==quote)return redirect('/cart');
    return showCheckout(quote);
  }
  if(!allowed(b,['key','payment','method','point',...addressKeys]))return send(400);
  const quote=state.quote;
  if(!quote?.points||quote.key!==b.key)return showCart('Форма устарела. Проверьте корзину и откройте оформление заново.');
  state.busy=true;
  try{
    const prepared=await prepare(b,quote,cart,desk);
    if(!active())return send(403);
    if(prepared.refresh)return showCart(prepared.error);
    if(prepared.error)return showCheckout(quote,prepared.error);
    const owner=kind==='owner';
    const buyer={id:owner?2147483645:2147483646,kind,name:'Проверка',phone:owner?'+70000000002':'+70000000003',city:'Москва'};
    const {order,problem}=await checkout.place({snapshot,buyer,sessionID:sid,fields:prepared.fields,
      expectedCents:cart.total,pickup:prepared.pickup,token:session.token,customer:true});
    if(!active())return send(403);
    if(!order)return showCheckout(quote,problem||'Проверьте сумму и способ получения.',409);
    const checked=new Map(order.items?.map(p=>[p.id,p]));
    if(order.items?.length!==cart.rows.length||Math.round(Number(order.total)*100)!==cart.total||
        cart.rows.some(p=>{
          const item=checked.get(p.id);
          return !item||item.qty!==p.qty||item.unit!==p.unit||item.sku!==p.sku||
            item.pack!==p.pack||item.manual||item.manualPrice;
        }))return showCart('Изменился состав заказа. Проверьте корзину.');
    state.history.unshift({number:++state.sequence,date:new Date().toISOString(),total:cart.total,
      items:cart.rows,repeatKey:randomUUID(),point:prepared.point,receiving:prepared.receiving,payment:prepared.fields.payment});
    state.lines.clear();
    delete state.quote;
    return redirect('/purchases');
  }catch{
    return showCart('Оформление временно недоступно. Корзина сохранена.',503);
  }finally{delete state.busy}
}
module.exports={handle,size};
