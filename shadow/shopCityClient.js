'use strict';

// While editing, keep drafts in the current document. Only the city form
// goes over the wire. The new checkout key and pickup points come from V2.
(()=>{
  const picker=document.querySelector('form.shop-city');
  const section=location.pathname==='/profile'?'#favorites':'form.shop-layout';
  if(!picker||!document.querySelector(section))return;
  const status=document.createElement('div');
  status.setAttribute('role','status');
  status.className='shop-city-status';
  picker.after(status);
  picker.addEventListener('submit',async event=>{
    const button=event.submitter;
    if(button?.name!=='orderWarehouse')return;
    event.preventDefault();
    if(picker.inert)return;
    const body=new URLSearchParams(new FormData(picker));
    body.set(button.name,button.value);
    const old=document.querySelector(section);
    picker.inert=old.inert=true;
    status.textContent='Обновляем остатки…';
    try{
      const response=await fetch(picker.action,{method:'POST',body,mode:'same-origin'});
      if(!response.ok||new URL(response.url).pathname!==location.pathname)throw Error();
      const doc=new DOMParser().parseFromString(await response.text(),'text/html');
      const selected=doc.querySelector('.shop-city button[aria-pressed="true"]');
      const next=doc.querySelector(section);
      if(!next||selected?.value!==button.value||
        doc.querySelector('.shop-city [name=token]')?.value!==body.get('token'))throw Error();
      if(old.matches('.shop-layout')){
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
      }
      old.replaceWith(next);
      picker.querySelector('.shop-cities').replaceWith(selected.parentElement);
      status.textContent=selected.textContent+' · Остатки обновлены';
    }catch{
      status.textContent='Не удалось проверить остатки. Обновите страницу.';
    }finally{
      picker.inert=old.inert=false;
    }
  });
})();
