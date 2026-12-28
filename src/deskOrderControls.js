const {html,rub}=require('./html');
const {getOptions,names,sorts,defaultSort}=require('./deskOrderFilters');

function label(n) {
  const end=n%100>10&&n%100<15?'ов':n%10===1?'':n%10>=2&&n%10<=4?'а':'ов';
  return n+' заказ'+end;
}
function controls(base,data,search){
 const {team,subject,q,view='open',counts={},extra:f={},facets={},managers=[],viewerId}=data;
 const n=counts[view]||0;
 const options=getOptions(managers,Object.keys(facets.route||{}).filter(x=>x!=='__none').sort((a,b)=>a.localeCompare(b,'ru')),team,base==='/admin/desk');
 const url=(extra,v=view)=>base+search({team,subject,q,extra,view:v});
 const active=!['open','all'].includes(view);
 const section=(title,body,open=false,count)=>html`<details ${open&&'open'}>
    <summary>${title}${count!==undefined&&html`<b>${count||''}</b>`}</summary>${body}</details>`;
 const chips=[];
 const chip=(name,patch,v=view)=>chips.push(html`<a href="${url({...f,...patch},v)}">${name} <span aria-hidden="true">×</span></a>`);
 if(active)chip(data.filters[view],{},'open');
 if(view==='all'&&!f.stage)chip('Включая завершённые',{},'open');
 const groups={};
 for(const [key,name] of Object.entries(names)){
   if(!options[key])continue;
   const picks=f[key]||[],dict={...options[key]};
   if(key==='pay')Object.assign(dict,data.paymentLabels);
   for(const v of picks){
     if(!Object.hasOwn(dict,v)){
       const value=key==='route'?v:key==='pay'?'Другой способ оплаты':'Сотрудник № '+v;
       Object.defineProperty(dict,v,{value,enumerable:true});
     }
     const title=['manager','owner','author','delivery','check','settlement'].includes(key)?name+' · '+dict[v]:dict[v];
     const next=picks.filter(item=>item!==v);
     chip(title,{[key]:next});
   }
   const items=Object.entries(dict);
   const fields=html`${items.length>9&&html`<input type="search" class="dq-lookup" aria-label="Поиск в группе ${name}" placeholder="Найти в списке">`}
     ${items.map(([id,text])=>html`<label class="dq-choice"><input type="checkbox" name="${key}" value="${id}" ${picks.includes(id)&&'checked'}>
       <span>${text}</span><small>${facets[key]?.[id]||0}</small></label>`)}`;
   groups[key]=section(name,fields,key==='stage'||key==='wh'||!!picks.length,picks.length);
 }
 function range(a,b,title){
   const amount=a==='min', type=amount?'number':'date';
   if(f[a]||f[b]){
     const format=v=>amount?rub(+v):v.split('-').reverse().join('.');
     chip(title+(f[a]?' от '+format(f[a]):'')+(f[b]?' до '+format(f[b]):''),{[a]:'',[b]:''});
   }
   return html`<div class="dq-range">${[a,b].map((k,i)=>html`<label>${i?'До':'От'}
     <input type="${type}" name="${k}" value="${f[k]||''}" ${amount&&html`min="0" max="9999999999.99" step="0.01" inputmode="decimal"`}></label>`)}</div>`;
 }
 if(f.day==='none')chip('Без даты',{day:''});
 const date=section('Дата доставки или выдачи',html`<div class="dq-days">
   ${Object.entries({today:'Сегодня',tomorrow:'Завтра',none:'Без даты','':'Любая'}).map(([v,s])=>html`<label><input type="radio" name="day" value="${v}" ${(f.day||'')===v&&'checked'}><span>${s}</span></label>`)}
 </div>${range('from','to','Доставка')}`,true);
 const created=section('Дата оформления',range('start','end','Создан'),!!(f.start||f.end));
 const amount=section('Сумма заказа, ₽',range('min','max','Сумма'),!!(f.min||f.max));
 const quick=(key,text,on,patch,v=view)=>html`<a href="${url({...f,...patch},v)}" aria-current="${on?'true':'false'}">${text} <b>${counts[key]||0}</b></a>`;
 const removeClosed=f.stage?.filter(k=>!['cancelled','delivered'].includes(k));
 return html`<link href="/deskOrderFilters.css?v=1" rel="stylesheet">
 <link href="/deskSavedViews.css?v=1" rel="stylesheet">
 <script src="/deskOrderFilters.js?v=2" defer></script><script src="/deskSavedViews.js?v=2" defer></script>
 <form action="${base}" method="get" class="dq-form" autocomplete="off">
  ${team&&html`<input type="hidden" name="team" value="1">`}
  ${subject&&html`<input type="hidden" name="subject" value="${subject}">`}
  <div class="dq-bar">
   <div class="dq-search">
    <input type="search" name="q" value="${q}" maxlength="160" placeholder="№, имя, питомник, телефон" aria-label="Поиск заказа" title="Введите часть имени или названия питомника, от трёх цифр телефона либо номер заказа. Добавьте № перед номером сайта или последними цифрами номера 1С, чтобы искать только по заказу.">
    <button class="ds-btn">Найти</button>
   </div>
   <button type="button" class="dq-open" aria-haspopup="dialog" hidden>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h3m6 0h9M3 17h9m6 0h3"/><circle cx="9" cy="7" r="2.7"/><circle cx="15" cy="17" r="2.7"/></svg>
    Фильтры ${chips.length>0&&html`<b>${chips.length}</b>`}</button>
   <label class="dq-sort"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 3v18m-4-4 4 4 4-4M17 21V3m-4 4 4-4 4 4"/></svg>
    <select name="sort" data-default="${defaultSort}" aria-label="Сортировка заказов">${Object.entries(sorts).map(([v,[s]])=>html`<option value="${v}" ${(f.sort||defaultSort)===v&&'selected'}>${s}</option>`)}</select>
   </label>
  </div>
  <div class="dq-quick">
    ${quick('open','В работе',view==='open',{stage:removeClosed},view==='open'?'all':'open')}
    ${['today','tomorrow'].map(k=>quick(k,k==='today'?'Сегодня':'Завтра',f.day===k,{day:f.day===k?'':k,from:'',to:''}))}
    ${quick('attention','Проверить',!!f.attention,{attention:f.attention?'':'1'})}
  </div>
  ${(chips.length||f.day||f.attention||q||f.sort)&&html`<div class="dq-chips">${chips}
    <a class="dq-clear" href="${base+search({team,subject})}">Сбросить всё</a></div>`}
  <details class="dq-fallback"><summary>Фильтры</summary>
   <div class="dq-panel">
    <div class="dq-title"><h2 id="dq-title">Фильтры</h2><button type="button" class="dq-close" aria-label="Закрыть фильтры">×</button></div>
    <div class="dq-scroll">
      ${date}${groups.wh}
      <label class="dq-scope">Показывать
        <select name="view"><option value="open" ${view==='open'&&'selected'}>В работе</option>
         <option value="all" ${view==='all'&&'selected'}>Все · ${counts.all||0}</option>
         ${active&&html`<option value="${view}" selected>${data.filters[view]}</option>`}
        </select>
      </label>
      <label class="dq-choice"><input type="checkbox" name="attention" value="1" ${f.attention&&'checked'}>Только требующие проверки</label>
      ${Object.entries(groups).filter(([k])=>k!=='wh').map(([,g])=>g)}${created}${amount}
    </div>
    <div class="dq-footer"><button type="button" class="dq-reset">Сбросить</button>
      <button class="ds-btn dq-apply" aria-live="polite">Показать ${label(n)}</button></div>
   </div>
  </details>
 </form>
 <div class="dq-result"><div><strong>${label(n)}</strong><small>На сумму ${rub(data.totalAmount)}${subject&&data.archiveCount?' · без архива 1С':''}</small></div>
   ${viewerId&&html`<div data-saved-views="${viewerId}" data-base="${base}" data-query="${search({team,view,extra:f})}"></div>`}
 </div>`;
}
module.exports=controls;
