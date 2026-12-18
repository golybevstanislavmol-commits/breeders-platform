(() => {
  const root = document.getElementById('delivery-admin');
  if (!root) return;
  const $ = id => document.getElementById('da-' + id);
  const state = JSON.parse(root.dataset.state);
  const token = root.dataset.token;
  const enabled = $('enabled'), filter = $('filter'), lookup = $('lookup');
  const query = lookup.elements.query, goods = lookup.elements.goods;
  const tabs = root.querySelectorAll('.da-switch button');
  const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const rub = n => amount.format(n) + ' ₽';
  const date = value => new Date(value + 'T12:00:00Z').toLocaleDateString('ru-RU', {
    day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC',
  });
  const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  let zones = [], current, dirty = false, saving = false, generation = 0;
  let checking, closePreview;
  function element(tag, text, cls = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = cls;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  async function post(url, body, signal) {
    const response = await fetch(url, {
      method: 'POST', mode: 'same-origin', credentials: 'same-origin', redirect: 'manual',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(body), signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data || data.error) {
      const error = new Error(data?.error || (response.status === 403 || !response.status
        ? 'Сеанс завершён. Откройте кабинет в другой вкладке и войдите заново.'
        : 'Не удалось получить ответ сервера. Попробуйте ещё раз.'));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showTab(id) {
    for (const tab of tabs) {
      const target = document.getElementById(tab.getAttribute('aria-controls'));
      target.hidden = target.id !== 'da-' + id;
      tab.setAttribute('aria-pressed', String(!target.hidden));
    }
  }
  tabs[0].onclick = () => showTab('check');
  tabs[1].onclick = () => showTab('zones');

  function clearResult() {
    checking?.abort();
    closePreview?.();
    closePreview = null;
    $('result').hidden = true;
    $('comparison').hidden = true;
    $('providers').replaceChildren();
    $('check-status').textContent = '';
  }
  function message(text, isError = false) {
    $('save-bar').hidden = false;
    $('error').textContent = isError ? text : '';
    $('save-status').textContent = isError ? '' : text;
    $('reset').hidden = $('save').hidden = !dirty;
    $('export').hidden = !dirty || !isError;
  }
  function changed() {
    dirty = true;
    generation++;
    clearResult();
    message('Есть несохранённые изменения');
  }
  enabled.onchange = changed;
  window.addEventListener('beforeunload', event => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  });

  // Карта загружается только после команды пользователя.
  function mapButton(button, host, mount) {
    let map;
    function close() {
      map?.destroy();
      map = null;
      host.replaceChildren();
      host.hidden = true;
      button.setAttribute('aria-expanded', 'false');
      button.textContent = 'Открыть карту';
    }
    button.onclick = () => {
      if (!host.hidden) {
        if (host.querySelector('[data-dm-pending]') && !confirm('Закрыть карту и отменить неприменённый ввод координат?')) return;
        close();
        return;
      }
      host.hidden = false;
      button.setAttribute('aria-expanded', 'true');
      button.textContent = 'Скрыть карту';
      try { map = mount(); }
      catch (error) {
        close();
        button.textContent = error.message === 'polygon' ? 'Проверьте координаты' : 'Карта недоступна · повторить';
      }
    };
    return close;
  }
  function polygon(input) {
    let points;
    try { points = JSON.parse(input.value.trim() || '[]'); } catch { return null; }
    return Array.isArray(points) && points.length <= 500 && points.every(p =>
      Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) &&
      Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 90) ? points : null;
  }

  function calendar(section, initial) {
    const list = section.querySelector('.da-chips');
    const field = section.querySelector('input');
    const dates = new Set(initial);
    const sorted = () => Array.from(dates).sort();
    function draw() {
      list.replaceChildren(...sorted().map(day => {
        const remove = element('button', day.split('-').reverse().join('.') + ' ×');
        remove.setAttribute('aria-label', 'Удалить дату ' + day);
        remove.onclick = () => { dates.delete(day); draw(); changed(); };
        return remove;
      }));
    }
    section.querySelector('button').onclick = () => {
      if (!field.value || !field.checkValidity()) { field.focus(); return; }
      dates.add(field.value);
      field.value = '';
      draw();
      changed();
    };
    draw();
    return sorted;
  }

  // У каждого открытого маршрута свой редактор. Смена вкладки, склада или
  // маршрута сохраняет даже ещё невалидный текст и незаконченный контур.
  function createEditor(entry) {
    const z = entry.data;
    const panel = $('template').content.firstElementChild.cloneNode(true);
    $('zone').append(panel);
    const find = s => panel.querySelector(s);
    const field = key => find('[name="' + key + '"]');
    const week = Array.from(panel.querySelectorAll('[name="days"]'));
    for (const key of ['name', 'warehouse', 'priority', 'cutoff', 'price', 'min', 'freeFrom']) {
      field(key).value = z[key] ?? '';
    }
    for (const key of ['include', 'exclude']) field(key).value = z[key].join('\n');
    week.forEach(box => { box.checked = z.days.includes(+box.value); });
    field('active').checked = z.active;
    find('[data-ckad]').hidden = z.id !== 'mk-ckad';
    field('include').disabled = z.id === 'mk-ckad';
    if (z.id === 'mk-ckad') field('include').placeholder = 'Только по границе на карте';
    const closed = calendar(find('[data-calendar="closed"]'), z.closed);
    const extra = calendar(find('[data-calendar="extra"]'), z.extra);
    const coords = find('.da-coords textarea');
    const mapHost = find('[data-map]');
    const mapToggle = find('[data-map-toggle]');
    function describePolygon(points) {
      find('[data-vertices]').textContent = !points ? 'Проверьте координаты'
        : points.length ? 'Точек на границе · ' + points.length : 'Граница не задана';
    }
    function writePolygon(points) {
      coords.value = points.length ? JSON.stringify(points) : '';
      describePolygon(points);
    }
    writePolygon(z.polygon);
    const closeMap = mapButton(mapToggle, mapHost, () => {
      const points = polygon(coords);
      if (!points) {
        find('.da-coords').open = true;
        coords.focus();
        throw new Error('polygon');
      }
      return window.deliveryMap.mount(mapHost, {
        warehouse: field('warehouse').value, polygon: points,
        onChange: points => { writePolygon(points); changed(); },
      });
    });
    mapToggle.addEventListener('click', () => { find('.da-coords').hidden = !mapHost.hidden; });
    field('warehouse').onchange = () => {
      if (!mapHost.hidden && !mapHost.querySelector('[data-dm-pending]')) { closeMap(); mapToggle.click(); }
      if (filter.value) filter.value = field('warehouse').value;
      refresh();
    };
    panel.addEventListener('input', event => {
      if (mapHost.contains(event.target)) {
        if (event.target.tagName === 'TEXTAREA') changed();
        return;
      }
      if (event.target === coords) describePolygon(polygon(coords));
      changed();
      if (['name', 'active', 'days', 'priority'].includes(event.target.name)) refresh();
    });

    const days = () => week.filter(box => box.checked).map(box => +box.value);
    const summary = () => ({ name: field('name').value.trim(), warehouse: field('warehouse').value,
      priority: +field('priority').value, days: days(), active: field('active').checked });
    function read() {
      const name = summary().name || 'Новый маршрут';
      function invalid(input, text) {
        focusZone(entry);
        if (input === coords && mapHost.hidden) find('.da-coords').open = true;
        const target = input === coords && !mapHost.hidden ? mapToggle : input;
        target.focus();
        target.scrollIntoView({ block: 'center' });
        throw new Error(name + '. ' + text);
      }
      for (const input of panel.querySelectorAll('.da-fields input')) {
        if (!input.validity.valid) invalid(input, input.validationMessage);
      }
      if (!summary().name) invalid(field('name'), 'Укажите название.');
      for (const k of ['closed', 'extra']) {
        if (field(k).value) invalid(field(k), 'Добавьте выбранную дату или очистите поле.');
      }
      const skip = closed(), add = extra();
      if (skip.some(d => add.includes(d))) invalid(field('extra'), 'Дата одновременно исключена и добавлена.');
      const rules = key => field(key).value.split('\n').map(s => s.trim()).filter(Boolean);
      const points = polygon(coords);
      if (mapHost.querySelector('[data-dm-pending]')) invalid(coords, 'Проверьте и примените текст координат на карте.');
      if (!points || (points.length && points.length < 3)) invalid(coords, 'Нужны от 3 до 500 точек в формате JSON или пустое поле.');
      const result = summary();
      if (result.active) {
        if (!result.days.length) invalid(week[0], 'Выберите дни доставки.');
        if (z.id === 'mk-ckad' && !points.length) invalid(coords, 'Для ЦКАД нужна граница зоны.');
        if (!points.length && !rules('include').length) invalid(field('include'), 'Укажите адреса или границу зоны.');
      }
      const number = k => field(k).value === '' ? null : field(k).valueAsNumber;
      return { id: z.id, ...result, polygon: points, include: rules('include'), exclude: rules('exclude'),
        min: number('min'), price: number('price'), freeFrom: number('freeFrom'),
        cutoff: field('cutoff').value, closed: skip, extra: add };
    }
    find('[data-delete]').onclick = () => {
      if (!confirm('Удалить маршрут «' + (summary().name || 'Без названия') + '» из черновика?')) return;
      entry.editor.remove();
      zones = zones.filter(item => item !== entry);
      current = null;
      changed();
      refresh();
    };
    find('[data-duplicate]').onclick = () => {
      try {
        const copy = read();
        createZone({ ...copy, active: false, name: ('Копия · ' + copy.name).slice(0, 120) });
      } catch (error) { message(error.message, true); }
    };
    return { panel, read, summary, field, remove() { closeMap(); panel.remove(); } };
  }

  function focusZone(entry) {
    showTab('zones');
    filter.value = '';
    current = entry;
    refresh();
  }
  function refresh() {
    const rows = zones.map(item => ({ item, ...item.editor?.summary() || item.data }))
      .filter(row => !filter.value || filter.value === row.warehouse);
    if (!rows.some(row => row.item === current)) current = rows[0]?.item;
    $('count').textContent = rows.length;
    $('new').disabled = zones.length >= 100;
    const buttons = rows.map(row => {
      const button = element('button', '', 'da-route');
      button.setAttribute('aria-pressed', String(current === row.item));
      const schedule = row.days.map(n => weekdays[n - 1]).join(' · ');
      button.append(element('strong', row.name || 'Новый маршрут'),
        element('span', row.warehouse + ' · приоритет ' + row.priority),
        element('small', row.active ? schedule || 'Выберите дни' : 'Выключен', row.active ? 'da-live' : ''));
      button.onclick = () => {
        current = row.item;
        refresh();
        if (matchMedia('(max-width: 900px)').matches) $('zone').scrollIntoView({ block: 'start' });
        else $('list').querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
      };
      return button;
    });
    const pos = $('list').scrollTop;
    $('list').replaceChildren(...(buttons.length ? buttons : [element('p', 'Для этого склада пока нет маршрутов.', 'da-note')]));
    $('list').scrollTop = pos;
    if (current && !current.editor) current.editor = createEditor(current);
    for (const zone of zones) if (zone.editor) zone.editor.panel.hidden = zone !== current;
    $('zone').hidden = !current;
  }
  filter.onchange = refresh;
  function createZone(data) {
    if (zones.length >= 100) return message('Доступно до 100 маршрутов.', true);
    const id = 'zone-' + Array.from(crypto.getRandomValues(new Uint8Array(10)), n => n.toString(16).padStart(2, '0')).join('');
    current = { data: { ...data, id } };
    zones.unshift(current);
    changed();
    refresh();
    $('list').scrollTop = 0;
    current.editor.field('name').focus();
    $('zone').scrollIntoView({ block: 'start' });
  }
  $('new').onclick = () => createZone({
    name: '', active: false, warehouse: filter.value || 'Москва', days: [], cutoff: '14:00', priority: 10,
    include: [], exclude: [], polygon: [], closed: [], extra: [], min: 0, price: null, freeFrom: null,
  });
  function hydrate() {
    for (const zone of zones) zone.editor?.remove();
    const id = current?.data.id;
    enabled.checked = state.config.enabled;
    zones = state.config.zones.map(data => ({ data }));
    current = zones.find(item => item.data.id === id);
    dirty = false;
    refresh();
  }
  const draft = () => ({
    enabled: enabled.checked, zones: zones.map(item => item.editor ? item.editor.read() : item.data),
  });
  $('reset').onclick = () => {
    if (!confirm('Отменить все несохранённые изменения доставки?')) return;
    hydrate();
    clearResult();
    $('save-bar').hidden = true;
  };
  $('export').onclick = () => {
    try {
      const file = new Blob([JSON.stringify(draft(), null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(file);
      link.download = 'delivery-draft.json';
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 5000);
    } catch (error) { message(error.message, true); }
  };
  $('save').onclick = async () => {
    if (saving || !dirty) return;
    const version = generation;
    try {
      const config = draft();
      if (config.enabled && !state.config.enabled && !confirm('Включить расчёт доставки для покупателей и сохранить все маршруты?')) return;
      saving = true;
      $('controls').inert = $('save').disabled = $('reset').disabled = true;
      message('Сохраняем изменения…');
      const data = await post('/admin/delivery', { config, token, revision: state.revision }, AbortSignal.timeout(30000));
      if (!data.ok || !data.config || data.revision == null) throw new Error('Сохранение не подтверждено.');
      state.revision = data.revision;
      state.config = data.config;
      if (generation === version) {
        hydrate();
        message('Сохранено. Расчёт в магазине ' + (enabled.checked ? 'включён.' : 'выключен.'));
      } else message('Остались несохранённые изменения.');
    } catch (error) {
      if (error.status === 409) message('Настройки изменили в другой вкладке. Скачайте черновик и сравните с актуальной версией.', true);
      else {
        const match = /Зона №(\d+)/.exec(error.message);
        if (match && zones[+match[1] - 1]) focusZone(zones[+match[1] - 1]);
        message(error.status || error.constructor === Error ? error.message : 'Сохранение не подтверждено. Черновик остался на странице.', true);
      }
    } finally {
      saving = false;
      $('controls').inert = $('save').disabled = $('reset').disabled = false;
    }
  };

  const suggestions = $('suggestions');
  let suggestTimer, suggesting, selected = -1;
  function dismiss() {
    clearTimeout(suggestTimer);
    suggesting?.abort();
    suggestions.replaceChildren();
    selected = -1;
    suggestions.hidden = true;
    query.setAttribute('aria-expanded', 'false');
    query.removeAttribute('aria-activedescendant');
  }
  function choose(label) {
    query.value = label;
    query.focus();
    dismiss();
    clearResult();
  }
  query.onkeydown = event => {
    if (suggestions.hidden) return;
    if (event.key === 'Escape') { dismiss(); return; }
    if (event.key === 'Enter' && selected >= 0) {
      event.preventDefault();
      choose(suggestions.children[selected].textContent);
      return;
    }
    if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const n = suggestions.children.length;
    selected = event.key === 'ArrowDown' ? (selected + 1) % n : selected <= 0 ? n - 1 : selected - 1;
    for (const item of suggestions.children) item.setAttribute('aria-selected', String(item === suggestions.children[selected]));
    query.setAttribute('aria-activedescendant', suggestions.children[selected].id);
    suggestions.children[selected].scrollIntoView({ block: 'nearest' });
  };
  query.onblur = dismiss;
  query.oninput = () => {
    dismiss();
    clearResult();
    const value = query.value.trim();
    if (!(state.status.suggestYandex || state.status.dadata) || value.length < 3 || /^[\d,.\s+-]+$/.test(value)) return;
    suggestTimer = setTimeout(async () => {
      const task = new AbortController();
      suggesting = task;
      try {
        const { suggestions: options } = await post('/app/delivery/suggest', { query: value }, task.signal);
        if (task.signal.aborted || query.value.trim() !== value) return;
        for (const { label } of options || []) {
          if (!label) continue;
          const item = element('button', label);
          item.id = 'da-suggestion-' + suggestions.children.length;
          item.setAttribute('role', 'option');
          item.tabIndex = -1;
          item.onmousedown = e => e.preventDefault();
          item.onclick = () => choose(label);
          suggestions.append(item);
        }
        suggestions.hidden = !suggestions.children.length;
        query.setAttribute('aria-expanded', String(!suggestions.hidden));
      } catch {
        if (!task.signal.aborted) $('check-status').textContent = 'Подсказки недоступны. Можно ввести адрес вручную.';
      }
    }, 350);
  };
  goods.oninput = clearResult;

  function details(target, rows) {
    target.replaceChildren();
    for (const [label, value] of rows) {
      target.append(element('dt', label), element('dd', value || '—'));
    }
  }
  function showComparison({ codes, previous, yandex, dadata }) {
    function response(key) {
      if (!state.status[key]) return 'Выключен';
      const code = codes[key];
      if (code === -1) return 'Пауза после ' + (previous[key] ? 'HTTP ' + previous[key] : 'ошибки соединения') + '. Повторите через минуту.';
      if (code === 0) return 'Не удалось получить ответ';
      if (code === 401 || code === 403) return 'Доступ отклонён (HTTP ' + code + ')';
      if (code === 429) return 'Превышен лимит запросов (HTTP 429)';
      return code ? 'HTTP ' + code : 'Запрос не выполнялся';
    }
    for (const [name, service, key] of [['Яндекс', yandex, 'yandex'], ['DaData', dadata, 'dadata']]) {
      const box = element('div', ''), list = element('dl', '');
      const { address: a, quote: q, suggestions } = service;
      const hintsKey = key === 'yandex' ? 'suggestYandex' : key;
      box.append(element('h3', name));
      const rows = [
        ['Подсказки', codes[hintsKey] === 200 ? 'Найдено вариантов — ' + suggestions.length : response(hintsKey)],
        ['Адрес', a?.label || (codes[key] === 200 ? 'Нет однозначного совпадения' : response(key))],
      ];
      if (a && q) rows.push(
        ['Район', a.area],
        ['Координаты', a.exact ? a.lat + ', ' + a.lon : 'Без точных координат'],
        ['Склад', q.warehouse], ['Маршрут', q.route || q.reason],
        ['Стоимость', q.price == null ? 'По согласованию' : q.price ? rub(q.price) : 'Бесплатно'],
        ['Ближайшие даты', q.dates.length ? q.dates.map(date).join(', ') : 'По согласованию'],
      );
      details(list, rows);
      box.append(list);
      if (suggestions.length) {
        const ol = element('ol', '');
        ol.append(...suggestions.map(value => element('li', value)));
        box.append(element('b', 'Варианты адреса'), ol);
      }
      $('providers').append(box);
    }
    $('comparison').hidden = false;
  }
  function showResult({ quote: q, address: a }, config, total) {
    const index = config.zones.findIndex(zone => zone.id === q.zoneId);
    const zone = config.zones[index];
    const verdict = !q.matched ? 'Доставка по согласованию' : q.belowMinimum ? 'Сумма ниже минимальной'
      : q.price == null ? 'Маршрут найден · стоимость по согласованию' : 'Маршрут найден';
    $('verdict').textContent = verdict;
    $('verdict').className = q.matched && !q.belowMinimum ? 'da-live' : 'da-warn';
    $('reason').textContent = [q.reason, q.belowMinimum ? 'До минимального заказа не хватает ' + rub(q.min - total) + '.' : ''].filter(Boolean).join(' ');
    $('edit').hidden = !zone;
    $('edit').onclick = () => {
      focusZone(zones[index]);
      $('zone').scrollIntoView({ block: 'start' });
    };
    details($('fees'), [
      ['Склад', q.warehouse], ['Маршрут', q.route],
      ['Доставка', q.price == null ? 'По согласованию' : q.price === 0 ? 'Бесплатно' : rub(q.price)],
      ['Минимум', !q.matched ? '' : q.min ? rub(q.min) : 'Без ограничений'],
      ['Бесплатно от', q.freeFrom == null ? '' : rub(q.freeFrom)],
    ]);
    const dates = q.dates.slice(0, 3).map(iso => {
      const item = element('time', date(iso));
      item.dateTime = iso;
      item.title = iso;
      return item;
    });
    $('dates').replaceChildren(...(dates.length ? dates : [element('span', 'По согласованию', 'da-note')]));
    $('label').textContent = a.label || query.value;
    const source = a.source === 'dadata' ? 'DaData' : a.source === 'yandex' ? 'Яндекс' : 'Ручной ввод';
    const point = [a.lon, a.lat].every(Number.isFinite) ? [a.lon, a.lat] : null;
    details($('address'), [
      ['Источник', source], ['Точность', a.exact ? 'Точные координаты' : 'Без точных координат'],
      ['Регион', a.region], ['Район', a.area], ['Город', a.city], ['Улица и дом', a.street],
      ...(point ? [['Широта, долгота', a.lat + ', ' + a.lon]] : []),
    ]);
    $('preview').hidden = !point && !zone?.polygon.length;
    closePreview = mapButton($('preview'), $('preview-map'), () => window.deliveryMap.preview($('preview-map'), {
      polygon: zone?.polygon || [], point, warehouse: q.warehouse,
    }));
    $('result').hidden = false;
  }
  lookup.onsubmit = async event => {
    event.preventDefault();
    dismiss();
    clearResult();
    const text = query.value.trim();
    if (!text) { query.focus(); return; }
    let config;
    try { config = draft(); }
    catch (error) { message(error.message, true); return; }
    const task = new AbortController();
    checking = task;
    const total = goods.valueAsNumber;
    const compare = event.submitter?.id === 'da-compare';
    $('check-status').textContent = compare ? 'Сравниваем Яндекс и DaData…' : 'Проверяем адрес…';
    try {
      const response = await post('/admin/delivery/check', { query: text, goods: total, token, config, compare }, task.signal);
      if (task.signal.aborted) return;
      if (response.comparison) showComparison(response.comparison);
      else showResult(response, config, total);
      $('check-status').textContent = '';
    } catch (error) {
      if (!task.signal.aborted) $('check-status').textContent = error.status ? error.message : 'Не удалось проверить адрес. Попробуйте ещё раз.';
    }
  };
  for (const button of root.querySelectorAll('[data-example]')) button.onclick = () => choose(button.dataset.example);
  goods.value = 0;
  hydrate();
})();
