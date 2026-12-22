(() => {
  const panel = document.querySelector('[data-tbank-link]');
  if (!panel) return;
  const input = panel.querySelector('[data-tbank-url]');
  const feedback = document.querySelector('[data-tbank-feedback]');
  const expiresAt = Number(panel.dataset.expiresAt);
  const expired = () => {
    if (Date.now() < expiresAt) return false;
    panel.remove();
    feedback.textContent = 'Срок ссылки истёк. Проверьте статус платежа.';
    return true;
  };
  if (expired()) return;
  setTimeout(expired, expiresAt - Date.now());
  panel.querySelector('[data-tbank-open]').addEventListener('click', event => {
    if (expired()) event.preventDefault();
  });
  panel.querySelector('[data-tbank-copy]').addEventListener('click', async () => {
    if (expired()) return;
    try {
      await navigator.clipboard.writeText(input.value);
      if (!expired()) feedback.textContent = 'Ссылка скопирована.';
    } catch {
      if (expired()) return;
      input.focus();
      input.select();
      input.setSelectionRange(0, input.value.length);
      feedback.textContent = 'Ссылка выделена. Скопируйте её вручную.';
    }
  });
})();
