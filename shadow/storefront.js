'use strict';

// One server-rendered list and detail view on every screen, enhanced in place.
// Use Shadow's public product projection, stock rules and checkout endpoints.
// Never serialize the search index, source product rows or session state.
const C=require('../src/catalog');
const {stores}=require('../src/cities');
const {html,rub,tokenField,icon}=require('./view').helpers;
const {balanceFor,gallery,cover,productName,description,productCount}=require('./catalogView');
const {detailRows}=require('./catalogPreferences');
const {variant}=require('./catalogPhotos');
const categoryIcon=require('./catalogCategoryIcon');
const {staff,shopper}=require('./roles');
const shop=require('./shop');
const pageSize=36;
const units=new Intl.NumberFormat('ru-RU');
const promoDate=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',
  year:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
function coverage({shop,desk}){
  const who=kinds=>kinds.length===2?'Заводчик и владелец':kinds[0]==='owner'?'Владелец':'Заводчик';
  if(shop.join()===desk.join())return who(shop)+' · самостоятельно и через менеджера';
  return [shop.length?who(shop)+' · самостоятельно':'',desk.length?who(desk)+' · через менеджера':''].filter(Boolean).join(' / ');
}
function promotion({percent,name,start,end,shop,desk,cents}){
  return html`<div class="dc-promotion">
    <b>Скидка ${percent}% · ${name}</b>
    ${shop&&html`<span>${rub(cents)} · ${coverage({shop,desk})}</span>`}
    <span>С ${promoDate.format(start)} до ${promoDate.format(end)} МСК</span>
  </div>`;
}
const input=(name,value)=>html`<input type="hidden" name="${name}" value="${value}">`;
const storeNames=['Москва','Краснодар','СПб'];
const extras=[
  ['stock','Наличие',[['yes','В наличии'],...stores.map((name,i)=>[name,storeNames[i]]),['no','Под обеспечение'],['unknown','Наличие уточняется']]],
  ['photo','Фото',[['yes','С фото'],['no','Без фото']]],
  ['price','Цена',[['yes','Есть цена'],['no','Без цены']]]
];
function url(params){
  return '/catalog?'+params.toString();
}
const paramsOf=(kind,props={})=>new URLSearchParams({kind,...props});
const title=p=>[p.brand,productName(p)].filter(Boolean).join(' · ');
const variants=p=>p.variants?.length?p.variants:[p];
const label=p=>p.pack||p.sku||'№ '+p.id;
function stateOf(kind,query,result){
  // qs stores what was typed. q contains the residual text after parsing.
  // Retain both so deleting a chip doesn't reintroduce it on the next GET.
  const {f}=result,params=paramsOf(kind),chips=[];
  function choice(key,value,label){
    if(!value)return;
    params.append(key,value);
    chips.push({key,value:String(value),label});
  }
  if(f.qs)params.set('qs',f.qs);
  if(f.fix)params.set('fix','1');
  choice('q',f.q,'«'+f.q+'»');
  for(const key of C.FILTER_KEYS)for(const value of f[key]||[]){
    const name=C.FILTERS[key].name?.(value);
    choice(key,value,typeof name==='string'?name:value);
  }
  for(const group of result.groups){
    if(!group.key.startsWith('fx_'))continue;
    for(const value of f[group.key]||[]){
      const item=group.values.find(option=>option.value===value);
      if(item){
        const label=group.kind?item.label:group.label+' · '+item.label;
        choice(group.key,value,label.length>96?label.slice(0,95)+'…':label);
      }
    }
  }
  if(!result.xml)for(const [key,,options] of extras){
    const option=options.find(([value])=>value===query.get(key));
    if(option)choice(key,...option);
  }
  choice('vml',f.vml,C.fmtVolume(f.vml));
  for(const [a,b,fmt] of [['wmin','wmax',C.fmtWeight],['pmin','pmax',v=>rub(v*100)]]){
    const min=f[a],max=f[b];
    if(!min&&!max)continue;
    if(min)params.set(a,min);
    if(max)params.set(b,max);
    chips.push({key:a,other:b,label:min&&max?(min===max?fmt(min):fmt(min)+' — '+fmt(max)):min?'от '+fmt(min):'до '+fmt(max)});
  }
  if(f.sort)params.set('sort',f.sort);
  function without({key,value,other}){
    const next=new URLSearchParams(params);
    next.delete(key,value);
    const parent=result.groups.find(g=>g.key===key);
    if(parent?.kind==='dept'||parent?.kind==='section'){
      for(const group of result.groups)if(group.kind==='section'&&group.level>(parent.level||0))next.delete(group.key);
    }
    if(other)next.delete(other);
    if(!next.get('q')&&next.get('sort')==='relevance')next.delete('sort');
    if(key==='q'||chips.length===1){next.delete('qs');next.delete('fix')}
    else if((key==='brand'||parent?.label==='Бренд')&&next.has('qs')){
      if(next.has('q'))next.set('qs',next.get('q'));
      else next.delete('qs');
      next.delete('fix');
    }
    return url(next);
  }
  return {params,chips,without};
}
function weightSlider(stops,f){
  const weights=[...new Set([...stops,f.wmin,f.wmax].filter(n=>n>0))].sort((a,b)=>a-b);
  if(weights.length<2)return '';
  const a=f.wmin||weights[0],b=f.wmax||weights.at(-1);
  return html`<div class="dc-weight" data-stops="${weights.join(',')}">
    <output>${C.fmtWeight(a)} — ${C.fmtWeight(b)}</output>
    <div class="dc-range">
      <input type="range" min="0" max="${weights.length-1}" value="${weights.indexOf(a)}" aria-label="Вес от" aria-valuetext="${C.fmtWeight(a)}">
      <input type="range" min="0" max="${weights.length-1}" value="${weights.indexOf(b)}" aria-label="Вес до" aria-valuetext="${C.fmtWeight(b)}">
    </div>
    <div class="dc-ends"><span>${C.fmtWeight(weights[0])}</span><span>${C.fmtWeight(weights.at(-1))}</span></div>
    ${input('wmin',f.wmin||'')}${input('wmax',f.wmax||'')}
  </div>`;
}
// A long characteristic can contain thousands of distinct full product
// descriptions. Send one page of literal XML values and keep checked values
// in the form even when the buyer is searching another page.
const valuePage=8;
const matchText=s=>s.toLocaleLowerCase('ru-RU').replaceAll('ё','е').trim();
function filters(result,params,kind,stocks,buyer,draft){
  const {f,groups,stops,xml}=result;
  const managed=new Set();
  const featured=groups.some(group=>group.highlight);
  const heading=(name,summary)=>html`<summary><span>${name}</span>${summary&&html`<small>${summary}</small>`}${icon('chevron-right',18)}</summary>`;
  function section(group){
    const {key,label,view,limit,hideEmpty,highlight,kind:type}=group;
    const selected=f[key]||[];
    const dept=type==='dept',branch=dept||type==='section';
    const brand=key==='brand'||type==='vendor'||label==='Бренд';
    const list=brand||key==='pet'||label==='Животное';
    const values=group.values.filter(v=>!hideEmpty||v.count||selected.includes(v.value));
    const on=v=>selected.includes(v.value);
    const checked=values.filter(on);
    const picked=checked.map(v=>v.label).join(', ');
    const render=({value,label,count})=>html`<label class="dc-check">
      <input type="checkbox" name="${key}" value="${value}" ${selected.includes(value)&&'checked'} ${!count&&!selected.includes(value)&&'disabled'}>
      ${branch&&icon(categoryIcon(label),20)}<span>${label}</span></label>`;
    const slider=!xml&&key==='pack'&&view==='slider'&&weightSlider(stops,f);
    if(!slider&&!values.length)return '';
    const paged=xml&&!list&&(values.length>250||values.reduce((n,v)=>n+v.label.length,0)>16000);
    const term=paged||brand?matchText(draft?.get('find_'+key)||'').slice(0,90):'';
    const filtered=brand&&term?require('./catalogBrandSearch')(values,term):
      paged?values.filter(v=>!on(v)&&matchText(v.label).includes(term)):values;
    const pages=Math.ceil(filtered.length/valuePage);
    const page=paged?Math.max(0,Math.min(pages-1,Number.parseInt(draft?.get('part_'+key),10)||0)):0;
    const n=!branch&&!list&&limit>0?limit:values.length;
    const head=paged?checked.concat(filtered.slice(page*valuePage,(page+1)*valuePage)):filtered.slice(0,n);
    const tail=paged?[]:filtered.slice(head.length);
    const expanded=highlight||!!picked||!!(slider&&(f.wmin||f.wmax))||(group.expanded??(!featured&&!managed.size));
    if(slider){managed.add('wmin');managed.add('wmax')}else managed.add(key);
    const search=brand?'Поиск по брендам':'Поиск по значениям';
    const finder=brand||!list&&(paged||values.length>10);
    const shown=branch?(!picked||highlight):expanded;
    return html`<details class="dc-facet" data-key="${key}" ${highlight&&'data-highlight'} ${shown&&'open'}
      data-kind="${type||key}" ${branch&&html`data-level="${group.level||0}"`} ${branch&&picked&&'data-picked'}
      ${list&&'data-list'} ${brand&&html`data-brand="${term}"`} ${paged&&html`data-part="${page}"`}>
      ${branch&&picked?html`<summary>${icon(categoryIcon(picked),20)}<span>${picked}</span><em>Сменить</em>${icon('chevron-right',16)}</summary>`
        :heading(label,picked)}
      ${slider||html`${finder&&html`<label class="dc-find-value">${icon('search',18)}
          <input type="search" maxlength="90" autocomplete="off" placeholder="${search}" aria-label="${brand?search:'Поиск в группе «'+label+'»'}"></label>
        <small class="dc-brand-empty" role="status" ${(!term||filtered.length||paged&&checked.some(v=>matchText(v.label).includes(term)))&&'hidden'}>${brand?'Бренд не найден':'Значений не найдено'}</small>`}
        <div class="dc-options">
        ${brand&&term&&checked.filter(v=>!filtered.includes(v)).map(v=>input(key,v.value))}
        ${head.map(render)}
        ${tail.length>0&&html`<details class="dc-more-values" ${tail.some(on)&&'open'}>
          <summary><span>Показать все</span><span>Свернуть</span>${icon('chevron-right',15)}</summary>
          ${tail.map(render)}</details>`}
        </div>
        ${paged&&pages>1&&html`<div class="dc-value-pages">
          <button type="button" data-part-step="-1" ${page===0&&'disabled'}>Назад</button>
          <span>${page+1} / ${pages}</span>
          <button type="button" data-part-step="1" ${page+1>=pages&&'disabled'}>Дальше</button>
        </div>`}`}
    </details>`;
  }
  const sections=groups.map(section).filter(Boolean);
  const extraCount=extras.some(([key])=>params.has(key))||!!(f.pmin||f.pmax);
  // Preserve parsed words that did not get a visible control in this context.
  const hidden=['kind','q','qs','fix','vml','wmin','wmax',...(xml?['pmin','pmax']:[]),...C.FILTER_KEYS].filter(k=>!managed.has(k));
  const selectedPath=groups.filter(g=>g.kind==='dept'||g.kind==='section')
    .map(g=>f[g.key]?.[0]).filter(Boolean).join('/');
  return html`<dialog id="catalog-filters" class="dc-panel dc-filters" open aria-labelledby="dc-filter-title">
    <div class="dc-between">
      <h2 id="dc-filter-title">Фильтры</h2>
      <button type="button" class="dc-close" aria-label="Закрыть фильтры">×</button>
    </div>
    <form id="dc-filters" action="/catalog" method="get">
      <div class="dc-filter-body" data-department="${selectedPath}">
      ${hidden.map(key=>params.getAll(key).map(value=>input(key,value)))}
      ${groups.length>6&&html`<input class="dc-find-facet" type="search" autocomplete="off" placeholder="Найти характеристику" aria-label="Найти характеристику">
        <small role="status" class="dc-find-empty" hidden>Характеристик не найдено</small>`}
      ${sections}
      ${!xml&&html`<details class="dc-extra" data-key="extras" ${extraCount&&'open'}>
        ${heading('Цена, наличие и фото')}
        <div class="dc-price-fields">${['pmin','pmax'].map((key,i)=>html`<label>${i?'До, ₽':'От, ₽'}
          <input name="${key}" type="number" inputmode="numeric" min="0" max="9999999" step="1" value="${f[key]||''}"></label>`)}</div>
        ${extras.map(([key,label,options])=>html`<label>${label}<select name="${key}">
          <option value="">Все товары</option>
          ${options.filter(([value])=>key!=='stock'||(buyer?!stores.includes(value):stocks||['yes','no'].includes(value))).map(([value,caption])=>html`<option value="${value}" ${params.get(key)===value&&'selected'}>${caption}</option>`)}
        </select></label>`)}
      </details>`}
      </div>
      <div class="dc-filter-bottom">
        <small role="status" hidden></small>
        <a class="dc-reset" href="${url(paramsOf(kind))}">Сбросить</a>
        <button class="dc-apply" type="submit" data-total="${result.total}" aria-live="polite">
          <span>Показать ${productCount(result.total)}</span><span>Применить фильтры</span>
        </button>
      </div>
    </form>
  </dialog>`;
}
// Catalogue fragments replace the same buyer header used by full pages.
const hasShopHeader=({role,profile})=>shopper(role)&&profile?.role===role;
function searchTools({kind,city,warehouseId},q=''){
  const search=html`<div class="dc-top">
    <form class="dc-search" role="search" action="/catalog" method="get" autocomplete="off">
      ${input('kind',kind)}
      <div>
        <button type="submit" aria-label="Найти">${icon('search',21)}</button>
        <input name="q" type="search" maxlength="100" value="${q}" placeholder="Название, вкус или артикул"
          role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="dc-suggestions" aria-label="Поиск по каталогу">
        <button type="button" class="dc-clear" aria-label="Очистить поиск" ${!q&&'hidden'}>×</button>
        <div id="dc-suggestions" role="listbox" aria-label="Подсказки" hidden></div>
      </div>
    </form>
  </div>`;
  if(city===undefined)return search;
  return html`<div class="dc-buyer-row" data-warehouse="${warehouseId}">${city}${search}</div>`;
}
function searchBox(ctx,q){
  const {kind,profile,snapshot}=ctx;
  if(!hasShopHeader(ctx))return searchTools({kind},q);
  const counts=shop.counts(profile,snapshot);
  const tools=searchTools(ctx,q);
  return require('./view').helpers.header(kind,ctx.favoritesPage?'favorites':'catalog',counts,tools);
}
function suggestions({snapshot,kind,query,priceOf,stocks,warehouse,warehouseId}){
  const q=(query.get('q')||'').trim().slice(0,100);
  if(q.length<2)return html``;
  const {items,products}=require('./catalogSearch').suggest(snapshot,kind,q,stocks,warehouseId);
  let idx=0;
  const all=url(paramsOf(kind,{q}));
  function option(href,label,cls){
    return html`<a role="option" aria-selected="false" data-dc-link href="${href}" id="dc-opt-${idx++}" class="dc-option ${cls}">${label}</a>`;
  }
  if(!items.length&&!products.length)return html`<p>Ничего не нашлось. Попробуйте другое слово.</p>`;
  return html`${items.map(item=>{
    const smart=item.type==='smart',fix=item.type==='fix',target=paramsOf(kind);
    if(item.filter&&C.FILTER_KEYS.includes(item.filter.key))target.set(item.filter.key,item.filter.value);
    else target.set('q',smart?q:item.label);
    return option(url(target),html`<span aria-hidden="true">${smart?'✦':fix?'✎':'↗'}</span>
      <span>${fix&&'Возможно, вы искали '}${item.label} ${item.hint&&html`<small>${item.hint}</small>`}</span>`,smart?'dc-smart':'');
  })}
  ${products.length>0&&html`<b class="dc-results-label">Товары${warehouse&&' · '+warehouse.name}</b>`}
  ${products.slice(0,6).map(p=>{
    const src=cover(p),packs=variants(p),prices=packs.map(priceOf).filter(Boolean);
    return option(url(paramsOf(kind,{q,id:p.id})),html`
      ${src?html`<img src="${variant(src).thumb}" data-original="${src}" decoding="async" alt="" referrerpolicy="no-referrer">`:icon('shopping-bag',24)}
      <span>${title(p)}${warehouse?packs.map(v=>{
        const {count}=balanceFor(stocks,v,warehouse.id);
        return html`<small>${label(v)} · ${count==null?'Наличие уточняется':count>0?units.format(count)+' шт.':'Под обеспечение'}</small>`;
      }):html`<small>${packs.map(label).join(' / ')}</small>`}</span>
      <b>${prices.length?(packs.length>1||p.discount?.conditional?'от ':'')+rub(Math.min(...prices)):'Уточнить цену'}</b>`,'dc-option-product');
  })}
  ${option(all,html`Все результаты →`,'dc-all')}`;
}
function expiryInfo(id,expiry){
  const rows=expiry?.filter(({dates})=>dates.get(id)?.length);
  if(!rows?.length)return '';
  return html`<section class="dc-expiry"><h2>Сроки годности</h2>
    ${rows.map(({name,dates})=>html`<div>
      ${name&&html`<b>${name}</b>`}
      ${dates.get(id).map(day=>html`<time datetime="${day}">до ${day.split('-').reverse().join('.')}</time> `)}
    </div>`)}
    <small>Даты указаны для справки. Выбрать срок годности при заказе пока нельзя.</small>
  </section>`;
}
function stock(p,stocks,warehouse,expiry){
  if(warehouse===null)return html`<div class="dc-stock"><small>Выберите город, чтобы увидеть остаток</small></div>`;
  const balance=balanceFor(stocks,p,warehouse?.id);
  const {state}=balance,counts=warehouse?[balance.count]:balance.counts;
  return html`<div class="dc-stock">
    ${counts?html`<dl aria-label="${warehouse?'Наличие в городе':'Остатки по складам'}">${counts.map((n,i)=>html`
      <dt>${warehouse?.name||storeNames[i]}</dt><dd class="${n>0?'dc-in':''}">${n==null?html`<span aria-label="Нет данных">—</span>`:units.format(n)+' шт.' }</dd>`)}</dl>`:
      html`<small>${state==='yes'?'В наличии':state==='no'?'Под обеспечение':'Наличие уточняется'}</small>`}
    ${counts&&state==='unknown'&&html`<small>Наличие уточняется</small>`}
    ${counts&&state==='no'&&html`<small class="dc-supply">Под обеспечение</small>`}
    ${expiryInfo(p.id,expiry)}
  </div>`;
}
function pictures(p,href,detail,pic,priority){
  const photos=gallery(p).map(src=>variant(src,detail));
  const n=detail&&photos[pic-1]?pic-1:0;
  const current=photos[n];
  const sizes=detail?'(max-width: 768px) 92vw, 530px':'(max-width: 600px) 46vw, 240px';
  const image=current?html`<img src="${current.src}" srcset="${current.srcset}" sizes="${priority?'':'auto, '}${sizes}"
      data-original="${current.original}" alt="${title(p)} · ${label(p)}" draggable="false"
      ${priority?html`loading="eager" fetchpriority="high"`:html`loading="lazy"`} decoding="async" referrerpolicy="no-referrer">`:
    html`<span>${icon('shopping-bag',30)}Нет фото</span>`;
  return html`<div class="dc-gallery">
    ${detail&&current?html`<button type="button" class="dc-photo" aria-label="Увеличить фото" aria-haspopup="dialog">
      ${image}<span class="dc-enlarge" aria-hidden="true">${icon('search',19)}</span></button>`:
      detail?html`<div class="dc-photo">${image}</div>`:
      html`<a class="dc-photo" data-dc-link href="${href}" draggable="false" tabindex="-1">${image}</a>`}
    ${photos.length>1&&html`
      <button type="button" class="dc-photo-prev" data-slide="-1" aria-label="Предыдущее фото">${icon('chevron-right',18)}</button>
      <button type="button" class="dc-photo-next" data-slide="1" aria-label="Следующее фото">${icon('chevron-right',18)}</button>`}
    <div class="dc-dots" role="group" aria-label="Фотографии товара">
      ${photos.length>1&&photos.map((photo,i)=>{
        const attrs=html`data-image="${photo.src}" data-srcset="${photo.srcset}" data-original="${photo.original}" aria-pressed="${String(i===n)}" aria-label="Фото ${i+1}"`;
        return detail?html`<a role="button" href="${href}&amp;pic=${i+1}" ${attrs}></a>`:
          html`<button type="button" ${attrs}></button>`;
      })}
    </div>
  </div>`;
}
const cartFor=({buyer,profile,kind})=>buyer&&profile?.shop?.kind===kind?profile.shop:null;
const priceFor=(kind,snapshot)=>p=>!(kind==='owner'&&snapshot.priceState==='unassigned')&&
  Number.isSafeInteger(p[kind])&&p[kind]>0?p[kind]:null;
function productActions(ctx){
  const {kind,token,profile,snapshot,priceOf,buyer,readOnly}=ctx;
  const cart=cartFor(ctx);
  const fields=html`${tokenField(token)}${input('kind',kind)}`;
  return function actions(p){
    const price=priceOf(p);
    const allow=buyer&&profile&&token&&!readOnly&&p.linked&&(price||p.manualPrice===true)&&!snapshot.stale&&
      (kind!=='owner'||!snapshot.priceState||snapshot.priceState==='ready');
    const has=allow&&profile.favorites?.includes(p.id);
    const row=cart?.lines?.get(p.id);
    const changed=row&&(row.needsReview||row.sku!==p.sku||row.pack!==p.pack||row.unit!==price||row.name!==p.name);
    const grams=/^\d+(?:[.,]\d+)?\s*(?:кг|г)$/i.test(p.pack)&&C.packSize(p.pack);
    const seen=input('seenPrice',price??'');
    const qty=html`<form class="dc-step" method="post" action="/cart">
      ${fields}${seen}${input('id',p.id)}${input('qty',row?.qty)}
      <button name="action" value="less" aria-label="Уменьшить количество, арт. ${p.sku}">−</button>
      <b>${row?.qty}</b><button name="action" value="more" aria-label="Увеличить количество, арт. ${p.sku}" ${row?.qty>=999&&'disabled'}>+</button>
    </form>`;
    const box=ctx.detail&&allow&&!changed&&p.boxSize;
    return html`<div class="dc-actions" data-actions="${p.id}">
      ${box&&html`<div class="dc-units" role="group" aria-label="Как добавить в корзину" data-price="${price}">
        <button type="button" data-unit="1" aria-pressed="true">${icon('shopping-bag',18)}Поштучно</button>
        <button type="button" data-unit="${box}" aria-pressed="false">${icon('package',18)}Шоубокс <small>${box} шт.</small></button>
      </div>`}
      <div class="dc-cost"><strong>${p.discount?.conditional&&'от '}${price?rub(price):p.manualPrice?'Цену назначит менеджер':'Уточнить цену'}</strong>
        ${p.discount&&html`<del data-before="${p.discount.before}">${rub(p.discount.before)}</del><b class="dc-saving">−${p.discount.percent}%</b>`}
        ${!ctx.detail&&p.discount?.conditional&&html`<small class="dc-conditions">${coverage(p.discount)}</small>`}
        ${!!(buyer&&price&&grams&&Number.isFinite(grams))&&html`<small>${rub(Math.round(price*1000/grams))}/кг</small>`}</div>
      ${allow&&html`
        <form class="dc-favorite" method="post" action="/profile">
          ${tokenField(token)}${input('id',p.id)}${input('favoriteState',has?'0':'1')}
          <button name="action" value="favorite" aria-pressed="${String(!!has)}" title="${has?'Удалить из избранного':'В избранное'}"
            aria-label="${has?'Удалить из избранного':'В избранное'} · ${p.sku}">${icon('heart',20)}</button>
        </form>
        ${changed?html`<a class="dc-changed" href="/cart">Проверить корзину</a>`:row?qty:html`
          <form class="dc-add" method="post" action="/cart/add">${fields}${seen}
            <button name="id" value="${p.id}" aria-label="В корзину · ${p.sku}">${icon('shopping-basket',18)}В корзину</button>
          </form>`}`}
    </div>`;
  };
}
function categoryUrl(kind,entry){
  const params=paramsOf(kind);
  for(const [key,value] of entry.params)params.append(key,value);
  return url(params);
}
function brandLink(kind,brand){
  if(!brand)return '';
  const src=require('./catalogBrandLogos').logoFor(brand.label);
  return html`<a class="dc-brand" data-dc-link href="${categoryUrl(kind,brand)}">
    ${src&&html`<img src="${src}" alt="" width="88" height="40" decoding="async">`}
    <span>Все товары ${brand.label}</span>${icon('chevron-right',16)}</a>`;
}
function products(ctx,preferSaved=false){
  const {kind,profile,snapshot,detail,priceOf,query,stocks}=ctx;
  const actions=productActions(ctx),cart=cartFor(ctx);
  let priority=detail?1:Number(query.get('page'))>1?0:2;
  function detailLink(item){
    const params=new URLSearchParams(query);
    if(ctx.favoritesPage)params.set('from','favorites');
    params.set('kind',kind);params.delete('pic');params.delete('id');params.set('id',item.id);
    return url(params);
  }
  return function card(p){
    const packs=variants(p);
    // Pick a visible pane without changing the shared search results or their order.
    const selected=preferSaved&&packs.length>1?
      packs.find(v=>cart?.lines?.has(v.id))||packs.find(v=>profile.favorites?.includes(v.id))||p:p;
    return html`<article class="dc-panel dc-card ${detail?'dc-detail':''}"${+p.variant_group>0&&html` data-group="${p.variant_group}"`} data-product="${selected.id}">
      ${packs.map(item=>{
        const href=detailLink(item);
        const eager=item.id===selected.id&&priority>0&&!!cover(item);
        if(eager)priority--;
        const attributes=detail?detailRows(snapshot,item):[];
        return html`<div class="dc-pane" data-item="${item.id}" ${item.id!==selected.id&&'hidden'}>
          ${pictures(item,href,detail,item.id===selected.id?Number(query.get('pic')):0,eager)}
          ${detail&&brandLink(kind,ctx.navigation.get(item.id).brand)}
          ${detail?html`<h1 tabindex="-1">${title(item)}</h1>`:html`
            <h2><a href="${href}" data-dc-link>${item.brand&&html`<b>${item.brand}</b> `}${productName(item)}</a></h2>`}
          <div class="dc-sku">${[detail&&packs.length===1&&item.pack,item.sku&&'Арт. '+item.sku,detail&&item.barcode&&'Штрихкод '+item.barcode].filter(Boolean).join(' · ')}
            ${detail&&promotions(item)}</div>
          ${stock(item,stocks,ctx.warehouse,ctx.expiry)}
          ${actions(item)}
          ${detail&&html`<div class="dc-description">
            ${attributes.length>0&&html`<h2>Характеристики</h2><dl>${attributes.map(({label,value,highlight})=>
              highlight?html`<dt class="dc-highlight">${label}</dt><dd class="dc-highlight">${value}</dd>`:
                html`<dt>${label}</dt><dd>${value}</dd>`)}</dl>`}
            ${description(item)&&html`<h2>Описание</h2><p>${description(item)}</p>`}
          </div>`}
        </div>`;
      })}
      ${packs.length>1?html`<div class="dc-packs" role="group" aria-label="Фасовка">
        ${packs.map(v=>{
          const attrs=html`data-pack="${v.id}" aria-pressed="${String(selected.id===v.id)}"`;
          return detail?html`<a role="button" href="${detailLink(v)}" ${attrs}>${label(v)}
            ${priceOf(v)&&html`<small>${v.discount?.conditional&&'от '}${rub(priceOf(v))}</small>`}</a>`:
            html`<button type="button" ${attrs}>${label(v)}</button>`;
        })}
      </div>`:!detail&&p.pack&&html`<div class="dc-packs"><span>${p.pack}</span></div>`}
    </article>`;
  };
}
function promotions(p){
  return p.discount&&(p.discount.rates||[p.discount]).map(promotion);
}
function badgeData(profile,snapshot){
  const counts=shop.counts(profile,snapshot);
  return html` data-cart-count="${counts.cart}" data-cart-total="${counts.total}" data-favorites-count="${counts.favorites}"`;
}
function action({snapshot,profile,role,token,id,detail=false}){
  if(!shopper(role)||profile?.role!==role||!token)return html``;
  const ctx={snapshot,profile,kind:role,token,buyer:true,readOnly:profile.readOnly,detail,priceOf:priceFor(role,snapshot)};
  const p=snapshot?.products.find(item=>String(item.id)===id);
  return html`<div data-dc-fragment="action" data-warehouse="${profile.orderWarehouse}"${badgeData(profile,snapshot)}>
    ${p&&productActions(ctx)(p)}
    ${p&&detail&&promotions(p)}
  </div>`;
}
function detailView(ctx,availability){
  const {snapshot,kind,query}=ctx;
  const params=new URLSearchParams(query);
  params.delete('pic');params.delete('id');
  const p=snapshot.products.find(p=>String(p.id)===query.get('id'));
  const saved=ctx.buyer&&params.get('from')==='favorites';
  const grouped=p&&+p.variant_group>0;
  const packs=grouped?snapshot.products.filter(x=>x.variant_group===p.variant_group).sort(C.byPack):p?[p]:[];
  const expiry=[];
  if(packs.length&&availability?.expiryDates&&(ctx.buyer||staff(ctx.role))){
    const ids=packs.map(item=>item.id);
    // Fetch all pack sizes together. A URL filter can never override a buyer's city.
    const selected=ctx.buyer?ctx.warehouseId:query.get('stock');
    const single=ctx.buyer||stores.includes(selected);
    for(const [i,id] of stores.entries()){
      if(single&&selected!==id)continue;
      expiry.push({name:ctx.buyer?'':storeNames[i],dates:availability.expiryDates(ids,id)});
    }
  }
  const {productNavigation}=require('./catalogSearch');
  const navigation=new Map(packs.map(item=>[item.id,productNavigation(snapshot,item)]));
  const filtered=[...params.keys()].some(k=>k!=='kind'&&k!=='from');
  return html`${searchBox(ctx,query.get('qs')||query.get('q')||'')}
    <nav class="dc-crumbs" aria-label="Путь к товару">
      ${!saved&&html`<a class="dc-back" data-dc-link href="${url(params)}">${icon('arrow-left',17)}
        ${filtered?'К результатам':'Каталог'}</a>`}
      ${(saved||filtered)&&html`<a class="dc-root" data-dc-link href="${url(paramsOf(kind))}">Каталог</a>`}
      ${packs.map(item=>html`<span data-crumbs-for="${item.id}" ${p.id!==item.id&&'hidden'}>
        ${navigation.get(item.id).categories.map(c=>html`${icon('chevron-right',14)}
          <a data-category data-dc-link href="${categoryUrl(kind,c)}">${c.label}</a>`)}
      </span>`)}
    </nav>
    ${p?products({...ctx,navigation,expiry})({...p,variants:packs}):html`<p class="dc-panel">Эта позиция больше недоступна.</p>`}`;
}
function viewButtons(){
  return html`<div class="dc-views" role="group" aria-label="Вид каталога">
            <button type="button" class="dc-view-toggle" data-view="grid" aria-pressed="true" aria-label="Показать плиткой">
              ${icon('layout-grid',19)}<span>Плитка</span></button>
            <button type="button" class="dc-view-toggle" data-view="list" aria-pressed="false" aria-label="Показать списком">
              ${icon('list',19)}<span>Список</span></button>
          </div>`;
}
function favoritesView(ctx){
  const {snapshot,profile,token,readOnly,priceOf}=ctx;
  const ids=[...(profile.favorites||[])].reverse();
  const byId=new Map(snapshot.products.map(p=>[p.id,p]));
  const visible=[],unavailable=[];
  // A heart is attached to one pack. Never substitute a different pack of
  // the same product, even if the latter happens to be in the cart.
  for(const id of ids){
    const p=byId.get(id);
    if(p?.linked&&(priceOf(p)||p.manualPrice===true))visible.push(p);
    else unavailable.push(id);
  }
  return html`${searchBox(ctx,'')}
    <section class="dc-main dc-saved">
      <div class="dc-toolbar">
        <h1>Избранное</h1><a class="dc-back" data-dc-link href="/catalog">К каталогу</a>
        ${viewButtons()}
      </div>
      <div class="dc-grid">${visible.map(products(ctx))}</div>
      ${unavailable.length>0&&html`<div class="dc-unavailable">${unavailable.map(id=>html`
        <form class="ll-event" method="post" action="/profile">
          <span>Товар недоступен · № ${id}</span>
          ${!readOnly&&html`${tokenField(token)}${input('id',id)}${input('favoriteState','0')}
            <button class="quiet" name="action" value="favorite">Убрать из избранного</button>`}
        </form>`)}</div>`}
      <div class="dc-panel dc-empty" ${ids.length>0&&'hidden'}>
        ${icon('heart',32)}<h2>В избранном пока пусто</h2>
        <p>Нажмите на сердечко у товара, чтобы сохранить нужную фасовку.</p>
      </div>
    </section>`;
}
function pageTitle({snapshot,query,favoritesPage}){
  if(favoritesPage)return 'Избранное';
  const id=query?.get('id');
  const p=id&&snapshot?.products.find(p=>String(p.id)===id);
  return p?title(p):'Каталог';
}
function gridPage(ctx,{list,total,f,restricted},page){
  const first=(page-1)*pageSize;
  const next=new URLSearchParams(ctx.query);next.set('page',page+1);
  const preferSaved=ctx.buyer&&ctx.profile&&!restricted&&!f.qs&&!f.q&&f.sort!=='cheap'&&f.sort!=='expensive';
  return html`<div class="dc-grid" data-page="${page}">${list.slice(first,first+pageSize).map(products(ctx,preferSaved))}</div>
    ${first+pageSize<total&&html`<a class="dc-more" rel="next" href="${url(next)}">Показать ещё</a>`}`;
}
function listView(ctx,mode='list'){
  const {kind,query,snapshot,stocks,buyer}=ctx;
  if(!buyer&&!stocks&&(stores.includes(query.get('stock'))||query.get('stock')==='unknown'))query.delete('stock');
  const result=require('./catalogSearch').search(snapshot,kind,query,stocks,ctx.warehouseId,{withFacets:mode!=='more'});
  const {total,f}=result;
  const page=Math.min(Math.max(1,Number.parseInt(query.get('page'),10)||1),Math.max(1,Math.ceil(total/pageSize)));
  if(mode==='more')return gridPage(ctx,result,page);
  const {params,chips,without}=stateOf(kind,query,result);
  const panel=filters(result,params,kind,stocks,buyer,mode==='filters'?query:null);
  if(mode==='filters')return panel;
  const count=chips.filter(c=>c.key!=='q').length;
  const q=f.qs||f.q||'';
  const prev=new URLSearchParams(query);prev.set('page',page-1);
  const note=f.qs&&f.qs!==f.q;
  const missing=!buyer&&q?snapshot.excluded?.filter(p=>p.sku&&p.sku.toLowerCase()===q.trim().toLowerCase()):null;
  return html`${searchBox(ctx,q)}
    <div class="dc-layout">
      ${panel}
      <section class="dc-main" aria-label="Результаты поиска">
        ${note&&html`<p class="dc-note">${f.fix?'Исправили опечатку. ':''}Подобрали фильтры по запросу.
          <a data-dc-link href="${url(paramsOf(kind,{q,qs:q}))}">Искать только по словам</a></p>`}
        <div class="dc-toolbar">
          <button type="button" class="dc-filter-toggle" aria-expanded="false" aria-haspopup="dialog" aria-controls="catalog-filters">
            ${icon('sliders-horizontal',18)}<span>Фильтры</span>${count>0&&html`<b>${count}</b>`}
          </button>
          <label class="dc-sort">${icon('arrow-up-down',17)}
            <select name="sort" form="dc-filters" aria-label="Сортировка">
              ${Object.entries(C.SORTS).filter(([key])=>key!=='relevance'||f.q).map(([key,name])=>
                html`<option value="${key}" ${key===f.sort&&'selected'}>${name}</option>`)}
            </select>
          </label>
          ${viewButtons()}
          <div class="dc-chips">${chips.map(c=>html`<a data-dc-link href="${without(c)}" aria-label="Убрать фильтр ${c.label}">${c.label} ×</a>`)}</div>
        </div>
        ${missing?.length>0&&html`<aside class="dc-panel dc-excluded">
          ${missing.map(p=>html`<p>Арт. ${p.sku} · ${title(p)} · ${p.pack}
            ${[p.active===false&&'Товар снят с продажи',p.priced===false&&'Цена не указана',p.linked===false&&'Нет связи с 1С'].filter(Boolean).join('. ')}</p>`)}
        </aside>`}
        ${page>1&&html`<a class="dc-back" data-dc-link href="${url(prev)}" rel="prev">← Предыдущие товары</a>`}
        ${total?gridPage(ctx,result,page):
          !missing?.length&&html`<div class="dc-panel dc-empty"><h2>Ничего не нашлось</h2>
            <p>Попробуйте другой запрос или уберите часть фильтров.</p>
            <a data-dc-link href="${url(paramsOf(kind))}">Показать все товары</a></div>`}
      </section>
    </div>`;
}
function render({snapshot,query=new URLSearchParams(),profile,token,role,availability,mode='list',readOnly,favoritesPage=false}){
  const buyer=shopper(role);
  if(profile?.role!==role)profile=null;
  const kind=buyer?role:query.get('kind')==='owner'?'owner':'breeder';
  query=new URLSearchParams(query);
  query.set('kind',kind);
  const warehouse=buyer?(profile?.warehouses?.find(w=>w.id===profile.orderWarehouse)||null):undefined;
  const warehouseId=buyer?(warehouse?.id||''):undefined;
  if(buyer&&query.getAll('stock').some(v=>stores.includes(v)))query.delete('stock');
  const returnParams=new URLSearchParams(query);
  returnParams.delete('page');
  const returnTo=favoritesPage?'/favorites':url(returnParams);
  const city=buyer&&profile&&mode==='list'&&require('./shopCity').picker(profile,returnTo);
  if(!snapshot)return html`${buyer&&profile&&searchBox({role,kind,profile,token,city,warehouseId,favoritesPage},query.get('q')||'')}
    <section class="panel"><h2>Загружаем каталог</h2>
    <p>После получения данных <a href="${returnTo}">обновите страницу</a>.</p></section>`;
  const owner=kind==='owner',unassigned=owner&&snapshot.priceState==='unassigned';
  const priceOf=priceFor(kind,snapshot);
  const ctx={role,kind,token,query,snapshot,profile,priceOf,buyer,favoritesPage,city,warehouse,warehouseId,readOnly:readOnly||profile?.readOnly,
    stocks:availability?.stocks instanceof Map?availability.stocks:null,detail:!favoritesPage&&!!query.get('id')};
  if(mode==='suggest')return suggestions(ctx);
  if(mode==='filters'||mode==='more')return listView(ctx,mode);
  const other=new URLSearchParams(query);
  other.set('kind',owner?'breeder':'owner');
  return html`${!role&&html`<a href="${url(other)}">${owner?'Заводчик':'Владелец'}</a>`}
    ${snapshot.stale&&html`<p role="alert">Каталог не обновился. Показана последняя доступная копия.</p>`}
    ${unassigned&&html`<p role="alert">Для владельца ещё не выбран вид цены в 1С.</p>`}
    ${owner&&snapshot.priceState==='waiting'&&html`<p role="status">Загружаем цены для владельца из 1С.</p>`}
    ${owner&&snapshot.priceState==='error'&&html`<p role="alert">Цены для владельца не обновились. Проверьте дату последней загрузки.</p>`}
    ${favoritesPage&&buyer&&profile?favoritesView(ctx):ctx.detail?detailView(ctx,availability):snapshot.products.length?listView(ctx):html`${searchBox(ctx,'')}<p>Активных товаров пока нет.</p>`}`;
}
function handle(options){
  const {snapshot,query,profile,token,role,send,mode}=options;
  if(options.favoritesPage&&(!shopper(role)||mode!=='list'))return send(403);
  if(!profile||profile.role!==role||!token||(!shopper(role)&&!staff(role)))return send(403);
  if(!['list','suggest','filters','more'].includes(mode)||mode==='more'&&query.has('id'))return send(400);
  if(!snapshot)return send(503);
  if(shopper(role)&&query.get('kind')&&query.get('kind')!==role)return send(403);
  const badges=mode==='more'&&shopper(role)&&badgeData(profile,snapshot);
  return send(200,html`<div data-dc-fragment="${mode}" data-warehouse="${shopper(role)&&profile.orderWarehouse}"${badges}>${render(options)}</div>`.content,'text/html');
}
module.exports={render,handle,stock,action,hasShopHeader,searchTools,pageTitle};
