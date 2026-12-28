'use strict';
(()=>{
 const panel=document.getElementById('shop-filter');
 if(!panel?.showModal)return;
 const form=panel.closest('form'),shop=form.closest('.iam-shop');
 const open=form.querySelector('[data-filter-open]'),close=form.querySelector('[data-filter-close]');
 const results=shop.querySelector('.iam-results');
 const mobile=matchMedia('(max-width: 860px)');
 const countLabel=panel.querySelector('[data-filter-apply]');
 const catalogue=()=>{
   const url=new URL(form.action);
   for(const [key,value] of new FormData(form))if(value)url.searchParams.append(key,value);
   return url;
 };
 let timer,pending;
 function stop(){
   clearTimeout(timer);
   pending?.abort();
   results.removeAttribute('aria-busy');
 }
 function searchBrand(input){
   const q=input.value.toLocaleLowerCase('ru').trim();
   const group=input.closest('fieldset');
   for(const row of group.querySelectorAll('label'))row.hidden=!row.textContent.toLocaleLowerCase('ru').includes(q);
   const more=group.querySelector('details');
   if(more)more.open=!!q||!!more.querySelector(':checked');
 }
 function discard(){
   stop();
   if(panel.open)panel.close();
   for(const field of panel.querySelectorAll('input,select')){
     if(field.type==='checkbox')field.checked=field.defaultChecked;
     else if(field.tagName==='SELECT')field.selectedIndex=[...field.options].findIndex(x=>x.defaultSelected);
     else field.value=field.defaultValue;
     if(field.hasAttribute('data-brand-search'))searchBrand(field);
   }
   countLabel.textContent='Показать · '+results.querySelector('.muted').textContent.split('·').at(-1).trim();
 }
 function mode(){
   if(panel.matches(':modal')&&history.state?.filtersOpen)history.back();
   discard();
   open.hidden=close.hidden=!mobile.matches;
   if(!mobile.matches)panel.show();
 }
 mode();
 mobile.addEventListener('change',mode);
 open.addEventListener('click',()=>{
   history.pushState({...history.state,filtersOpen:true},'',location.href);
   panel.showModal();
 });
 close.addEventListener('click',()=>history.back());
 panel.addEventListener('cancel',event=>{event.preventDefault();history.back();});
 addEventListener('popstate',()=>{
   if(!mobile.matches)return;
   if(history.state?.filtersOpen&&!panel.open)panel.showModal();
   else if(!history.state?.filtersOpen)discard();
 });
 results.addEventListener('click',event=>{
   if(mobile.matches&&event.target.closest('a[href="#shop-filter"]')){
     event.preventDefault();
     open.click();
   }
 });
 form.addEventListener('submit',event=>{
   stop();
   if(panel.matches(':modal')){
     event.preventDefault();
     location.replace(catalogue());
   }
 });

 // Keep the accessible form and the tile grid in place. Only the response
 // matching the latest filter values and the same membership is applicable.
 function render(data,url){
   const root=data.querySelector('.iam-shop');
   if(!root||['kind','context','epoch','revision','status','cartVersion'].some(k=>root.dataset[k]!==shop.dataset[k]))
     return location.replace(url);
   const grid=results.querySelector('.iam-tiles'),fresh=root.querySelector('.iam-results .iam-tiles');
   grid.replaceChildren(...fresh.children);
   while(grid.nextElementSibling)grid.nextElementSibling.remove();
   while(fresh.nextElementSibling)results.append(fresh.nextElementSibling);
   results.querySelector('.muted').textContent=root.querySelector('.iam-results .muted').textContent;
   const nav=form.querySelector('.iam-categories'),nextNav=root.querySelector('.iam-categories');
   if(nav&&nextNav)nav.replaceWith(nextNav);
   else if(nav)nav.remove();
   else if(nextNav)open.before(nextNav);
   const options=panel.querySelector('.iam-options');
   const focus=document.activeElement;
   const brand=options.querySelector('[data-brand-search]')?.value;
   const expanded=[...options.querySelectorAll('details[open]')].map(d=>d.closest('fieldset').dataset.option);
   const top=panel.scrollTop;
   options.replaceChildren(...root.querySelector('.iam-options').children);
   for(const group of options.querySelectorAll('fieldset[data-option]')){
     if(expanded.includes(group.dataset.option)&&group.querySelector('details'))group.querySelector('details').open=true;
   }
   const input=options.querySelector('[data-brand-search]');
   if(input&&brand){input.value=brand;searchBrand(input);}
   const replacement=[...options.querySelectorAll('input,select')].find(x=>
     focus&&x.name===focus.name&&x.value===focus.value&&x.dataset.bound===focus.dataset?.bound);
   if(!focus.isConnected)replacement?.focus({preventScroll:true});
   panel.scrollTop=top;
   countLabel.textContent=root.querySelector('[data-filter-apply]').textContent;
   history.replaceState(history.state,'',url);
 }
 async function update(){
   if(!form.checkValidity())return;
   pending=new AbortController();
   const {signal}=pending;
   const url=catalogue();
   const countOnly=mobile.matches;
   if(countOnly)url.pathname+='/count';else results.setAttribute('aria-busy','true');
   try{
     const response=await fetch(url,{signal,cache:'no-store'});
     if(!response.ok||response.redirected)throw Error();
     if(countOnly){
       const {label}=await response.json();
       if(!signal.aborted)countLabel.textContent='Показать · '+label;
     }else{
       const data=new DOMParser().parseFromString(await response.text(),'text/html');
       if(!signal.aborted)render(data,url);
     }
   }catch{
     if(signal.aborted)return;
     if(countOnly)countLabel.textContent='Показать товары';
     else location.assign(url);
   }finally{if(!signal.aborted)results.removeAttribute('aria-busy');}
 }
 function refresh(delay=0){
   stop();
   if(mobile.matches)countLabel.textContent='Считаем…';
   timer=setTimeout(update,delay);
 }
 function bounds(field){
   const group=field.closest('[data-weights]');
   if(!group)return;
   const stops=group.dataset.weights.split(',').map(Number);
   const key=field.dataset.bound||field.name,other=key==='wmin'?'wmax':'wmin';
   const slider=group.querySelector('[data-bound="'+key+'"]');
   if(!slider)return;
   if(field.type==='range'){
     const n=stops[field.valueAsNumber];
     form.elements[key].value=n;
     const limit=form.elements[other];
     if(limit.value&&(key==='wmin'?n>+limit.value:n<+limit.value)){
       limit.value=n;
       bounds(limit);
     }
   }else{
     const n=field.valueAsNumber;
     const index=key==='wmin'?stops.findIndex(x=>x>=n):stops.findLastIndex(x=>x<=n);
     slider.value=Number.isNaN(n)?slider.defaultValue:index<0?(key==='wmin'?stops.length-1:0):index;
   }
   slider.setAttribute('aria-valuetext',stops[slider.valueAsNumber]+' г');
 }
 panel.addEventListener('input',event=>{
   const field=event.target;
   if(field.hasAttribute('data-brand-search'))return searchBrand(field);
   if(['range','number'].includes(field.type)){bounds(field);refresh(260);}
 });
 panel.addEventListener('change',event=>{
   if(!event.target.hasAttribute('data-brand-search'))refresh();
 });
 panel.querySelector('[data-filter-clear]').addEventListener('click',event=>{
   event.preventDefault();
   for(const input of panel.querySelectorAll('input')){
     if(input.type==='checkbox')input.checked=false;
     else if(input.type!=='range')input.value='';
     if(input.hasAttribute('data-brand-search'))searchBrand(input);
     if(input.type==='range')input.value=input.dataset.bound==='wmin'?input.min:input.max;
   }
   form.elements.sort.value='popular';
   refresh();
 });
})();
