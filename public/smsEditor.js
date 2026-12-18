/* global SmsText */
(() => {
  const form = document.getElementById('sms-settings');
  if (!form) return;
  const active = document.querySelector('.tabs a.on');
  if (active) {
    const tabs = active.parentElement;
    if (tabs.scrollWidth > tabs.clientWidth) {
      tabs.scrollLeft += active.getBoundingClientRect().left - tabs.getBoundingClientRect().left
        - (tabs.clientWidth - active.offsetWidth) / 2;
    }
  }
  for (const card of form.querySelectorAll('.sms-editor')) {
    const field = card.querySelector('textarea');
    const insert = card.querySelector('[data-insert]');
    const restore = card.querySelector('[data-restore]');
    const preview = card.querySelector('.sms-bubble');
    function update() {
      const problem = SmsText.error(field.value);
      field.setCustomValidity(problem);
      field.setAttribute('aria-invalid', String(!!problem));
      card.querySelector('.sms-error').textContent = problem;
      card.querySelector('[data-length]').textContent = field.value.length + ' / ' + SmsText.max;
      insert.hidden = field.value.includes(SmsText.marker);
      restore.hidden = field.value === form.dataset.standard;
      const example = problem ? '' : SmsText.format(field.value, '123456');
      preview.textContent = example || 'Проверьте текст СМС';
      const parts = example && SmsText.parts(example);
      const estimate = card.querySelector('[data-parts]');
      estimate.textContent = parts ? 'Ориентировочно ' + parts + ' СМС' : '';
      estimate.classList.toggle('sms-long', parts > 1);
    }
    field.addEventListener('input', update);
    insert.addEventListener('click', () => {
      field.setRangeText(SmsText.marker, field.selectionStart, field.selectionEnd, 'end');
      field.focus();
      update();
    });
    restore.addEventListener('click', () => {
      field.value = form.dataset.standard;
      field.focus();
      update();
    });
    update();
  }
})();
