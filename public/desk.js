(() => {
  const tabs = document.querySelector('.ds-tabs');
  if (tabs) {
    // Без скриптов ссылки ведут к секциям той же страницы.
    const links = Array.from(tabs.querySelectorAll('a'));
    const select = link => {
      for (const a of links) {
        const panel = document.getElementById(a.hash.slice(1));
        panel.hidden = link !== a;
        a.setAttribute('aria-current', link === a ? 'true' : 'false');
      }
    };
    for (const link of links) link.addEventListener('click', event => {
      event.preventDefault();
      select(link);
    });
    select(links.find(link => link.hash === location.hash) || links[0]);
    const current = document.querySelector('.ds-compact[aria-current=page]');
    const side = current?.closest('.ds-side');
    if (side && side.clientHeight) side.scrollTop = current.offsetTop - (side.clientHeight-current.offsetHeight)/2;
  }
  if (/^#order-\d+$/.test(location.hash)) {
    const row = document.getElementById(location.hash.slice(1));
    row?.focus({preventScroll:true});
  }
  const editor = document.querySelector('.ds-delivery-editor form');
  if (editor) {
    const {agreed_day:day, agreed_run:run, fee} = editor.elements;
    if (day && run) {
      run.addEventListener('change', () => { if (run.value) day.value = ''; });
      day.addEventListener('change', () => { if (day.value) run.value = ''; });
    }
    const first = fee || day;
    editor.addEventListener('input', () => first.setCustomValidity(''));
    editor.addEventListener('submit', event => {
      if (!fee?.value.trim() && !day?.value && !run?.value) {
        event.preventDefault();
        first.setCustomValidity('Заполните условия доставки.');
        first.reportValidity();
      }
    });
  }
  let busy = false;
  document.querySelectorAll('.ds-col form').forEach(form => form.addEventListener('submit', event => {
    if (event.defaultPrevented) return;
    if (busy) return event.preventDefault();
    if (form.matches('.ds-cancel form,.ds-progress') &&
        (form.matches('.ds-cancel form') || event.submitter?.value === form.elements.from.value)
        && !form.elements.note.value.trim()) {
      event.preventDefault();
      const note = form.elements.note;
      note.closest('details').open = true;
      note.setCustomValidity('Заполните поле.');
      note.addEventListener('input', () => note.setCustomValidity(''), { once:true });
      note.reportValidity();
      return;
    }
    busy = true;
    form.setAttribute('aria-busy','true');
  }));
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });
})();
