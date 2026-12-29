'use strict';
(()=>{
  const form=document.querySelector('form#co[data-checkout]');
  if(!form)return;
  const find=s=>form.querySelector(s);
  const value=key=>form.elements.namedItem(key)?.value;
  const update=()=>{
    const pickup=value('method')==='pickup';
    form.querySelectorAll('[data-delivery]').forEach(el=>el.hidden=pickup);
    find('[data-pickup]').hidden=!pickup;
    find('[data-other]').hidden=value('recipient')!=='other';
    const receipt=find('[name=payment]:checked')?.dataset.receipt==='1';
    find('[data-payment-warning]').textContent=receipt&&value('recipient')!=='me'?'Получателю потребуется оплатить заказ':'';
    if(find('.pts-row'))find('.pts-row').hidden=!find('#usePts').checked;
    find('[name=desiredDate]').disabled=!pickup;
  };
  update();
  const address=find('.addr-new');
  if(value('addressId')!=='new'&&address.dataset.edited==='0')address.hidden=true;
  for(const button of form.querySelectorAll('[data-address]')){
    button.hidden=false;
    button.addEventListener('click',()=>{
      if(value('addressId')!==button.dataset.address){
        form.elements.addressId.value=button.dataset.address;
        find('[name=editAddress]').value=button.dataset.address;
        find('[name=addressBase]').value='';
        form.requestSubmit(find('[value=recalc]'));
      }else{
        address.hidden=false;
        find('[name=street]').focus();
      }
    });
  }
  const cancel=find('[data-cancel-address]');
  if(cancel){
    cancel.hidden=false;
    cancel.addEventListener('click',()=>{
      find('[name=addressBase]').value='';
      form.requestSubmit(find('[value=recalc]'));
    });
  }
  const progress=find('[data-progress]');
  const recalc=find('button[value=recalc]');
  let timer,revision=0,request;
  // Prices, stock, points and delivery always come from one authenticated
  // V2 calculation. Never send an order or replay an order action here.
  async function calculate(expected){
    request=new AbortController();
    const data=new URLSearchParams(new FormData(form));
    data.set('action','recalc');
    try{
      const response=await fetch(form.getAttribute('action'),{method:'POST',body:data,cache:'no-store',
        redirect:'error',signal:request.signal});
      if(expected!==revision)return;
      if(response.status===409){form.requestSubmit(recalc);return;}
      if(!response.ok)throw Error('quote');
      const source=new DOMParser().parseFromString(await response.text(),'text/html').querySelector('form#co');
      if(expected!==revision)return;
      if(!source?.elements.attempt?.value)throw Error('quote');
      const parts=Array.from(form.querySelectorAll('[data-sync]'),old=>{
        const fresh=source.querySelector('[data-sync="'+old.dataset.sync+'"]');
        if(!fresh)throw Error('quote');
        return [old,fresh];
      });
      if(source.querySelector('.ord-alert')&&source.querySelector('[name=redeem]').value!==value('redeem')){
        form.requestSubmit(recalc);
        return;
      }
      const previousErrors=find('[data-order-errors]');
      const currentErrors=source.querySelector('[data-order-errors]');
      if(previousErrors&&currentErrors)previousErrors.replaceWith(currentErrors);
      else if(currentErrors)find('.co-main').prepend(currentErrors);
      else previousErrors?.remove();
      const active=document.activeElement;
      const name=active?.name;
      const details=find('[data-sync=items] details').open;
      for(const [old,fresh] of parts)old.replaceWith(fresh);
      find('[data-sync=items] details').open=details;
      find('[name=attempt]').value=source.elements.attempt.value;
      if(!active?.isConnected&&name)form.querySelector('[name="'+name+'"]:checked,[name="'+name+'"]:not([type=radio])')?.focus({preventScroll:true});
      update();
      progress.textContent='Итог обновлён';
      form.removeAttribute('aria-busy');
    }catch{
      if(expected!==revision)return;
      progress.textContent='Не удалось обновить итог. Нажмите «Пересчитать итог» для проверки.';
      progress.dataset.failed='1';
      form.removeAttribute('aria-busy');
    }
  }
  function stop(){
    ++revision;
    clearTimeout(timer);
    request?.abort();
  }
  function schedule(delay=0){
    if(!progress||find('.ord-alert:not([data-order-errors])'))return;
    stop();
    delete progress.dataset.failed;
    progress.textContent='Пересчитываем итог…';
    form.setAttribute('aria-busy','true');
    timer=setTimeout(calculate,delay,revision);
  }
  function spend(enable){
    const input=find('[name=redeem]');
    input.value=enable?input.max:'0';
    find('#usePts').checked=enable;
    update();
    schedule();
  }
  form.addEventListener('input',event=>{
    if(['city','street','redeem'].includes(event.target.name))schedule(650);
  });
  form.addEventListener('click',event=>{
    if(event.target.closest('[data-sync=summary] a[href="/app/checkout"]')){
      const option=find('[name=method][value=pickup]');
      if(option){
        event.preventDefault();
        option.click();
        option.parentElement.scrollIntoView({block:'center'});
      }
    }
    if(event.target.closest('[data-max-points]'))spend(true);
    if(event.composedPath().some(el=>el.hasAttribute?.('data-options')))schedule();
  });
  form.addEventListener('change',event=>{
    const {name,id,checked}=event.target;
    if(id==='usePts')return spend(checked);
    update();
    if(['addressId','kennelId'].includes(name))form.requestSubmit(recalc);
    if(['method','point','date','desiredDate','payment'].includes(name))schedule();
  });
  form.addEventListener('submit',()=>stop());
})();
