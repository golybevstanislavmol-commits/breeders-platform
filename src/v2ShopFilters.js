'use strict';
const {html,rub}=require('./html');
const {plural}=require('./views');
const C=require('./catalog');
const {queryWithout}=require('./shopViews');

const count=n=>n+' '+plural(n,'товар','товара','товаров');
function search(f,iam){
 return html`<link rel="stylesheet" href="/v2Filters.css?v=1">
  <div class="shop-head v2-search-head" ${iam&&html`data-status="${iam.status}" data-kind="${iam.kind}" data-epoch="${iam.epoch}" data-revision="${iam.revision}"`} ${iam?.context&&html`data-context="${iam.context}"`}>
   ${f&&html`<h1 class="h1">Магазин</h1>`}
   <form class="search" method="get" action="/app/shop" role="search">
     <input type="search" name="q" value="${f?.qs||f?.q||''}" maxlength="100"
       placeholder="Поиск: корм для щенков, говядина, 15 кг, артикул…" aria-label="Поиск по товарам"
       autocomplete="off" enterkeyhint="search" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="sugg">
     <div class="sugg iam-hints" id="sugg" role="listbox" aria-label="Подсказки" hidden></div>
     <button class="btn-cta-s">Найти</button>
   </form>
  </div>
  <script src="/v2ShopFilters.js?v=2" defer></script>`;
}

function group(f,facets,cfg){
 const key=cfg.key,def=f.filterDefs[key],counts=facets[key],active=f[key];
 const values=C.orderValues(key,[...new Set([...counts.keys(),...active])],counts,cfg,def)
   .filter(v=>!cfg.hideEmpty||counts.get(v)||active.includes(v));
 if(!values.length)return '';
 const chips=cfg.view==='chips';
 const item=v=>{
   const n=counts.get(v)||0,on=active.includes(v);
   return html`<label class="${chips?'fchip':'check'}${on?' on':''}${!n&&!on?' off':''}">
     <input type="checkbox" name="${key}" value="${v}" ${on&&'checked'}>
     <span>${def.name?.(v)||v}</span><em>${n}</em></label>`;
 };
 const rows=list=>chips?html`<div class="fchips">${list.map(item)}</div>`:list.map(item);
 const limit=cfg.limit>0?cfg.limit:values.length;
 const rest=values.slice(limit);
 return html`<fieldset class="fgroup" data-option="${key}"><legend class="fgroup-t">${def.label}</legend>
   ${key==='brand'&&html`<input class="brand-search" type="search" data-brand-search aria-label="Поиск по брендам" placeholder="Поиск по брендам" autocomplete="off" hidden>
     <div class="brand-empty muted small" role="status" hidden>Бренд не найден</div>`}
   <div ${key==='category'&&html`class="iam-categories"`}>
     ${rows(values.slice(0,limit))}
     ${rest.length>0&&html`<details class="fmore" ${rest.some(v=>active.includes(v))&&'open'}>
       <summary>Ещё ${rest.length}</summary>${rows(rest)}</details>`}
   </div>
 </fieldset>`;
}

function weight(f,stops){
 if(!stops.length&&!f.wmin&&!f.wmax)return '';
 const low=stops.findIndex(n=>n>=f.wmin);
 const a=low<0?stops.length-1:low;
 const b=Math.max(a,f.wmax?stops.findLastIndex(n=>n<=f.wmax):stops.length-1);
 return html`<fieldset class="fgroup wslider" data-weights="${stops.join(',')}"><legend class="fgroup-t">Вес упаковки</legend>
   ${stops.length>1&&html`<div class="ws-val"><span class="ws-lo">${C.fmtWeight(stops[a])}</span> — <span class="ws-hi">${C.fmtWeight(stops[b])}</span></div>
    <div class="ws-track"><div class="ws-fill"></div>
     <input type="range" class="ws-a" data-bound="wmin" min="0" max="${stops.length-1}" value="${a}" aria-label="Вес от">
     <input type="range" class="ws-b" data-bound="wmax" min="0" max="${stops.length-1}" value="${b}" aria-label="Вес до"></div>
    <div class="ws-ends muted small"><span>${C.fmtWeight(stops[0])}</span><span>${C.fmtWeight(stops.at(-1))}</span></div>`}
   <div class="f-range">
     ${number('wmin','От, г',f.wmin,stops[0])}${number('wmax','До, г',f.wmax,stops.at(-1))}
   </div>
 </fieldset>`;
}

function number(key,label,value,placeholder){
 return html`<label>${label}<input type="number" step="any" min="0" name="${key}" inputmode="decimal" placeholder="${placeholder}" value="${value||''}"></label>`;
}

function filters(iam,f,facets,stops,settings,n){
 const config=C.filterConfig(settings).filter(c=>c.enabled);
 for(const key of Object.keys(f.filterDefs))if(!Object.hasOwn(C.FILTERS,key))
   config.push({key,order:'auto',hideEmpty:true,limit:6});
 return html`${search(f)}
  <dialog open id="shop-filter" class="sfilters" aria-label="Фильтры">
   <div class="sf-head"><span>Фильтры</span><button type="button" class="sf-close" data-filter-close hidden aria-label="Закрыть фильтры">×</button></div>
   <form id="ff" action="/app/shop" method="get" class="filters-form">
     ${f.q&&html`<textarea hidden name="q">${f.q}</textarea>`}
     ${f.qs&&html`<input type="hidden" name="qs" value="${f.qs}">`}
     ${f.fix&&html`<input type="hidden" name="fix" value="1">`}
     ${config.map(cfg=>html`${cfg.key==='pack'&&weight(f,stops)}${group(f,facets,cfg)}`)}
     <fieldset class="fgroup"><legend class="fgroup-t">Объём</legend>${number('vml','Объём, мл',f.vml)}</fieldset>
     ${iam.status==='approved'&&html`<fieldset class="fgroup"><legend class="fgroup-t">Цена</legend>
       <div class="f-range">${number('pmin','От, ₽',f.pmin)}${number('pmax','До, ₽',f.pmax)}</div></fieldset>`}
     <a class="reset" href="/app/shop">Сбросить фильтры</a>
     <noscript><button class="btn small">Показать</button></noscript>
   </form>
   <div class="sf-foot">
     <a href="/app/shop" class="btn ghost sf-reset" data-filter-clear>Сбросить</a>
     <button form="ff" class="btn sf-apply" aria-live="polite" data-filter-apply>Показать ${count(n)}</button>
   </div>
  </dialog>`;
}

// qs отмечает уже разобранный запрос или явный выбор «только по словам».
// При снятии самого текста поиска его нельзя возвращать в поисковую строку.
function link(f,key,value){
 const href=queryWithout(f,key,value);
 if(!f.qs||key==='q'||(key&&!f.q))return href;
 const source=new URLSearchParams({qs:f.qs,...(f.fix&&{fix:1})});
 return href+(href.includes('?')?'&':'?')+source;
}

function toolbar(iam,f,n){
 const range=(a,b,fmt)=>a&&b?(a===b?fmt(a):fmt(a)+' — '+fmt(b)):a?'от '+fmt(a):'до '+fmt(b);
 const chips=[
   ...(f.q?[['q','', '«'+f.q+'»']]:[]),
   ...Object.entries(f.filterDefs).flatMap(([k,def])=>f[k].map(v=>[k,v,def.name?.(v)||v])),
   ...(f.pmin||f.pmax?[['price','',range(f.pmin,f.pmax,rub)]]:[]),
   ...(f.vml?[['vml','',C.fmtVolume(f.vml)]]:[]),
   ...(f.wmin||f.wmax?[['w','',range(f.wmin,f.wmax,C.fmtWeight)]]:[])
 ];
 const active=chips.filter(([k])=>k!=='q').length;
 const sorts=Object.entries(C.SORTS).filter(([k])=>(iam.status==='approved'||!['cheap','expensive'].includes(k))&&(k!=='relevance'||f.q));
 return html`<div class="v2-toolbar">
   ${f.qs&&f.qs!==f.q&&html`<p class="q-note">Искали «${f.qs}»${f.fix?' — исправили опечатку':''}${active?'. Подобрали фильтры — лишние можно снять.':'.'}
      <a href="/app/shop?${new URLSearchParams({q:f.qs,qs:f.qs})}">Искать только по словам</a></p>`}
   <div class="toolbar">
     <button type="button" class="f-open" data-filter-open aria-controls="shop-filter" hidden>Фильтры${active>0&&html` <b>${active}</b>`}</button>
     <span class="found" aria-live="polite">${count(n)}</span>
     <div class="chips">${chips.map(([k,v,label])=>html`<a class="chip-x" href="${link(f,k,v)}">${label} <span aria-label="убрать">×</span></a>`)}</div>
     <label class="sort">Сортировка<select name="sort" form="ff" aria-label="Сортировка">
       ${sorts.map(([k,label])=>html`<option value="${k}" ${f.sort===k&&'selected'}>${label}</option>`)}
     </select></label>
   </div>
 </div>`;
}
module.exports=Object.assign(filters,{search,toolbar,link});
