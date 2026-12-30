'use strict';

const media=require('./catalogPhotos');
const {stores}=require('../src/cities');
const warehouseLabel=require('../src/warehouseLabel');
const ru=new Intl.Collator('ru',{numeric:true,sensitivity:'base'});
const units=new Intl.NumberFormat('ru-RU');
const pets=new Map([['cat','Кошки'],['dog','Собаки'],['cats','Кошки'],['dogs','Собаки']]);
const categories=new Map([['dry','Сухой корм'],['wet','Влажный корм'],['treat','Лакомства'],['treats','Лакомства']]);
const perPage=24;
const normalize=s=>String(s??'').toLocaleLowerCase('ru-RU').replaceAll('ё','е').replace(/(\d)\s+(?=кг|г|мл|л\b)/gu,'$1');
const clean=s=>String(s??'').trim();
const name=p=>clean(p.name).split(/\s+(?:·|—|–|\|)\s+/).filter(part=>!trade.test(part)).join(' · ')||'Без названия';
const gallery=p=>media.photos({image:p.cover,images:p.photos});
const cover=p=>media.cover({image:p.cover,images:p.photos});
const stockNames={yes:'В наличии',no:'Под обеспечение',unknown:'Наличие уточняется'};
function balanceFor(stocks,p){
  if(!stocks)return {state:p.in_stock===true?'yes':p.in_stock===false?'no':'unknown'};
  const balance=stocks.get(p.id);
  const counts=stores.map(store=>{
    const n=balance&&Object.hasOwn(balance,store)?balance[store]:null;
    return Number.isSafeInteger(n)&&n>=0?n:null;
  });
  // Missing data at one warehouse cannot prove a complete stockout.
  const state=counts.some(n=>n>0)?'yes':counts.every(n=>n===0)?'no':'unknown';
  return {state,counts};
}
const livePrice=n=>Number.isSafeInteger(n)&&n>0;
const options=(rows,k,labels)=>[...new Set(rows.map(p=>clean(p[k])).filter(Boolean))]
  .map(value=>[value,labels?.get(value)||value]).sort((a,b)=>ru.compare(a[1],b[1]));
const hasGroup=p=>p.variant_group!=null&&clean(p.variant_group)!==''&&clean(p.variant_group)!=='0';
// Feed fields are text only. Trade notes are never a second source of prices.
const trade=/₽|(?:^|[^\p{L}])(?:цен[аыуе]?|стоимость|прайс|руб(?:\.|лей|ля)?|rub|price|скидк[аи]|остат(?:ок|ки|ков)|склад)(?!\p{L})/iu;
const features=p=>Array.isArray(p.features)?p.features.filter(pair=>
  Array.isArray(pair)&&clean(pair[0])&&clean(pair[1])&&!trade.test(pair[0]+' '+pair[1])):[];
const description=p=>clean(p.description).split(/\r?\n/).filter(line=>!trade.test(line)).join('\n').trim();

// POST/redirect/GET keeps the active search and page after a quantity change.
// Only reconstruct a local catalogue path. Never redirect to a submitted URL.
const resultKeys=new Set(['kind','q','brand','category','pet','stock','price','photo','sort','page','view']);
function catalogReturn(search,kind){
  if(typeof search!=='string'||search.length>3450)return null;
  const params=new URLSearchParams(search);
  if(params.get('kind')!==kind)return null;
  for(const [k,v] of params){
    if(!resultKeys.has(k)||v.length>120||params.getAll(k).length!==1)return null;
  }
  const path='/catalog?'+params.toString();
  return path.length<=3500?path:null;
}
function thumb(html,p){
  const src=cover(p);
  return html`<span class="shop-thumb">${src?html`<img src="${src}" loading="lazy" referrerpolicy="no-referrer" alt="">`:
    html`<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true">
      <path d="M3 7l9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5 M12 12v10 M7.5 4.5l9 5"/></svg>`}</span>`;
}
const packForms=new Intl.PluralRules('ru');
const countText=n=>n+' '+({one:'упаковка',few:'упаковки'}[packForms.select(n)]||'упаковок');

module.exports=function catalogView({html,frame,rub,time},{snapshot,query=new URLSearchParams(),token,availability,role:profile,cartSize=0,profile:session}){
  const stocks=availability?.stocks instanceof Map?availability.stocks:null;
  const shopping=profile==='owner'||profile==='breeder';
  const kind=shopping?profile:query.get('kind')==='owner'?'owner':'breeder';
  const cart=shopping&&session?.role===kind&&session.shop?.kind===kind?session.shop:null;
  const list=query.get('view')==='list';
  const param=(key,limit=120)=>clean(query.get(key)).slice(0,limit);
  const filters={q:param('q'),brand:param('brand'),category:param('category'),pet:param('pet'),
    stock:param('stock'),price:param('price'),photo:param('photo'),sort:param('sort'),view:list?'list':''};
  if(!stocks&&!['yes','no'].includes(filters.stock))filters.stock='';
  const id=param('id',16),page=param('page',8),pic=param('pic',6);
  function url(changes={}){
    const params=new URLSearchParams();
    for(const [k,v] of Object.entries({kind,...filters,page,id,pic,...changes})){
      if(v!==''&&v!=null)params.set(k,v);
    }
    return '/catalog?'+params.toString();
  }
  const reset='/catalog?kind='+kind;
  const back=url({id:null,pic:null});
  const owner=kind==='owner';
  const canPrice=!owner||snapshot?.priceState!=='unassigned';
  const priceOf=p=>canPrice&&livePrice(p[kind])?p[kind]:null;
  const purchasable=p=>shopping&&p.linked===true&&priceOf(p)&&!snapshot.stale&&
    (!owner||!snapshot.priceState||snapshot.priceState==='ready');
  const hidden=html`<input type="hidden" name="token" value="${token}"><input type="hidden" name="kind" value="${kind}">`;
  const results=url({id:null,pic:null}).slice('/catalog?'.length);
  function add(p){
    if(!purchasable(p))return '';
    const row=cart?.lines.get(p.id);
    if(!id&&row){
      if(row.sku!==p.sku||row.unit!==p[kind]||row.pack!==p.pack||row.name!==p.name)
        return html`<a class="catalog-check" href="/cart">Проверить корзину</a>`;
      return html`<form class="catalog-add shop-step" action="/cart" method="post">
        ${hidden}<input type="hidden" name="results" value="${results}">
        <input type="hidden" name="id" value="${p.id}"><input type="hidden" name="qty" value="${row.qty}">
        <button name="action" value="less" aria-label="Уменьшить количество, арт. ${p.sku}">−</button>
        <b>${row.qty}</b>
        <button name="action" value="more" aria-label="Увеличить количество, арт. ${p.sku}" ${row.qty>=999&&'disabled'}>+</button>
      </form>`;
    }
    return html`<form class="catalog-add" action="/cart/add" method="post">${hidden}
      ${!id&&html`<input type="hidden" name="results" value="${results}">`}
      <button name="id" value="${p.id}" aria-label="В корзину · ${p.sku}">${id?'В корзину':'+'}</button></form>`;
  }
  function basket(){
    if(!cartSize)return '';
    const lines=Array.from(cart?.lines.values()||[]);
    const total=lines.reduce((n,row)=>n+row.unit*row.qty,0);
    const prices=new Map(snapshot.products.map(p=>[p.id,p]));
    const accurate=lines.length&&Number.isSafeInteger(total)&&!snapshot.stale&&lines.every(row=>{
      const p=prices.get(row.id);
      return p&&purchasable(p)&&p.sku===row.sku&&p.pack===row.pack&&priceOf(p)===row.unit;
    });
    return html`<div class="shop-bar">
      <div><small>${countText(cartSize)}</small><strong>${accurate?rub(total):'Проверить цены'}</strong></div>
      <a class="shop-buy" href="/cart">В корзину</a></div>`;
  }
  function buyAgain(){
    if(!shopping||session?.role!==kind||session.readOnly||snapshot.stale||filters.q||page&&page!=='1'||
        ['category','pet','stock','brand','price','photo'].some(k=>filters[k]))return '';
    const order=require('./shop').last(session);
    if(!order||order.mirrored&&!order.canRepeat)return '';
    const items=order.mirrored?order.items.slice(0,2).map(i=>snapshot.products.find(p=>
      p.id===i.id&&i.sku&&p.sku===i.sku&&(!i.pack||p.pack===i.pack))).filter(Boolean):cart.history[0].items.slice(0,2);
    return html`<form class="catalog-again" method="post" action="/cart">
      ${hidden}${require('./customerHistory').repeatFields(order)}
      <button name="action" value="${order.mirrored?'repeatPurchase':'repeat'}"><span>
        <small>Последний заказ</small><strong>Купить снова</strong>
        <span>${order.mirrored?'По текущим ценам':countText(order.items.reduce((n,p)=>n+p.qty,0))+' · '+rub(order.total)}</span></span>
        <span class="catalog-bags">${items.map(p=>thumb(html,p))}</span>
        <span aria-hidden="true">→</span></button></form>`;
  }
  const amount=p=>priceOf(p)?html`<strong class="catalog-price">${rub(priceOf(p))}</strong>`:
    html`<strong class="catalog-price is-missing">Уточнить цену</strong>`;
  function render(body){
    const role=(key,title)=>html`<a href="${url({kind:key})}" data-kind="${key}"
      ${kind===key&&html`aria-current="page"`}>${title}</a>`;
    return frame('Каталог',html`${profile&&snapshot&&html`<div id="desktop-catalog" hidden></div>`}
      <div class="catalog" data-kind="${kind}">
      <div class="heading"><h1>Каталог</h1>
        ${shopping&&html`<a class="basket-count" href="/cart">Корзина · ${cartSize}</a>`}
        ${!profile&&html`<nav class="catalog-roles" aria-label="Показать цены для">
          ${role('breeder','Заводчик')}${role('owner','Владелец')}
        </nav>`}</div>
      ${snapshot&&html`<details class="catalog-stamp"><summary>${shopping?(owner?'Для питомца':'Для питомника')+' · ':''}${(canPrice&&(owner?snapshot.ownerLabel:snapshot.breederLabel))||'Данные каталога'}</summary>
        <p>Обновлено ${time(snapshot.at)}
        ${canPrice&&(owner?snapshot.ownerLabel:snapshot.breederLabel)&&html` · Вид цены «${owner?snapshot.ownerLabel:snapshot.breederLabel}»`}
        ${owner&&canPrice&&snapshot.pricesAt!==snapshot.at&&snapshot.pricesAt&&html` · Цены на ${time(snapshot.pricesAt)}`}
        ${stocks&&html`<br>Остатки на ${time(availability.at)} МСК · Прочерк означает, что данных нет.`}</p></details>
        ${snapshot.stale&&html`<p role="alert">Каталог не обновился. Показана последняя доступная копия.</p>`}
        ${owner&&snapshot.priceState==='unassigned'&&html`<p class="catalog-notice">Для владельца ещё не выбран вид цены в 1С.</p>`}
        ${owner&&snapshot.priceState==='waiting'&&html`<p class="catalog-notice">Загружаем цены для владельца из 1С.</p>`}
        ${owner&&snapshot.priceState==='error'&&html`<p role="alert">Цены для владельца не обновились. Проверьте дату последней загрузки.</p>`}`}
      ${body}
    </div>`,token);
  }
  if(!snapshot)return render(html`<section class="panel"><h2>Загружаем каталог</h2>
    <p>После получения данных <a href="${url()}">обновите страницу</a>.</p></section>`);
  const rows=snapshot.products;
  function purchaseInfo(p,detail=false){
    const {state,counts}=balanceFor(stocks,p);
    const balances=counts&&html`<dl class="catalog-balances" aria-label="Остатки по складам">
      ${stores.map((store,i)=>html`<dt>${warehouseLabel(store)}</dt>
        <dd class="${counts[i]>0?'in':''}">${counts[i]==null?html`<span aria-label="Нет данных">—</span>`:units.format(counts[i]).replaceAll('\u00a0',' ')+' шт.'}</dd>`)}
    </dl>`;
    return html`<div class="catalog-buy">${detail&&amount(p)}
      <span class="catalog-stock ${state==='yes'?'in':state==='no'?'supply':''}">${stockNames[state]}</span>
      ${balances&&(detail?balances:html`<details><summary>По складам</summary>${balances}</details>`)}
    </div>`;
  }
  const noPhoto=html`<span class="catalog-placeholder">Нет фото</span>`;
  const code=p=>html`<div class="catalog-meta">${p.pack&&html`<b>${p.pack}</b>`}
    ${p.sku&&html`<span>Арт. ${p.sku}</span>`}</div>`;
  const fullTitle=p=>[p.brand,name(p),p.pack].filter(Boolean).join(' · ');
  if(id){
    const p=rows.find(item=>String(item.id)===id);
    const backLink=html`<a class="catalog-back" href="${back}">← К результатам</a>`;
    if(!p)return render(html`${backLink}<p class="panel">Эта позиция больше недоступна.</p>`);
    const images=gallery(p);
    const n=/^\d+$/.test(pic)&&images[Number(pic)-1]?Number(pic):1;
    const variants=hasGroup(p)?rows.filter(v=>v.variant_group===p.variant_group)
      .sort((a,b)=>ru.compare(clean(a.pack),clean(b.pack))):[p];
    const info=features(p),desc=description(p);
    const facts=[['Для кого',pets.get(p.pet)||p.pet],['Тип товара',categories.get(p.category)||p.category],
      ['Штрихкод',p.barcode],...info].filter(([,v])=>v);
    return render(html`${backLink}
      <article class="catalog-detail panel" data-id="${p.id}">
        <div class="catalog-gallery" id="gallery">
          <div class="catalog-photo">${images.length?html`<img src="${images[n-1]}" alt="${fullTitle(p)} · фото ${n}"
              referrerpolicy="no-referrer">`:noPhoto}</div>
          ${images.length>1&&html`<nav class="catalog-thumbs" aria-label="Фотографии">
            ${images.map((src,i)=>html`<a href="${url({pic:i+1})}#gallery" aria-label="Фото ${i+1} из ${images.length}"
              ${n===i+1&&html`aria-current="true"`}><img loading="lazy" alt="" src="${src}" referrerpolicy="no-referrer"></a>`)}
          </nav>`}
        </div>
        <div>${p.brand&&html`<div class="catalog-brand">${p.brand}</div>`}
          <h2 class="catalog-name">${name(p)}</h2>
          ${code(p)}
          ${variants.length>1&&html`<h3>Фасовка</h3>
            <nav class="catalog-packs" aria-label="Фасовка">
              ${variants.map(v=>html`<a href="${url({id:v.id,pic:null})}" title="${fullTitle(v)}"
                ${v.id===p.id&&html`aria-current="page"`}>${v.pack||v.sku||'Без фасовки'}</a>`)}
            </nav>`}
          ${purchaseInfo(p,true)}${add(p)}
          ${purchasable(p)&&html`<form method="post" action="/profile" class="catalog-favorite">
            <input type="hidden" name="token" value="${token}">
            <input type="hidden" name="id" value="${p.id}">
            <button class="quiet" name="action" value="favorite">${session?.favorites?.includes(p.id)?'Убрать из избранного':'В избранное'}</button>
          </form>`}
          ${facts.length>0&&html`<h3>Характеристики</h3>
            <dl>${facts.map(([k,v])=>html`<dt>${k}</dt><dd>${v}</dd>`)}</dl>`}
        </div>
        ${desc&&html`<section class="catalog-description"><h2>Описание</h2><p>${desc}</p></section>`}
      </article>`);
  }

  const excluded=!shopping&&Array.isArray(snapshot.excluded)?snapshot.excluded:[];
  const sku=clean(query.get('q')).toLocaleLowerCase('ru-RU');
  const missing=sku?excluded.filter(p=>clean(p.sku).toLocaleLowerCase('ru-RU')===sku):[];
  const words=normalize(filters.q).split(/\s+/).filter(Boolean);
  const warehouse=stocks?stores.indexOf(filters.stock):-1;
  const found=rows.filter(p=>{
    if(['brand','category','pet'].some(key=>filters[key]&&clean(p[key])!==filters[key]))return false;
    if(filters.stock){
      const {state,counts}=balanceFor(stocks,p);
      if(warehouse>=0&&!(counts[warehouse]>0))return false;
      if(Object.hasOwn(stockNames,filters.stock)&&state!==filters.stock)return false;
    }
    if(filters.price==='yes'&&!priceOf(p)||filters.price==='no'&&priceOf(p))return false;
    if(filters.photo==='yes'&&!cover(p)||filters.photo==='no'&&cover(p))return false;
    if(!words.length)return true;
    const text=normalize([p.sku,p.barcode,p.brand,name(p),p.pack,pets.get(p.pet)||p.pet,
      categories.get(p.category)||p.category,...features(p).flat()].join(' '));
    return words.every(w=>text.includes(w));
  });
  if(filters.sort==='name')found.sort((a,b)=>ru.compare(name(a),name(b)));
  if(['asc','desc'].includes(filters.sort))found.sort((a,b)=>{
    const x=priceOf(a),y=priceOf(b);
    if(x==null||y==null)return Number(x==null)-Number(y==null);
    return filters.sort==='asc'?x-y:y-x;
  });
  const pages=Math.max(1,Math.ceil(found.length/perPage));
  const current=/^[1-9]\d*$/.test(page)?Math.min(Number(page),pages):1;
  const start=(current-1)*perPage;
  const controls=[
    ['brand','Бренд','Все бренды',options(rows,'brand')],
    ['pet','Для кого','Все питомцы',options(rows,'pet',pets)],
    ['category','Тип товара','Все типы',options(rows,'category',categories)],
    ['stock','Наличие','Любое наличие',[['yes',stockNames.yes],
      ...(stocks?stores.map(store=>[store,'В наличии · '+warehouseLabel(store)]):[]),
      ['no',stockNames.no],...(stocks?[['unknown',stockNames.unknown]]:[])]],
    ['price','Цена','Все позиции',[['yes','Есть цена'],['no','Без цены']]],
    ['photo','Фото','Все позиции',[['yes','С фото'],['no','Без фото']]],
    ['sort','Сортировка','Как на сайте',[['name','По названию'],['asc','Сначала дешевле'],['desc','Сначала дороже']]]
  ];
  const count=controls.filter(([key])=>filters[key]).length;
  const quick=controls.find(([k])=>k==='category')[3].filter(([value])=>categories.has(value));
  const categoryLink=([key,title])=>html`<a href="${url({category:key,page:null})}" ${filters.category===key&&html`aria-current="true"`}>${title}</a>`;
  const control=([key,label,all,values])=>html`<label>${label}<select name="${key}">
    <option value="">${all}</option>
    ${values.map(([v,text])=>html`<option value="${v}" ${filters[key]===v&&'selected'}>${text}</option>`)}
  </select></label>`;
  function card(p){
    const src=cover(p);
    return html`<article class="catalog-card" data-id="${p.id}" id="product-${p.id}">
      <a class="catalog-product" href="${url({id:p.id,pic:null})}">
        <div class="catalog-photo">${src?html`<img alt="" src="${src}" referrerpolicy="no-referrer" loading="lazy">`:noPhoto}</div>
        <div class="catalog-brand">${[p.brand,p.pack].filter(Boolean).join(' · ')}</div>
        <h2 class="catalog-name">${name(p)}</h2>
        ${p.sku&&html`<span class="catalog-meta">Арт. ${p.sku}</span>`}
      </a>
      ${purchaseInfo(p)}
      <div class="catalog-cost">${amount(p)}${add(p)}</div>
    </article>`;
  }
  return render(html`<form class="catalog-search" method="get" action="/catalog" role="search">
      <input type="hidden" name="kind" value="${kind}">
      ${list&&html`<input type="hidden" name="view" value="list">`}
      <div class="catalog-find"><input name="q" type="search" value="${filters.q}" maxlength="120" placeholder="Название или артикул"
        aria-label="Название, артикул или штрихкод"><button aria-label="Найти" title="Найти">
        <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg></button></div>
      ${quick.length>0&&html`<nav aria-label="Категории" class="catalog-chips">${[['','Все'],...quick].map(categoryLink)}</nav>`}
      ${excluded.length>0&&html`<small>Введите полный артикул, чтобы узнать, почему товар отсутствует в каталоге.</small>`}
      <details><summary>Фильтры и сортировка${count>0&&' · '+count}</summary>
        <div class="catalog-fields">${controls.map(control)}<button>Применить</button></div>
      </details>
      <a class="catalog-layout" href="${url({view:list?null:'list'})}">${list?'Плиткой':'Списком'}</a>
    </form>
    ${buyAgain()}
    <div class="catalog-results">
      <strong class="catalog-total">Найдено · ${found.length} из ${rows.length}</strong>
      ${(count||filters.q)&&html`<a href="${reset}">Сбросить всё</a>`}
    </div>
    ${found.length?html`<section class="catalog-grid" data-view="${list?'list':'grid'}" aria-label="Товары">
      ${found.slice(start,start+perPage).map(card)}
    </section>`:!missing.length&&html`<p class="panel">${rows.length?'По вашему запросу ничего не найдено. Измените условия поиска.':'Активных товаров пока нет.'}</p>`}
    ${pages>1&&html`<nav class="pager catalog-pages" aria-label="Страницы">
      ${current>1&&html`<a rel="prev" href="${url({page:current-1})}">Назад</a>`}
      <span>${current} из ${pages}</span>
      ${current<pages&&html`<a rel="next" href="${url({page:current+1})}">Далее</a>`}
    </nav>`}
    ${missing.length>0&&html`<aside class="panel catalog-excluded">
      <h2>Почему товара нет в каталоге</h2>
      ${missing.map(p=>{
        const reasons=[p.active===false&&'Товар выключен на старом сайте',
          p.priced===false&&'На сайте нет положительной цены',p.linked===false&&'Нет связи с 1С'];
        return html`<p><strong>Арт. ${p.sku} · ${fullTitle(p)}</strong><br>
          ${reasons.filter(Boolean).join('. ')||'Причина не указана'}.</p>`;
      })}
    </aside>`}
    ${basket()}`);
};

// Cart and checkout must use the same completeness rule as catalogue filters.
Object.assign(module.exports,{balanceFor,thumb,countText,catalogReturn,gallery,cover,productName:name,features,description});
