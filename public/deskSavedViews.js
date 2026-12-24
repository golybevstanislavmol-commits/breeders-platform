(() => {
  'use strict';
  const host = document.querySelector('[data-saved-views]');
  if (!host) return;
  const {savedViews: viewer, base, query} = host.dataset;
  if (!/^[1-9]\d*$/.test(viewer) || !['/manager/orders', '/admin/desk'].includes(base)) return;

  const storageKey = 'ligalap:desk:views:v1:' + viewer + ':' + base;
  const allowed = new Set([
    'team', 'view', 'source', 'owner', 'wh', 'stage', 'issue', 'method', 'route', 'delivery',
    'pay', 'check', 'settlement', 'manager', 'author', 'day', 'attention', 'from', 'to', 'start', 'end', 'min', 'max', 'sort',
  ]);
  // Отбираем параметры и при чтении хранилища. Повторяющиеся значения важны для мультивыбора.
  function filters(search) {
    const params = new URLSearchParams();
    for (const [key, value] of new URLSearchParams(search)) {
      if (allowed.has(key) && value) params.append(key, value);
    }
    return params.toString();
  }

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  }

  const open = node('button', 'dsv-open', 'Подборки');
  open.type = 'button';
  open.setAttribute('aria-haspopup', 'dialog');
  const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(icon.namespaceURI, 'path');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', 'M5 21V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16l-7-5z');
  icon.append(path);
  open.prepend(icon);

  const dialog = node('dialog', 'dsv-dialog');
  if (!dialog.showModal) return;
  const panel = node('div', 'dsv-panel');
  const top = node('div', 'dsv-top');
  const heading = node('h2', '', 'Подборки');
  heading.id = 'dsv-title';
  dialog.setAttribute('aria-labelledby', heading.id);
  const close = node('button', 'dsv-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Закрыть подборки');
  top.append(heading, close);

  const form = node('form');
  const label = node('label', '', 'Название подборки');
  const input = node('input');
  label.htmlFor = input.id = 'dsv-name';
  input.maxLength = 64;
  input.autocomplete = 'off';
  input.placeholder = 'Например, курьер на завтра';
  input.required = true;
  const save = node('button', 'dsv-save', 'Сохранить');
  save.type = 'submit';
  form.append(label, input, save);
  const status = node('div', 'dsv-status');
  status.setAttribute('role', 'status');
  const list = node('ul');
  list.setAttribute('aria-label', 'Сохранённые подборки');
  const hint = node('p', '', 'Сохраняются текущие фильтры, сортировка и область заказов. Поисковый запрос и выбранный клиент в подборку не входят.');
  const device = node('p', 'dsv-device', 'Подборки доступны только в этом браузере на этом устройстве.');
  panel.append(top, hint, form, status, list, device);
  dialog.append(panel);
  host.append(open);
  document.body.append(dialog);

  function read() {
    try {
      const views = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return views.filter(v => typeof v?.name === 'string' && v.name.trim() && typeof v.query === 'string')
        .map(v => ({name: v.name, query: filters(v.query)}));
    } catch {
      status.textContent = 'Не удалось прочитать подборки. Проверьте настройки хранения данных в браузере.';
      return null;
    }
  }

  function write(views) {
    try {
      if (views.length) localStorage.setItem(storageKey, JSON.stringify(views));
      else localStorage.removeItem(storageKey);
    } catch {
      status.textContent = 'Изменения не сохранены. Проверьте доступ к хранилищу браузера и свободное место.';
      return false;
    }
    render(views);
    return true;
  }

  function render(views) {
    list.replaceChildren();
    for (const view of views) {
      const row = node('li');
      const link = node('a', '', view.name);
      link.href = base + (view.query ? '?' + view.query : '');
      const remove = node('button', 'dsv-remove', 'Удалить');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Удалить подборку «' + view.name + '»');
      remove.addEventListener('click', () => {
        if (!window.confirm('Удалить подборку «' + view.name + '»?')) return;
        const latest = read();
        if (latest && write(latest.filter(v => v.name !== view.name || v.query !== view.query))) {
          status.textContent = 'Подборка удалена.';
          (list.querySelector('a') || close).focus();
        }
      });
      row.append(link, remove);
      list.append(row);
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = input.value.trim();
    const views = read();
    if (!views) return;
    if (!name || views.some(v => v.name.toLowerCase() === name.toLowerCase())) {
      status.textContent = name ? 'Такое название уже есть. Выберите другое.' : 'Введите название подборки.';
      input.focus();
      return;
    }
    if (write([{name, query: filters(query ?? location.search)}, ...views])) {
      form.reset();
      status.textContent = 'Подборка сохранена.';
      list.querySelector('a').focus();
    }
  });
  input.addEventListener('input', () => { status.textContent = ''; });
  open.addEventListener('click', () => {
    status.textContent = '';
    form.reset();
    render(read() || []);
    dialog.showModal();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target === dialog) dialog.close();
  });
})();
