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

// Enhance the existing V2 quantity/price fields. Without script the signed
// option list and the regular recalculate action remain functional.
for(const picker of document.querySelectorAll('[data-ord-picker]')){
  const form=picker.closest('form'),draft=form.hasAttribute('data-call-draft');
  if(!window.v2DeskPicker||!window.deskFilters||!window.HTMLDialogElement)continue;
  const select=picker.querySelector('select');
  const options=new Map([...select.options].filter(o=>o.value).map(o=>[o.value,o]));
  const list=picker.closest('section').querySelector('.ord-rows');
  const open=form.querySelector('#df-picker-open');
  const rows=new Map();
  const send=form.querySelector('.ord-send');
  const recalc=send?.querySelector('[data-price-recalc]');
  const empty=form.querySelector('[data-empty]');
  const amount=value=>rows.get(value)?.qty.valueAsNumber||0;
  function sync(){
    if(empty&&rows.size)empty.hidden=true;
    if(!recalc)return;
    const changed=[...rows.values()].some(({qty,price})=>qty.value!==qty.defaultValue||
      price&&!price.disabled&&(price.hasAttribute('data-unpriced')||price.value!==price.defaultValue));
    for(const control of send.querySelectorAll('details,[name=action]:not([data-price-recalc])'))control.hidden=changed;
    send.querySelector('[data-recalc-hint]').hidden=!changed;
    recalc.hidden=!changed;
  }
  function attach(value,row,qty,price){
    rows.set(value,{row,qty,price});
    row.dataset.position='';
    const remove=document.createElement('button');
    remove.type='button';
    remove.className='df-delete';
    remove.dataset.remove='';
    remove.textContent='Убрать';
    remove.addEventListener('click',()=>{change(value,0);open.focus()});
    row.append(remove);
    qty.addEventListener('input',()=>{
      if(price)price.disabled=qty.value==='0';
      sync();
    });
    if(price){
      price.disabled=qty.value==='0';
      price.required=true;
      price.addEventListener('input',()=>{price.setCustomValidity('');sync()});
      price.addEventListener('keydown',e=>{
        if(e.key==='Enter'){e.preventDefault();form.requestSubmit(recalc)}
      });
    }
  }
  function add(value){
    const option=options.get(value);
    const row=document.createElement('li');
    const info=document.createElement('div');
    info.textContent=option.text;
    const label=document.createElement('label');
    label.textContent='Упаковок';
    const qty=document.createElement('input');
    Object.assign(qty,{type:'number',name:draft?'qty':'qty_'+value,inputMode:'numeric',required:true,min:'1',max:'999'});
    label.append(qty);
    row.append(info,label);
    let price;
    if(draft){
      const key=document.createElement('input');
      Object.assign(key,{type:'hidden',name:'product',value});
      row.append(key);
    }else if(option.dataset.manual==='true'){
      const field=picker.querySelector('[data-add-price]').cloneNode(true);
      field.removeAttribute('data-add-price');
      price=field.querySelector('input');
      price.name='manual_'+value;
      price.value='';
      price.disabled=false;
      row.append(field);
    }
    list.append(row);
    attach(value,row,qty,price);
  }
  function change(value,n){
    if(!options.has(value)||!Number.isInteger(n)||n<0||n>999)return false;
    if(!rows.has(value)){
      if(n===0)return true;
      if(rows.size>=200)return false;
      add(value);
    }
    const {row,qty,price}=rows.get(value);
    if(!n&&(draft||!qty.defaultValue)){
      row.remove();
      rows.delete(value);
    }else{
      // A zero for an existing line prevents the checkout from restoring
      // the original order when the last pack has been removed.
      row.hidden=!n;
      qty.value=n;
      if(price)price.disabled=!n;
    }
    sync();
    return true;
  }
  for(const qty of list.querySelectorAll('input[name^=qty_]')){
    const row=qty.closest('li');
    attach(qty.name.slice(4),row,qty,row.querySelector('[name^=manual_]'));
  }
  window.v2DeskPicker({form,select,quantity:amount,change});
  const redeem=form.querySelector('[data-redeem-actions]');
  if(redeem){
    redeem.hidden=false;
    for(const button of redeem.querySelectorAll('[data-redeem]')){
      button.addEventListener('click',()=>{
        form.elements.redeem.value=button.dataset.redeem;
        form.requestSubmit(recalc);
      });
    }
  }
  for(const control of picker.querySelectorAll('input,select'))control.disabled=true;
  picker.hidden=true;
  form.addEventListener('submit',event=>{
    if(draft&&!rows.size){
      event.preventDefault();
      empty.hidden=false;
      open.focus();
      return;
    }
    for(const {price} of rows.values()){
      if(!price||price.disabled)continue;
      price.setCustomValidity(window.deskPrice(price.value)>0?'':'Укажите цену больше нуля.');
      if(!price.reportValidity()){event.preventDefault();return}
    }
  });
  sync();
}
