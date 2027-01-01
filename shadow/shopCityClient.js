'use strict';

// While editing, keep drafts in the current document. Only the city form
// goes over the wire. The new checkout key and pickup points come from V2.
(()=>{
  // Search and pagination can replace the catalogue form in place.
  document.addEventListener('change',event=>{
    const select=event.target;
    if(select.matches('form.shop-city select[name="orderWarehouse"]')&&!select.form.inert)
      select.form.requestSubmit();
  });
  const picker=document.querySelector('form.shop-city');
  const kennel=document.body.classList.contains('ll-kennel');
  const profile=location.pathname==='/profile'||kennel;
  const checkout='form.df[data-shop]';
  if(!picker||!profile&&!document.querySelector(checkout))return;
  const status=document.createElement('div');
  status.setAttribute('role','status');
  status.className='shop-city-status wrap';
  (picker.closest('.ll-head')||picker).after(status);
  picker.addEventListener('submit',async event=>{
    event.preventDefault();
    if(picker.inert)return;
    const body=new URLSearchParams(new FormData(picker));
    const old=document.querySelector(checkout);
    picker.inert=true;
    if(old)old.inert=true;
    status.textContent=profile?'Меняем город…':'Обновляем остатки…';
    try{
      const response=await fetch(picker.action,{method:'POST',body,mode:'same-origin'});
      if(!response.ok||new URL(response.url).pathname!==(kennel?'/app/site':location.pathname))throw Error();
      const doc=new DOMParser().parseFromString(await response.text(),'text/html');
      const selected=doc.querySelector('.shop-city option[selected]');
      const next=doc.querySelector(checkout);
      if(!profile&&!next||selected?.value!==body.get('orderWarehouse')||
        doc.querySelector('.shop-city [name=token]')?.value!==body.get('token'))throw Error();
      if(old){
        const composition=next.querySelector('.shop-composition');
        if(composition)composition.open=!!old.querySelector('.shop-composition')?.open;
        old.parentElement.querySelector('[role=alert]')?.remove();
        old.replaceWith(next);
        window.shopCheckout(next,old);
      }
      const row=picker.closest('.dc-buyer-row');
      if(row)row.dataset.warehouse=selected.value;
      picker.querySelector('select').replaceWith(selected.parentElement);
      status.textContent=selected.textContent+(profile?' · Город изменён':' · Остатки обновлены');
    }catch{
      picker.reset();
      status.textContent='Не удалось изменить город. Обновите страницу.';
    }finally{
      picker.inert=false;
      if(old)old.inert=false;
    }
  });
})();
