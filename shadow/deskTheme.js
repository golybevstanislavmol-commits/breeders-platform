'use strict';

// Only the Shadow page loads this enhancement. The V2 form remains the sole
// owner of buyer lookup, filters, quantities, pricing, delivery and submission.
(()=>{
  const form=document.querySelector('form.df[data-shadow]');
  if(!form)return;
  const el=name=>document.getElementById('df-'+name);
  const make=(tag,cls='',text='')=>{
    const node=document.createElement(tag);
    node.className=cls;
    node.textContent=text;
    return node;
  };
  const cart=el('cart'),products=el('products'),goods=cart.closest('section');
  const warehouse=form.elements.orderWarehouse,settings=warehouse.closest('section');
  const review=document.querySelector('.desk-review'),summary=document.querySelector('.df-total');
  const check=document.getElementById('desk-check');
  const countLabel=make('small','desk-packs');
  const badge=make('sup'),navIcon=document.querySelector(".ll-nav [href='/manager/v2-orders'] span");
  navIcon?.append(badge);
  goods.querySelector('h2').append(countLabel);
  settings.classList.add('desk-settings');
  el('picker-open').addEventListener('click',event=>{
    // Only pending contacts can skip the warehouse for an unpriced request.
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
  const notice=document.querySelector('.desk-safety');
  if(notice)summary.append(notice);
  // A repeat has a fixed buyer. A guest awaiting approval can only
  // repeat the product selection, so there are no updated prices yet.
  if(form.elements.repeat_id&&!el('pending').hidden){
    const hint=form.querySelector('.df-main > .df-repeat > span');
    if(hint)hint.textContent='Проверьте состав заявки. Исходный заказ останется без изменений.';
    summary.querySelector('h2').textContent='Состав заявки';
    if(notice)notice.textContent='Заявка сохранится как черновик и не поступит в обработку.';
  }
  el('blocked').before(check);
  const kennel=el('kennels');
  const optional=make('details','desk-kennel');
  optional.append(make('summary','','Название питомника'),kennel.querySelector('label'));
  optional.open=!!optional.querySelector('input').value;
  kennel.append(optional);

  // The same warehouse can be changed while searching, without having to
  // close the picker. Only the original named select goes to the server.
  const store=make('select');
  store.id='desk-store';
  store.disabled=warehouse.disabled;
  for(const original of warehouse.options){
    const option=new Option(original.text,original.value);
    option.disabled=original.disabled||!original.value;
    store.add(option);
  }
  store.setAttribute('aria-label','Склад заказа для подбора товаров');
  store.addEventListener('change',()=>{
    warehouse.value=store.value;
    warehouse.dispatchEvent(new Event('change',{bubbles:true}));
  });
  warehouse.addEventListener('change',()=>{store.value=warehouse.value});
  el('available-wrap').before(store);

  function splitPrice(item){
    const meta=item.querySelector('.df-info > small');
    if(!meta)return '';
    const parts=meta.textContent.split(' · '),price=parts.at(-1);
    if(price!=='Без цены'&&!price.endsWith('₽'))return '';
    meta.textContent=parts.slice(0,-1).join(' · ');
    return price;
  }
  // Both the list and the order use the same product ID. Picker controls
  // delegate to the original V2 inputs so all changes pass its validation.
  const attr=(node,props)=>Object.assign(node,props);
  function action(cls,label,fn,text=''){
    const b=attr(make('button',cls,text),{type:'button',title:label});
    b.setAttribute('aria-label',label);
    b.addEventListener('click',fn);
    return b;
  }
  const paths={
    pen:'M14.8 5.2 18 2l4 4-3.2 3.2m-4-4L4 16l-1 5 5-1L18.8 9.2z',
    delete:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
    person:'M4 21v-2a8 6 0 0 1 16 0v2M17 7a5 5 0 1 1-10 0 5 5 0 1 1 10 0',
    search:'M17.4 17.4 22 22M19 10.5a8.5 8.5 0 1 1-17 0 8.5 8.5 0 1 1 17 0',
    pack:'M3 7 12 2l9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10M8 4.5l9 5'
  };
  function icon(name){
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('class','dd-icon dd-'+name);
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    const path=document.createElementNS(svg.namespaceURI,'path');
    path.setAttribute('d',paths[name]);
    svg.append(path);
    return svg;
  }
  function pencil(label,fn){
    const button=action('dd-pencil',label,fn);
    button.append(icon('pen'));
    return button;
  }
  const input=(field,value)=>{
    field.value=value;
    field.dispatchEvent(new Event('input',{bubbles:true}));
  };
  const money=value=>value.toLocaleString('ru-RU',{minimumFractionDigits:Number.isInteger(value)?0:2,maximumFractionDigits:2})+' ₽';
  const city=make('span','dd-city');
  el('selected').prepend(icon('person'));
  el('product').before(icon('search'));
  el('buyer').after(city);

  // Keep the single V2 group of delivery points, its validation and notes.
  const points=Array.from(form.querySelectorAll('input[name=point]'));
  const places=make('details','desk-places'),place=make('summary');
  if(points.length>1){
    const labels=points.map(radio=>radio.closest('label'));
    labels[0].before(places);
    places.append(place,...labels);
    places.addEventListener('invalid',()=>{places.open=true},true);
    places.addEventListener('change',()=>{
      places.open=false;
      place.focus({preventScroll:true});
    });
  }

  // V2 cycles through all buttons. A selected row has hidden alternatives,
  // so skip those without disturbing text input or native Tab navigation.
  el('picker').addEventListener('keydown',e=>{
    if(e.isComposing||!['ArrowDown','ArrowUp'].includes(e.key))return;
    const field=el('product');
    if(e.target!==field&&!products.contains(e.target))return;
    e.stopPropagation();
    if(e.target.matches('.dd-input'))return;
    const controls=[field,...Array.from(products.querySelectorAll('button:enabled'))
      .filter(n=>n.getClientRects().length)];
    const index=controls.indexOf(e.target);
    if(index<0||controls.length<2)return;
    e.preventDefault();
    controls[(index+controls.length+(e.key==='ArrowDown'?1:-1))%controls.length].focus();
  },true);

  const highlights=new Set(document.querySelector('[data-filter-highlights]')?.dataset.filterHighlights.split(' ').filter(Boolean));
  new MutationObserver(()=>{
    const field=document.querySelector('#df-filters .brand-search');
    if(field&&!field.previousElementSibling?.matches('.dd-search'))field.before(icon('search'));
    for(const section of document.querySelectorAll('#df-filters .df-filter-groups fieldset')){
      const key=section.querySelector('[name]')?.name;
      section.classList.toggle('df-highlight',highlights.has(key==='wmin'?'pack':key));
    }
  }).observe(document.querySelector('#df-filters .df-filter-groups'),{childList:true});

  function decorateCart(row){
    const price=row.querySelector('.df-pricing input');
    const remove=row.querySelector('.df-delete');
    if(!remove||remove.querySelector('.dd-delete'))return;
    remove.append(icon('delete'));
    if(!price)return;
    row.prepend(icon('pack'));
    const rate=row.querySelector('.df-pricing');
    const toggle=pencil('Изменить цену за упаковку',()=>{
      row.classList.add('dd-editing');
      price.focus();price.select();
    });
    const done=action('dd-finish','Завершить изменение цены',()=>{
      if(!price.reportValidity())return;
      row.classList.remove('dd-editing');
      toggle.focus({preventScroll:true});
    },'Готово');
    price.addEventListener('keydown',e=>{
      if(e.key==='Enter'){e.preventDefault();done.click()}
    });
    price.addEventListener('input',()=>{
      if(document.activeElement===price)row.classList.add('dd-editing');
    });
    rate.querySelector('.df-warning').before(done);
    row.querySelector('.df-controls').append(toggle);
  }
  const pickers=new WeakMap();
  function decorateProduct(row){
    const add=row.querySelector('.df-add');
    const id=Number(row.querySelector('.df-in-order')?.id.slice('df-in-order-'.length));
    if(!add||!Number.isSafeInteger(id)||id<1)return;
    const name=row.querySelector('.df-info>:first-child').textContent;
    const originalPrice=splitPrice(row);
    const discount=row.querySelector('.df-discount');
    const line=()=>el('lot-'+id)?.closest('.df-item');
    const selectItem=attr(make('input','dd-select'),{type:'checkbox'});
    selectItem.setAttribute('aria-label','Включить в заказ — '+name);
    selectItem.addEventListener('change',()=>{
      if(selectItem.checked)add.click();
      else line()?.querySelector('.df-delete')?.click();
      update();
    });
    const actions=make('div','dd-actions'),step=make('div','dd-step');
    function adjust(delta){
      const field=line()?.querySelector('.df-controls input');
      if(!field)return;
      const qty=field.valueAsNumber||0;
      if(delta<0&&qty<=1)line().querySelector('.df-delete').click();
      else input(field,Math.min(+field.max,qty+delta));
    }
    const qty=make('b','dd-qty');
    const increase=action('dd-plus','Увеличить количество — '+name,()=>adjust(1),'+');
    step.append(action('dd-minus','Уменьшить количество — '+name,()=>adjust(-1),'−'),qty,increase);
    const cost=make('div','dd-product-price'),unit=make('b','');
    const value=attr(make('input','dd-input'),{inputMode:'decimal',autocomplete:'off',placeholder:'Цена, ₽'});
    value.setAttribute('aria-label','Цена за упаковку, ₽ — '+name);
    value.addEventListener('input',()=>{
      const original=line()?.querySelector('.df-pricing input');
      if(original)input(original,value.value);
    });
    function finish(){
      if(value.getAttribute('aria-invalid')!=='true'){
        const original=line()?.querySelector('.df-pricing input');
        original?.dispatchEvent(new Event('change',{bubbles:true}));
        if(original)value.value=original.value;
        actions.classList.remove('dd-editing');
      }
    }
    value.addEventListener('blur',finish);
    value.addEventListener('keydown',e=>{
      if(e.key==='Enter'){e.preventDefault();value.blur()}
    });
    const edit=pencil('Изменить цену — '+name,()=>{
      actions.classList.add('dd-editing');
      value.focus();value.select();
    });
    const manual=make('small','','Цена вручную');
    cost.append(unit,edit,value,manual);
    actions.append(step,cost,add);
    add.addEventListener('click',()=>{
      if(document.activeElement!==add||!line())return;
      update();
      (value.getClientRects().length?value:increase).focus({preventScroll:true});
    });
    const info=row.querySelector('.df-info');
    const shortage=make('span','dd-supply');
    const lots=action('dd-lots','Выбрать серии — '+name,()=>line()?.querySelector('.df-lot-edit')?.click(),'Выбрать серии');
    lots.setAttribute('aria-haspopup','dialog');
    info.append(shortage,lots);
    row.prepend(selectItem,icon('pack'));
    row.append(actions);
    function update(){
      const current=line(),box=el('lot-'+id),chosen=row.querySelector('.df-chosen');
      const due=Number(box?.dataset.supply||0);
      shortage.hidden=!due&&!/ · 0(?: шт\.(?: · Под обеспечение)?)?$/.test(chosen?.textContent||'');
      shortage.textContent=due?'Под обеспечение · '+due+' шт.':'Под обеспечение';
      lots.hidden=!current?.querySelector('.df-lot-edit:enabled')||box.hidden;
      selectItem.checked=!!current;
      add.hidden=!!current;
      step.hidden=edit.hidden=value.hidden=!current;
      if(discount)discount.hidden=!!current&&box.dataset.manual==='1';
      if(!current){
        actions.classList.remove('dd-editing');
        value.removeAttribute('aria-invalid');
        value.value='';
        cost.hidden=!originalPrice||el('amount').hidden;
        unit.textContent=originalPrice;
        manual.hidden=originalPrice!=='Без цены';
        return;
      }
      const count=current.querySelector('.df-controls input');
      qty.textContent=count.value||'—';
      increase.disabled=count.valueAsNumber>=+count.max;
      const rate=current.querySelector('.df-pricing input');
      cost.hidden=rate.disabled;
      if(rate.disabled)return;
      const n=window.deskPrice(rate.value);
      unit.textContent=n?money(n):'—';
      if(document.activeElement!==value)value.value=rate.value;
      value.setAttribute('aria-invalid',String(!n));
      manual.hidden=box.dataset.manual!=='1';
    }
    pickers.set(row,update);
    return update;
  }

  function updatePicker(){
    if(!el('picker').open)return;
    for(const item of products.querySelectorAll('.df-item'))pickers.get(item)?.();
  }
  el('picker-open').addEventListener('click',updatePicker);
  new MutationObserver(records=>{
    for(const record of records)for(const item of record.addedNodes){
      if(!item.matches?.('.df-item')||pickers.has(item))continue;
      decorateProduct(item)?.();
    }
  }).observe(products,{childList:true});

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
    // Delivery is a quote until the first line is added. The empty order
    // should show the same zero as its subtotal, not the courier tariff.
    const total=el('amount'),subtotal=el('cost');
    if(!el('add-products').hidden&&!total.hidden&&total.textContent!==subtotal.textContent){
      total.textContent=subtotal.textContent;
    }
    const buyerCity=el('selected').querySelector('.df-info small')?.textContent.split(' · ')
      .find(t=>t&&!/^\+?\d|^(Архив|Без кабинета|Есть кабинет|Есть адрес доставки|Не связываться)$/.test(t));
    city.textContent=buyerCity||'';
    const current=points.find(r=>r.checked);
    if(places.isConnected)place.textContent=current?
      [current.dataset.place,current.dataset.hours,current.closest('label').querySelector('.df-pickup-note')?.textContent]
        .filter(Boolean).join(' · '):'Выберите пункт самовывоза';
    updatePicker();
    const rows=[...cart.querySelectorAll('.df-item')];
    const qty=rows.reduce((n,row)=>n+(row.querySelector('.df-controls input')?.valueAsNumber||0),0);
    const draft=el('amount').hidden;
    for(const row of rows){
      decorateCart(row);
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
    const partial=!draft&&!price&&el('caption').textContent==='Без доставки';
    review.querySelector('small').textContent=amount(qty)+(partial?' · без доставки':'');
    review.querySelector('strong').textContent=draft?'Заявка без цен':price?'Нужна цена':el('amount').textContent;
    review.hidden=!rows.length;
    check.hidden=!rows.length||draft;
    if(check.hidden)return;
    const blocked=el('blocked');
    const message=!blocked.hidden?blocked.textContent:!warehouse.value?'Выберите склад для проверки остатков.':
      lots.some(box=>box.dataset.checked==='unknown')?'Остатки не проверены. Можно сохранить цену.':
      lots.some(box=>box.dataset.checked!=='1')?'Проверяем остатки…':
      due?'Под обеспечение · '+amount(due)+' из '+qty+'. Уточните срок поступления.':'Все товары есть на складе.';
    check.querySelector('span').textContent=message;
    check.classList.toggle('desk-ready',blocked.hidden&&!!warehouse.value&&!due&&lots.every(box=>box.dataset.checked==='1'));
    manual.hidden=!custom.length;
    if(custom.length){
      const box=custom[0],input=box.closest('.df-item').querySelector('.df-pricing input');
      const unit=window.deskPrice(input.value);
      manual.textContent='Цена вручную · '+(box.dataset.sku||'товар')+(unit>0?' · '+money(unit):'')+
        (custom.length>1?' и ещё '+(custom.length-1):'');
      manual.onclick=()=>{
        const target=price||input;
        target.closest('.df-item').classList.add('dd-editing');
        go(target);
      };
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
