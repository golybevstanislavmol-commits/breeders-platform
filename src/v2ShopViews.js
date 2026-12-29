const { html, rub, pts } = require('./html');
const { title, productUrl } = require('./shopViews');
const { ICON, plural } = require('./views');
const { lineCents } = require('./money');
const C = require('./catalog');

const group = iam => iam.kind === 'breeder' ? 'Для питомника' : 'Для себя';
function frame(iam, cart, body) {
  const { kind, status, revision, epoch } = iam;
  return html`<link rel="stylesheet" href="/iamShop.css">
    <section class="iam-shop" data-cart-version="${cart.version}" data-context="${iam.context}" data-kind="${kind}" data-status="${status}" data-revision="${revision}" data-epoch="${epoch}">
      <div class="iam-tools store-context">
        <a href="/app/shop/saved">Избранное</a><strong>${group(iam)}</strong>
        ${status === 'approved' && html`<span>Баллы · ${pts(cart.points)}</span>`}
        <a href="/app/cart">${cart.count && status === 'approved' ? 'Проверить корзину' : 'Корзина'} · <span data-count>${cart.count}</span></a>
      </div>
      ${body}
    </section>
    <script src="/iamShop.js" defer></script>`;
}

const filters=require('./v2ShopFilters');

function version(iam,p) {
  return html`<input type="hidden" name="context" value="${iam.context}">
    <input type="hidden" name="kind" value="${iam.kind}"><input type="hidden" name="version" value="${iam.version}">
    <input type="hidden" name="revision" value="${iam.revision}">
    <input type="hidden" name="epoch" value="${iam.epoch}">
    <input type="hidden" name="product_id" value="${p.id}">`;
}

const available = (iam,p) => p.active && (iam.status !== 'approved' || p.price > 0);
function info(iam,p) {
  return html`<div class="muted">${p.sku && html`Арт. ${p.sku} · `}${p.pack}</div>
    ${!p.active ? 'Временно недоступен' : html`
      <span class="iam-stock">${p.stockLabel||(!p.in_stock ? 'Под заказ' : 'В наличии')}${p.stockCity&&' · '+p.stockCity}</span>
      ${p.shortage&&html`<p>Срок всей партии согласует менеджер</p>`}
      ${iam.status === 'approved' && html`<strong class="iam-cost">${p.price ? rub(p.price) : html`<a href="/app/shop/price/${p.id}">Уточнить цену</a>`}</strong>
       ${p.price>0&&weight(p)>0&&html`<small>${rub(Math.round(p.price*100/weight(p))/100)} за кг</small>`}
       ${p.offers?.map(r=>html`<p class="promo-note">${r.title} · ${require('./services/v2/calc').label(r)}
        ${r.min?' от '+rub(r.min/100)+(r.scope==='cart'?' по всей корзине':' по товарам акции'):''} · до ${r.until.split('-').reverse().join('.')} включительно</p>`)}`}`}`;
}

function packs(p,iam) {
  if (!p.variants || p.variants.length < 2) return '';
  return html`<div class="iam-packs" aria-label="Фасовка">${p.variants.map(v =>
    html`<a class="var" data-variant="${v.id}" href="${productUrl(v)}" ${p.id === v.id ? html`aria-current="true"` : ''}>${v.pack || v.sku || v.id}${v.offers?.length>0&&' · Акция'}${iam?.status==='approved'&&v.price>0&&html`<small>${rub(v.price)}</small>`}</a>`)}</div>`;
}

function quickActions(iam,cart,p) {
  if(iam.status!=='approved'||!available(iam,p))return '';
  const bundle=cart.rules.find(r=>r.mode==='bundle'&&matches(p,r));
  const wet=p.facets?.category==='wet'||p.category==='wet'||p.category===C.CATEGORIES.wet;
  if(!bundle&&!wet)return '';
  const n=cart.ordered.find(r=>r.id===p.id)?.qty||0;
  const quick=qty=>preview(cart.ordered,{...unit(p),qty},cart.rules,cart.preferred,cart.payable);
  const extra=bundle&&n<999&&quick(1),six=n<=993&&quick(6);
  if(!six&&!(extra?.gifts>0))return '';
  const more=(prefix,delta)=>delta<0?prefix+' · итог уменьшится на '+rub(-delta/100):prefix+' за '+rub(delta/100);
  return html`<form method="post" action="/app/cart">
     ${version(iam,p)}
     ${extra?.gifts>0&&html`<button class="link" name="qty" value="1">${extra.extraCost===0?
       (bundle.buy===2&&bundle.free===1?'Добавить третью бесплатно':'Добавить бесплатно'):more('Добавить',extra.extraCost)}</button>
       <small>Итого ${rub(extra.total/100)}${extra.discount>0&&' · скидка увеличится на '+rub(extra.discount/100)}</small>`}
     ${six&&html`<button class="link" name="qty" value="6">${more('Взять 6',six.extraCost)}</button>
       ${six.gifts>0&&html`<small>В подарок · ${six.gifts} шт.</small>`}`}
   </form>`;
}
function stepper(n){
  return html`<div class="iam-step stepper">
    <button name="step" value="dec" aria-label="Уменьшить на 1">−</button>
    <input type="number" name="qty" value="${n}" min="1" max="999" inputmode="numeric" aria-label="Количество" required>
    <button name="step" value="inc" aria-label="Увеличить на 1" ${n>=999&&'disabled'}>+</button>
  </div>`;
}
function add(iam,cart,p,big=false) {
  if (!available(iam,p)) return '';
  const n = cart.rows.find(r => r.id === p.id && r.selected)?.qty;
  const choose=big?html`<div class="qty-pick"><button type="button" data-d="-1" aria-label="Меньше">−</button>
    <input name="qty" type="number" min="1" max="999" value="1" inputmode="numeric" aria-label="Количество" required>
    <button type="button" data-d="1" aria-label="Больше">+</button></div>`:hidden('qty',1);
  return html`<form class="iam-add" data-refresh="${cart.rows.some(r=>!r.selected&&r.id===p.id)?1:'reprice'}" method="post" action="/app/cart">
    ${version(iam,p)}${n?html`${hidden('set','1')}${stepper(n)}`:choose}
    <button class="btn btn-add">${n?'Обновить':big?'Добавить в корзину':'В корзину'}</button>
    <a href="/app/cart" role="status" ${n ? '' : 'hidden'}>${big?'Перейти в корзину →':'В корзине · '+(n||'')}</a>
  </form>`;
}
const {weight,unit}=require('./services/v2/cart');
const {preview,matches}=require('./services/v2/calc');
const {choose}=require('./services/v2/cat');
function save(iam,p,back){
  return html`<form class="store-save" method="post" action="/app/shop/saved">
    ${version(iam,p)}${back&&html`<input type="hidden" name="back" value="product">`}
    <button class="link" name="action" value="${p.favorite?'remove':'favorite'}" aria-pressed="${!!p.favorite}" aria-label="${p.favorite?'Убрать из избранного':'В избранное'}">
      <span aria-hidden="true">${p.favorite?'♥':'♡'}</span><span class="save-label">${p.favorite?'В избранном':'В избранное'}</span></button></form>`;
}

const {photos}=require('./services/v2/productPhotos');
function cover(p) {
  const image=photos(p)[0];
  if(image)return html`<img loading="lazy" class="sku-photo" alt="${title(p)} · ${p.pack}" src="${image}">`;
  return html`<span class="no-img" aria-label="Нет фотографии">${ICON.bag}</span>`;
}

function gallery(iam,p){
  const images=photos(p);
  const strip=images.length?images.map((src,i)=>html`<a href="${productUrl(p)}" class="pcard-img" aria-label="${title(p)} · фото ${i+1} из ${images.length}">
    <img ${i?'data-photo-src':'src'}="${src}" loading="lazy" decoding="async" alt="${title(p)}" draggable="false"></a>`):
    html`<a href="${productUrl(p)}" class="pcard-img">${cover(p)}</a>`;
  return html`<div class="tile-photos"><div class="photo-strip">${strip}</div>
    ${images.length>1&&html`<div class="tile-dots" role="group" aria-label="Фотографии товара">
      ${images.map((_,i)=>html`<button type="button" aria-label="Показать фото ${i+1}" aria-pressed="${i===0}"></button>`)}
    </div>`}
    ${save(iam,p)}
  </div>`;
}

function cost(iam,p,big=false){
  if(iam.status!=='approved')return '';
  if(!p.price)return html`<a href="/app/shop/price/${p.id}">Уточнить цену</a>`;
  return html`<div class="tile-cost"><b class="${big?'p-price':'price'}">${rub(p.price)}</b>
    ${weight(p)>0&&html`<small>${rub(Math.round(p.price*100/weight(p))/100)}/кг</small>`}</div>`;
}
function details(iam,cart,p){
  const rate=cart.loyalty?.rateBps;
  const estimate=iam.status==='approved'&&rate>0&&p.price>0&&!cart.loyalty.redeem&&!cart.rules.length
    ?require('./services/v2/level').reward(Math.round(p.price*100),rate):0;
  return html`<div class="store-stock">${p.stockLabel}${p.stockCity&&' · '+p.stockCity}</div>
    ${iam.status==='approved'&&p.price>0&&html`${rate>0&&html`<div class="earn">${estimate?html`+${pts(estimate)} ${plural(estimate,'балл','балла','баллов')} · ${(rate/100).toLocaleString('ru-RU')}%`:
        html`До ${(rate/100).toLocaleString('ru-RU')}% баллами после скидок и списания`}</div>`}
      ${p.offers?.map(r=>html`<p class="promo-note">${r.title} · ${require('./services/v2/calc').label(r)}
        ${r.min?' от '+rub(r.min/100)+(r.scope==='cart'?' по всей корзине':' по товарам акции'):''} · до ${r.until.split('-').reverse().join('.')} включительно</p>`)}`}`;
}

function tiles(iam,cart,list){
  return html`${list.map(p=>html`<article class="iam-tile" id="item-${p.id}"><div class="pcard">
    ${gallery(iam,p)}
    <div class="pcard-body">
      <a href="${productUrl(p)}" class="pcard-name"><span class="tile-brand">${p.brand}</span> <span class="tile-name">${p.name}</span></a>
      ${packs(p)}
      <div class="pcard-meta">${!p.variants?.[1]&&p.pack&&html`<span class="pack">${p.pack}</span>`}${p.sku&&html`<span>Арт. ${p.sku}</span>`}</div>
      ${details(iam,cart,p)}
      <div class="pcard-buy">${cost(iam,p)}${add(iam,cart,p)}</div>
      ${quickActions(iam,cart,p)}
    </div>
  </div></article>`)}`;
}

// Restrict free text to public fields even when the feed contains trade notes.
const {sensitive}=require('./services/v2/catalogFilters');
const {descriptionHtml}=require('./shopViews');
function product(iam,cart,p) {
  const features=p.features.filter(([name,v])=>v&&!sensitive.test(v)&&
    /^(состав|ингредиенты|питательная ценность|пищевая ценность|тип корма|вкус|возраст|назначение|размер породы|особые потребности|особенности питания|особенности состава|рекомендации по кормлению|нормы кормления|тип товара|вес|упаковка|страна производитель|класс|размер|вид лакомства)$/i.test(name));
  const desc=iam.status==='approved'&&p.description&&String(p.description).split(/\r?\n/).filter(x=>x.trim()&&!/[<>]/.test(x)&&!sensitive.test(x)).join('\n');
  const long=key=>/состав|ингредиенты|ценность|кормлен/i.test(key);
  const src=photos(p),{pet,category}=p.facets||{};
  return html`<nav class="crumbs"><a href="/app/shop">Магазин</a>
    ${C.PETS[pet]&&html`<span>/</span><a href="/app/shop?pet=${pet}">${C.PETS[pet]}</a>`}
    ${C.CATEGORIES[category]&&html`<span>/</span><a href="/app/shop?${new URLSearchParams({...(pet&&{pet}),category})}">${C.CATEGORIES[category]}</a>`}
    </nav>
    <article class="product store-product">
      <div class="gallery">
        <div class="g-main">${src.length?html`<a href="${src[0]}" target="_blank" rel="noopener noreferrer" aria-label="Увеличить фото">
          <img class="g-big" src="${src[0]}" alt="${title(p)} · ${p.pack}" fetchpriority="high"></a>`:cover(p)}</div>
        ${src.length>1&&html`<div class="g-thumbs">${src.map((s,i)=>html`<button type="button" data-src="${s}" aria-label="Фото ${i+1}" aria-pressed="${!i}" class="${i?'':'on'}"><img loading="lazy" alt="" src="${s}"></button>`)}</div>`}
      </div>
      <div class="p-info"><h1 class="p-title">${title(p)}</h1>
        <div class="p-meta">${p.sku&&html`<span>Арт. ${p.sku}</span>`}${save(iam,p,true)}</div>
        ${p.from&&p.from.pack!==p.pack&&html`<p>С этим вкусом доступно ${p.pack}</p>`}
        ${p.tastes?.length>0&&html`<div class="iam-packs">${[...new Set(p.tastes.map(x=>x.facets.tastes[0]||x.name))].map(name=>{
          const choices=p.tastes.filter(x=>(x.facets.tastes[0]||x.name)===name);
          const target=choices.find(x=>x.pack===p.pack)||choose(choices);
          return html`<a href="${productUrl(target)}?from=${p.id}" ${target.id===p.id?'aria-current=true':''}>${name}</a>`;
        })}</div>`}
        ${p.variants?.[1]?html`<div class="p-vars"><span>Фасовка</span>${packs(p,iam)}</div>`:p.pack&&html`<div class="p-pack"><span>Фасовка</span><b>${p.pack}</b></div>`}
        ${details(iam,cart,p)}
        <div class="p-buy">${cost(iam,p,true)}${add(iam,cart,p,true)}${quickActions(iam,cart,p)}</div>
        ${iam.status==='approved'&&p.price>0&&html`<ul class="p-perks">
          <li>${ICON.gift}<span>Баллы начисляются после оплаты и отгрузки. <a href="/app/profile/level">Условия вашего уровня</a></span></li>
          <li>${ICON.cart}<span>Часть заказа можно оплатить баллами. 1 балл = 1 ₽.</span></li></ul>`}
      </div>
    </article>
    <div class="p-details">
      ${desc&&html`<section class="panel"><h2 class="h3">Описание</h2><div class="p-desc">${descriptionHtml(desc)}</div></section>`}
      ${features.filter(([k])=>long(k)).map(([name,value])=>html`<section class="panel sku-section"><h2 class="h3">${name}</h2><div class="p-desc">${descriptionHtml(value)}</div></section>`)}
      ${features.some(([k])=>!long(k))&&html`<section class="panel"><h2 class="h3">Характеристики</h2>
        <dl class="feats">${features.filter(([k])=>!long(k)).map(([name,value])=>html`<div><dt>${name}</dt><dd>${value}</dd></div>`)}</dl></section>`}
    </div>`;
}

const post=(iam,p,action,body)=>html`<form method="post" action="/app/cart/action">
 ${version(iam,p)}<input type="hidden" name="action" value="${action}">${body}</form>`;
const hidden=(name,value)=>html`<input type="hidden" name="${name}" value="${value}">`;
const quantity=n=>html`<label>Количество<input type="number" name="qty" min="1" max="999" value="${n}" required></label>`;

function selection(checked,label,all=false){
 return html`<button class="cbx" role="checkbox" aria-checked="${checked}" name="on" value="${checked===true?'0':'1'}"
   aria-label="${label}" title="${label}"><span class="cbx-box" aria-hidden="true"></span>${all&&label}</button>`;
}
function edit(iam,p){
 return html`<form class="basket-qty" method="post" action="/app/cart">
   ${version(iam,p)}${hidden('set',1)}
   <div class="stepper">
    <button name="step" value="dec" aria-label="Уменьшить на 1">−</button>
    <input type="number" name="qty" value="${p.qty}" min="1" max="999" inputmode="numeric" aria-label="Количество" required>
    <button name="step" value="inc" aria-label="Увеличить на 1" ${p.qty>=999&&'disabled'}>+</button>
   </div>
   <button class="link basket-update">Обновить</button>
 </form>`;
}

const earnedPoints=n=>pts(n)+' '+require('./views').plural(n,'балл','балла','баллов');

function basketLine(iam,cart,p,review){
 const ok=available(iam,p);
 const checked=ok && p.selected;
 const line=checked && cart.q?.lines.find(x=>x.id===p.id);
 const changed=!review&&iam.status==='approved'&&cart.changes?.get(p.id);
 const preview=ok&&iam.status==='approved'&&!line;
 const kg=weight(p);
 return html`<article class="iam-line" id="item-${p.id}">
   <div class="cart-row ${checked?'':'off'}" data-pid="${p.id}">
     ${ok&&!review?html`<form method="post" action="/app/cart/select" class="c-chk">
       ${version(iam,p)}${selection(checked,(checked?'Отложить':'Вернуть к покупке')+' · '+title(p)+' '+(p.pack||''))}
     </form>`:html`<span class="c-chk"></span>`}
     ${p.active?html`<a class="c-img" href="${productUrl(p)}" aria-label="${title(p)}">${cover(p)}</a>`:
       html`<span class="c-img">${ICON.bag}</span>`}
     <div class="c-name">
       ${ok&&!p.selected&&html`<span class="tag">Отложено</span>`}
       ${p.active?html`<a href="${productUrl(p)}">${title(p)}</a>`:title(p)}
       ${info(iam,p)}
     </div>
     ${ok&&!review?edit(iam,p):html`<span class="basket-qty">${p.qty} шт.</span>`}
     <div class="c-sum">
       ${line&&html`<b>${rub(line.cash/100)}</b>`}
       ${preview&&html`<b>${rub(lineCents(p)/100)}</b>`}
       <small>${p.qty} шт.${kg&&' · '+pts(p.qty*kg)+' кг'}</small>
       ${line&&line.earned>0&&html`<small class="plus">+${earnedPoints(line.earned)}</small>`}
     </div>
     ${!review&&html`<div class="c-del">
       ${post(iam,p,'replace',html`<button class="link">Изменить</button>`)}
       <form method="post" action="/app/cart">${version(iam,p)}${hidden('set',1)}
        <button class="link" name="qty" value="0">Удалить</button></form>
     </div>`}
   </div>
   ${changed&&html`<div class="iam-changes" role="status">
     ${changed.unit&&html`<p>Цена за упаковку изменилась с ${rub(changed.unit/100)} до ${rub(p.price)}.</p>`}
     ${changed.stock&&html`<p>Наличие изменилось. Сейчас · ${p.stockLabel}</p>`}
     ${changed.oldTotal!=null&&html`<p>Сумма со скидками до списания баллов изменилась с ${rub(changed.oldTotal/100)} до ${rub(changed.total/100)}.</p>`}
     ${changed.lost&&post(iam,p,'dropGift',html`<p>Подарок больше не действует.</p>
       ${hidden('fingerprint',cart.fingerprint)}
       <button class="link">${p.qty===3&&changed.lost===1?'Убрать третью':'Убрать '+changed.lost+' шт.'}</button>`)}
   </div>`}
   ${line&&line.discount>0&&!line.autoGift&&html`<p class="plus">Скидка ${rub(line.discount/100)}${line.gift>0&&' · в подарок '+line.gift+' шт.'}</p>`}
   ${line&&line.redeemed>0&&html`<p class="plus">Оплата баллами · ${rub(line.redeemed/100)}</p>`}
   ${!review&&cart.held[p.id]>0&&post(iam,p,'held',html`<p>Отложено · ${cart.held[p.id]}</p>
     ${ok&&p.qty+cart.held[p.id]<=999&&html`<button name="confirm" value="1" class="link">Взять все</button>`}
     <button name="confirm" value="0" class="link">Удалить отложенные</button>`)}
   ${!review&&checked&&quickActions(iam,cart,p)}
 </article>`;
}

function basketBenefits(iam,cart){
 const q=cart.q;
 return html`${(q.lines||[]).filter(g=>g.autoGift).map(g=>html`<div class="panel basket-gift">${post(iam,g,'declineGift',html`
    <h3>Подарок · ${title(g)} · ${g.pack}</h3>
    <p>${g.autoGift} шт. · бесплатно. Добавили к выбранным товарам.</p>
    ${hidden('fingerprint',cart.fingerprint)}<button class="link">Отказаться от подарка</button>`)}</div>`)}
   ${cart.declined?.length>0&&post(iam,{},'resumeGifts',html`<button class="link">Вернуть доступные подарки</button>`)}
   ${q.alternatives.length>1&&html`<div class="panel">${post(iam,{},'offer',html`<h3>Варианты акций</h3>
     <button class="link" name="offer" value="">Самая выгодная комбинация</button>
     ${q.alternatives.map(x=>html`<p><button class="link" name="offer" value="${x.id}">${x.title} · ${rub(x.payable/100)} ${q.applied.includes(x.id)&&'✓'}</button></p>`)}`)}</div>`}`;
}

function basketSummary(iam,cart,review){
 const {q,loyalty:l}=cart;
 const count=(q.lines||[]).reduce((n,p)=>n+p.qty,0);
 const total=rub(cart.total);
 return html`<aside class="cart-sum panel" id="cartSum" aria-label="Итого за выбранные товары">
   ${!review&&html`<a href="/app/checkout" class="btn-cta js-go">Перейти к оформлению</a>`}
   <div class="sum-line"><span>Товары, ${count} шт.${cart.kg!=null&&' · '+pts(cart.kg)+' кг'}</span><b>${rub(q.gross/100)}</b></div>
   ${q.discount>0&&html`<div class="sum-line minus-line"><span>Скидка${q.gifts>0&&' · в подарок '+q.gifts+' шт.'}</span><b>−${rub(q.discount/100)}</b></div>`}
   ${l.redeem>0&&html`<div class="sum-line minus-line"><span>Списание баллов</span><b>−${rub(l.redeem)}</b></div>`}
   <div class="sum-line total" aria-live="polite"><span>Итого</span><b id="pay">${total}</b></div>
   <small class="muted">За выбранные товары без доставки</small>
   ${l.earned>0&&html`<div class="earn-box"><b>+${earnedPoints(l.earned)}</b> после оплаты и получения · ${pts(l.rateBps/100)}%</div>`}
   ${l.tier?.name&&l.current?.name!==l.tier.name&&html`<p>С этим заказом уровень «${l.tier.name}» · начислим ${l.rateBps/100}%.</p>`}
   ${l.protectedThreshold&&html`<p>Чтобы сохранить повышение уровня, можно списать не больше ${l.maxRedeem} баллов.</p>`}
   ${l.maxRedeem>0?post(iam,{},'redeem',html`
      ${review&&hidden('next','checkout')}
      <label for="redeemAmount">Списать до ${l.maxRedeem} баллов</label>
      <div class="pts-row"><input id="redeemAmount" type="number" min="0" max="${l.maxRedeem}" name="amount" inputmode="numeric" value="${l.redeem}" required>
      <button class="btn small" name="mode" value="manual">Применить</button></div>
      <button class="link" name="mode" value="max" formnovalidate>${cart.intent==='max'?'✓ Максимум':'Списать максимум'}</button>`):
       html`<p class="muted small">Способ получения и оплату выберете на следующем шаге.</p>`}
   ${review&&html`<p>Заказ ещё не создан. Отправка заказа на стенде отключена.</p><a href="/app/cart">Изменить корзину</a>`}
 </aside>
 ${!review&&html`<div class="buybar" id="buybar">
   <a class="bb-sum" href="#cartSum"><b id="barTotal">${total}</b><span class="muted">${count} шт. · Подробнее</span></a>
   <a href="/app/checkout" class="btn-cta">Оформить</a>
 </div>`}`;
}

function cartPage(iam,cart,review){
 const rows=review?cart.selected:cart.rows;
 const items=rows.filter(p=>available(iam,p));
 const out=rows.filter(p=>!available(iam,p));
 const checked=items.every(p=>p.selected)?true:items.some(p=>p.selected)?'mixed':false;
 const priced=iam.status==='approved'&&cart.q&&cart.total!=null;
 const notice=!review&&cart.undo?post(iam,{},'undo',html`${cart.notice||'Корзина изменена.'} <button class="link">Вернуть</button>`):cart.notice;
 return html`<link rel="stylesheet" href="/v2Basket.css?v=1"><script defer src="/v2Basket.js?v=1"></script>
 <section class="v2-basket" data-basket-count="${cart.count}">
   <div class="page-head">
     <h1 class="h1">${review?'Проверка корзины':'Корзина'}${cart.count>0&&html` <span class="h1-cnt">${cart.count}</span>`}</h1>
     ${rows.length>0&&html`<a class="back-link" href="/app/shop">В каталог</a>`}
   </div>
   <div role="alert" data-basket-error hidden></div>
   ${notice&&html`<div class="basket-notice" role="status">${notice}</div>`}
   ${!rows.length&&!priced?html`<div class="empty">
      <b>${review?'Выберите товары в корзине.':'В корзине пока пусто'}</b>
      <p>Загляните в магазин — там корм, консервы и лакомства.</p>
      <a href="/app/shop" class="btn-cta-s">Перейти в магазин</a></div>`:
      html`<div class="cart">
       <div class="cart-main">
         ${items.length>0&&html`<div class="cart-list panel">
           ${!review&&html`<div class="cart-tools">
             ${post(iam,{},'selectAll',selection(checked,checked===true?'Снять все':'Выбрать всё',true))}
             ${cart.selected.length>0&&post(iam,{},'deleteSelected',html`<button class="link danger">Удалить выбранные</button>`)}
           </div>`}
           ${items.map(p=>basketLine(iam,cart,p,review))}
         </div>`}
         ${out.length>0&&html`<div class="cart-list panel cart-out">
           <div class="cart-tools"><b>Недоступны для заказа · ${out.length}</b>
           ${!review&&post(iam,{},'deleteUnavailable',html`<button class="link danger">Удалить недоступные</button>`)}</div>
           ${out.map(p=>basketLine(iam,cart,p,review))}
         </div>`}
         ${priced&&basketBenefits(iam,cart)}
         ${priced&&cart.shipping&&html`<div class="basket-shipping">${cart.shipping}</div>`}
       </div>
       ${priced?basketSummary(iam,cart,review):html`<aside class="cart-sum panel">
          ${iam.status!=='approved'&&html`<p>Корзина сохранена. После одобрения вы увидите цены и сможете оформить заказ.</p>`}
          ${!cart.selected.length&&html`<p>Выберите доступные товары для оформления.</p>`}
          <a href="/app/shop" class="btn-cta">Перейти в магазин</a>
       </aside>`}
      </div>`}
 </section>`;
}
function prompt(iam,b,r) {
 const {before,p}=r;
 return html`<link rel="stylesheet" href="/iamShop.css"><section class="panel iam-copy">
   ${r.prompt==='unavailable'&&post(iam,{},'deleteUnavailable',html`<h2>Удалить недоступные товары?</h2>
     <p>Позиций к удалению вместе с отложенными упаковками · ${r.count}</p>${hidden('fingerprint',r.fingerprint)}
     <button class="btn" name="confirm" value="1">Удалить</button>`)}
   ${r.prompt==='delete'&&post(iam,{},'deleteSelected',html`<h2>Удалить отмеченные товары?</h2>
     <p>Отложенные позиции останутся.</p><button class="btn" name="confirm" value="1">Удалить</button>`)}
   ${r.prompt==='split'&&html`<h2>В корзине отложено · ${p.qty}</h2>
     <form method="post" action="/app/cart" class="form">${version(iam,p)}${hidden('qty',b.qty)}
       <button name="choice" value="new" class="btn">Заказать ${b.qty}, оставить ${p.qty} на потом</button>
       ${p.qty+(+b.qty)<=999&&html`<button name="choice" value="all" class="link">Заказать все ${p.qty+(+b.qty)}</button>`}</form>`}
   ${r.prompt==='options'&&post(iam,p,'replace',html`<h2>Изменить товар</h2>
      <label>Фасовка и вкус<select name="target" required>${r.choices.map(v=>html`<option value="${v.id}">${title(v)} · ${v.pack}</option>`)}</select></label>
      ${quantity(p.qty)}<button class="btn">Сравнить итог</button>`)}
   ${r.prompt==='replace'&&html`<h2>${title(r.target)} · ${r.target.pack}</h2>
     <p class="iam-original">Было · ${p.qty} шт. × ${p.pack} · ${title(p)}${before.total!=null&&html`<br>Итого до замены · <strong>${rub(before.total)}</strong>`}</p>
     ${r.existing&&html`<p>${r.existing.selected?'Выбрано':'Отложено'} · ${r.existing.qty} шт.</p>`}
     <div class="iam-replacements">${r.previews.map(v=>post(iam,p,'replace',html`<h3>${v.preserve||(v.mode==='add'?'Добавить ещё '+b.qty:'Довести до '+b.qty)}</h3>
       <strong>${v.qty} шт.${v.lineKg!=null&&' · '+pts(v.lineKg)+' кг'}</strong>
       ${v.total!=null&&html`<p class="iam-revised">Итого за выбранные товары<br><strong>${rub(v.total)}</strong>${v.kg!=null&&html`<span> · ${pts(v.kg)} кг</span>`}</p>`}
       ${v.gifts!=null&&v.gifts!==before.q?.gifts&&html`<p>Подарки · ${before.q?.gifts||0} → ${v.gifts} шт.</p>`}
       ${v.redeem!=null&&v.redeem!==before.loyalty?.redeem&&html`<p>Спишем баллов · ${before.loyalty?.redeem||0} → ${v.redeem}</p>`}
       <p>${v.stock}${v.ordered>0&&html` · К заказу <span>${v.ordered} шт.</span>`}${v.deferred>0&&html` · Отложено <span>${v.deferred} шт.</span>`}</p>
       ${v.shortage&&html`<p>Срок всей партии согласует менеджер</p>`}
       ${hidden('mode',v.mode)}${hidden('target',r.target.id)}${hidden('qty',v.inputQty)}${hidden('fingerprint',v.fingerprint)}
       <button name="confirm" value="1" class="btn" aria-label="Заменить · ${v.qty} шт.">Заменить</button>`))}</div>`}
   <p><a href="/app/cart">Вернуться в корзину</a></p></section>`;
}
function conflict(req){
 return html`<section class="panel"><h1>Корзина изменилась</h1>
    <p>Изменения из этой вкладки не применены. Вернитесь назад, чтобы сохранить введённые значения.</p>
    <p><a href="/app/cart" target="_blank" rel="noopener">Сравнить с текущей корзиной</a></p>
    <a href="/app/cart">Открыть текущую версию</a></section>`;
}
module.exports={photos,frame,filters,product,tiles,cartPage,version,save,prompt,conflict};
