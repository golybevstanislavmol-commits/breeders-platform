'use strict';
// Only a short-lived, session-scoped attempt key is persisted in this tab.
// The server verifies both identity and active membership again on recovery.
for(const form of document.querySelectorAll('[data-checkout]')){
  form.querySelector('[role=alert]')?.focus();
  form.addEventListener('submit',ev=>{
    if(!['submit','confirm'].includes(ev.submitter?.value))return;
    const url=new URL(location.href);
    url.searchParams.set('attempt',form.elements.attempt.value);
    history.replaceState(null,'',url);
    form.setAttribute('aria-busy','true');
    ev.submitter.textContent='Проверяем, оформлен ли заказ…';
  });
}

// All options come from the manager's authorised order form. Editing the
// selection never changes the product's price in the source catalog.
for(const picker of document.querySelectorAll('[data-ord-picker]')){
  const form=picker.closest('form');
  const search=picker.querySelector('[data-product-search]');
  const select=picker.querySelector('select[name=addProduct]');
  const input=picker.querySelector('input[name=addPrice]');
  const status=picker.querySelector('[data-product-status]');
  const normalize=text=>text.trim().toLocaleLowerCase('ru-RU').replaceAll('ё','е');
  const [empty,...all]=select.options;
  const options=all.map(el=>({el,sku:normalize(el.dataset.sku||''),text:normalize(el.text)}));
  const send=form.querySelector('.ord-send');
  const recalc=send.querySelector('[data-price-recalc]');
  const existing=[...form.querySelectorAll('.ord-rows input[name^=manual_]')];
  const quantities=existing.map(price=>price.closest('li').querySelector('input[name^=qty_]'));
  let previous=select.value;
  search.closest('label').hidden=false;

  function sync(){
    const option=select.selectedOptions[0];
    const manual=option?.dataset.manual==='true';
    if(input){
      if(previous!==select.value){
        input.value='';
        input.setCustomValidity('');
      }
      input.disabled=!manual;
      input.required=manual;
      input.closest('label').hidden=!manual;
    }
    previous=select.value;
    status.hidden=!select.value&&!search.value;
    status.textContent=select.value?option.text:select.options.length===1?
      'Ничего не найдено. Проверьте артикул или название.':'Найдено вариантов · '+(select.options.length-1);
    const changed=manual||existing.some(price=>price.hasAttribute('data-unpriced')||price.value!==price.defaultValue)
      ||quantities.some(qty=>qty.value!==qty.defaultValue);
    for(const control of send.querySelectorAll('details,[name=action]:not([data-price-recalc])'))control.hidden=changed;
    recalc.hidden=!changed;
  }
  search.addEventListener('input',()=>{
    const query=normalize(search.value);
    const terms=query.split(/\s+/);
    const matches=options.filter(o=>terms.every(t=>o.text.includes(t)));
    const exact=query?matches.filter(o=>o.sku===query):[];
    select.replaceChildren(empty,...matches.map(o=>o.el));
    select.value=exact.length===1?exact[0].el.value:'';
    sync();
  });
  search.addEventListener('keydown',e=>{
    if(e.key!=='Enter')return;
    e.preventDefault();
    if(select.value&&input?.required)input.focus();
    else select.focus();
  });
  select.addEventListener('change',sync);
  for(const [index,price] of existing.entries()){
    const qty=quantities[index];
    const toggle=()=>{
      price.disabled=qty.value==='0';
      price.required=!price.disabled;
      sync();
    };
    qty.addEventListener('input',toggle);
    toggle();
  }
  for(const price of [...existing,input].filter(Boolean)){
    price.addEventListener('input',()=>{
      price.setCustomValidity('');
      sync();
    });
    price.addEventListener('keydown',ev=>{
      if(ev.key!=='Enter')return;
      ev.preventDefault();
      form.requestSubmit(picker.querySelector('button[value=recalc]'));
    });
  }
  sync();
  form.addEventListener('submit',ev=>{
    if(ev.submitter?.value!=='recalc')return;
    for(const el of [...existing,input]){
      if(!el||el.disabled)continue;
      el.setCustomValidity(Number(el.value.replace(',','.'))>0?'':'Укажите цену больше нуля.');
      if(!el.reportValidity()){ev.preventDefault();return;}
    }
  });
}
