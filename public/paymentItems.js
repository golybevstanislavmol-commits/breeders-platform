(() => {
  const panel=document.getElementById('pay-items');
  const form=panel.querySelector('form');
  const list=panel.querySelector('[data-pay-list]');
  const input=form.elements.digits;
  const button=form.querySelector('button');
  const notice=document.getElementById('pay-notice');
  let request;
  function reset() {
    request?.abort();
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
      const doc=new DOMParser().parseFromString(await response.text(),'text/html');
      if (controller.signal.aborted) return;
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
      for (const img of result.querySelectorAll('img')) img.addEventListener('error',()=>img.remove());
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
