'use strict';
// The server authorises the scope and filters the entire visible history.
// Keep the query in this tab, never in a URL or a shared browser preference.
(()=>{
 const root=document.querySelector('section.sl');
 if(!root)return;
 const find=s=>root.querySelector(s),all=s=>Array.from(root.querySelectorAll(s));
 const form=()=>find('form'),input=()=>find('[name=q]'),dialog=()=>find('dialog');
 const key='ll-list-'+root.dataset.kind;
 const short=matchMedia('(max-width:720px)');
 let request,timer,counter,delay,serial=0,leaving=false;
 function placeholder(){
   input().placeholder=short.matches?(root.dataset.kind==='clients'?'Имя, телефон, питомник, № заказа':'№ заказа, клиент, адрес'):input().getAttribute('aria-label');
 }
 short.addEventListener('change',placeholder);placeholder();
 function fields(){
   const values=Object.fromEntries(new FormData(form()));
   delete values.token;
   return {...values,page:form().dataset.page};
 }
 // Compare against the actual rendered results. While typing, the search
 // input stays mounted, so its defaultValue is not a successful request.
 function searchKey({q,scope,sort,tab,filters}){
   const normalized=Object.entries(JSON.parse(filters)).sort(([a],[b])=>a.localeCompare(b))
     .map(([k,v])=>[k,Array.isArray(v)?v.sort():v]);
   return JSON.stringify([q.trim(),scope,sort,tab,normalized]);
 }
 let shown=searchKey(fields());
 document.addEventListener('submit',e=>{
   if(e.target.matches('form[action="/logout"],form[action="/preview"]')){
     leaving=true;
     try{sessionStorage.removeItem('ll-list-orders');sessionStorage.removeItem('ll-list-clients')}catch{}
   }
 });
 function save(){
   if(leaving)return;
   try{sessionStorage.setItem(key,JSON.stringify({k:root.dataset.key,at:Date.now(),args:fields(),y:scrollY}))}catch{}
 }
 function stop(){
   clearTimeout(timer);request?.abort();serial++;
   root.removeAttribute('aria-busy');
 }
 function draft(){
   const result={};
   for(const c of all('input[data-key]:checked'))(result[c.dataset.key]??=[]).push(c.value);
   for(const d of all('[data-date]'))if(d.value)result[d.dataset.date]=d.value;
   return result;
 }
 function send(args,signal){
   const body=new URLSearchParams({...args,token:form().elements.token.value});
   return fetch(form().action,{method:'POST',body,signal,credentials:'same-origin',redirect:'error'});
 }
 function error(text){
   let box=find('[data-error]');
   if(!box){
     box=document.createElement('p');box.setAttribute('role','alert');box.dataset.error='';
     find('.sl-tools').after(box);
   }
   box.textContent=text;
 }
 async function load(patch={},y){
   stop();const current=serial;
   const args={...fields(),page:'1',...patch};
   request=new AbortController();
   root.setAttribute('aria-busy','true');
   try{
     const response=await send(args,request.signal);
     if(!response.ok)throw Error(response.status);
     const doc=new DOMParser().parseFromString(await response.text(),'text/html');
     const next=doc.querySelector('section.sl');
     if(current!==serial)return;
     if(next?.dataset.key!==root.dataset.key||next.dataset.kind!==root.dataset.kind)throw Error('session');
     const active=document.activeElement,typing=active===input();
     const focus=active?.name==='sort'||active?.name==='scope'?'[name='+active.name+']':
       active?.name==='pick'?'.sl-tabs [aria-pressed=true]':active?.matches('.sl-filters')?'.sl-filters':null;
     // The input stays mounted while typing so the mobile keyboard, caret
     // and IME composition are not reset by a response.
     if(typing&&patch.q===undefined){
       const search=find('.sl-search');
       search.querySelector('[data-empty]').hidden=!input().value;
       const tools=find('.sl-tools'),newTools=next.querySelector('.sl-tools');
       for(const part of ['.sl-filters','.sl-sort'])tools.querySelector(part).replaceWith(newTools.querySelector(part));
       for(const part of ['.sl-heading','.sl-tabs','dialog'])find(part).replaceWith(next.querySelector(part));
       for(const part of ['filters','tab'])form().elements[part].value=next.querySelector('[name='+part+']').value;
       form().dataset.page=next.querySelector('form').dataset.page;
       while(tools.nextSibling)tools.nextSibling.remove();
       while(newTools.nextSibling)tools.parentNode.append(newTools.nextSibling);
     }else{
       root.replaceChildren(...next.childNodes);
       placeholder();
       if(focus)find(focus)?.focus({preventScroll:true});
     }
     shown=searchKey(fields());
     if(y!=null){
       // Wait for the restored list's line heights before scrolling near
       // the bottom, where a shorter fallback layout would clamp y.
       await document.fonts?.ready;
       if(current!==serial)return;
       scrollTo(0,y);
     }
     save();
   }catch(e){
     if(current===serial&&e.name!=='AbortError')error('Не удалось обновить список. Проверьте условия и повторите поиск.');
   }finally{if(current===serial)root.removeAttribute('aria-busy')}
 }
 function recount(){
   const apply=find('[data-apply]'),f=draft();
   clearTimeout(delay);counter?.abort();
   all('[data-date]').forEach(el=>{
     el.nextElementSibling.textContent=el.value?el.value.split('-').reverse().join('.'):'дд.мм.гггг';
   });
   all('[data-day]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.day===f.due)));
   apply.disabled=true;
   if(f.from&&f.to&&f.from>f.to){apply.textContent='Проверьте даты';return}
   const args={...fields(),page:'1',filters:JSON.stringify(f),preview:'count'};
   if(searchKey(args)===shown){
     const total=Number(find('.sl-count').dataset.total);
     apply.disabled=!total;
     apply.textContent=total?'Показать · '+total:'Нет совпадений';
     return;
   }
   apply.textContent='Считаем…';
   const ac=counter=new AbortController();
   delay=setTimeout(async()=>{
    try{
     const response=await send(args,ac.signal);
     if(!response.ok)throw Error();
     const {total}=await response.json();
     if(ac.signal.aborted)return;
     apply.disabled=total===0;
     apply.textContent=total?'Показать · '+total:'Нет совпадений';
    }catch{if(!ac.signal.aborted){apply.textContent='Показать';apply.disabled=false}}
   },160);
 }
 root.addEventListener('input',e=>{
   const el=e.target;
   if(el===input()){
     stop();find('[data-empty]').hidden=!el.value;
     if(!e.isComposing)timer=setTimeout(()=>load(),300);
   }else if(el.matches('.sl-find')){
     const word=el.value.trim().toLocaleLowerCase('ru');
     for(const label of el.nextElementSibling.querySelectorAll('label'))
       label.hidden=!label.textContent.toLocaleLowerCase('ru').includes(word);
   }else if(el.matches('[data-key],[data-date]'))recount();
 });
 root.addEventListener('change',e=>{
   if(e.target.matches('select'))load();
 });
 root.addEventListener('submit',e=>{
   e.preventDefault();
   if(dialog().open){if(!find('[data-apply]').disabled)find('[data-apply]').click();return}
   const b=e.submitter;
   if(b?.name==='page')load({page:b.value},0);
   else if(b?.name==='pick')load({tab:b.value});
   else load();
 });
 root.addEventListener('keydown',e=>{
   if(e.key==='Enter'&&!e.isComposing&&(e.target===input()||e.target.matches('.sl-find'))){
     e.preventDefault();if(e.target===input()){input().blur();load()}
   }
 });
 root.addEventListener('click',e=>{
   if(e.target.closest('a')){save();return}
   const b=e.target.closest('button'),d=dialog();
   if(e.target===d){
     const r=d.getBoundingClientRect();
     if(e.clientX<r.left||e.clientY<r.top)d.close();
   }
   if(!b)return;
   if(b.matches('.sl-filters')){
     stop();
     for(const el of all('dialog input')){if(el.type==='checkbox')el.checked=el.defaultChecked;else el.value=el.defaultValue}
     all('.sl-options label').forEach(l=>l.hidden=false);
     d.showModal();find('.sl-inside').scrollTop=0;recount();
   }else if(b.matches('[data-close]'))d.close();
   else if(b.matches('[data-day]')){
     const due=find('[data-date=due]');due.value=due.value===b.dataset.day?'':b.dataset.day;recount();
   }else if(b.matches('[data-clear]')){
     for(const el of all('dialog input')){if(el.type==='checkbox')el.checked=false;else el.value=''}
     all('.sl-options label').forEach(l=>l.hidden=false);recount();
   }else if(b.matches('[data-apply]')){
     const filters=JSON.stringify(draft());d.close();
     if(searchKey({...fields(),filters})!==shown)load({filters});
   }else if(b.matches('[data-empty]')){
     input().value='';input().focus();load();
   }else if(b.matches('[data-drop]')){
     const f=JSON.parse(form().elements.filters.value),k=b.dataset.drop;
     if(Array.isArray(f[k]))f[k].splice(Number(b.dataset.index),1);
     if(!Array.isArray(f[k])||!f[k].length)delete f[k];
     load({filters:JSON.stringify(f)});
   }else if(b.matches('[data-reset]'))load({filters:'{}'});
   else if(b.matches('[data-all]'))load({filters:'{}',q:'',tab:'all'});
 });
 root.addEventListener('close',e=>{
   if(e.target===dialog()){
     clearTimeout(delay);counter?.abort();
     if(!root.hasAttribute('aria-busy')&&searchKey(fields())!==shown)load();
   }
 },true);
 window.addEventListener('pagehide',()=>{save();stop()});
 // A direct staff-card link must take precedence over this tab's last search.
 if(root.dataset.kind==='clients'&&location.search.startsWith('?employee='))return;
 try{
   const old=JSON.parse(sessionStorage.getItem(key));
   if(!old||old.k!==root.dataset.key||Date.now()-old.at>=1800000){
     sessionStorage.removeItem(key);
     return;
   }
   if(typeof old.lookup==='string'){
     sessionStorage.removeItem(key);
     if(location.pathname==='/'&&!location.search&&Date.now()-old.at<60000&&old.lookup.trim()){
       input().value=old.lookup;
       load({q:old.lookup},0);
     }
     return;
   }
   if((location.pathname==='/'||location.pathname==='/clients'||location.pathname==='/search')&&
      (performance.getEntriesByType('navigation')[0]?.type==='back_forward'||
       (document.referrer.startsWith(location.origin+'/')&&(root.dataset.kind==='clients'||
         /^\/(orders\/\d+|history\/[ad]\d+|v2\/orders\/[\da-f-]+|manager\/v2-orders\/[\da-f-]+)$/.test(new URL(document.referrer).pathname))))){
     if(JSON.stringify(old.args)===JSON.stringify(fields()))scrollTo(0,old.y);
     else load(old.args,old.y);
   }else sessionStorage.removeItem(key);
 }catch{}
})();
