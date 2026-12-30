'use strict';

// Keep the normal POST forms when scripts are unavailable. The server prices
// each change. Never build a checkout from an unacknowledged input value.
(()=>{
  const cart=document.querySelector('.shop-cart');
  if(!cart||!cart.querySelector('.shop-lines'))return;
  const status=document.createElement('div');
  status.setAttribute('role','status');
  status.className='shop-cart-status';
  cart.before(status);
  const pending=new Map();
  let running,timer,blocked=false,leaving=false;
  const field=form=>form.elements.namedItem('qty');
  function limits(input){
    const n=input.valueAsNumber;
    input.form.querySelector('[value=less]').disabled=!(n>0);
    input.form.querySelector('[value=more]').disabled=!(n<999);
  }
  function problem(text,reload=false){
    status.textContent=text;
    status.setAttribute('role','alert');
    if(reload){
      blocked=true;
      const link=document.createElement('a');
      link.href='/cart';link.textContent='Обновить корзину';
      status.append(' ',link);
      cart.querySelectorAll('form').forEach(form=>form.inert=true);
    }
    status.scrollIntoView({block:'nearest'});
  }
  function show(next){
    // Keep controls under the pointer and preserve the text caret. Only
    // replace the whole body if the line set or the price review changed.
    const lines=[...cart.querySelectorAll('.shop-lines li')];
    const incoming=[...next.querySelectorAll('.shop-lines li')];
    if(cart.querySelector('.shop-buy')&&next.querySelector('.shop-buy')&&
      lines.length===incoming.length&&lines.every((line,i)=>line.id===incoming[i].id)){
      lines.forEach((line,i)=>{
        const row=incoming[i],form=line.querySelector('form');
        if(line.matches('.shop-removed')){
          line.replaceWith(row);
          return;
        }
        form.inert=false;
        const input=field(form),qty=row.querySelector('[name=qty]').value;
        input.defaultValue=qty;
        if(input.value!==qty)input.value=qty;
        form.elements.namedItem('expected').value=qty;
        limits(input);
        const opened=line.querySelector('details')?.open;
        for(const selector of ['.shop-stocks','form>div:first-of-type']){
          line.querySelector(selector).replaceWith(row.querySelector(selector));
        }
        if(opened&&line.querySelector('details'))line.querySelector('details').open=true;
      });
      cart.querySelectorAll(':scope > .shop-note,:scope > .shop-notice,:scope > [role=alert]').forEach(el=>el.remove());
      cart.prepend(...next.querySelectorAll(':scope > .shop-note'));
      cart.querySelector('.shop-bar>div').replaceWith(next.querySelector('.shop-bar>div'));
    }else cart.replaceChildren(...next.children);
    cart.dataset.cartCount=next.dataset.cartCount;
    cart.dataset.cartTotal=next.dataset.cartTotal;
    document.querySelector('.ll-cart-count').textContent=Number(cart.dataset.cartCount)||'';
    document.querySelector('.ll-cart-total').textContent=cart.dataset.cartTotal;
  }
  async function drain(){
    cart.setAttribute('aria-busy','true');
    status.setAttribute('role','status');
    status.replaceChildren();
    try{
      while(pending.size){
        const [form,action]=pending.entries().next().value;
        const input=field(form);
        if(input&&action!=='remove'&&!input.checkValidity()){
          input.reportValidity();
          return false;
        }
        pending.delete(form);
        const data=new URLSearchParams(new FormData(form));
        data.set('action',action);
        const removing=action==='remove'||action==='save'&&data.get('qty')==='0';
        if(removing||action==='undo')form.inert=true;
        const response=await fetch('/cart',{method:'POST',body:data,headers:{'X-LL-Cart':'update'},
          redirect:'error',credentials:'same-origin',keepalive:true});
        const template=document.createElement('template');
        template.innerHTML=await response.text();
        const next=template.content.firstElementChild;
        if(!next?.matches('.shop-cart[data-cart-count]')||cart.dataset.warehouse!==next.dataset.warehouse)throw Error();
        if(!response.ok){
          pending.clear();
          const alert=next.querySelector('[role=alert]');
          const message=alert?.textContent;
          alert?.remove();
          show(next);
          problem(message||'Изменение не сохранено. Проверьте корзину.');
          return false;
        }
        // A later press on this line starts from the confirmed quantity,
        // even if the input already contains a subsequent edit.
        if(input&&action!=='remove')form.elements.namedItem('expected').value=data.get('qty');
        if(!pending.size){
          show(next);
          if(removing||action==='undo'){
            const row=document.getElementById((removing?'removed-':'line-')+data.get('id'));
            row?.scrollIntoView({block:'nearest'});
            if(removing)row?.querySelector('button')?.focus({preventScroll:true});
          }
        }
      }
      return true;
    }catch{
      pending.clear();
      problem('Не удалось подтвердить изменения. Сверьте состав перед оформлением.',true);
      return false;
    }finally{
      cart.removeAttribute('aria-busy');
    }
  }
  async function flush(){
    clearTimeout(timer);
    while(!blocked&&(running||pending.size)){
      if(!running)running=drain().finally(()=>{running=null});
      if(!await running)return false;
    }
    return !blocked;
  }
  function queue(form,action,delay=false){
    pending.set(form,action);
    clearTimeout(timer);
    if(delay)timer=setTimeout(flush,400);
    else flush();
  }
  cart.addEventListener('input',event=>{
    const input=event.target;
    if(input.name!=='qty')return;
    limits(input);
    queue(input.form,'save',true);
  });
  cart.addEventListener('change',event=>{
    if(event.target.name==='qty'&&pending.has(event.target.form))flush();
  });
  cart.addEventListener('submit',event=>{
    event.preventDefault();
    const form=event.target,action=event.submitter?.value||'save',input=field(form);
    if(action==='undo'||action==='remove'||action==='less'&&input.valueAsNumber===1){
      queue(form,action==='undo'?'undo':'remove');
      form.inert=true;
      return;
    }
    if(action==='more'||action==='less'){
      input.value=String(input.valueAsNumber+(action==='more'?1:-1));
      limits(input);
    }
    queue(form,action==='accept'?'accept':'save');
  });
  document.addEventListener('click',async event=>{
    const link=event.target.closest('a[href]');
    if(!link||link.origin!==location.origin||event.defaultPrevented||event.button||
      event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
    if(blocked&&!link.matches('.shop-buy'))return;
    if(!pending.size&&!running&&!blocked)return;
    event.preventDefault();
    if(leaving)return;
    leaving=true;
    const href=link.href;
    if(await flush()&&(!link.matches('.shop-buy')||cart.querySelector('.shop-buy')))location.assign(href);
    else leaving=false;
  });
  document.addEventListener('submit',async event=>{
    if(event.defaultPrevented||!pending.size&&!running)return;
    event.preventDefault();
    const {target,submitter}=event;
    if(await flush()&&target.isConnected)target.requestSubmit(submitter||undefined);
    else if(target.matches('.shop-city'))target.reset();
  });
  window.addEventListener('pageshow',event=>{
    if(event.persisted&&location.pathname==='/cart')location.replace('/cart');
  });
  cart.classList.add('shop-enhanced');
})();
