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
  // Данные заказа уже показаны. Только действия со складом ждут ответа 1С.
  function checkWarehouse(panel) {
    const note = panel.querySelector('[role=status]');
    const pending = note.textContent;
    const retry = panel.querySelector('button');
    const reload = panel.querySelector('a');
    const actions = document.querySelectorAll('[data-warehouse-action]');
    let stale = false, request;
    function allow(enabled) {
      for (const el of actions) {
        el.hidden = el.inert = !enabled;
        if (el.tagName === 'BUTTON') el.disabled = !enabled;
      }
    }
    function invalidate() {
      stale = true;
      request?.abort();
      allow(false);
      panel.hidden = retry.hidden = true;
    }
    async function verify() {
      if (stale || request || busy) return;
      note.textContent = pending;
      retry.hidden = true;
      request = new AbortController();
      const timeout = setTimeout(() => request.abort(), 22000);
      try {
        const res = await fetch(panel.dataset.warehouseCheck, {
          signal: request.signal, cache: 'no-store', redirect: 'error'
        });
        if (stale) return;
        if ([401,403,404,409].includes(res.status)) {
          note.textContent = 'Заказ или доступ к нему изменился.';
          reload.hidden = false;
          return;
        }
        const state = res.ok && (await res.json()).state;
        if (stale || busy) return;
        if (state === 'clear' && !request.signal.aborted) {
          allow(true);
          panel.hidden = true;
          return;
        }
        if (state === 'locked') {
          note.textContent = panel.dataset.locked;
          reload.hidden = false;
          return;
        }
      } catch {
        // Без подтверждения 1С карточка остаётся доступной для просмотра.
      } finally {
        clearTimeout(timeout);
        request = null;
      }
      if (!stale) {
        note.textContent = panel.dataset.unknown;
        retry.hidden = false;
      }
    }
    retry.addEventListener('click', verify);
    window.addEventListener('pagehide', invalidate, { once: true });
    verify();
    return invalidate;
  }
  const warehouse = document.querySelector('[data-warehouse-check]');
  const invalidateWarehouse = warehouse && checkWarehouse(warehouse);
  const labels = [...document.querySelectorAll('.ds-lock[data-editor]')];
  const inbox = document.querySelector('[data-series-inbox]');
  const issue = document.getElementById('ds-series-note');
  if (labels.length || inbox) {
    const ids = [...new Set(labels.map(el => el.dataset.editor))];
    const url = document.querySelector('.desk[data-locks]').dataset.locks + '?alerts=1&stages=1&ids=' + ids.join(',');
    const panel = document.querySelector('.ds-lock-panel');
    let editing=false;
    document.addEventListener('input', event=>{
      if (event.target.closest('.desk form')) editing=true;
    });
    let request, timer;
    function notices(items, alerts) {
      if (inbox && Array.isArray(alerts)) {
        const key = alerts.map(a => a.id + '/' + a.at).join(',');
        if (inbox.dataset.key !== key) {
          inbox.dataset.key = key;
          inbox.hidden = !alerts.length;
          inbox.replaceChildren();
          if (!inbox.hidden) {
            const title = document.createElement('b');
            title.textContent = '1С · проверьте выбранные серии';
            inbox.append(title);
            for (const a of alerts) {
              const link = document.createElement('a');
              link.href = inbox.dataset.seriesInbox + '/' + a.id + '#ds-series-note';
              link.textContent = 'Заказ № ' + a.id + (a.sku ? ' · арт. ' + a.sku : '') + ' →';
              inbox.append(link);
            }
            const all = document.createElement('a');
            all.href = inbox.dataset.seriesInbox + '?view=series';
            all.textContent = 'Все заказы с заменой';
            inbox.append(all);
          }
        }
      }
      if (!issue) return;
      const row = items.find(r => String(r.id) === issue.dataset.order);
      if (!row || (row.series_at || '') === issue.dataset.noticeAt) return;
      // Не перезагружаем карточку с незавершёнными действиями менеджера.
      invalidateWarehouse?.();
      issue.dataset.noticeAt = row.series_at || '';
      issue.hidden = false;
      const title = document.createElement('b');
      title.textContent = row.series_at ? '1С · требуется замена серии' : 'Статус заказа изменился';
      const link = document.createElement('a');
      link.href = location.pathname + location.search;
      link.textContent = row.series_at ? 'Посмотреть варианты замены →' : 'Обновить заказ →';
      issue.replaceChildren(title, row.series_message || '', link);
    }
    const filter = document.querySelector('[data-series-count]');
    const option = document.querySelector('.ds-mobile-view option[value="series"]');
    function updateAmounts(label, order) {
      if (!order || order.amount_version === undefined) return;
      const box = label.closest('.ds-summary, .ds-row, .ds-compact');
      const note = box?.querySelector('[data-amount-version]');
      const version = order.amount_version || '';
      if (!note || note.dataset.amountVersion === version) return;
      note.dataset.amountVersion = version;
      note.hidden = false;
      note.setAttribute('role','status');
      note.className = version ? 'ds-amounts' : 'ds-tip';
      note.textContent = version ? 'Сверьте суммы в 1С. ' : 'Данные заказа изменились. ';
      if (box.matches('.ds-summary')) {
        const link = document.createElement('a');
        link.href = location.pathname + location.search;
        link.textContent = 'Обновить заказ →';
        note.append(link);
      }
    }
    function updateStep(label, order) {
      if (!order || !label.closest('a') || (order.series_at || '') === label.dataset.seriesAt) return;
      const change = Number(!!order.series_at) - Number(!!label.dataset.seriesAt);
      label.dataset.seriesAt = order.series_at || '';
      const step = label.nextElementSibling;
      if (step?.tagName === 'SMALL') {
        step.className = order.series_at ? 'ds-warn' : '';
        step.textContent = order.series_at ? 'Заменить серию' : 'Открыть актуальный заказ';
      }
      if (filter && change) {
        const n = Math.max(0, Number(filter.dataset.seriesCount) + change);
        const active = filter.getAttribute('aria-current') === 'page';
        filter.hidden = !n && !active;
        filter.dataset.seriesCount = n;
        const text = 'Заменить серию · ' + n;
        filter.textContent = text + (active ? ' ×' : '');
        if (option) option.textContent = text;
      }
    }
    function update(items) {
      const byId = new Map(items.map(item => [String(item.id), item]));
      // Перечитываем также фильтры, состав, историю и доступные действия.
      // При вводе заметки или поискового запроса оставляем текст на экране.
      const changed = label => {
        const order=byId.get(label.dataset.editor);
        return order?.order_status && (order.order_status!==label.dataset.orderStatus ||
          !!order.stage_uncertain!==label.hasAttribute('data-stage-uncertain') ||
          (order.delivery_status||'')!==label.dataset.deliveryStatus);
      };
      const currentLabel=panel?.querySelector('.ds-lock');
      const stale=currentLabel && changed(currentLabel);
      if (!busy && !editing && !document.hidden && !document.querySelector('.desk form :focus') &&
          (stale || labels.some(changed))) {
        location.reload();
        return;
      }
      for (const label of labels) {
        const order = byId.get(label.dataset.editor);
        updateAmounts(label, order);
        updateStep(label, order);
        const text = order?.lock_id ? 'Редактирует ' + order.lock_name : '';
        if (label.textContent !== text) label.textContent = text;
      }
      if (!panel) return;
      const current = byId.get(currentLabel.dataset.editor);
      const refresh = panel.querySelector('a');
      if (!stale && current && refresh.hidden && (current.lock_id || '') === panel.dataset.lockId) return;
      // После смены редактора карточка может устареть. Оставляем введённый текст на экране.
      if (refresh.hidden) {
        invalidateWarehouse?.();
        panel.hidden = refresh.hidden = false;
        document.querySelectorAll('.ds-col [data-write], .ds-unlock').forEach(el => { el.hidden = true; });
        document.querySelectorAll('.ds-col form').forEach(form => {
          form.addEventListener('submit', event => event.preventDefault(), true);
          for (const field of form.elements) field.disabled = true;
        });
      }
      const message = !current ? 'Проверьте доступ к заказу.' : stale
        ? 'Статус изменился. Скопируйте несохранённый текст и обновите заказ.' : current.lock_id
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
        const { items, alerts } = await res.json();
        if (!signal.aborted && Array.isArray(items)) {
          notices(items, alerts);
          update(items);
        }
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
    watch(true);
    document.addEventListener('visibilitychange', () => watch(true));
  }
  window.addEventListener('pageshow', event => {
    if (event.persisted) location.reload();
  });
})();
