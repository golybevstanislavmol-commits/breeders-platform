(() => {
  const number=document.currentScript.dataset.number;
  const path=location.pathname;
  const query=new URLSearchParams(location.search);
  const ids=[...query.getAll('orderId'),...query.getAll('mdOrder')];
  const bankId=ids.length===1 && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ids[0]) && ids[0];
  // Запоминаем только последний переход к оплате в этой вкладке. Старый
  // returnUrl может прийти без кода и ID. Статус всё равно проверяет сервер.
  const key='sber-return';
  let recent;
  try {
    const entry=sessionStorage.getItem(key);
    sessionStorage.removeItem(key);
    const [id,started]=(entry||'').split(':');
    const age=Date.now()-Number(started);
    if (/^[1-9]\d{0,9}$/.test(id) && age>=0 && age<30*60*1000) recent=id;
  } catch { /* В приватном режиме хранилище может быть отключено. */ }
  if (number) {
    const url='/p/'+number;
    const returned=path===url;
    if (!returned || location.search || location.hash) history.replaceState(null,'',url);
    const confirm=document.querySelector('form[action="/pay/confirm"]');
    confirm?.addEventListener('submit',()=>{
      try { sessionStorage.setItem(key,number+':'+Date.now()); } catch { /* Не блокируем оплату. */ }
    });
    const refresh=document.querySelector('form[action="/pay/open"]');
    if (returned && refresh && (bankId || !ids.length && recent===number)) {
      if (bankId) {
        const field=document.createElement('input');
        field.type='hidden';
        field.name='bankId';
        field.value=bankId;
        refresh.append(field);
      }
      const panel=refresh.closest('.panel');
      for (const child of panel.children) child.hidden=child!==refresh;
      document.getElementById('pay-items').hidden=true;
      setTimeout(()=>refresh.submit(),300);
    }
    return;
  }
  const form=document.forms[0];
  const back=path==='/pay/result';
  const code=back ? location.hash.slice(1).split(/[?&]/,1)[0] : location.hash.slice(1);
  history.replaceState(null,'',path);
  if (/^[a-zA-Z0-9_-]{22}$/.test(code)) {
    form.elements.code.value=code;
  } else if (back && bankId && !code) {
    form.elements.code.value=bankId;
    form.elements.code.name='bankId';
  } else if (back && !ids.length && !code && recent) {
    form.elements.code.value=recent;
    form.elements.code.name='number';
  } else {
    const message=form.querySelector('p');
    message.classList.remove('pay-check');
    message.textContent='Ссылка неполная. Откройте исходное сообщение или обратитесь к менеджеру.';
    return;
  }
  form.submit();
})();
