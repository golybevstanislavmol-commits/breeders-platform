'use strict';
// Only the selected layout is requested. Never stage both galleries in the DOM:
// the preload scanner can start fetching images before CSS hides an element.
(()=>{
  const loading=document.getElementById('catalog-loading');
  if(!loading)return;
  const root=document.createElement('div');
  root.id='desktop-catalog';
  const wide=window.matchMedia('(min-width: 1024px)');
  const select=(css,el=root)=>el.querySelector(css);
  const all=(css,el=root)=>[...el.querySelectorAll(css)];
  const retry=select('button',loading),note=select('p',loading),basic=select('a',loading);
  let listing,asking,timer,observer,mobile,writing=false,keyboard=-1;
  const status=document.createElement('p');
  status.className='dc-status';
  status.setAttribute('role','status');
  status.hidden=true;
  loading.before(status);
  function message(s=''){
    status.hidden=!s;
    status.textContent=s;
  }
  async function read(path,mode,signal){
    const response=await fetch(path,{headers:{'X-LL-Desktop':mode},signal,credentials:'same-origin'});
    if(response.status===503)throw Error('Каталог временно недоступен. Попробуйте ещё раз.');
    if(!response.ok||response.redirected)throw Error('Обновите страницу и проверьте вход в кабинет.');
    const template=document.createElement('template');
    template.innerHTML=await response.text();
    const fragment=template.content.firstElementChild;
    if(fragment?.dataset.dcFragment!==mode)throw Error('Обновите страницу и проверьте вход в кабинет.');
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
    document.querySelectorAll('.ll-desktop-count').forEach(el=>el.textContent=Number(links.dataset.cartCount)||'');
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
    const desktop=wide.matches;
    if(!desktop&&operation!=='initial')return;
    const append=operation==='more';
    observer?.disconnect();close();message();
    listing?.abort();
    const ctrl=listing=new AbortController();
    root.setAttribute('aria-busy','true');
    try{
      const doc=await read(u.href,desktop?'list':'mobile',ctrl.signal);
      if(wide.matches!==desktop||ctrl.signal.aborted)return;
      if(!desktop){
        mobile=select('.catalog',doc);
        if(!mobile)throw Error('Не удалось загрузить товары.');
        loading.hidden=true;
        loading.after(mobile);
        // Restore native #gallery and #product-ID jumps after mobile GET/POST.
        if(/^#(?:gallery|product-\d+)$/.test(u.hash))
          document.getElementById(u.hash.slice(1))?.scrollIntoView();
        return;
      }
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
        if(!root.isConnected){
          loading.hidden=true;
          loading.after(root);
        }
        all('.dc-weight').forEach(el=>draw(el));
        if(operation==='navigate')window.scrollTo(0,0);
        if(operation==='back')window.scrollTo(0,history.state?.dcScroll||0);
      }
      nextPage();
    }catch(error){
      if(ctrl.signal.aborted)return;
      const detail=error instanceof TypeError?'Не удалось загрузить товары. Проверьте подключение.':error.message;
      if(loading.hidden)message(detail);
      else{
        note.textContent=detail;
        retry.hidden=basic.hidden=false;
      }
    }finally{
      if(!ctrl.signal.aborted)root.removeAttribute('aria-busy');
    }
  }
  function submit(form){
    const params=new URLSearchParams();
    for(const [key,value] of new FormData(form))if(value.trim())params.append(key,value.trim());
    load('/catalog?'+params);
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
  function brand(input){
    const section=input.closest('.dc-facet'),more=select('details',section);
    const q=input.value.toLowerCase().trim();
    let any=false;
    for(const check of all('.dc-check',section)){
      check.hidden=!check.textContent.toLowerCase().includes(q);
      if(!check.hidden)any=true;
    }
    select('.dc-brand-empty',section).hidden=any;
    if(more){
      if(!q&&more.dataset.restore!==undefined){more.open=more.dataset.restore==='1';delete more.dataset.restore}
      if(q){more.dataset.restore??=more.open?'1':'0';more.open=true}
      select('summary',more).hidden=!!q;
    }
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
    }
  }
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
      if(!root.isConnected)return;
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
      if(!root.isConnected)start();
    }
  }
  root.addEventListener('submit',event=>{
    const f=event.target;
    if(f.matches('.dc-search,#dc-filters')){event.preventDefault();submit(f)}
    else if(f.closest('.dc-actions')){event.preventDefault();save(f,event.submitter)}
  });
  root.addEventListener('change',event=>{
    if(event.target.form?.id==='dc-filters'&&event.target.type!=='search')submit(event.target.form);
  });
  root.addEventListener('input',event=>{
    const el=event.target;
    if(el.matches('.dc-search [name=q]'))suggest(el);
    if(el.matches('.dc-facet [type=search]'))brand(el);
    if(el.matches('.dc-range input'))draw(el.closest('.dc-weight'),el);
  });
  root.addEventListener('focusin',event=>{if(event.target.matches('.dc-search [name=q]'))suggest(event.target)});
  root.addEventListener('focusout',event=>{if(event.target.closest('.dc-search')&&!event.relatedTarget?.closest('.dc-search'))close()});
  root.addEventListener('mousedown',event=>{if(event.target.closest('#dc-suggestions'))event.preventDefault()});
  document.addEventListener('pointerdown',event=>{if(!event.target.closest('.dc-search'))close()});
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
    const button=event.target.closest('button'),link=event.target.closest('a');
    if(link&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&event.button===0){
      if(link.matches('[data-dc-link],.dc-more')){
        event.preventDefault();load(link.href,link.classList.contains('dc-more')?'more':'navigate');
      }
    }
    if(!button)return;
    if(button.matches('.dc-clear')){
      const q=select('.dc-search [name=q]');q.value='';q.focus();suggest(q);
    }
    if(button.dataset.pack)choose(button.closest('.dc-card'),button.dataset.pack);
    if(button.dataset.image){
      const gallery=button.closest('.dc-gallery');
      select('.dc-photo img',gallery).src=button.dataset.image;
      all('[data-image]',gallery).forEach(b=>b.setAttribute('aria-pressed',String(b===button)));
    }
  });
  function start(){
    listing?.abort();observer?.disconnect();close();message();
    root.remove();root.replaceChildren();
    mobile?.remove();mobile=null;
    loading.hidden=false;
    note.textContent='Загружаем товары…';
    retry.hidden=basic.hidden=true;
    basic.href='/catalog?basic=1'+(location.search?'&'+location.search.slice(1):'')+location.hash;
    // A resize during a cart update should read the updated quantity.
    if(!writing)load(location.href,'initial');
  }
  window.addEventListener('popstate',()=>{if(wide.matches)load(location.href,'back')});
  wide.addEventListener('change',start);
  retry.addEventListener('click',start);
  start();
})();
