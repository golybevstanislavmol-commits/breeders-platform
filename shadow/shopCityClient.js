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
  const profile=location.pathname==='/profile';
  if(!picker||!profile&&!document.querySelector('form.shop-layout'))return;
  const status=document.createElement('div');
  status.setAttribute('role','status');
  status.className='shop-city-status';
  picker.after(status);
  picker.addEventListener('submit',async event=>{
    event.preventDefault();
    if(picker.inert)return;
    const body=new URLSearchParams(new FormData(picker));
    const old=document.querySelector('form.shop-layout');
    picker.inert=true;
    if(old)old.inert=true;
    status.textContent=profile?'Меняем город…':'Обновляем остатки…';
    try{
      const response=await fetch(picker.action,{method:'POST',body,mode:'same-origin'});
      if(!response.ok||new URL(response.url).pathname!==location.pathname)throw Error();
      const doc=new DOMParser().parseFromString(await response.text(),'text/html');
      const selected=doc.querySelector('.shop-city option[selected]');
      const next=doc.querySelector('form.shop-layout');
      if(!profile&&!next||selected?.value!==body.get('orderWarehouse')||
        doc.querySelector('.shop-city [name=token]')?.value!==body.get('token'))throw Error();
      if(old){
        const fields=old.querySelectorAll('.shop-address input');
        // If a street has been entered, the city belongs to that address.
        // An untouched warehouse default can follow a new selection.
        if(Array.from(fields).some(f=>f.value!==f.defaultValue||f.name!=='city'&&f.value))
          for(const f of fields)next.elements.namedItem(f.name).value=f.value;
        for(const radio of old.querySelectorAll('input[type=radio]:checked')){
          const option=next.querySelector('input[name="'+radio.name+'"][value="'+radio.value+'"]');
          if(option)option.checked=true;
        }
        next.querySelector('.shop-composition').open=old.querySelector('.shop-composition').open;
        old.parentElement.querySelector('[role=alert]')?.remove();
        old.replaceWith(next);
      }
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
