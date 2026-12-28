'use strict';
// Only a short-lived, session-scoped attempt key is persisted in this tab.
// The server verifies both identity and active membership again on recovery.
for(const form of document.querySelectorAll('[data-checkout]')){
  form.querySelector('[role=alert]')?.focus();
  form.addEventListener('submit',ev=>{
    if(!['submit','confirm'].includes(ev.submitter?.value))return;
    const url=new URL(location.href);
    url.searchParams.set('attempt',form.elements.attempt.value);
    history.replaceState(null,'',url);
    form.setAttribute('aria-busy','true');
    ev.submitter.textContent='Проверяем, оформлен ли заказ…';
  });
}
