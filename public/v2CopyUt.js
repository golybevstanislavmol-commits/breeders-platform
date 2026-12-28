'use strict';
document.querySelector('[data-copy-ut]')?.addEventListener('click',async event=>{
 const value=event.currentTarget.dataset.copyUt;
 const status=document.querySelector('[data-copy-result]');
 try{
   await navigator.clipboard.writeText(value);
   status.textContent='Номер скопирован';
 }catch{
   const field=document.createElement('input');
   field.readOnly=true;
   field.value=value;
   field.setAttribute('aria-label','Номер заказа в 1С');
   status.replaceChildren('Скопируйте выделенный номер ',field);
   field.focus();
   field.select();
 }
});
