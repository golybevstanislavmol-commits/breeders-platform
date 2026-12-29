'use strict';
for(const box of document.querySelectorAll('[data-address-hints]')){
  const form=box.closest('form');
  if(!form||box.dataset.started)continue;
  box.dataset.started='1';
  const city=form.querySelector('[name=city]'),street=form.querySelector('[name=street]');
  if(!city||!street)continue;
  const message=box.querySelector('[role=status]'),list=box.querySelector('[data-options]');
  const url=location.pathname.startsWith('/manager/')?'/manager/v2-orders/addresses/suggest':'/app/checkout/addresses/suggest';
  let timer,request;
  function clear(){
    clearTimeout(timer);
    request?.abort();
    list.replaceChildren();
    message.textContent='';
  }
  async function check(manual){
    clear();
    const {signal}=request=new AbortController();
    if(manual)message.textContent='Проверяем зону доставки…';
    try{
      const response=await fetch(url,{method:'POST',body:new URLSearchParams({city:city.value,street:street.value}),
        signal,cache:'no-store',redirect:'error'});
      if(!response.ok)throw Error();
      const data=await response.json();
      if(signal.aborted)return;
      message.textContent=manual||data.complete?data.message:'';
      for(const option of data.choices){
        if(!manual&&option.city===city.value&&option.street===street.value)continue;
        const button=document.createElement('button');
        button.type='button';
        button.className='link';
        button.textContent=[option.city,option.street].filter(Boolean).join(', ')+' · '+option.source;
        button.addEventListener('click',()=>{
          clear();
          city.value=option.city;
          street.value=option.street;
          street.focus();
          message.textContent='Адрес подставлен. Проверьте номер дома и квартиру.'+
            (form.hasAttribute('data-checkout')?' Пересчитайте итог перед оформлением.':'');
        });
        list.append(button);
      }
    }catch{
      if(!signal.aborted&&manual)message.textContent='Подсказки недоступны. Можно заполнить адрес вручную.';
    }
  }
  for(const field of [city,street])field.addEventListener('input',()=>{
    clear();
    if(field.value.trim().length>=2)timer=setTimeout(()=>check(false),350);
  });
  box.querySelector('button').addEventListener('click',()=>check(true));
  box.hidden=false;
}
