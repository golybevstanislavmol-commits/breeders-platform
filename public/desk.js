(() => {
  const copy=document.querySelector('[data-copy-payment]');
  copy?.addEventListener('click',async()=>{
    const input=copy.previousElementSibling;
    try {
      await navigator.clipboard.writeText(input.value);
      copy.textContent='Скопировано';
    } catch {
      input.focus();
      input.select();
      copy.textContent='Скопируйте вручную';
    }
    setTimeout(()=>{copy.textContent='Копировать'},3000);
  });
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
  const labels = [...document.querySelectorAll('.ds-lock[data-editor]')];
  if (labels.length) {
    const ids = [...new Set(labels.map(el => el.dataset.editor))];
    const url = document.querySelector('.desk[data-locks]').dataset.locks + '?ids=' + ids.join(',');
    const panel = document.querySelector('.ds-lock-panel');
    let request, timer;
    function update(items) {
      const byId = new Map(items.map(item => [String(item.id), item]));
      for (const label of labels) {
        const order = byId.get(label.dataset.editor);
        const text = order?.lock_id ? 'Редактирует ' + order.lock_name : '';
        if (label.textContent !== text) label.textContent = text;
      }
      if (!panel) return;
      const current = byId.get(panel.querySelector('.ds-lock').dataset.editor);
      const refresh = panel.querySelector('a');
      if (current && refresh.hidden && (current.lock_id || '') === panel.dataset.lockId) return;
      // После смены редактора карточка может устареть. Оставляем введённый текст на экране.
      if (refresh.hidden) {
        panel.hidden = refresh.hidden = false;
        document.querySelectorAll('.ds-col [data-write], .ds-unlock').forEach(el => { el.hidden = true; });
        document.querySelectorAll('.ds-col form').forEach(form => {
          form.addEventListener('submit', event => event.preventDefault(), true);
          for (const field of form.elements) field.disabled = true;
        });
      }
      const message = !current ? 'Проверьте доступ к заказу.' : current.lock_id
        ? 'Заказ доступен только для просмотра.' : 'Блокировка снята. Обновите заказ перед правкой.';
      const note = panel.querySelector('span');
      if (note.textContent !== message) note.textContent = message;
    }
    async function refreshLocks() {
      if (document.hidden || busy) return;
      const controller = new AbortController();
      request = controller;
      const { signal } = controller;
      const timeout = setTimeout(() => controller.abort(), 10000);
      try {
        const res = await fetch(url, { signal, cache:'no-store', redirect:'error' });
        if (!res.ok) return;
        const { items } = await res.json();
        if (!signal.aborted && Array.isArray(items)) update(items);
      } catch {
        // При потере связи сохраняем последние сведения. Сервер проверит блокировку при записи.
      } finally { clearTimeout(timeout); }
    }
    function watch(immediate) {
      clearInterval(timer);
      request?.abort();
      if (document.hidden) return;
      if (immediate) refreshLocks();
      timer = setInterval(refreshLocks, 15000);
    }
    watch(false);
    document.addEventListener('visibilitychange', () => watch(true));
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });
})();
