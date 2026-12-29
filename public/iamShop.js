(() => {
  const shop = document.querySelector('.iam-shop');
  if (!shop) return;
  shop.classList.add('enhanced');
  const display=shop.querySelector('[data-display]');
  const grid=shop.querySelector('.iam-tiles');
  if(display && grid){
    display.hidden=false;
    function layout(rows){
      grid.classList.toggle('rows',rows);
      grid.dispatchEvent(new Event('catalog:layout'));
      display.textContent=rows?'Плиткой':'Списком';
    }
    try { layout(localStorage.getItem('catalog-layout')==='rows'); } catch {}
    display.addEventListener('click',()=>{
      layout(!grid.classList.contains('rows'));
      try {localStorage.setItem('catalog-layout',grid.classList.contains('rows')?'rows':'grid');} catch {}
    });
  }
  // Keep the real product link as a fallback. Fetch only on a deliberate choice.
  let switching=false;
  if(location.pathname==='/app/shop' && grid)grid.addEventListener('click',async event=>{
    const link=event.target.closest('a[data-variant]');
    if(!link||event.button!==0||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    event.preventDefault();
    const tile=link.closest('.iam-tile');
    if(switching||shop.dataset.saving||!tile||link.hasAttribute('aria-current'))return;
    const url=new URL(location.href);
    const siblingIds=new Set(Array.from(tile.querySelectorAll('a[data-variant]'),a=>a.dataset.variant));
    const others=url.searchParams.getAll('variant').filter(id=>!siblingIds.has(id));
    url.searchParams.delete('variant');
    for(const id of others.slice(-48))url.searchParams.append('variant',id);
    url.searchParams.append('variant',link.dataset.variant);
    if(url.hash==='#'+tile.id)url.hash='#item-'+link.dataset.variant;
    switching=true;
    tile.setAttribute('aria-busy','true');
    try{
      const request=new URL(url);
      request.searchParams.set('tile',link.dataset.variant);
      const response=await fetch(request,{cache:'no-store'});
      if(!response.ok||response.redirected)return location.reload();
      const fresh=await response.json();
      if(!tile.isConnected)return;
      if(!fresh||['kind','context','epoch','revision','status','cartVersion'].some(k=>String(fresh[k])!==shop.dataset[k]))return location.reload();
      const template=document.createElement('template');
      template.innerHTML=fresh.html;
      const next=template.content.firstElementChild;
      if(!next||next.id!=='item-'+link.dataset.variant||!next.matches('.iam-tile'))return location.reload();
      history.replaceState(history.state,'',url);
      tile.replaceWith(next);
      next.querySelector('a[aria-current]')?.focus({preventScroll:true});
    }catch{location.assign(link.href);}
    finally{switching=false;tile.removeAttribute('aria-busy');}
  });
  shop.addEventListener('input',e=>{
    if(e.target.matches('.iam-step input'))e.target.closest('.iam-step').classList.add('dirty');
  });
  shop.addEventListener('keydown',e=>{
    if(e.key==='Enter'&&e.target.matches('.iam-step input')){
      e.preventDefault();
      e.target.form.requestSubmit(e.target.form.querySelector('button.btn'));
    }
  });

  // Recalculate conditional offers on the server, keeping the visible gallery,
  // filters and the user's position intact. Never mix different role contexts.
  async function reprice(form,version,href,submitter) {
    const response=await fetch(href,{cache:'no-store'});
    if(!response.ok||response.redirected)return location.reload();
    const doc=new DOMParser().parseFromString(await response.text(),'text/html');
    const fresh=doc.querySelector('.iam-shop');
    if(location.href!==href||!form.isConnected||!fresh||fresh.dataset.cartVersion!==String(version)||
      ['context','kind','status','revision','epoch'].some(k=>fresh.dataset[k]!==shop.dataset[k]))return location.reload();
    const blocks='.iam-tile .pcard-body,.store-product .p-info';
    const old=[...shop.querySelectorAll(blocks)],next=[...fresh.querySelectorAll(blocks)];
    if(old.length!==next.length||old.some((el,i)=>el.closest('.iam-tile')?.id!==next[i].closest('.iam-tile')?.id))
      return location.reload();
    const index=old.indexOf(form.closest(blocks));
    if(index<0)return location.reload();
    const top=form.getBoundingClientRect().top;
    old.forEach((el,i)=>el.replaceWith(next[i]));
    const updated=next[index].querySelector('.iam-add');
    if(updated){
      scrollBy(0,updated.getBoundingClientRect().top-top);
      const control=submitter?.name==='step'&&updated.querySelector('[value="'+submitter.value+'"]');
      (control||updated.querySelector('.iam-step input,.btn-add'))?.focus({preventScroll:true});
    }
    shop.dataset.cartVersion=version;
    for(const field of shop.querySelectorAll('input[name=version]'))field.value=version;
  }

  shop.addEventListener('submit', async event => {
    const form=event.target;
    if(!form.matches('.iam-add')||form.dataset.refresh==='1')return;
    event.preventDefault();
    if(shop.dataset.saving||switching)return;
    const body=new URLSearchParams(new FormData(form));
    if(event.submitter?.name==='step')body.set('step',event.submitter.value);
    const href=location.href;
    shop.dataset.saving='1';
    form.setAttribute('aria-busy','true');
    try {
      const response=await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body});
      if([401,403,409].includes(response.status)||response.redirected)return location.reload();
      if(!response.ok)throw Error();
      const {count,version}=await response.json();
      for(const badge of document.querySelectorAll('[data-count]')){
        badge.textContent=count;
        if(badge.classList.contains('cnt'))badge.classList.toggle('hide',!count);
      }
      await reprice(form,version,href,event.submitter);
    } catch {
      // A lost POST response is never an invitation to retry it automatically.
      const status=form.querySelector('a[role=status]');
      status.hidden=false;
      status.classList.add('error');
      status.textContent='Проверьте количество в корзине';
    } finally {
      form.removeAttribute('aria-busy');
      delete shop.dataset.saving;
      document.dispatchEvent(new Event('catalog:updated'));
    }
  });

  // Меняется высота фильтров и карточек, поэтому возвращаемся к тому же товару.
  const position = history.state?.iamPosition;
  if (position) {
    history.replaceState({...history.state,iamPosition:null}, '');
    const anchor = document.getElementById(position.id);
    const top = anchor ? anchor.getBoundingClientRect().top + scrollY - position.offset : position.y;
    scrollTo(0,top);
    history.scrollRestoration = 'auto';
  }
  let checking = false;
  async function checkAccess() {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const response = await fetch('/app/shop/status', {cache:'no-store'});
      if (response.redirected || [401,403].includes(response.status)) return location.reload();
      if (!response.ok) return;
      const current = await response.json();
      if (['context','kind','status','revision','epoch'].every(k => String(current[k]) === shop.dataset[k])) return;
      const item = [...shop.querySelectorAll('[id^=item-]')].find(el => el.getBoundingClientRect().bottom > 0);
      const position = {id:item?.id,offset:item?.getBoundingClientRect().top,y:scrollY};
      history.scrollRestoration = 'manual';
      history.replaceState({...history.state,iamPosition:position}, '');
      location.reload();
    } catch { /* Повтор при следующем открытии вкладки или по таймеру. */ }
    finally { checking = false; }
  }
  addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  document.addEventListener('visibilitychange',checkAccess);
  setInterval(checkAccess, 8000);
})();
