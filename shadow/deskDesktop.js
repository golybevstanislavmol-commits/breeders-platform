'use strict';

// Keep the original inputs as the only source of order data. Desktop controls
// use the same handlers as the cart, including validation and lot allocation.
(()=>{
  const form=document.querySelector('form.df[data-shadow]');
  if(!form)return;
  const wide=matchMedia('(min-width:1024px)');
  const el=id=>document.getElementById('df-'+id);
  const cart=el('cart'),products=el('products'),summary=form.querySelector('.df-total');
  const heading=document.querySelector('.desk-title h1'),title=heading.textContent;
  const start=heading.nextElementSibling,startTitle=start.textContent;
  const safety=document.querySelector('.desk-safety'),check=document.getElementById('desk-check');
  const warehouse=form.elements.orderWarehouse.closest('label');
  const manager=form.elements.order_manager?.closest('label')||warehouse.parentElement.querySelector('p');
  const attr=(node,props)=>Object.assign(node,props);
  function make(tag,cls,text=''){
    return attr(document.createElement(tag),{className:cls,textContent:text});
  }
  function action(cls,label,fn,text=''){
    const b=attr(make('button','dd '+cls,text),{type:'button',title:label});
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
    svg.setAttribute('class','dd dd-icon dd-'+name);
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
  const money=value=>value.toLocaleString('ru-RU',{maximumFractionDigits:2})+' ₽';
  const city=make('span','dd dd-city');
  const pickup=el('pickup');
  const points=Array.from(form.querySelectorAll('input[name=point]'));
  const select=make('select','dd dd-point');
  function setup(){
    el('selected').prepend(icon('person'));
    el('product').before(icon('search'));
    el('buyer').after(city);
    if(points.length){
      select.setAttribute('aria-labelledby','df-warehouse-title');
      select.add(new Option('Выберите пункт самовывоза',''));
      select.options[0].disabled=true;
      for(const radio of points){
        const option=new Option(radio.dataset.place,radio.value);
        option.disabled=radio.disabled;
        select.add(option);
        radio.addEventListener('invalid',e=>{if(wide.matches)e.preventDefault()});
      }
      select.addEventListener('change',()=>points.find(r=>r.value===select.value)?.click());
      pickup.querySelector('.df-row').after(select);
    }
    // The original toolbar jumps to a price field which may be collapsed.
    check.addEventListener('click',e=>{
      if(!wide.matches||!e.target.closest('.desk-manual'))return;
      const target=cart.querySelector('.df-pricing input[aria-invalid=true]:enabled')||
        cart.querySelector('.df-lot-block[data-manual="1"]');
      target?.closest('.df-item').classList.add('dd-editing');
    },true);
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
    new MutationObserver(sync).observe(el('amount'),{childList:true});
    new MutationObserver(sync).observe(products,{childList:true});
    new MutationObserver(()=>{
      const field=document.querySelector('#df-filters .brand-search');
      if(field&&!field.previousElementSibling?.matches('.dd-search'))field.before(icon('search'));
    }).observe(document.querySelector('#df-filters .df-filter-groups'),{childList:true});
  }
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
      if(wide.matches&&e.key==='Enter'){e.preventDefault();done.click()}
    });
    price.addEventListener('input',()=>{
      if(wide.matches&&document.activeElement===price)row.classList.add('dd-editing');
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
    const line=()=>el('lot-'+id)?.closest('.df-item');
    const selectItem=attr(make('input','dd dd-select'),{type:'checkbox'});
    selectItem.setAttribute('aria-label','Включить в заказ — '+name);
    selectItem.addEventListener('change',()=>{
      if(selectItem.checked)add.click();
      else line()?.querySelector('.df-delete')?.click();
      sync();
    });
    const actions=make('div','dd dd-actions'),step=make('div','dd-step');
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
      if(value.getAttribute('aria-invalid')!=='true')actions.classList.remove('dd-editing');
    }
    value.addEventListener('blur',finish);
    value.addEventListener('keydown',e=>{
      if(e.key==='Enter'){e.preventDefault();value.blur()}
      if(['ArrowUp','ArrowDown'].includes(e.key))e.stopPropagation();
    });
    const edit=pencil('Изменить цену — '+name,()=>{
      actions.classList.add('dd-editing');
      value.focus();value.select();
    });
    const manual=make('small','','Цена вручную');
    cost.append(unit,edit,value,manual);
    actions.append(step,cost);
    add.addEventListener('click',()=>{
      if(!wide.matches||document.activeElement!==add||!line())return;
      sync();
      (value.getClientRects().length?value:increase).focus({preventScroll:true});
    });
    const info=row.querySelector('.df-info');
    const shortage=make('span','dd dd-supply');
    const lots=action('dd-lots','Выбрать серии — '+name,()=>line()?.querySelector('.df-lot-edit')?.click(),'Выбрать серии');
    lots.setAttribute('aria-haspopup','dialog');
    info.append(shortage,lots);
    row.prepend(selectItem,icon('pack'));
    row.append(actions);
    function update(){
      const current=line(),box=el('lot-'+id),chosen=row.querySelector('.df-chosen');
      const due=Number(box?.dataset.supply||0);
      shortage.hidden=!due&&!/ · 0$/.test(chosen?.textContent||'');
      shortage.textContent=due?'Под обеспечение · '+due+' шт.':'Под обеспечение';
      lots.hidden=!current?.querySelector('.df-lot-edit:enabled')||box.hidden;
      selectItem.checked=!!current;
      actions.hidden=!current;
      if(!current)return;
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
  function sync(){
    if(!wide.matches)return;
    // Delivery is a quote until the first line is added. The empty order
    // should show the same zero as its subtotal, not the courier tariff.
    const total=el('amount'),subtotal=el('cost');
    if(!el('add-products').hidden&&!total.hidden&&total.textContent!==subtotal.textContent){
      total.textContent=subtotal.textContent;
    }
    const place=el('selected').querySelector('.df-info small')?.textContent.split(' · ')
      .find(t=>t&&!/^\+?\d|^(Архив|Без кабинета|Есть кабинет|Есть адрес доставки|Не связываться)$/.test(t));
    city.textContent=place||'';
    const selected=points.find(r=>r.checked);
    select.required=!!points[0]?.required;
    select.value=selected?.value||'';
    for(const r of points){
      const label=r.closest('label');
      label.classList.toggle('dd-current',r.checked);
    }
    for(const row of cart.querySelectorAll('.df-item'))decorateCart(row);
    if(el('picker').open)for(const row of products.querySelectorAll('.df-item')){
      const update=pickers.get(row)||decorateProduct(row);
      update?.();
    }
  }
  let initialized=false;
  function resize(){
    select.disabled=!wide.matches;
    if(wide.matches){
      if(!initialized){setup();initialized=true}
      if(title==='Создать заказ')heading.textContent='Новый заказ';
      if(title==='Создать заказ')start.textContent='Начать заново';
      if(manager)warehouse.before(manager);
      summary.append(safety);
      summary.querySelector('#df-blocked').before(check);
      sync();
    }else if(initialized){
      heading.textContent=title;
      start.textContent=startTitle;
      if(manager)manager.before(warehouse);
      heading.parentElement.before(safety);
      heading.parentElement.after(check);
    }
  }
  el('picker-open').addEventListener('click',sync);
  wide.addEventListener('change',resize);
  resize();
})();
