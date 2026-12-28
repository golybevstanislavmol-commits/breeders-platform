'use strict';
const {html}=require('./html');
const C=require('./catalog');
const {queryWithout}=require('./shopViews');

function group(f,facets,cfg){
 const key=cfg.key,def=f.filterDefs[key],counts=facets[key];
 const active=f[key];
 const values=C.orderValues(key,[...counts.keys()],counts,cfg,def)
   .filter(v=>!cfg.hideEmpty||counts.get(v)||active.includes(v));
 if(!values.length)return '';
 const rows=values.map(v=>html`<label><input type="checkbox" name="${key}" value="${v}" ${active.includes(v)&&'checked'}>
   ${def.name?.(v)||v} · ${counts.get(v)}</label>`);
 const more=cfg.limit>0&&cfg.limit<rows.length;
 return html`<fieldset data-option="${key}"><legend>${def.label}</legend>
   ${key==='brand'&&html`<input type="search" data-brand-search aria-label="Поиск по брендам" placeholder="Поиск по брендам">`}
   ${more?html`${rows.slice(0,cfg.limit)}<details ${values.slice(cfg.limit).some(v=>active.includes(v))&&'open'}>
     <summary>Показать ещё · ${rows.length-cfg.limit}</summary>${rows.slice(cfg.limit)}</details>`:rows}
 </fieldset>`;
}

function weight(f,stops){
 if(!stops.length)return '';
 const low=stops.findIndex(n=>n>=f.wmin);
 const high=f.wmax?stops.findLastIndex(n=>n<=f.wmax):stops.length-1;
 return html`<fieldset class="iam-weight" data-weights="${stops.join(',')}"><legend>Вес упаковки</legend>
   ${[['wmin','от',low<0?stops.length-1:low],['wmax','до',Math.max(0,high)]].map(([key,name,i])=>html`
    <label>Вес ${name}, г
     <input name="${key}" type="number" min="0" step="any" value="${f[key]||''}" placeholder="${key==='wmin'?stops[0]:stops.at(-1)}">
     ${stops.length>1&&html`<input type="range" data-bound="${key}" min="0" max="${stops.length-1}" value="${i}"
       aria-label="Вес ${name}" aria-valuetext="${C.fmtWeight(stops[i])}">`}</label>`)}
 </fieldset>`;
}

module.exports=function filters(iam,f,facets,stops,settings,n){
 const approved=iam.status==='approved';
 const ranges=[['vml','Объём, мл']];
 if(approved)ranges.push(['pmin','Цена от, ₽'],['pmax','Цена до, ₽']);
 const sorts=Object.entries(C.SORTS).filter(([key])=>(approved||!['cheap','expensive'].includes(key))&&(key!=='relevance'||f.q));
 const config=C.filterConfig(settings).filter(c=>c.enabled);
 for(const key of Object.keys(f.filterDefs))if(!Object.hasOwn(C.FILTERS,key))
   config.push({key,order:'auto',hideEmpty:true,limit:6});
 const category=config.find(c=>c.key==='category');
 const categories=category?C.orderValues('category',[...facets.category.keys()],facets.category,category)
   .filter(v=>!category.hideEmpty||facets.category.get(v)||f.category.includes(v)):[];
 return html`<h1>Каталог</h1>
  <form action="/app/shop" role="search" class="iam-search">
   <div class="iam-search-bar">
    <div class="iam-query">
      <input type="search" name="q" list="iam-suggest" autocomplete="off" value="${f.q}" maxlength="100"
        placeholder="Название или артикул" aria-label="Название или артикул">
      <datalist id="iam-suggest"></datalist><button class="btn">Найти</button>
    </div>
    ${categories.length>0&&html`<nav class="iam-categories" aria-label="Категории">${categories.map(v=>{
      const current=f.category.includes(v);
      return html`<a href="${queryWithout({...f,category:current?[]:[v],p:1})}" ${current?'aria-current=true':''}>${C.CATEGORIES[v]||v}</a>`;
    })}</nav>`}
    <button type="button" class="btn ghost" data-filter-open hidden aria-controls="shop-filter">Фильтры и сортировка</button>
   </div>
   <dialog open id="shop-filter" aria-label="Фильтры и сортировка">
    <div class="iam-filter-title"><strong>Фильтры и сортировка</strong>
     <button type="button" class="link" data-filter-close hidden aria-label="Закрыть фильтры">×</button></div>
    <div class="iam-options">
     <label>Порядок<select name="sort">${sorts.map(([k,v])=>html`<option value="${k}" ${f.sort===k&&'selected'}>${v}</option>`)}</select></label>
     ${config.map(cfg=>html`${cfg.key==='pack'&&weight(f,stops)}${group(f,facets,cfg)}`)}
     ${ranges.map(([key,label])=>html`<label>${label}<input type="number" step="any" min="0" name="${key}" value="${f[key]||''}"></label>`)}
    </div>
    <div class="iam-filter-actions">
     <button class="btn" aria-live="polite" data-filter-apply>Показать · ${n}</button>
     <a href="/app/shop" data-filter-clear>Сбросить всё</a>
    </div>
   </dialog>
  </form>
  <script src="/v2ShopFilters.js" defer></script>`;
};
