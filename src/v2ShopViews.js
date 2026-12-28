const { html, rub, pts } = require('./html');
const { title, productUrl, queryWithout } = require('./shopViews');
const { ICON } = require('./views');
const { lineCents } = require('./money');
const C = require('./catalog');

const group = iam => iam.kind === 'breeder' ? 'Для питомника' : 'Для себя';
function frame(iam, cart, body) {
  const { kind, status, revision, epoch } = iam;
  return html`<link rel="stylesheet" href="/iamShop.css">
    <section class="iam-shop" data-cart-version="${cart.version}" data-context="${iam.context}" data-kind="${kind}" data-status="${status}" data-revision="${revision}" data-epoch="${epoch}">
      <div class="iam-tools">
        <a href="/app/shop/saved">Избранное</a><strong>${group(iam)}</strong>
        ${status === 'approved' && html`<span>Баллы · ${pts(cart.points)}</span>`}
        <a href="/app/cart">${cart.count && status === 'approved' ? 'Проверить корзину' : 'Корзина'} · <span data-count>${cart.count}</span></a>
      </div>
      ${body}
    </section>
    <script src="/iamShop.js" defer></script>`;
}

function filters(iam,f,facets) {
  const approved = iam.status === 'approved';
  const active = C.FILTER_KEYS.some(k => f[k].length) || f.wmin || f.wmax || f.vml || f.pmin || f.pmax;
  const ranges = [['wmin','Вес от, г'],['wmax','Вес до, г'],['vml','Объём, мл']];
  if (approved) ranges.push(['pmin','Цена от, ₽'],['pmax','Цена до, ₽']);
  const sorts = Object.entries(C.SORTS).filter(([key]) => (approved || !['cheap','expensive'].includes(key)) &&
    (key !== 'relevance' || f.q));
  const config=C.filterConfig().find(c=>c.key==='category');
  const categories=config?C.orderValues('category',[...facets.category.keys()],facets.category,config):[];
  return html`<h1>Каталог</h1>
    <form action="/app/shop" role="search" class="iam-search">
      <div class="iam-query">
        <input type="search" name="q" list="iam-suggest" autocomplete="off" value="${f.q}" maxlength="100"
          placeholder="Название или артикул" aria-label="Название или артикул">
        <datalist id="iam-suggest"></datalist>
        <button class="btn">Найти</button>
      </div>
      ${categories.length>0&&html`<nav class="iam-categories" aria-label="Категории">${categories.map(v=>{
        const current=f.category.includes(v);
        return html`<a href="${queryWithout({...f,category:current?[]:[v],p:1})}" ${current?'aria-current=true':''}>${C.CATEGORIES[v]||v}</a>`;
      })}</nav>`}
      <details id="shop-filter" ${active ? 'open' : ''}>
        <summary>Фильтры и сортировка</summary>
        <div class="iam-options">
          ${C.filterConfig().map(cfg => {
            const key = cfg.key, def = C.FILTERS[key], counts = facets[key];
            const values = C.orderValues(key,[...counts.keys()],counts,cfg);
            return !!values.length && html`<fieldset><legend>${def.label}</legend>
              ${values.map(v => html`<label><input type="checkbox" name="${key}" value="${v}" ${f[key].includes(v) ? 'checked' : ''}>
                ${def.name?.(v) || v} · ${counts.get(v)}</label>`)}
            </fieldset>`;
          })}
          <label>Порядок<select name="sort">${sorts.map(([k,v]) => html`<option value="${k}" ${f.sort === k ? 'selected' : ''}>${v}</option>`)}</select></label>
          ${ranges.map(([key,label]) => html`<label>${label}<input type="number" step="any" min="0" name="${key}" value="${f[key] || ''}"></label>`)}
        </div>
        <div class="iam-actions"><button class="btn">Применить</button><a href="/app/shop">Сбросить всё</a></div>
      </details>
    </form>`;
}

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
       ${p.offers?.map(r=>html`<p class="promo-note">${r.title} · ${r.mode==='bundle'?r.buy+' + '+r.free:'−'+r.bps/100+'%'}
        ${r.min?' от '+rub(r.min/100):''} · до ${r.until.split('-').reverse().join('.')} включительно</p>`)}`}`}`;
}

function packs(p) {
  if (!p.variants || p.variants.length < 2) return '';
  return html`<div class="iam-packs" aria-label="Фасовка">${p.variants.map(v =>
    html`<a data-variant="${v.id}" href="${productUrl(v)}" ${p.id === v.id ? html`aria-current="true"` : ''}>${v.pack || v.sku || v.id}${v.offers?.length>0&&' · Акция'}</a>`)}</div>`;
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
  return html`<div class="iam-step">
    <button class="link" name="step" value="dec" aria-label="Уменьшить на 1">−</button>
    <input type="number" name="qty" value="${n}" min="1" max="999" inputmode="numeric" aria-label="Количество" required>
    <button class="link" name="step" value="inc" aria-label="Увеличить на 1">+</button>
  </div>`;
}
function add(iam,cart,p) {
  if (!available(iam,p)) return '';
  const n = cart.rows.find(r => r.id === p.id && r.selected)?.qty;
  return html`<form class="iam-add" data-refresh="${cart.rows.some(r=>!r.selected&&r.id===p.id)?1:'reprice'}" method="post" action="/app/cart">
    ${version(iam,p)}${n?html`${hidden('set','1')}${stepper(n)}`:hidden('qty',1)}
    <button class="btn">${n?'Обновить':'В корзину'}</button>
    <a href="/app/cart" role="status" ${n ? '' : 'hidden'}>В корзине · <span>${n}</span></a>
  </form>
   ${quickActions(iam,cart,p)}`;
}
const {weight,unit}=require('./services/v2/cart');
const {preview,matches}=require('./services/v2/calc');
const {choose}=require('./services/v2/cat');
function save(iam,p,back){
  return html`<form method="post" action="/app/shop/saved">
    ${version(iam,p)}${back&&html`<input type="hidden" name="back" value="product">`}
    <button class="link" name="action" value="${p.favorite?'remove':'favorite'}">${p.favorite?'♥ В избранном':'♡ В избранное'}</button></form>`;
}
// Only already-local media may be delivered in the isolated version. Never fetch an XML URL in the browser.
const localPhoto=s=>typeof s==='string'&&/^\/(?:catalog-img|brand|uploads)\/[a-z0-9_./-]+\.(?:webp|png|jpg|jpeg|svg)(?:\?v=\d+)?$/i.test(s)&&!s.includes('..');
const photos=p=>[...new Set([p.image,...(p.images||[])].filter(localPhoto))];
function cover(p) {
  if(localPhoto(p.image))return html`<img loading="lazy" class="sku-photo" alt="${title(p)} · ${p.pack}" src="${p.image}">`;
  const { category, pet } = p.facets||{};
  return html`<div class="iam-cover" data-pet="${pet}">
    <span>${ICON.bag} ${C.CATEGORIES[category] || 'Товар'}<br><b>${p.brand}</b></span>
    <strong>${p.pack}</strong>
  </div>`;
}

function tiles(iam, cart, list) {
  return html`${list.map(p => html`<article class="iam-tile" id="item-${p.id}">
    <a href="${productUrl(p)}">${cover(p)}<h3>${title(p)}</h3></a>
    ${packs(p)}${info(iam,p)}${save(iam,p)}${add(iam,cart,p)}
  </article>`)}`;
}

// Do not disclose embedded stock, prices or contact information from unstructured XML.
const sensitive=/[₽@]|остат|доступн|наличи|руб|опт|скид|акци|цен[аеыу]|https?:|RUB|\d{5}/iu;
function excerpt(iam,text){
 if(iam.status!=='approved'||!text)return '';
 return String(text).split(/\r?\n/).filter(x=>x.trim()&&!/[<>]/.test(x)&&!sensitive.test(x))
 .join(' ').slice(0,350);
}
function product(iam,cart,p) {
  const features = p.features.filter(([name]) =>
    /^(состав|ингредиенты|питательная ценность|пищевая ценность|тип корма|вкус|возраст|назначение|размер породы|особые потребности|особенности питания|рекомендации по кормлению|нормы кормления)$/i.test(name));
  return html`<article class="iam-product">
    <div>${photos(p).length?photos(p).map((src,i)=>html`<a href="${src}" target="_blank" rel="noopener noreferrer">
      <img class="sku-photo ${i?'thumb':''}" src="${src}" alt="${title(p)} · ${p.pack} · ${i+1}"></a>`):cover(p)}</div>
    <div><h1>${title(p)}</h1>
     ${p.from && p.from.pack!==p.pack && html`<p>С этим вкусом доступно ${p.pack}</p>`}
     ${p.tastes?.length>0 && html`<div class="iam-packs">${[...new Set(p.tastes.map(x=>x.facets.tastes[0]||x.name))].map(name=>{
       const choices=p.tastes.filter(x=>(x.facets.tastes[0]||x.name)===name);
       const target=choices.find(x=>x.pack===p.pack)||choose(choices);
       return html`<a href="${productUrl(target)}?from=${p.id}" ${target.id===p.id?'aria-current=true':''}>${name}</a>`;
     })}</div>`}
     ${packs(p)}${info(iam,p)}${save(iam,p,true)}${add(iam,cart,p)}</div>
    </article>
    ${excerpt(iam,p.description)&&html`<p>${excerpt(iam,p.description)}</p>`}
    ${features.filter(([,v])=>v&&!sensitive.test(v)).map(([name,value])=>/состав|ингредиенты|ценность|кормлен/i.test(name)?
       html`<details class="panel sku-section"><summary>${name}</summary><p>${value}</p></details>`:
       html`<p><b>${name}</b> · ${value}</p>`)}`;
}

function edit(iam,p) {
  return html`<div class="iam-actions">
    ${available(iam,p)&&html`<form method="post" action="/app/cart/select">${version(iam,p)}
      <button class="btn small" role="checkbox" aria-checked="${p.selected?'true':'false'}" name="on" value="${p.selected ? '0' : '1'}">${p.selected ? 'Отложить' : 'Вернуть к покупке'}</button>
    </form>`}
    ${available(iam,p) && html`<form method="post" action="/app/cart">${version(iam,p)}
      <input type="hidden" name="set" value="1">
      ${stepper(p.qty)}
      <button class="btn small">Обновить</button></form>`}
    <form method="post" action="/app/cart">${version(iam,p)}<input type="hidden" name="set" value="1">
      <button class="link" name="qty" value="0">Удалить</button></form>
  </div>`;
}

const post=(iam,p,action,body)=>html`<form method="post" action="/app/cart/action">
 ${version(iam,p)}<input type="hidden" name="action" value="${action}">${body}</form>`;
const hidden=(name,value)=>html`<input type="hidden" name="${name}" value="${value}">`;
const quantity=n=>html`<label>Количество<input type="number" name="qty" min="1" max="999" value="${n}" required></label>`;

function cartPage(iam,cart,review){
 const rows=review?cart.selected:cart.rows;
 const {q,loyalty:l}=cart;
 const selectable=rows.filter(p=>available(iam,p));
 const all=selectable.every(p=>p.selected);
 return html`<h1>${review?'Проверка корзины':'Корзина'}</h1>
  ${!review&&rows.length>0&&iam.status!=='approved'&&html`<p>Корзина сохранена. После одобрения вы увидите цены и сможете оформить заказ.</p>`}
  ${!review&&selectable.length>0&&post(iam,{},'selectAll',html`<button class="link" name="on" value="${all?'0':'1'}">${all?'Снять все':'Выбрать всё'}</button>`)}
  ${!review&&cart.undo&&post(iam,{},'undo',html`${cart.notice||'Корзина изменена.'} <button class="link">Вернуть</button>`)}
  ${!cart.undo&&cart.notice&&html`<p>${cart.notice}</p>`}
  ${!rows.length&&html`<p>${review?'Выберите товары в корзине.':'Ваша корзина пока пуста.'}</p>`}
  ${rows.map(p=>{
    const line=q?.lines.find(x=>x.id===p.id);
    const changed=!review&&iam.status==='approved'&&cart.changes?.get(p.id);
    return html`<article class="iam-line" id="item-${p.id}">
      <div>${!p.selected&&html`<span class="tag">Отложено</span>`}
        ${localPhoto(p.image)&&cover(p)}<h3>${p.active?html`<a href="${productUrl(p)}">${title(p)}</a>`:title(p)}</h3>
        ${info(iam,p)}
        ${changed&&html`<div class="iam-changes" role="status">
          ${changed.unit&&html`<p>Цена за упаковку изменилась с ${rub(changed.unit/100)} до ${rub(p.price)}.</p>`}
          ${changed.stock&&html`<p>Наличие изменилось. Сейчас · ${p.stockLabel}</p>`}
          ${changed.oldTotal!=null&&html`<p>Сумма со скидками до списания баллов изменилась с ${rub(changed.oldTotal/100)} до ${rub(changed.total/100)}.</p>`}
          ${changed.lost&&post(iam,p,'dropGift',html`<p>Подарок больше не действует.</p>
            ${hidden('fingerprint',cart.fingerprint)}
            <button class="link">${p.qty===3&&changed.lost===1?'Убрать третью':'Убрать '+changed.lost+' шт.'}</button>`)}
        </div>`}
        <p>${p.qty} шт.${weight(p)&&' · '+pts(p.qty*weight(p))+' кг'}</p>
        ${line&&html`<strong>${rub(line.cash/100)}</strong> · +${line.earned} баллов
           ${line.discount>0&&html`<p>Скидка ${rub(line.discount/100)}${line.gift>0&&' · в подарок '+line.gift+' шт.'}</p>`}
           ${line.redeemed>0&&html`<p>Оплата баллами · ${rub(line.redeemed/100)}</p>`}`}
        ${!review&&cart.held[p.id]>0&&post(iam,p,'held',html`<p>Отложено · ${cart.held[p.id]}</p>
           <button name="confirm" value="1" class="link">Взять все</button> <button name="confirm" value="0" class="link">Удалить отложенные</button>`)}
      </div>
      ${!review&&html`${edit(iam,p)}${p.selected&&quickActions(iam,cart,p)}${post(iam,p,'replace',html`<button class="link">Изменить</button>`)}`}
    </article>`;
  })}
  ${!review&&cart.selected.length>1 && post(iam,{},'deleteSelected',html`<button class="link">Удалить отмеченные</button>`)}
  ${!cart.selected.length&&rows.length>0&&html`<p>Выберите доступные товары для оформления.</p>`}
  ${q&&cart.total!=null&&html`
    ${q.alternatives.length>1&&post(iam,{},'offer',html`<h3>Варианты акций</h3>
      <button class="link" name="offer" value="">Самая выгодная комбинация</button>
      ${q.alternatives.map(x=>html`<p><button class="link" name="offer" value="${x.id}">${x.title} · ${rub(x.payable/100)} ${q.applied.includes(x.id)&&'✓'}</button></p>`)}`)}
    ${post(iam,{},'redeem',html`<div class="panel">
      ${l.tier?.name&&l.current?.name!==l.tier.name&&html`<p>С этим заказом уровень «${l.tier.name}» · начислим ${l.rateBps/100}%.</p>`}
      ${l.protectedThreshold&&html`<p>Чтобы сохранить повышение уровня, можно списать не больше ${l.maxRedeem} баллов.</p>`}
      ${review&&hidden('next','checkout')}<label>Списать до ${l.maxRedeem} баллов
      <input type="number" min="0" max="${l.maxRedeem}" name="amount" value="${l.redeem}"></label>
      <button class="btn small" name="mode" value="manual">Применить</button>
      <button class="link" name="mode" value="max">${cart.intent==='max'?'✓ Максимум':'Списать максимум'}</button></div>`)}
    ${review&&html`<p>Заказ ещё не создан. Отправка заказа на стенде отключена.</p><a href="/app/cart">Изменить корзину</a>`}
    ${cart.shipping}
    <div class="basket-bar"><details><summary>Итого за выбранные товары · ${rub(cart.total)}</summary>
     <p>Товары · ${rub(q.gross/100)}${cart.kg!=null&&' · '+pts(cart.kg)+' кг'}</p>
     <p>Скидка · ${rub(q.discount/100)} · Подарки · ${q.gifts} шт.</p>
     <p>Спишем ${l.redeem} баллов · Начислим ${l.earned}</p></details>
     ${!review&&html`<a class="btn" href="/app/checkout">К оформлению</a>`}</div>`}
   <a href="/app/shop">В каталог</a>`;
}
function prompt(iam,b,r) {
 const {before,p}=r;
 return html`<link rel="stylesheet" href="/iamShop.css"><section class="panel iam-copy">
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
