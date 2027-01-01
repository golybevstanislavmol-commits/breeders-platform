'use strict';
// Enhance the existing catalogue. Layout changes are CSS-only.
(()=>{
  const catalog=document.getElementById('ll-catalog');
  const root=catalog||document.querySelector('.ll-shop-head');
  if(!root)return;
  const select=(css,el=root)=>el.querySelector(css);
  const all=(css,el=root)=>[...el.querySelectorAll(css)];
  let asking,timer,keyboard=-1;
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
    return fragmentOf(await response.text(),mode);
  }
  function fragmentOf(body,mode){
    const template=document.createElement('template');
    template.innerHTML=body;
    const fragment=template.content.firstElementChild;
    if(mode==='action'&&fragment?.dataset.dcFragment!==mode)
      throw Error(select('[role=alert]',template.content)?.textContent||'Проверьте корзину и избранное. Обновите страницу.');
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
  root.addEventListener('focusin',event=>{if(event.target.matches('.dc-search [name=q]'))suggest(event.target)});
  root.addEventListener('focusout',event=>{if(event.target.closest('.dc-search')&&!event.relatedTarget?.closest('.dc-search'))close()});
  root.addEventListener('mousedown',event=>{if(event.target.closest('#dc-suggestions'))event.preventDefault()});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('.dc-search'))close()});
  root.addEventListener('input',event=>{
    if(event.target.matches('.dc-search [name=q]'))suggest(event.target);
  });
  root.addEventListener('keydown',event=>{
    const el=event.target;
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
    if(event.target.closest('.dc-clear')){
      const q=select('.dc-search [name=q]');q.value='';q.focus();suggest(q);
    }
  });
  // Outside the catalogue, submit and follow links normally. Never replace
  // a dashboard, order or checkout with a partial catalogue fragment.
  if(!catalog){root.classList.add('dc-ready');return}

  // Serve a public feed image if the local derivative could not be decoded.
  function fallback(img){
    if(!img.matches('img[data-original]')||img.dataset.failed||img.src===img.dataset.original)return;
    img.dataset.failed='1';
    img.removeAttribute('srcset');
    img.src=img.dataset.original;
  }
  root.addEventListener('error',event=>fallback(event.target),true);
  for(const img of all('img[data-original]'))if(img.complete&&!img.naturalWidth)fallback(img);
  let listing,observer,asList=false;
  try{asList=localStorage.getItem('ll:catalog:view')==='list'}catch{}
  const pending=[];
  let writes=Promise.resolve(),revision=0;
  async function settled(){
    while(pending.length)await writes;
  }
  function counts(fragment){
    for(const [key,selector] of [['cartCount','.ll-cart-count'],['favoritesCount','.ll-favorites-count'],['cartTotal','.ll-cart-total']]){
      const badge=select(selector);
      const value=fragment.dataset[key]??select(selector,fragment)?.textContent;
      if(badge&&value!=null)badge.textContent=value==='0'?'':value;
    }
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
      if(entries.some(item=>item.isIntersecting))load(more.href,'more');
    },{rootMargin:'280px'});
    observer.observe(more);
  }
  async function load(path,operation='navigate',originCard){
    const u=new URL(path,location.href);
    if(u.origin!==location.origin||!['/catalog','/favorites'].includes(u.pathname))return;
    if(u.pathname.length+u.search.length>3500)return message('Слишком много условий. Снимите часть фильтров.');
    const append=operation==='more';
    if(!append)closeFilters();
    observer?.disconnect();close();message();
    listing?.abort();
    const ctrl=listing=new AbortController();
    root.setAttribute('aria-busy','true');
    try{
      // Navigation and infinite scroll must never install a snapshot from
      // before the last click, even if its response arrived much later.
      let doc,start;
      do{
        await settled();
        if(ctrl.signal.aborted)return;
        start=revision;
        doc=await read(u.href,append?'more':'list',ctrl.signal);
      }while(start!==revision);
      if(ctrl.signal.aborted)return;
      if(append){
        counts(doc);
        const grid=select('.dc-grid'),extra=select('.dc-grid',doc),more=select('.dc-more',doc);
        if(!grid||!extra||Number(extra.dataset.page)!==Number(grid.dataset.page)+1)
          throw Error('Каталог изменился. Обновите страницу.');
        grid.dataset.page=extra.dataset.page;
        restorePacks(extra);
        grid.append(...extra.children);
        if(more)select('.dc-more').replaceWith(more);
        else select('.dc-more').remove();
      }else{
        if(operation==='navigate'){
          // Retain the originating page even for a card appended by scrolling.
          const from=new URL(location.href);
          const dcAnchor=originCard&&{id:originCard.dataset.product,top:originCard.getBoundingClientRect().top};
          if(dcAnchor&&u.searchParams.has('page'))from.searchParams.set('page',u.searchParams.get('page'));
          history.replaceState({...history.state,dcScroll:window.scrollY,dcAnchor},'',from);
          history.pushState({dcFromCard:dcAnchor?from.pathname:null},'',u);
        }
        root.replaceChildren(...doc.children);
        setup();
        if(operation==='navigate'){
          window.scrollTo(0,0);
          select('.dc-detail .dc-pane:not([hidden]) h1')?.focus({preventScroll:true});
        }
        if(operation==='back'){
          const anchor=history.state?.dcAnchor;
          const card=anchor&&all('.dc-grid .dc-card').find(el=>el.dataset.product===anchor.id);
          window.scrollTo(0,card?window.scrollY+card.getBoundingClientRect().top-anchor.top:history.state?.dcScroll||0);
          if(card)select('.dc-pane:not([hidden]) h2 a',card)?.focus({preventScroll:true});
        }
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
  const normalize=s=>s.toLowerCase().replaceAll('ё','е').trim();
  function findValues(input){
    const section=input.closest('.dc-facet'),more=select('details',section);
    if(section.hasAttribute('data-part'))return;
    const q=normalize(input.value);
    // The server can match a different keyboard layout or a spelling error.
    // Local substring checks must not hide those results on refresh.
    if(section.dataset.brand===q)return;
    let any=false;
    for(const check of all('.dc-check',section)){
      check.hidden=!normalize(select('span',check).textContent).includes(q);
      if(!check.hidden)any=true;
    }
    select('.dc-brand-empty',section).hidden=any||section.hasAttribute('data-brand');
    if(section.hasAttribute('data-brand'))select('.dc-options',section).scrollTop=0;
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
  let original,preview,previewTimer,shownFilters;
  function openFilters(button){
    const panel=select('.dc-sheet');
    if(!panel||panel.open)return;
    original=select('#dc-filters').cloneNode(true);
    shownFilters=formPath(select('#dc-filters'));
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
    if(body.dataset.department!==next.dataset.department){
      body.replaceWith(next);
      all('.dc-weight',next).forEach(el=>draw(el));
      select('[data-level]>summary',next)?.focus({preventScroll:true});
      next.scrollTop=0;
      return;
    }
    const focus=document.activeElement;
    const key=focus.closest('[data-key]')?.dataset.key;
    const top=focus.getBoundingClientRect().top;
    let target;
    const listOffsets=new Map();
    for(const group of all('.dc-filter-body>details',body)){
      const fresh=select('[data-key="'+group.dataset.key+'"]',next);
      if(!fresh)continue;
      fresh.open=group.open;
      if(group.hasAttribute('data-list'))listOffsets.set(select('.dc-options',fresh),select('.dc-options',group).scrollTop);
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
    for(const [list,offset] of listOffsets)list.scrollTop=offset;
    if(replacement)findGroups(replacement);
    all('.dc-weight',body).forEach(el=>draw(el));
    if(target?.getClientRects().length){
      target.focus({preventScroll:true});
      body.scrollTop+=target.getBoundingClientRect().top-top;
    }
  }
  function previewFilters(form,brand){
    stopPreview();
    const selection=formPath(form);
    let path=selection;
    for(const group of all('[data-part],[data-brand]',form)){
      const term=select('[type=search]',group)?.value.trim();
      const {part,key}=group.dataset;
      if(term)path+='&find_'+key+'='+encodeURIComponent(term);
      if(+part)path+='&part_'+key+'='+part;
    }
    const apply=select('.dc-apply',form),label=select('span',apply);
    const note=select('.dc-filter-bottom small',form);
    note.hidden=true;
    const {pmin,pmax}=form.elements;
    const invalid=pmin?.value&&pmax?.value&&Number(pmin.value)>Number(pmax.value);
    apply.disabled=!!invalid||path.length>3500;
    apply.removeAttribute('aria-busy');
    delete apply.dataset.total;
    label.textContent=apply.disabled?'Показать товары':'Считаем…';
    if(apply.disabled){
      note.hidden=false;note.textContent=invalid?'Цена «От» должна быть не больше цены «До».':'Слишком много условий. Снимите часть фильтров.';
      return;
    }
    const ctrl=preview=new AbortController();
    apply.setAttribute('aria-busy','true');
    previewTimer=setTimeout(async()=>{
      try{
        const doc=await read(path,'filters',ctrl.signal);
        if(ctrl.signal.aborted)return;
        // Brand search changes options, not the selection. Leave the live
        // input in place so a soft keyboard and caret survive an answer.
        const fresh=brand&&shownFilters===selection&&select('[data-brand]',doc);
        if(fresh&&fresh.dataset.key===brand.dataset.key){
          brand.dataset.brand=fresh.dataset.brand;
          select('.dc-options',brand).replaceWith(select('.dc-options',fresh));
          select('.dc-brand-empty',brand).hidden=select('.dc-brand-empty',fresh).hidden;
        }else refreshGroups(form,doc);
        shownFilters=formPath(form);
        const result=select('.dc-apply',doc);
        label.textContent=select('span',result).textContent;
        apply.dataset.total=result.dataset.total;
        if(result.dataset.total==='0'){
          note.textContent='Совпадений нет. Попробуйте снять одно из условий.';
          note.hidden=false;
        }
      }catch(error){
        if(ctrl.signal.aborted)return;
        label.textContent='Показать товары';
        note.textContent=error instanceof TypeError?'Не удалось обновить фильтры. Попробуйте показать товары.':error.message;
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
    for(const section of all('[data-part]',form))section.dataset.part='0';
    all('.dc-facet [type=search]',form).forEach(findValues);
    const search=select('.dc-find-facet',form);
    if(search)findGroups(search);
    select('.dc-filter-body',form).scrollTop=0;
    previewFilters(form);
  }
  function restorePacks(container){
    const packs=history.state?.dcPacks;
    for(const card of all('.dc-card[data-group]',container)){
      const id=packs?.[card.dataset.group];
      if(id&&id!==card.dataset.product&&!card.classList.contains('dc-detail'))choose(card,id,false);
      for(const pane of all('.dc-actions',card))markPack(pane);
    }
  }
  function markPack(controls){
    const pack=select(`[data-pack="${controls.dataset.actions}"]`,controls.closest('.dc-card'));
    if(!pack)return;
    const qty=select('.dc-step [name=qty]',controls)?.value;
    const liked=select('[name=favoriteState]',controls)?.value==='0';
    const saved=[qty&&'×'+qty,liked&&'♥'].filter(Boolean).join(' ');
    if(saved){
      pack.dataset.saved=saved;
      pack.setAttribute('aria-label',[pack.textContent.trim(),qty&&'В корзине · '+qty,liked&&'В избранном'].filter(Boolean).join(', '));
    }else{
      delete pack.dataset.saved;
      pack.removeAttribute('aria-label');
    }
  }
  function choose(card,id,remember=true){
    const target=all('.dc-pane',card).find(el=>el.dataset.item===id);
    if(!target)return;
    for(const pane of all('.dc-pane',card))pane.hidden=pane!==target;
    for(const b of all('[data-pack]',card))b.setAttribute('aria-pressed',String(b.dataset.pack===id));
    card.dataset.product=id;
    if(card.classList.contains('dc-detail')){
      for(const path of all('[data-crumbs-for]'))path.hidden=path.dataset.crumbsFor!==id;
      syncPhotoLink(target);
    }
    else if(remember&&card.dataset.group){
      // Scope the selection to this result page, including reload/back.
      const dcPacks={...history.state?.dcPacks,[card.dataset.group]:id};
      history.replaceState({...history.state,dcPacks},'',location.href);
    }
  }
  function pageTitle(){
    document.title=(select('.dc-detail .dc-pane:not([hidden]) h1,.dc-saved h1')?.textContent||'Каталог')+' · ЛигаЛап';
  }
  function syncPhotoLink(pane){
    const link=select('a.dc-photo',pane);
    const index=all('[data-image]',pane).findIndex(el=>el.getAttribute('aria-pressed')==='true');
    const url=new URL(link?.href||location.href);
    url.searchParams.set('id',pane.dataset.item);
    if(index>0)url.searchParams.set('pic',index+1);
    else url.searchParams.delete('pic');
    if(link){
      link.href=select('h2 a',pane).href=url.href;
    }else{
      history.replaceState(history.state,'',url);
      const field=select('.shop-city [name=returnTo]');
      if(field){
        url.searchParams.delete('page');
        field.value=url.pathname+url.search;
      }
      pageTitle();
    }
  }
  // Keep the current gallery, including its active photo, inside the dialog.
  function enlarge(photo){
    const gallery=photo.closest('.dc-gallery');
    const current=gallery.closest('dialog');
    if(current)return current.close();
    const dialog=document.createElement('dialog');
    dialog.className='dc-lightbox';
    dialog.setAttribute('aria-label','Фотографии товара');
    const img=select('img',photo),sizes=img.sizes;
    gallery.before(dialog);
    dialog.append(gallery);
    img.sizes='(max-width: 970px) 100vw, 970px';
    photo.setAttribute('aria-label','Закрыть фото');
    dialog.addEventListener('close',()=>{
      dialog.replaceWith(gallery);
      img.sizes=sizes;
      photo.setAttribute('aria-label','Увеличить фото');
      photo.focus({preventScroll:true});
    },{once:true});
    dialog.showModal();
  }
  function stepPhoto(gallery,delta){
    const dots=all('[data-image]',gallery);
    if(dots.length<2)return;
    const current=dots.findIndex(dot=>dot.getAttribute('aria-pressed')==='true');
    showPhoto(dots[(current+delta+dots.length)%dots.length]);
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
    for(const item of all('[data-image]',gallery))item.setAttribute('aria-pressed',String(item===dot));
    syncPhotoLink(gallery.closest('.dc-pane'));
    const strip=dot.parentElement;
    if(strip.scrollWidth>strip.clientWidth){
      const offset=dot.getBoundingClientRect().left-strip.getBoundingClientRect().left;
      strip.scrollLeft+=Math.min(0,offset)||Math.max(0,offset+dot.offsetWidth-strip.clientWidth);
    }
  }
  // Delegated for new pages and pack changes. The browser owns vertical
  // scrolling and pinch zoom, both of which cancel the active pointer.
  let swipe,swiped;
  root.addEventListener('pointerdown',event=>{
    swipe=swiped=null;
    if(!event.isPrimary||event.button!==0)return;
    const point={id:event.pointerId,x:event.clientX,y:event.clientY,start:event.timeStamp};
    const dot=event.target.closest('[data-image]');
    if(dot&&event.pointerType==='touch'){
      swipe={...point,dot};
      return;
    }
    const photo=event.target.closest('.dc-photo,.dc-grid h2 a[data-dc-link]');
    if(!photo)return;
    const gallery=photo.closest('.dc-gallery');
    if(event.pointerType!=='touch'&&!gallery?.querySelector('[data-image]'))return;
    swipe={...point,photo,gallery};
    if(event.pointerType==='mouse')photo.setPointerCapture(event.pointerId);
  });
  root.addEventListener('pointercancel',()=>{swipe=null});
  root.addEventListener('pointerup',event=>{
    if(!swipe||event.pointerId!==swipe.id)return;
    const {photo,gallery,dot,x,y,start}=swipe;
    swipe=null;
    const dx=event.clientX-x,dy=event.clientY-y;
    if(dot){
      if(Math.hypot(dx,dy)<9)showPhoto(dot);
      return;
    }
    // Chromium can suppress the first compatibility click after a swipe.
    // Activate a short stationary touch once, preserving long-press menus.
    if(event.pointerType==='touch'&&photo.matches('a[data-dc-link],button.dc-photo')&&
       !event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&
       event.timeStamp-start<500&&Math.hypot(dx,dy)<9){
      swiped=photo;
      photo.click();
      return;
    }
    if(!gallery||Math.abs(dx)<Math.max(Math.min(40,photo.clientWidth/3),Math.abs(dy)*1.5))return;
    swiped=photo;
    stepPhoto(gallery,dx<0?1:-1);
  });
  function controlsFor(id){
    return select(`.dc-actions[data-actions="${id}"]`);
  }
  function progress(id){
    const controls=controlsFor(id);
    if(!controls)return;
    const queue=pending.filter(job=>job.id===id);
    const heart=select('.dc-favorite button',controls);
    if(!queue.length&&controls.closest('.dc-saved')&&heart?.form.elements.favoriteState.value==='1'){
      controls.closest('.dc-card').remove();
      select('.dc-saved .dc-empty').hidden=!!select('.dc-saved .dc-card,.dc-unavailable');
      return;
    }
    if(heart){
      const like=queue.reverse().find(job=>job.like)?.like;
      heart.toggleAttribute('data-pending',!!like);
      if(like)heart.setAttribute('aria-pressed',String(like==='1'));
      else heart.setAttribute('aria-pressed',String(heart.form.elements.favoriteState.value==='0'));
    }
    const cart=select('.dc-add,.dc-step',controls);
    if(cart)cart.setAttribute('aria-busy',String(queue.some(job=>!job.like)));
  }
  const rubles=new Intl.NumberFormat('ru-RU',{maximumFractionDigits:2});
  function unitFor(controls){
    return select('.dc-units [aria-pressed=true]',controls)?.dataset.unit||'1';
  }
  function chooseUnit(controls,wanted){
    const units=select('.dc-units',controls);
    if(!units)return;
    const buttons=all('button',units);
    const unit=buttons.some(b=>b.dataset.unit===wanted)?Number(wanted):1;
    for(const b of buttons)b.setAttribute('aria-pressed',String(Number(b.dataset.unit)===unit));
    const qty=Number(select('.dc-step [name=qty]',controls)?.value)||0;
    const money=n=>rubles.format(n*Number(units.dataset.price)/100)+' ₽';
    const price=select('.dc-cost',controls);
    price.setAttribute('aria-live','polite');
    if(units.dataset.price)select('strong',price).textContent=money(qty||unit);
    const before=select('del[data-before]',price);
    if(before)before.textContent=rubles.format((qty||unit)*Number(before.dataset.before)/100)+' ₽';
    const calculation=select('small',price)||price.appendChild(document.createElement('small'));
    calculation.textContent=(qty||unit)+' шт.'+(units.dataset.price?' × '+money(1):'');
    const add=select('.dc-add button',controls);
    if(add){
      add.setAttribute('aria-label','В корзину · '+unit+' шт.'+(units.dataset.price?' за '+money(unit):''));
      return;
    }
    const label=select('.dc-step b',controls);
    const n=Math.floor(qty/unit),rest=qty%unit;
    label.textContent=unit===1?qty+' шт.':n+' × '+unit;
    if(rest)label.appendChild(document.createElement('small')).textContent='+ '+rest+' шт.';
    for(const b of all('.dc-step button',controls)){
      const more=b.value==='more';
      b.disabled=more?qty+unit>999:qty<unit;
      b.setAttribute('aria-label',(more?'Добавить ':'Убрать ')+unit+' шт.');
    }
  }
  function refreshControls(id,fragment){
    counts(fragment);
    const controls=controlsFor(id),updated=select('.dc-actions',fragment);
    if(!updated||updated.dataset.actions!==id)throw Error('Товар недоступен. Обновите страницу.');
    if(!controls)return;
    const active=controls.contains(document.activeElement)&&document.activeElement;
    const unit=unitFor(controls);
    const pane=controls.closest('.dc-detail .dc-pane');
    if(pane){
      const sku=select('.dc-sku',pane);
      for(const old of all('.dc-promotion',sku))old.remove();
      sku.append(...all('.dc-promotion',fragment));
      const pack=select(`[data-pack="${id}"] small`,pane.closest('.dc-detail'));
      // The pack tab always shows one unit, including in showbox mode.
      if(pack)pack.textContent=select('.dc-cost strong',updated).textContent;
    }
    controls.replaceWith(updated);
    chooseUnit(updated,unit);
    markPack(updated);
    if(active){
      const focus=all('button',updated).find(b=>b.name===active.name&&b.value===active.value&&b.dataset.unit===active.dataset.unit)||select('.dc-step button:last-child,.dc-add button',updated);
      focus?.focus({preventScroll:true});
    }
  }
  async function apply(job){
    const {data,id}=job;
    let path=job.path;
    if(path==='/cart'){
      // Use the last acknowledged quantity, not one copied by every tap
      // from the same original button while the first POST was in flight.
      const controls=controlsFor(id);
      if(!controls)throw Error('Фасовка недоступна. Обновите страницу.');
      const qty=select('.dc-step [name=qty]',controls)?.value;
      if(qty)data.set('qty',qty);
      else if(select('.dc-add',controls)){
        if(data.get('action')==='less')return;
        path='/cart/add';
        data.delete('action');data.delete('qty');
      }
    }
    const r=await fetch(path,{method:'POST',body:data,credentials:'same-origin',redirect:'error',
      headers:{'X-LL-Catalog':'action',...(job.detail&&{'X-LL-Detail':'1'})},keepalive:true});
    const fragment=fragmentOf(await r.text(),'action');
    if(!r.ok)throw Error('Не удалось сохранить изменение. Обновите страницу.');
    refreshControls(id,fragment);
  }
  // Serialise the existing form submissions, keeping their SKU and intent.
  // Never retry a write automatically after an ambiguous network failure.
  function save(form,button){
    if(!button)return;
    const id=form.closest('.dc-actions').dataset.actions;
    const data=new URLSearchParams(new FormData(form));
    data.set(button.name,button.value);
    const like=form.matches('.dc-favorite')?(button.getAttribute('aria-pressed')==='true'?'0':'1'):null;
    if(like)data.set('favoriteState',like);
    const detail=!!form.closest('.dc-detail');
    const unit=unitFor(form.closest('.dc-actions'));
    if(!like&&unit!=='1')data.set('box',unit);
    const job={id,data,like,detail,path:form.getAttribute('action')};
    if(!pending.length)message();
    pending.push(job);
    revision++;
    progress(id);
    writes=writes.then(async()=>{
      try{await apply(job)}
      catch(error){
        message(error instanceof TypeError?'Нет подтверждения. Проверьте корзину и избранное, обновив страницу.':error.message);
      }finally{
        pending.shift();
        progress(id);
      }
    });
  }
  document.addEventListener('click',async event=>{
    if(!pending.length||event.defaultPrevented||event.button||event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    const link=event.target.closest('a[href]');
    if(!link||link.target||link.origin!==location.origin)return;
    event.preventDefault();
    await settled();
    if(status.hidden)location.assign(link.href);
  });
  document.addEventListener('submit',async event=>{
    if(!pending.length||event.defaultPrevented)return;
    event.preventDefault();
    const {target,submitter}=event;
    await settled();
    if(status.hidden&&target.isConnected)target.requestSubmit(submitter||undefined);
  });
  root.addEventListener('submit',event=>{
    const f=event.target;
    if(f.matches('.dc-search,#dc-filters')){event.preventDefault();load(formPath(f))}
    else if(f.closest('.dc-actions')){event.preventDefault();save(f,event.submitter)}
  });
  root.addEventListener('change',event=>{
    const el=event.target;
    if(el.form?.id!=='dc-filters'||el.type==='search')return;
    if(el.closest('.dc-sheet')){
      const group=el.closest('.dc-facet');
      if(group?.hasAttribute('data-brand')&&!el.checked&&el.form.elements.qs){
        el.form.elements.qs.value=el.form.elements.q?.value||'';
        if(el.form.elements.fix)el.form.elements.fix.value='';
      }
      if(group?.hasAttribute('data-level')){
        // A category path has one node per level. A sibling replaces the
        // selected subtree. No product names or fields are interpreted here.
        const level=Number(group.dataset.level);
        for(const other of all('input:checked',group))if(other!==el)other.checked=false;
        for(const other of all('.dc-facet',el.form)){
          if(Number(other.dataset.level)<=level)continue;
          for(const input of all('input:checked',other))input.checked=false;
          for(const input of all('[type=search]',other))input.value='';
          if(other.hasAttribute('data-part'))other.dataset.part='0';
        }
      }
      if(el.type!=='number')previewFilters(el.form);
    }
    else if(el.name==='sort')load(formPath(el.form));
  });
  root.addEventListener('input',event=>{
    const el=event.target;
    if(el.matches('.dc-facet [type=search]')){
      const group=el.closest('[data-part],[data-brand]');
      if(group){
        if(group.hasAttribute('data-part'))group.dataset.part='0';
        else findValues(el);
        previewFilters(el.form,group.hasAttribute('data-brand')?group:null);
      }else findValues(el);
    }
    if(el.matches('.dc-find-facet'))findGroups(el);
    if(el.matches('.dc-sheet [type=number]'))previewFilters(el.form);
    if(el.matches('.dc-range input')){stopPreview();draw(el.closest('.dc-weight'),el)}
  });
  root.addEventListener('keydown',event=>{
    const el=event.target;
    const gallery=el.closest('.dc-gallery');
    if(gallery&&['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();
      stepPhoto(gallery,event.key==='ArrowRight'?1:-1);
      if(el.matches('[data-image]'))select('[data-image][aria-pressed=true]',gallery)?.focus({preventScroll:true});
      return;
    }
    if(event.key==='Enter'&&el.matches('#dc-filters [type=search]')){event.preventDefault();return}
  });
  root.addEventListener('click',event=>{
    if(event.target.matches('.dc-lightbox')){event.target.close();return}
    if(event.target.matches('.dc-sheet')){
      const box=event.target.getBoundingClientRect();
      if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)closeFilters();
      return;
    }
    // Some browsers dispatch a compatibility click after a swipe.
    if(swiped&&event.detail&&swiped.contains(event.target)){
      swiped=null;event.preventDefault();return;
    }
    const link=event.target.closest('a');
    let button=event.target.closest('button');
    if(link&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&event.button===0){
      if(original&&link.matches('.dc-reset')){event.preventDefault();resetFilters();return}
      if(link.matches('[data-pack],[data-image]')){event.preventDefault();button=link}
      if(link.matches('[data-dc-link],.dc-more,.ll-nav [data-section=favorites]')){
        event.preventDefault();
        // A product from favorites uses the heart in the navigation
        // for its return path. Never treat a category link as a back action.
        const from=history.state?.dcFromCard;
        if(from&&link.pathname===from&&(from==='/favorites'||link.matches('.dc-back:not([rel])'))){
          history.back();return;
        }
        load(link.href,link.classList.contains('dc-more')?'more':'navigate',link.closest('.dc-grid .dc-card'));
      }
    }
    if(!button)return;
    if(button.matches('.dc-photo'))enlarge(button);
    if(button.matches('.dc-filter-toggle'))openFilters(button);
    if(button.matches('.dc-close'))closeFilters();
    if(button.hasAttribute('data-part-step')){
      const section=button.closest('[data-part]');
      section.dataset.part=String(+section.dataset.part+Number(button.dataset.partStep));
      select('[type=search]',section).focus({preventScroll:true});
      select('summary',section).scrollIntoView({block:'start'});
      previewFilters(button.form);
    }
    if(button.matches('.dc-view-toggle')){
      asList=button.dataset.view==='list';
      try{localStorage.setItem('ll:catalog:view',button.dataset.view)}catch{}
      display();
    }
    if(button.dataset.unit)chooseUnit(button.closest('.dc-actions'),button.dataset.unit);
    if(button.dataset.pack)choose(button.closest('.dc-card'),button.dataset.pack);
    if(button.dataset.slide)stepPhoto(button.closest('.dc-gallery'),Number(button.dataset.slide));
    if(button.dataset.image)showPhoto(button);
  });
  function display(){
    select('.dc-grid')?.classList.toggle('is-list',asList);
    for(const button of all('.dc-view-toggle')){
      button.setAttribute('aria-pressed',String((button.dataset.view==='list')===asList));
    }
  }
  function setup(){
    for(const units of all('.dc-units'))chooseUnit(units.closest('.dc-actions'),'1');
    pageTitle();
    restorePacks(root);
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
