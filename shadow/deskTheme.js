'use strict';

// Only the Shadow page loads this enhancement. The V2 form remains the sole
// owner of buyer lookup, filters, quantities, pricing, delivery and submission.
(()=>{
  const form=document.querySelector('form.df[data-shadow]');
  if(!form)return;
  if(document.querySelector('.ll-preview-bar')){
    form.addEventListener('submit',event=>{
      event.preventDefault();
      event.stopImmediatePropagation();
    },true);
    form.querySelector('.df-submit').inert=true;
  }
  const el=name=>document.getElementById('df-'+name);
  const make=(tag,cls='',text='')=>{
    const node=document.createElement(tag);
    node.className=cls;
    node.textContent=text;
    return node;
  };
  const cart=el('cart'),goods=cart.closest('section');
  const warehouse=form.elements.orderWarehouse,settings=warehouse.closest('section');
  const review=document.querySelector('.desk-review'),summary=document.querySelector('.df-total');
  const check=document.getElementById('desk-check');
  const countLabel=make('small','desk-packs');
  const badge=make('sup'),navIcon=document.querySelector('.ll-nav [aria-current=page] span');
  navIcon?.append(badge);
  goods.querySelector('h2').append(countLabel);
  settings.classList.add('desk-settings');
  // Keep the form's warehouse section before the picker. Match the keyboard
  // order to the visible columns (warehouse, then the 1C manager).
  settings.querySelector('h2').after(warehouse.closest('label'));
  el('picker-open').addEventListener('click',event=>{
    // New and pending customers can still submit an unpriced request.
    if(settings.hidden||!warehouse.validity.valueMissing)return;
    event.stopImmediatePropagation();
    go(warehouse);
    warehouse.reportValidity();
  },{capture:true});
  const first=settings.querySelector('[data-remember]');
  if(first){
    const manager=form.elements.order_manager;
    let saving=false;
    async function remember(){
      if(saving||settings.hidden||!warehouse.value||manager&&!manager.value)return;
      saving=true;
      first.textContent='Сохраняем выбор…';
      try{
        const body=new URLSearchParams({token:form.elements.token.value,action:'remember',
          orderWarehouse:warehouse.value,order_manager:manager?.value||''});
        const response=await fetch('/profile',{method:'POST',body,keepalive:true,redirect:'error'});
        if(!response.ok)throw Error('defaults');
        const {saved}=await response.json();
        first.textContent=saved?'Первый выбор сохранён. Дальнейшие изменения действуют только для этого заказа.':
          'В профиле уже есть настройки. Изменения действуют только для этого заказа.';
        warehouse.removeEventListener('change',remember);
        manager?.removeEventListener('change',remember);
      }catch{
        first.textContent='Не удалось сохранить выбор. Проверьте настройки в профиле.';
        saving=false;
      }
    }
    warehouse.addEventListener('change',remember);
    manager?.addEventListener('change',remember);
  }
  const find=el('client');
  if(find){
    find.placeholder='№ сайта или 1С, имя, телефон';
    find.setAttribute('aria-label','№ заказа сайта или 1С, имя, телефон или питомник');
  }
  for(const input of [warehouse,form.elements.order_manager]){
    const empty=input?.querySelector('option[value=""]');
    if(empty&&!input.disabled)empty.textContent='Выберите';
  }
  const avatar=make('span','desk-avatar');
  avatar.setAttribute('aria-hidden','true');
  el('selected').prepend(avatar);
  const kennel=el('kennels');
  const optional=make('details','desk-kennel');
  optional.append(make('summary','','Название питомника'),kennel.querySelector('label'));
  optional.open=!!optional.querySelector('input').value;
  kennel.append(optional);

  // The same warehouse can be changed while searching, without having to
  // close the picker. Only the original named select goes to the server.
  const store=warehouse.cloneNode(true);
  store.removeAttribute('name');
  store.removeAttribute('required');
  store.id='desk-store';
  const choose=store.querySelector('option[value=""]');
  if(choose&&!store.disabled)choose.disabled=true;
  store.setAttribute('aria-label','Склад заказа для подбора товаров');
  store.addEventListener('change',()=>{
    warehouse.value=store.value;
    warehouse.dispatchEvent(new Event('change',{bubbles:true}));
  });
  warehouse.addEventListener('change',()=>{store.value=warehouse.value});
  el('available-wrap').before(store);

  function productCard(item){
    if(!item.matches?.('.df-item')||item.querySelector('.desk-rate'))return;
    const meta=item.querySelector('.df-info > small');
    if(!meta)return;
    const parts=meta.textContent.split(' · '),price=parts.at(-1);
    if(price!=='Без цены'&&!price.endsWith('₽'))return;
    meta.textContent=parts.slice(0,-1).join(' · ');
    const rate=make('div','desk-rate');
    rate.append(make('b','',price));
    if(price==='Без цены')rate.append(make('small','','Цена вручную в заказе'));
    const action=make('div','desk-action');
    action.append(rate,item.querySelector('.df-add'));
    item.append(action);
  }
  new MutationObserver(records=>{
    for(const record of records)record.addedNodes.forEach(productCard);
  }).observe(el('products'),{childList:true});

  // A zero on a different warehouse must not suggest a shortage on
  // the selected one. Keep the full labels available to screen readers.
  function compactStock(container){
    const update=badge=>{
      const full=badge.textContent;
      const parsed=full.match(/^(.+?) (?:· )?(\d+) шт\.(?: · Под обеспечение)?$/);
      if(!parsed)return;
      const [,name,n]=parsed;
      badge.title=full;
      badge.setAttribute('aria-label',full);
      badge.textContent=(name==='Санкт-Петербург'?'СПб':name)+' · '+n;
    };
    const all=root=>root.querySelectorAll?.('.df-stock [data-store]').forEach(update);
    all(container);
    new MutationObserver(records=>{
      for(const record of records){
        if(record.target.matches('.df-stock [data-store]'))update(record.target);
        else for(const child of record.addedNodes)all(child);
      }
    }).observe(container,{childList:true,subtree:true});
  }
  compactStock(el('products'));
  compactStock(cart);

  const packs=new Intl.PluralRules('ru');
  const amount=n=>n+' '+({one:'упаковка',few:'упаковки',many:'упаковок'}[packs.select(n)]||'упаковки');
  const manual=make('button','desk-manual');
  manual.type='button';
  check.append(manual);
  function go(target){
    if(!target)return;
    target.focus({preventScroll:true});
    target.scrollIntoView({block:'center'});
  }
  function refresh(){
    const buyer=el('selected').querySelector('b')?.textContent;
    avatar.textContent=buyer?.trim().split(/\s+/).slice(0,2).map(name=>name[0]).join('').toUpperCase()||'';
    const rows=[...cart.querySelectorAll('.df-item')];
    const qty=rows.reduce((n,row)=>n+(row.querySelector('.df-controls input')?.valueAsNumber||0),0);
    const draft=el('amount').hidden;
    for(const row of rows){
      const meta=row.querySelector('.df-info > small');
      const label=row.querySelector('.df-pricing label');
      const pack=meta?.textContent.split(' · ')[0];
      if(label&&pack&&!pack.startsWith('Арт.'))label.firstChild.textContent='Цена за '+pack+', ₽';
    }
    const price=cart.querySelector('.df-pricing input[aria-invalid=true]:enabled');
    const lots=[...cart.querySelectorAll('.df-lot-block')];
    const due=lots.reduce((n,box)=>n+Number(box.dataset.supply||0),0);
    const custom=lots.filter(box=>box.dataset.manual==='1');
    countLabel.hidden=badge.hidden=!qty;
    countLabel.textContent=amount(qty);
    badge.textContent=String(qty);
    store.hidden=draft;
    store.value=warehouse.value;
    review.querySelector('small').textContent=amount(qty);
    review.querySelector('strong').textContent=draft?'Заявка без цен':price?'Нужна цена':el('amount').textContent;
    review.hidden=!rows.length;
    check.hidden=!rows.length||draft;
    if(check.hidden)return;
    const blocked=el('blocked');
    const message=!blocked.hidden?blocked.textContent:!warehouse.value?'Выберите склад для проверки остатков.':
      lots.some(box=>box.dataset.checked!=='1')?'Проверяем остатки…':
      due?'Под обеспечение · '+amount(due)+' из '+qty+'. Уточните срок поступления.':'Все товары есть на складе.';
    check.querySelector('span').textContent=message;
    check.classList.toggle('desk-ready',blocked.hidden&&!!warehouse.value&&!due&&lots.every(box=>box.dataset.checked==='1'));
    manual.hidden=!custom.length;
    if(custom.length){
      const box=custom[0],input=box.closest('.df-item').querySelector('.df-pricing input');
      const unit=window.deskPrice(input.value);
      manual.textContent='Цена вручную · '+(box.dataset.sku||'товар')+(unit>0?' · '+unit.toLocaleString('ru-RU')+' ₽':'')+
        (custom.length>1?' и ещё '+(custom.length-1):'');
      manual.onclick=()=>go(price||input);
    }
  }
  // The actual computed total changes after each cart, customer, stock and
  // delivery update. Do not calculate a second order amount in the toolbar.
  new MutationObserver(refresh).observe(el('amount'),{childList:true});
  refresh();
  summary.tabIndex=-1;
  review.querySelector('button').onclick=()=>{
    if(!form.elements.subject.value&&find)return go(find);
    const invalid=[...form.querySelectorAll(':invalid')].find(e=>e.willValidate&&e.getClientRects().length);
    go(invalid||(!el('blocked').hidden&&cart.querySelector('.df-lot-block .df-warning')?.parentElement)||summary);
  };
  new IntersectionObserver(([entry])=>{
    review.classList.toggle('desk-at-total',entry.isIntersecting);
  },{rootMargin:'0px 0px -76px 0px'}).observe(summary);
})();
