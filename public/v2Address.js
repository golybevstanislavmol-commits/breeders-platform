'use strict';
for(const box of document.querySelectorAll('[data-address-hints]')){
  const form=box.closest('form');
  if(!form||box.dataset.started)continue;
  box.dataset.started='1';
  const city=form.querySelector('[name=city]'),street=form.querySelector('[name=street]');
  if(!city||!street)continue;
  const message=box.querySelector('[role=status]'),list=box.querySelector('[data-options]');
  const panel=form.querySelector('[data-desk-addresses]');
  if(panel){
    if(window.deskAddress&&window.deliveryAddress)deskHints({form,box,panel,city,street,message,list});
    continue;
  }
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

function deskHints({form,box,panel,city,street,message,list}){
  const {suggestions,toHouse}=window.deliveryAddress;
  const field=k=>form.elements.namedItem(k);
  const keys=['city','street','flat','entrance','floor','intercom'];
  const read=()=>Object.fromEntries([...keys,'comment'].map(k=>[k,field(k).value]));
  const fold=s=>s.toLowerCase().replaceAll('ё','е').replace(/[.,\s]+/g,' ').trim();
  const label=a=>[a.city,a.street].filter(Boolean).join(', ');
  const cards=Array.from(panel.querySelectorAll('[data-desk-address]'),btn=>({
    btn,address:JSON.parse(btn.dataset.deskAddress)
  }));
  const cities=Array.from(form.querySelectorAll('#ship-cities option'),o=>o.value);
  const edits=new Map();
  let prior=read(), manual;
  const oneLine=window.deskAddress(form,null,()=>apply({...read(),comment:''}));
  const close=suggestions(city,street,null,null,oneLine,{choose,search});

  function mark(){
    for(const {btn,address} of cards){
      const current=field('addressId').value===String(address.id||'new')&&
        [...keys,'comment'].every(k=>field(k).value.trim()===String(address[k]||'').trim());
      btn.setAttribute('aria-current',String(current));
      btn.querySelector('.df-address-action').textContent=current?'Выбран':'Подставить';
    }
  }
  function reset(){
    manual?.abort();
    list.replaceChildren();
    message.textContent='';
  }
  function apply(address,fromCard=false){
    reset();
    close();
    const same=fold(label(address))===fold(label(prior));
    // A new destination must not inherit the previous apartment, door
    // code or courier note. Preserve details just typed by the manager.
    for(const key of [...keys,'comment']){
      const keep=!fromCard&&key!=='city'&&key!=='street';
      const entered=keep?(edits.get(key)??(same?prior[key]:'')):'';
      field(key).value=address[key]||entered;
    }
    if(fromCard||!same){
      // resolveAddress compares both values before accepting edited fields.
      field('addressId').value=field('addressBase').value=String(address.id||'new');
    }
    if(fromCard){
      oneLine.input.value='';
      oneLine.input.setCustomValidity('');
      panel.querySelector('#df-address-result').textContent='';
    }
    prior=read();
    edits.clear();
    mark();
    message.textContent='Проверьте адрес и пересчитайте итог перед оформлением.';
    street.dispatchEvent(new Event('change',{bubbles:true}));
  }
  function choose(input,item){
    if(input===oneLine.input)return oneLine.choose(item);
    const line=item.street||street.value;
    const address=oneLine.selectedAddress(input.value,{city:item.city,street:line,hasHouse:true});
    if(!address){
      message.textContent='Проверьте квартиру, подъезд и домофон в адресе.';
      return;
    }
    apply(address);
    street.focus();
  }
  function query(input){
    if(input===oneLine.input){
      const text=toHouse(input.value);
      const parsed=oneLine.parse(text);
      return parsed?{city:parsed.city,street:parsed.street}:{city:'',street:text};
    }
    return {city:toHouse(city.value),street:input===city?'':toHouse(street.value)};
  }
  async function lookup(params,signal){
    if(params.city.length>city.maxLength||params.street.length>street.maxLength)throw Error('length');
    const body=new URLSearchParams(params);
    if(panel.hasAttribute('data-shadow')){
      if(!field('token')?.value)throw Error('session');
      body.set('token',field('token').value);
    }
    const response=await fetch('/manager/v2-orders/addresses/suggest',{
      method:'POST',body,signal,mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'error'
    });
    if(!response.ok)throw Error('unavailable');
    return response.json();
  }
  async function search(input,signal){
    const params=query(input);
    const terms=fold(label(params)).split(' ');
    const options=new Map();
    function add(a,local=false){
      const city=toHouse(a.city),street=toHouse(a.street);
      const text=label({city,street}),key=fold(text);
      if(!city||options.has(key)||local&&!terms.every(t=>key.includes(t)))return;
      const hasHouse=a.hasHouse??!!oneLine.parse(text);
      options.set(key,{city,street,hasHouse,label:[text,a.source].filter(Boolean).join(' · ')});
    }
    if(input!==street)for(const {address} of cards)add({city:address.city},true);
    if(input!==city)for(const {address} of cards)add({city:address.city,street:address.street},true);
    try{
      const data=await lookup(params,signal);
      for(const item of data.choices)add(item);
    }catch{
      // The embedded address list and single-line parser also work offline.
    }
    if(input!==street)for(const name of cities)add({city:name},true);
    return {suggestions:[...options.values()].slice(0,10)};
  }
  for(const {btn,address} of cards)btn.addEventListener('click',()=>{
    if(btn.getAttribute('aria-current')!=='true')apply(address,true);
  });
  panel.querySelector('[data-clear-address]')?.addEventListener('click',()=>{
    apply({},true);
    city.focus();
  });
  for(const key of [...keys,'comment'])field(key).addEventListener('input',()=>{
    edits.set(key,field(key).value);
    if(key==='city'||key==='street')reset();
    mark();
  });
  oneLine.input.addEventListener('input',reset);
  for(const input of [city,street]){
    input.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&!e.isComposing)e.preventDefault();
    });
    input.addEventListener('change',e=>{
      if(e.isTrusted&&fold(label(read()))!==fold(label(prior))){
        apply({city:city.value,street:street.value});
      }
    });
  }
  box.querySelector('button').addEventListener('click',async()=>{
    reset();
    close();
    const {signal}=manual=new AbortController();
    message.textContent='Проверяем зону доставки…';
    try{
      const data=await lookup(query(street),signal);
      if(signal.aborted)return;
      message.textContent=data.message;
      for(const item of data.choices){
        const button=document.createElement('button');
        button.type='button';
        button.className='link';
        button.textContent=[label(item),item.source].filter(Boolean).join(' · ');
        button.addEventListener('click',()=>choose(street,item));
        list.append(button);
      }
    }catch{
      if(!signal.aborted)message.textContent='Подсказки недоступны. Можно заполнить адрес вручную.';
    }
  });
  mark();
  field('addressId').closest('label').hidden=true;
  panel.hidden=box.hidden=false;
}
