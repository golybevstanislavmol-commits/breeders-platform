(() => {
  const form=document.forms[0];
  const code=location.hash.slice(1);
  if (!/^[a-zA-Z0-9_-]{22}$/.test(code)) {
    form.querySelector('p').textContent='Ссылка неполная. Откройте исходное сообщение или обратитесь к менеджеру.';
    return;
  }
  form.elements.code.value=code;
  history.replaceState(null,'',location.pathname);
  form.submit();
})();
