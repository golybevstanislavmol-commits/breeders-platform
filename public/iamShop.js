(() => {
  const shop = document.querySelector('.iam-shop');
  if (!shop) return;
  const input = shop.querySelector('input[name=q]');
  let options = document.getElementById('iam-suggest');
  const display=shop.querySelector('[data-display]');
  const grid=shop.querySelector('.iam-tiles');
  if(display && grid){
    function layout(rows){
      grid.classList.toggle('rows',rows);
      display.textContent=rows?'Плиткой':'Списком';
    }
    try { layout(localStorage.getItem('catalog-layout')==='rows'); } catch {}
    display.addEventListener('click',()=>{
      layout(!grid.classList.contains('rows'));
      try {localStorage.setItem('catalog-layout',grid.classList.contains('rows')?'rows':'grid');} catch {}
    });
  }
  if(input&&options){
    input.removeAttribute('list');
    const list=document.createElement('nav');
    list.setAttribute('aria-label','Подсказки поиска');
    list.className='iam-hints';
    options.remove();
    input.closest('.iam-query').after(list);
    document.addEventListener('click',e=>{if(!list.contains(e.target)&&e.target!==input)list.replaceChildren();});
    input.addEventListener('keydown',e=>{if(e.key==='Escape')list.replaceChildren();});
    options=list;
  }
  let timer;
  input?.addEventListener('input', () => {
    clearTimeout(timer);
    options.replaceChildren();
    const q = input.value.trim();
    if (q.length < 2) return;
    timer = setTimeout(async () => {
      try {
        const response = await fetch('/app/shop/suggest?' + new URLSearchParams({q}), {cache: 'no-store'});
        if (!response.ok || response.redirected) return;
        const {products} = await response.json();
        if (q !== input.value.trim()) return;
        for (const p of products) {
          const a=document.createElement('a');
          a.href=p.href;
          if(p.image){
            const image=document.createElement('img');image.src=p.image;image.alt='';
            a.append(image);
          }
          a.append([p.label,p.pack,p.sku&&'Арт. '+p.sku,p.stockLabel].filter(Boolean).join(' · '));
          options.append(a);
        }
      } catch { /* Обычный поиск доступен и без подсказок. */ }
    }, 220);
  });

  shop.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('.iam-add') || form.dataset.refresh==='1') return;
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const status = form.querySelector('a');
    status.hidden = false;
    try {
      const response = await fetch(form.action, {
        method:'POST', headers:{Accept:'application/json'}, body:new URLSearchParams(new FormData(form)),
      });
      if (response.status === 409 || response.status === 403 || response.redirected) return location.reload();
      if (!response.ok) throw Error();
      const {qty,count,version} = await response.json();
      // Other cards may now offer a different gift or a different amount
      // after points. Keep the current catalog and restore its scroll position.
      if(form.dataset.refresh==='reprice'){
        const item=form.closest('[id^=item-]');
        const position={id:item?.id,offset:item?.getBoundingClientRect().top,y:scrollY};
        history.scrollRestoration='manual';
        history.replaceState({...history.state,iamPosition:position},'');
        return location.reload();
      }
      shop.dataset.cartVersion=version;
      for (const field of shop.querySelectorAll('input[name=version]'))field.value=version;
      shop.querySelector('[data-count]').textContent = count;
      status.textContent = 'В корзине · ' + qty;
    } catch {
      // Не повторять без проверки корзины, если ответ на POST потерялся.
      status.textContent = 'Проверьте количество в корзине';
    } finally { button.disabled = false; }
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
