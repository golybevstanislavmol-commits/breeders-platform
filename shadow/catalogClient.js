'use strict';
// Enhance the existing catalogue. Layout changes are CSS-only.
(()=>{
  const root=document.getElementById('ll-catalog');
  if(!root)return;
  const select=(css,el=root)=>el.querySelector(css);
  const all=(css,el=root)=>[...el.querySelectorAll(css)];
  // Serve a public feed image if the local derivative could not be decoded.
  function fallback(img){
    if(!img.matches('img[data-original]')||img.dataset.failed||img.src===img.dataset.original)return;
    img.dataset.failed='1';
    img.removeAttribute('srcset');
    img.src=img.dataset.original;
  }
  root.addEventListener('error',event=>fallback(event.target),true);
  for(const img of all('img[data-original]'))if(img.complete&&!img.naturalWidth)fallback(img);
  let listing,asking,timer,observer,asList=false,writing=false,keyboard=-1;
  const status=document.createElement('p');
  status.className='dc-status';
  status.setAttribute('role','status');
  status.hidden=true;
  root.before(status);
  function message(s=''){
    status.hidden=!s;
    status.textContent=s;
  }
  async function read(path,mode,signal){
    const response=await fetch(path,{headers:{'X-LL-Catalog':mode},signal,credentials:'same-origin'});
    if(response.status===503)throw Error('Каталог временно недоступен. Попробуйте ещё раз.');
    if(!response.ok||response.redirected)throw Error('Обновите страницу и проверьте вход в кабинет.');
    const template=document.createElement('template');
    template.innerHTML=await response.text();
    const fragment=template.content.firstElementChild;
    if(fragment?.dataset.dcFragment!==mode)throw Error('Обновите страницу и проверьте вход в кабинет.');
    // A different tab may have saved a new city. Keep pages, cart updates
    // and suggestions from two warehouses out of the same catalogue.
    const active=select('.dc-buyer-row')?.dataset.warehouse;
    if(active&&active!==fragment.dataset.warehouse){
      message('Город заказа изменился. Обновите каталог.');
      throw Error(status.textContent);
    }
    return fragment;
  }
  function close(){
    clearTimeout(timer);
    asking?.abort();
    const panel=select('#dc-suggestions'),q=select('.dc-search [name=q]');
    if(panel)panel.hidden=true;
    q?.setAttribute('aria-expanded','false');
    q?.removeAttribute('aria-activedescendant');
    keyboard=-1;
  }
  function counts(links){
    if(!links)return;
    document.querySelectorAll('.ll-cart-count').forEach(el=>el.textContent=Number(links.dataset.cartCount)||'');
  }
  function draw(weight,moved){
    const stops=weight.dataset.stops.split(',').map(Number);
    const [lower,upper]=all('[type=range]',weight);
    if(Number(lower.value)>Number(upper.value)){
      if(moved===upper)lower.value=upper.value;
      else upper.value=lower.value;
    }
    const a=stops[lower.value],b=stops[upper.value];
    const fmt=n=>String(n<1000?n:n/1000).replace('.',',')+(n<1000?' г':' кг');
    select('output',weight).textContent=fmt(a)+' — '+fmt(b);
    lower.setAttribute('aria-valuetext',fmt(a));upper.setAttribute('aria-valuetext',fmt(b));
    weight.classList.toggle('dc-at-end',Number(lower.value)===stops.length-1);
    if(moved){
      select('[name=wmin]',weight).value=lower.value==='0'&&lower.value!==upper.value?'':a;
      select('[name=wmax]',weight).value=Number(upper.value)===stops.length-1&&lower.value!==upper.value?'':b;
    }
  }
  function nextPage(){
    observer?.disconnect();
    const more=select('.dc-more');
    if(!more||!window.IntersectionObserver)return;
    observer=new IntersectionObserver(entries=>{
      if(entries.some(item=>item.isIntersecting)&&!writing)load(more.href,'more');
    },{rootMargin:'280px'});
    observer.observe(more);
  }
  async function load(path,operation='navigate'){
    const u=new URL(path,location.href);
    if(u.origin!==location.origin||u.pathname!=='/catalog')return;
    if(u.pathname.length+u.search.length>3500)return message('Слишком много условий. Снимите часть фильтров.');
    const append=operation==='more';
    if(!append)closeFilters();
    observer?.disconnect();close();message();
    listing?.abort();
    const ctrl=listing=new AbortController();
    root.setAttribute('aria-busy','true');
    try{
      const doc=await read(u.href,'list',ctrl.signal);
      if(ctrl.signal.aborted)return;
      counts(select('.dc-links',doc));
      if(append){
        const grid=select('.dc-grid'),extra=select('.dc-grid',doc),more=select('.dc-more',doc);
        if(!grid||!extra||Number(extra.dataset.page)!==Number(grid.dataset.page)+1)
          throw Error('Каталог изменился. Обновите страницу.');
        grid.dataset.page=extra.dataset.page;
        grid.append(...extra.children);
        if(more)select('.dc-more').replaceWith(more);
        else select('.dc-more').remove();
      }else{
        if(operation==='navigate'){
          // Retain the originating page even for a card appended by scrolling.
          history.replaceState({...history.state,dcScroll:window.scrollY},'',location.href);
          history.pushState({},'',u);
        }
        root.replaceChildren(...doc.children);
        setup();
        if(operation==='navigate')window.scrollTo(0,0);
        if(operation==='back')window.scrollTo(0,history.state?.dcScroll||0);
      }
      nextPage();
    }catch(error){
      if(ctrl.signal.aborted)return;
      const detail=error instanceof TypeError?'Не удалось загрузить товары. Проверьте подключение.':error.message;
      message(detail);
    }finally{
      if(!ctrl.signal.aborted)root.removeAttribute('aria-busy');
    }
  }
  function formPath(form){
    const params=new URLSearchParams();
    for(const [key,value] of new FormData(form))if(value.trim())params.append(key,value.trim());
    return '/catalog?'+params;
  }
  function suggest(input){
    close();
    const q=input.value.trim();
    select('.dc-clear').hidden=!q;
    if(q.length<2)return;
    const ctrl=asking=new AbortController();
    timer=setTimeout(async()=>{
      try{
        const query=new URLSearchParams({q,kind:input.form.elements.kind.value});
        const doc=await read('/catalog?'+query,'suggest',ctrl.signal);
        if(ctrl.signal.aborted||document.activeElement!==input||input.value.trim()!==q)return;
        const panel=select('#dc-suggestions');
        panel.replaceChildren(...doc.children);
        panel.hidden=false;input.setAttribute('aria-expanded','true');
      }catch{} // The search form still works without autocomplete.
    },150);
  }
  const normalize=s=>s.toLowerCase().replaceAll('ё','е').trim();
  function findValues(input){
    const section=input.closest('.dc-facet'),more=select('details',section);
    const q=normalize(input.value);
    let any=false;
    for(const check of all('.dc-check',section)){
      check.hidden=!normalize(select('span',check).textContent).includes(q);
      if(!check.hidden)any=true;
    }
    select('.dc-brand-empty',section).hidden=any;
    if(more){
      if(!q&&more.dataset.restore!==undefined){more.open=more.dataset.restore==='1';delete more.dataset.restore}
      if(q){more.dataset.restore??=more.open?'1':'0';more.open=true}
      select('summary',more).hidden=!!q;
    }
  }
  function findGroups(input){
    const q=normalize(input.value);
    const groups=all('.dc-filter-body>details',input.form);
    for(const group of groups){
      group.hidden=!normalize(select('summary>span',group).textContent).includes(q);
    }
    select('.dc-find-empty',input.form).hidden=groups.some(group=>!group.hidden);
  }
  // The live catalogue stays in place. Only the draft in the dialog is
  // recalculated, and discarding it also restores the form used by sorting.
  let original,preview,previewTimer;
  function openFilters(button){
    const panel=select('.dc-sheet');
    if(!panel||panel.open)return;
    original=select('#dc-filters').cloneNode(true);
    button.setAttribute('aria-expanded','true');
    panel.showModal();
    select('.dc-close',panel).focus({preventScroll:true});
    select('.dc-filter-body',panel).scrollTop=0;
  }
  function stopPreview(){
    clearTimeout(previewTimer);
    preview?.abort();
  }
  function closeFilters(){
    if(!original)return;
    stopPreview();
    const panel=select('.dc-sheet');
    panel.close();
    select('#dc-filters').replaceWith(original);
    original=null;
    const button=select('.dc-filter-toggle');
    button.setAttribute('aria-expanded','false');
    button.focus({preventScroll:true});
  }
  function refreshGroups(form,doc){
    const body=select('.dc-filter-body',form),next=select('.dc-filter-body',doc);
    const focus=document.activeElement;
    const key=focus.closest('[data-key]')?.dataset.key;
    const top=focus.getBoundingClientRect().top;
    let target;
    for(const group of all('.dc-filter-body>details',body)){
      const fresh=select('[data-key="'+group.dataset.key+'"]',next);
      if(!fresh)continue;
      fresh.open=group.open;
      const more=select('details',group),tail=select('details',fresh);
      if(more&&tail)tail.open=more.dataset.restore===undefined?more.open:more.dataset.restore==='1';
      const search=select('[type=search]',group),replacement=select('[type=search]',fresh);
      if(search&&replacement){
        replacement.value=search.value;
        findValues(replacement);
      }
      if(group.dataset.key===key){
        target=all('summary,input,select',fresh).find(el=>el.tagName===focus.tagName&&el.name===focus.name&&
          el.type===focus.type&&(el.type!=='checkbox'||el.value===focus.value)&&
          (el.type!=='range'||el.getAttribute('aria-label')===focus.getAttribute('aria-label')))||select('summary',fresh);
      }
    }
    const search=select('.dc-find-facet',body),replacement=select('.dc-find-facet',next);
    if(search&&replacement){
      replacement.value=search.value;
      if(focus===search)target=replacement;
    }
    body.replaceChildren(...next.children);
    if(replacement)findGroups(replacement);
    all('.dc-weight',body).forEach(el=>draw(el));
    if(target?.getClientRects().length){
      target.focus({preventScroll:true});
      body.scrollTop+=target.getBoundingClientRect().top-top;
    }
  }
  function previewFilters(form){
    stopPreview();
    const path=formPath(form);
    const apply=select('.dc-apply',form),label=select('span',apply);
    const note=select('.dc-filter-bottom small',form);
    note.hidden=true;
    apply.disabled=path.length>3500;
    apply.removeAttribute('aria-busy');
    label.textContent='Показать товары';
    if(apply.disabled){
      note.hidden=false;note.textContent='Слишком много условий. Снимите часть фильтров.';
      return;
    }
    const ctrl=preview=new AbortController();
    apply.setAttribute('aria-busy','true');
    previewTimer=setTimeout(async()=>{
      try{
        const doc=await read(path,'filters',ctrl.signal);
        if(ctrl.signal.aborted)return;
        refreshGroups(form,doc);
        const result=select('.dc-apply',doc);
        label.textContent=select('span',result).textContent;
        apply.dataset.total=result.dataset.total;
      }catch(error){
        if(ctrl.signal.aborted)return;
        note.textContent=error instanceof TypeError?'Не удалось обновить количество товаров.':error.message;
        note.hidden=false;
      }finally{
        if(!ctrl.signal.aborted)apply.removeAttribute('aria-busy');
      }
    },180);
  }
  function resetFilters(){
    const form=select('#dc-filters');
    for(const field of all('input,select',form)){
      if(field.type==='checkbox')field.checked=false;
      else if(field.type==='range')field.value=field===field.parentElement.firstElementChild?field.min:field.max;
      else if(field.name!=='kind'&&field.name!=='q')field.value='';
    }
    // Preserve an explicit search and the external sort, but drop all
    // criteria extracted from a smart query so they cannot reappear.
    if(form.elements.q&&form.elements.qs)form.elements.qs.value=form.elements.q.value;
    all('.dc-filter-body .dc-weight',form).forEach(el=>draw(el));
    all('.dc-facet [type=search]',form).forEach(findValues);
    const search=select('.dc-find-facet',form);
    if(search)findGroups(search);
    select('.dc-filter-body',form).scrollTop=0;
    previewFilters(form);
  }
  function choose(card,id){
    const target=all('.dc-pane',card).find(el=>el.dataset.item===id);
    if(!target)return;
    for(const pane of all('.dc-pane',card))pane.hidden=pane!==target;
    for(const b of all('[data-pack]',card))b.setAttribute('aria-pressed',String(b.dataset.pack===id));
    card.dataset.product=id;
    if(card.classList.contains('dc-detail')){
      const u=new URL(location.href);u.searchParams.set('id',id);u.searchParams.delete('pic');
      history.replaceState(history.state,'',u);
      const field=select('.shop-city [name=returnTo]');
      if(field){
        const target=new URL(field.value,location.href);
        target.searchParams.set('id',id);target.searchParams.delete('pic');
        field.value=target.pathname+target.search;
      }
    }
  }
  function showPhoto(dot){
    if(dot.getAttribute('aria-pressed')==='true')return;
    const gallery=dot.closest('.dc-gallery'),photo=select('.dc-photo',gallery);
    const img=select('img',photo);
    delete img.dataset.failed;
    img.dataset.original=dot.dataset.original||dot.dataset.image;
    img.fetchPriority='high';
    if(dot.dataset.srcset)img.srcset=dot.dataset.srcset;
    else img.removeAttribute('srcset');
    img.src=dot.dataset.image;
    if(photo.matches('a'))photo.href=dot.href;
    for(const item of all('[data-image]',gallery))item.setAttribute('aria-pressed',String(item===dot));
  }
  // Delegated for new pages and pack changes. The browser owns vertical
  // scrolling and pinch zoom, both of which cancel the active pointer.
  let swipe,swiped;
  root.addEventListener('pointerdown',event=>{
    swipe=swiped=null;
    if(!event.isPrimary||event.button!==0)return;
    const point={id:event.pointerId,x:event.clientX,y:event.clientY};
    const dot=event.target.closest('[data-image]');
    if(dot&&event.pointerType==='touch'){
      swipe={...point,dot};
      return;
    }
    const photo=event.target.closest('.dc-photo');
    if(!photo)return;
    const dots=all('[data-image]',photo.closest('.dc-gallery'));
    if(dots.length<2)return;
    swipe={...point,photo,dots};
    if(event.pointerType==='mouse')photo.setPointerCapture(event.pointerId);
  });
  root.addEventListener('pointercancel',()=>{swipe=null});
  root.addEventListener('pointerup',event=>{
    if(!swipe||event.pointerId!==swipe.id)return;
    const {photo,dots,dot,x,y}=swipe;
    swipe=null;
    const dx=event.clientX-x,dy=event.clientY-y;
    // Chromium sometimes suppresses the click immediately after a fast
    // swipe. A direct tap on a dot still selects the requested photo.
    if(dot){
      if(Math.hypot(dx,dy)<9)showPhoto(dot);
      return;
    }
    if(Math.abs(dx)<Math.max(Math.min(40,photo.clientWidth/3),Math.abs(dy)*1.5))return;
    const current=dots.findIndex(dot=>dot.getAttribute('aria-pressed')==='true');
    swiped=photo;
    showPhoto(dots[(current+(dx<0?1:-1)+dots.length)%dots.length]);
  });
  // Keep errors on-screen. Do not retry a write after a lost response.
  async function save(form,button){
    if(!button||writing)return;
    writing=true;message();
    const controls=form.closest('.dc-actions');
    const id=controls.dataset.actions;
    const data=new URLSearchParams(new FormData(form));
    data.set(button.name,button.value);
    button.disabled=true;
    try{
      const r=await fetch(form.getAttribute('action'),{method:'POST',body:data,credentials:'same-origin'});
      if(!r.ok||!r.redirected||!['/profile','/cart'].includes(new URL(r.url).pathname)){
        const doc=new DOMParser().parseFromString(await r.text(),'text/html');
        throw Error(doc.querySelector('[role=alert]')?.textContent||'Не удалось сохранить изменение. Проверьте корзину и обновите страницу.');
      }
      const kind=select('.dc-search [name=kind]').value;
      const current=await read('/catalog?'+new URLSearchParams({kind,id}),'list');
      const updated=all('.dc-actions',current).find(el=>el.dataset.actions===id);
      if(!updated)throw Error('Товар недоступен. Обновите страницу.');
      if(controls.isConnected){
        controls.replaceWith(updated);
        const focus=all('button',updated).find(b=>b.value===button.value)||select('.dc-step button:last-child,.dc-add button',updated);
        if(focus)focus.focus({preventScroll:true});
      }
      const links=select('.dc-links',current);
      if(links){counts(links);select('.dc-links')?.replaceWith(links)}
    }catch(error){message(error.message||'Проверьте, сохранились ли изменения.')}
    finally{
      writing=false;button.disabled=false;
    }
  }
  root.addEventListener('submit',event=>{
    const f=event.target;
    if(f.matches('.dc-search,#dc-filters')){event.preventDefault();load(formPath(f))}
    else if(f.closest('.dc-actions')){event.preventDefault();save(f,event.submitter)}
  });
  root.addEventListener('change',event=>{
    const el=event.target;
    if(el.form?.id!=='dc-filters'||el.type==='search')return;
    if(el.closest('.dc-sheet'))previewFilters(el.form);
    else if(el.name==='sort')load(formPath(el.form));
  });
  root.addEventListener('input',event=>{
    const el=event.target;
    if(el.matches('.dc-search [name=q]'))suggest(el);
    if(el.matches('.dc-facet [type=search]'))findValues(el);
    if(el.matches('.dc-find-facet'))findGroups(el);
    if(el.matches('.dc-range input')){stopPreview();draw(el.closest('.dc-weight'),el)}
  });
  root.addEventListener('focusin',event=>{if(event.target.matches('.dc-search [name=q]'))suggest(event.target)});
  root.addEventListener('focusout',event=>{if(event.target.closest('.dc-search')&&!event.relatedTarget?.closest('.dc-search'))close()});
  root.addEventListener('mousedown',event=>{if(event.target.closest('#dc-suggestions'))event.preventDefault()});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('.dc-search'))close()});
  root.addEventListener('keydown',event=>{
    const el=event.target;
    if(event.key==='Enter'&&el.matches('#dc-filters [type=search]')){event.preventDefault();return}
    if(!el.matches('.dc-search [name=q]')||select('#dc-suggestions').hidden)return;
    if(event.key==='Escape'){event.preventDefault();close();return}
    const opts=all('#dc-suggestions [role=option]');
    if(event.key==='Enter'&&opts[keyboard]){event.preventDefault();opts[keyboard].click();return}
    if(!opts.length||!['ArrowUp','ArrowDown'].includes(event.key))return;
    event.preventDefault();
    keyboard=event.key==='ArrowDown'?(keyboard+1)%opts.length:(keyboard<1?opts.length:keyboard)-1;
    opts.forEach((option,i)=>option.setAttribute('aria-selected',String(i===keyboard)));
    el.setAttribute('aria-activedescendant',opts[keyboard].id);
    opts[keyboard].scrollIntoView({block:'nearest'});
  });
  root.addEventListener('click',event=>{
    if(event.target.matches('.dc-sheet')){
      const box=event.target.getBoundingClientRect();
      if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)closeFilters();
      return;
    }
    // Some browsers also dispatch a click when the finger is lifted.
    if(swiped&&event.detail&&swiped.contains(event.target)){
      swiped=null;event.preventDefault();return;
    }
    const link=event.target.closest('a');
    let button=event.target.closest('button');
    if(link&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&event.button===0){
      if(original&&link.matches('.dc-reset')){event.preventDefault();resetFilters();return}
      if(link.matches('[data-pack],[data-image]')){event.preventDefault();button=link}
      if(link.matches('[data-dc-link],.dc-more')){
        event.preventDefault();load(link.href,link.classList.contains('dc-more')?'more':'navigate');
      }
    }
    if(!button)return;
    if(button.matches('.dc-filter-toggle'))openFilters(button);
    if(button.matches('.dc-close'))closeFilters();
    if(button.matches('.dc-view-toggle')){asList=!asList;display()}
    if(button.matches('.dc-clear')){
      const q=select('.dc-search [name=q]');q.value='';q.focus();suggest(q);
    }
    if(button.dataset.pack)choose(button.closest('.dc-card'),button.dataset.pack);
    if(button.dataset.image)showPhoto(button);
  });
  function display(){
    const toggle=select('.dc-view-toggle');
    if(!toggle)return;
    select('.dc-grid')?.classList.toggle('is-list',asList);
    toggle.setAttribute('aria-pressed',String(asList));
    toggle.setAttribute('aria-label',asList?'Показать плиткой':'Показать списком');
    select('span',toggle).textContent=asList?'Плиткой':'Списком';
  }
  function setup(){
    all('.dc-weight').forEach(el=>draw(el));
    const panel=select('.dc-filters');
    if(panel&&typeof panel.showModal==='function'){
      panel.removeAttribute('open');
      panel.classList.add('dc-sheet');
      panel.addEventListener('cancel',event=>{event.preventDefault();closeFilters()});
    }
    display();
  }
  window.addEventListener('popstate',()=>load(location.href,'back'));
  setup();
  root.classList.add('dc-ready');
  document.documentElement.classList.remove('dc-init');
  nextPage();
})();
