(() => {
  const panel=document.getElementById('pay-items');
  const form=panel.querySelector('form');
  const list=panel.querySelector('[data-pay-list]');
  const input=form.elements.digits;
  const button=form.querySelector('button');
  const notice=document.getElementById('pay-notice');
  let request, thumbnails;
  function preparePhotos(result) {
    // Native lazy loading can fetch several screens ahead on fast networks.
    // Keep the first cover and the no-IntersectionObserver fallback native.
    const waiting=new Map();
    if (window.IntersectionObserver) {
      thumbnails=new IntersectionObserver((entries,observer)=>{
        for (const {isIntersecting,target} of entries) {
          if (!isIntersecting || !list.contains(target)) continue;
          const entry=waiting.get(target);
          if (!entry) continue;
          observer.unobserve(target);
          waiting.delete(target);
          target.append(entry);
        }
      },{rootMargin:navigator.connection?.saveData?'0px':'240px 0px'});
    }
    for (const img of result.querySelectorAll('.pay-thumb img')) {
      img.addEventListener('error',()=>img.remove(),{once:true});
      if (!thumbnails || img.getAttribute('loading')!=='lazy') continue;
      const box=img.parentElement;
      img.remove();
      waiting.set(box,img);
      thumbnails.observe(box);
    }
  }
  function reset() {
    request?.abort();
    thumbnails?.disconnect();
    thumbnails=null;
    request=null;
    form.reset();
    form.hidden=false;
    list.hidden=true;
    list.replaceChildren();
    notice.textContent='';
    button.disabled=false;
  }
  // При возврате из банка или истории браузера состав снова закрыт.
  window.addEventListener('pagehide',reset);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if (request) return;
    const controller=request=new AbortController();
    const body=new URLSearchParams({digits:input.value});
    input.value='';
    notice.textContent='';
    button.disabled=true;
    try {
      const response=await fetch(form.action,{method:'POST',body,cache:'no-store',
        mode:'same-origin',redirect:'error',signal:controller.signal});
      const markup=await response.text();
      if (controller.signal.aborted) return;
      // Keep images inert until the verified list is inserted into this page.
      const template=document.createElement('template');
      template.innerHTML=markup;
      const doc=template.content;
      const result=doc.querySelector('[data-pay-result]');
      if (!response.ok || !result) {
        notice.textContent=doc.querySelector('[data-pay-error]')?.textContent ||
          (response.status===429?'Слишком много попыток. Попробуйте позже.':'Не удалось открыть состав. Попробуйте ещё раз.');
        input.focus();
        return;
      }
      const hide=result.querySelector('[data-pay-hide]');
      hide.hidden=false;
      hide.addEventListener('click',()=>{
        reset();
        button.focus();
      });
      preparePhotos(result);
      form.hidden=true;
      list.replaceChildren(result);
      list.hidden=false;
      result.querySelector('h2').focus({preventScroll:true});
      panel.scrollIntoView({block:'start'});
    } catch {
      if (!controller.signal.aborted) notice.textContent='Не удалось загрузить состав. Попробуйте ещё раз.';
    } finally {
      if (controller===request) {
        request=null;
        button.disabled=false;
      }
    }
  });
})();
