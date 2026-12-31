'use strict';

// Only the invitation text and the public application link can leave this page.
// Never include the record ID, active role or the current profile URL.
for (const button of document.querySelectorAll('#records [data-invite]')) {
  const panel = button.form.querySelector('.ll-invite');
  const status = button.form.querySelector('.ll-invite-status');
  const message = panel.querySelector('p');
  const link = panel.querySelector('a');
  const text = message.textContent;
  const url = link.href;
  const invitation = text + '\n' + url;
  const preview = document.createElement('textarea');
  preview.readOnly = true;
  preview.rows = 5;
  preview.value = invitation;
  preview.setAttribute('aria-label', 'Текст приглашения со ссылкой');
  message.replaceWith(preview);
  link.remove();
  button.hidden = false;
  button.addEventListener('click', async () => {
    status.textContent = '';
    button.disabled = true;
    try {
      if (typeof navigator.share === 'function') {
        try {
          await navigator.share({text, url});
          return;
        } catch (error) {
          if (error.name === 'AbortError') return;
        }
      }
      await navigator.clipboard.writeText(invitation);
      status.textContent = 'Приглашение скопировано. Вставьте его в сообщение семье.';
    } catch {
      panel.open = true;
      preview.focus();
      preview.select();
      status.textContent = 'Скопируйте текст со ссылкой и отправьте его семье.';
    } finally {
      button.disabled = false;
    }
  });
}
