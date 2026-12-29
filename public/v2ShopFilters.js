'use strict';
(()=>{
 const input=document.querySelector('.v2-search-head input[name=q]');
 if(!input)return;
 const shop=input.closest('.iam-shop'),box=document.getElementById('sugg');
 const desktopHint=input.placeholder,compact=matchMedia('(max-width: 550px)');
 const placeholder=()=>{input.placeholder=compact.matches?(innerWidth<360?'Что ищете?':'Название или артикул'):desktopHint;};
 placeholder();
 compact.addEventListener('change',placeholder);
 const sameRole=(data,scope)=>['kind','status','revision','epoch','context'].every(k=>
    scope.dataset[k]===undefined||String(data[k])===scope.dataset[k]);
 const panel=document.getElementById('shop-filter');
 const form=panel?.querySelector('#ff');
 const request=()=>{
   const params=new URLSearchParams();
   if(form)for(const [key,value] of new FormData(form))if(value)params.append(key,value);
   return params;
 };
 // Keep manually selected filters. A new search replaces the previous automatic interpretation.
 input.form.addEventListener('formdata',event=>{
   const settings=request();
   if(!settings.has('qs'))for(const [k,v] of settings)if(!['q','sort'].includes(k))event.formData.append(k,v);
 });
 const el=(tag,cls,text)=>{
   const node=document.createElement(tag);
   node.className=cls;
   if(text!=null)node.textContent=text;
   return node;
 };
 let active=-1,suggestTimer,hints;
 function hide(){
   clearTimeout(suggestTimer);
   hints?.abort();
   active=-1;
   box.hidden=true;
   box.replaceChildren();
   input.setAttribute('aria-expanded','false');
   input.removeAttribute('aria-activedescendant');
 }
 function renderHints(data){
   const scope=shop||input.closest('.v2-search-head');
   if(!sameRole(data,scope))return location.reload();
   const icons={fix:'✎',smart:'⚲',brand:'★',category:'▦',taste:'•',age:'•'};
   let n=0;
   function option(href,cls){
     const a=el('a','sg sg-'+cls);
     a.id='sg'+n++;
     a.setAttribute('role','option');
     a.href=href;
     box.append(a);
     return a;
   }
   for(const item of data.items){
     const row=option(item.href,item.type);
     const label=el('span','sg-t',(item.type==='fix'?'Возможно, вы искали ':'')+item.label);
     row.append(el('span','sg-ic',icons[item.type]||''),label);
     if(item.hint)label.append(el('small','',item.hint));
     if(item.count!=null)row.append(el('em','',item.count));
   }
   if(data.products.length)box.append(el('div','sg-h','Товары'));
   for(const p of data.products){
     const row=option(p.href,'prod'),pic=el('span','sg-img'),name=el('span','sg-t');
     if(p.image){
       const img=document.createElement('img');
       img.alt='';img.src=p.image;img.loading='lazy';pic.append(img);
     }
     name.append(el('span','sg-name',p.label),el('small','',[p.pack,p.sku&&'Арт. '+p.sku,p.stockLabel].filter(Boolean).join(' · ')));
     row.append(pic,name);
     if(p.price>0&&scope.dataset.status==='approved')row.append(el('b','sg-p',Number(p.price).toLocaleString('ru-RU')+' ₽'));
   }
   if(!n)box.append(el('div','sg-empty','Ничего не нашлось — попробуйте другое слово'));
   else if(data.allHref)option(data.allHref,'all').append('Все результаты ',el('em','',data.total));
   box.hidden=false;
   input.setAttribute('aria-expanded','true');
 }
 function ask(){
   hide();
   const q=input.value.trim();
   if(q.length<2)return;
   suggestTimer=setTimeout(async()=>{
     hints=new AbortController();
     const {signal}=hints;
     const params=new URLSearchParams(new FormData(input.form));
     try{
       const response=await fetch('/app/shop/suggest?'+params,{signal,cache:'no-store'});
       if(!response.ok||response.redirected)return;
       const data=await response.json();
       if(!signal.aborted&&document.activeElement===input&&input.value.trim()===q)renderHints(data);
     }catch{ /* The ordinary search form stays available. */ }
   },150);
 }
 input.addEventListener('input',ask);
 input.addEventListener('focus',ask);
 input.addEventListener('keydown',e=>{
   if(box.hidden)return;
   const rows=box.querySelectorAll('a[role=option]');
   if(e.key==='Escape'){e.preventDefault();hide();}
   if(!rows.length)return;
   if(e.key==='Enter'&&active>=0){e.preventDefault();location.assign(rows[active].href);}
   if(!['ArrowUp','ArrowDown'].includes(e.key))return;
   e.preventDefault();
   active=((active<0&&e.key==='ArrowUp'?0:active)+(e.key==='ArrowUp'?-1:1)+rows.length)%rows.length;
   rows.forEach((row,i)=>{
     row.classList.toggle('on',i===active);
     row.setAttribute('aria-selected',String(i===active));
   });
   input.setAttribute('aria-activedescendant',rows[active].id);
   rows[active].scrollIntoView({block:'nearest'});
 });
 box.addEventListener('mousedown',e=>e.preventDefault());
 document.addEventListener('click',e=>{if(!input.form.contains(e.target))hide();});
 input.form.addEventListener('focusout',e=>{if(!input.form.contains(e.relatedTarget))setTimeout(()=>{
   if(!input.form.contains(document.activeElement))hide();
 },160);});
 document.addEventListener('visibilitychange',hide);
 if(!form||!panel.showModal||!shop)return;

 const results=shop.querySelector('.iam-results');
 const mobile=matchMedia('(max-width: 900px)');
 const apply=panel.querySelector('[data-filter-apply]'),close=panel.querySelector('[data-filter-close]');
 const opener=()=>results.querySelector('[data-filter-open]');
 const catalogue=()=>{
   const url=new URL(form.action);
   url.search=request().toString();
   return url;
 };
 let timer,pending;
 function stop(){
   clearTimeout(timer);
   pending?.abort();
   results.removeAttribute('aria-busy');
 }
 function searchBrand(field){
   const norm=s=>s.toLowerCase().replace(/ё/g,'е').replace(/[\s-]+/g,'');
   const q=norm(field.value),group=field.closest('.fgroup');
   let found=false;
   for(const box of group.querySelectorAll('[name=brand]')){
     const match=norm(box.value).includes(q);
     box.closest('label').hidden=!match;
     if(match)found=true;
   }
   group.querySelector('.brand-empty').hidden=found;
   const more=group.querySelector('details');
   if(!more)return;
   if(q){
     if(!more.dataset.wasOpen)more.dataset.wasOpen=String(more.open);
     more.open=true;
   }else if(more.dataset.wasOpen){
     more.open=more.dataset.wasOpen==='true'||!!more.querySelector(':checked');
     delete more.dataset.wasOpen;
   }
 }
 function initFilters(){
   const brand=form.querySelector('[data-brand-search]');
   if(brand)brand.hidden=false;
   for(const track of form.querySelectorAll('.ws-track')){
     const group=track.closest('[data-weights]');
     const stops=group.dataset.weights.split(',').map(Number),last=stops.length-1;
     const lo=track.querySelector('.ws-a'),hi=track.querySelector('.ws-b'),fill=track.querySelector('.ws-fill');
     const min=form.elements.wmin,max=form.elements.wmax;
     const fmt=n=>String(n<1000?n:n/1000).replace('.',',')+(n<1000?' г':' кг');
     function draw(changed){
       if(+lo.value>+hi.value){
         if(changed===lo)lo.value=hi.value;else hi.value=lo.value;
       }
       const a=+lo.value,b=+hi.value;
       group.querySelector('.ws-lo').textContent=fmt(stops[a]);
       group.querySelector('.ws-hi').textContent=fmt(stops[b]);
       fill.style.left='calc(12px + (100% - 24px) * '+a/last+')';
       fill.style.right='calc(12px + (100% - 24px) * '+(1-b/last)+')';
       lo.setAttribute('aria-valuetext',fmt(stops[a]));
       hi.setAttribute('aria-valuetext',fmt(stops[b]));
       if(changed){
         min.value=a===0&&a!==b?'':stops[a];
         max.value=b===last&&a!==b?'':stops[b];
       }
     }
     draw();
     group.addEventListener('input',e=>{
       if(e.target.type==='range')draw(e.target);
       else{
         const a=stops.findIndex(n=>n>=+min.value);
         lo.value=a<0?last:a;
         hi.value=max.value?Math.max(0,stops.findLastIndex(n=>n<=+max.value)):last;
         draw();
       }
     },true);
     const index=e=>{
       const r=track.getBoundingClientRect();
       return Math.round(Math.min(1,Math.max(0,(e.clientX-r.left-12)/(r.width-24)))*last);
     };
     let drag;
     track.addEventListener('pointerdown',e=>{
       const i=index(e),a=+lo.value,b=+hi.value;
       drag=Math.abs(i-a)<Math.abs(i-b)||(a===b&&i<a)?lo:hi;
       track.setPointerCapture(e.pointerId);
       drag.focus({preventScroll:true});
       drag.value=i;
       draw(drag);
       e.preventDefault();
     });
     track.addEventListener('pointermove',e=>{
       if(!drag)return;
       const i=index(e);
       if(lo.value===hi.value&&i!==+lo.value)drag=i<+lo.value?lo:hi;
       drag.value=i;
       draw(drag);
     });
     const end=()=>{if(drag){drag=null;refresh();}};
     track.addEventListener('lostpointercapture',end);
   }
 }
 function discard(){
   stop();
   if(panel.open)panel.close();
   form.reset();
   const brand=form.querySelector('[data-brand-search]');
   if(brand)searchBrand(brand);
   form.querySelector('[name=wmin]')?.dispatchEvent(new Event('input'));
   apply.textContent='Показать '+results.querySelector('.found').textContent;
   apply.disabled=false;
 }
 function mode(){
   if(panel.matches(':modal')&&history.state?.filtersOpen)history.back();
   discard();
   opener().hidden=close.hidden=!mobile.matches;
   if(!mobile.matches)panel.open=true;
 }
 initFilters();
 mode();
 mobile.addEventListener('change',mode);
 close.addEventListener('click',()=>history.back());
 panel.addEventListener('cancel',e=>{e.preventDefault();history.back();});
 addEventListener('popstate',()=>{
   if(!mobile.matches)return;
   if(history.state?.filtersOpen&&!panel.open)panel.showModal();
   else if(!history.state?.filtersOpen)discard();
 });
 results.addEventListener('click',e=>{
   if(!mobile.matches||!e.target.closest('[data-filter-open],a[href="#shop-filter"]'))return;
   e.preventDefault();
   history.pushState({...history.state,filtersOpen:true},'',location.href);
   panel.showModal();
   close.focus();
 });
 form.addEventListener('submit',e=>{
   stop();
   e.preventDefault();
   if(panel.matches(':modal'))location.replace(catalogue());
   else location.assign(catalogue());
 });
 results.addEventListener('change',e=>{
   if(e.target.matches('select[form=ff]')){
     stop();
     location.assign(catalogue());
   }
 });
 function render(data,url){
   const root=data.querySelector('.iam-shop');
   if(!root||!sameRole(root.dataset,shop)||root.dataset.cartVersion!==shop.dataset.cartVersion)return location.replace(url);
   const grid=results.querySelector('.iam-tiles'),fresh=root.querySelector('.iam-results .iam-tiles');
   if(!grid||!fresh)return location.replace(url);
   grid.replaceChildren(...fresh.children);
   while(grid.nextElementSibling)grid.nextElementSibling.remove();
   while(fresh.nextElementSibling)results.append(fresh.nextElementSibling);
   results.querySelector('.v2-toolbar').replaceWith(root.querySelector('.v2-toolbar'));
   const focus=document.activeElement;
   const brand=form.querySelector('[data-brand-search]')?.value;
   const expanded=[...form.querySelectorAll('details[open]')].map(d=>d.closest('fieldset').dataset.option);
   form.replaceChildren(...root.querySelector('#ff').children);
   initFilters();
   for(const group of form.querySelectorAll('fieldset[data-option]')){
     if(expanded.includes(group.dataset.option)&&group.querySelector('details'))group.querySelector('details').open=true;
   }
   const field=form.querySelector('[data-brand-search]');
   if(field&&brand){field.value=brand;searchBrand(field);}
   if(focus&&!focus.isConnected){
     const replacement=[...form.querySelectorAll('input,select')].find(x=>
       x.name===focus.name&&x.value===focus.value&&x.dataset.bound===focus.dataset?.bound);
     replacement?.focus({preventScroll:true});
   }
   apply.textContent=root.querySelector('[data-filter-apply]').textContent;
   history.replaceState(history.state,'',url);
   document.dispatchEvent(new Event('catalog:updated'));
 }
 async function update(){
   if(!form.checkValidity())return;
   pending=new AbortController();
   const {signal}=pending;
   const url=catalogue(),countOnly=mobile.matches;
   if(countOnly)url.pathname+='/count';else results.setAttribute('aria-busy','true');
   try{
     const response=await fetch(url,{signal,cache:'no-store'});
     if(!response.ok||response.redirected)throw Error();
     if(countOnly){
       const {label,n}=await response.json();
       if(!signal.aborted){
         apply.textContent=n?'Показать '+label:'Ничего не найдено';
         apply.disabled=!n;
       }
     }else{
       const data=new DOMParser().parseFromString(await response.text(),'text/html');
       if(!signal.aborted)render(data,url);
     }
   }catch{
     if(signal.aborted)return;
     if(countOnly)apply.textContent='Показать товары';
     else location.assign(url);
   }finally{if(!signal.aborted)results.removeAttribute('aria-busy');}
 }
 function refresh(delay=0){
   stop();
   if(mobile.matches){apply.textContent='Считаем…';apply.disabled=false;}
   timer=setTimeout(update,delay);
 }
 form.addEventListener('keydown',e=>{
   if(!e.target.hasAttribute('data-brand-search'))return;
   if(e.key==='Enter')e.preventDefault();
   if(e.key==='Escape'&&e.target.value){e.preventDefault();e.target.value='';searchBrand(e.target);}
 });
 form.addEventListener('input',e=>{
   if(e.target.hasAttribute('data-brand-search'))return searchBrand(e.target);
   if(['range','number'].includes(e.target.type))refresh(420);
 });
 form.addEventListener('change',e=>{
   if(!e.target.hasAttribute('data-brand-search'))refresh(e.target.type==='range'?320:0);
 });
 panel.querySelector('[data-filter-clear]').addEventListener('click',e=>{
   if(!mobile.matches)return;
   e.preventDefault();
   for(const field of form.querySelectorAll('input:not([type=hidden])')){
     if(field.type==='checkbox')field.checked=false;
     else if(field.type!=='range')field.value='';
     if(field.hasAttribute('data-brand-search'))searchBrand(field);
   }
   form.querySelector('[name=wmin]')?.dispatchEvent(new Event('input'));
   refresh();
 });
})();
