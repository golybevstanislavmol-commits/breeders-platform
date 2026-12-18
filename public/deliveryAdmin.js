(() => {
  const root = document.getElementById('delivery-admin');
  if (!root) return;
  const $ = id => document.getElementById('da-' + id);
  const state = JSON.parse(root.dataset.state);
  const token = root.dataset.token;
  const { ckad, mkad } = state;
  const rings = new Map([
    [mkad.id, { preset:mkad, title:'МКАД', file:state.mkadFile, label:'В пределах МКАД' }],
    [ckad.id, { preset:ckad, title:'ЦКАД', file:state.ckadFile, label:'От МКАД до ЦКАД · А-113' }],
  ]);
  for (const ring of rings.values()) {
    ring.preset.polygon ??= state.config.zones.find(z => z.id === ring.preset.id).polygon;
    ring.original = JSON.stringify(ring.preset.polygon);
  }
  const search = $('search');
  const searchKey = text => text.trim().toLowerCase().replaceAll('ё', 'е').replace(/[-‐‑–—\s]+/g, ' ');
  const enabled = $('enabled'), filter = $('filter'), lookup = $('lookup');
  const query = lookup.elements.query, goods = lookup.elements.goods;
  const tabs = root.querySelectorAll('.da-switch button');
  const amount = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
  const rub = n => amount.format(n) + ' ₽';
  const date = value => new Date(value + 'T12:00:00Z').toLocaleDateString('ru-RU', {
    day: 'numeric', month: 'short', weekday: 'short', timeZone: 'UTC',
  });
  const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
  let zones = [], splits = [], current, dirty = false, saving = false, generation = 0;
  let checking, closePreview, coverage;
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
    if (id === 'summary') showSummary();
    if (id === 'check') updateTrial();
    for (const tab of tabs) {
      const target = document.getElementById(tab.getAttribute('aria-controls'));
      target.hidden = target.id !== 'da-' + id;
      tab.setAttribute('aria-pressed', String(!target.hidden));
    }
    if (id === 'coverage') coverage?.refresh();
  }
  for (const tab of tabs) tab.onclick = () => showTab(tab.getAttribute('aria-controls').slice(3));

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
  enabled.onchange = () => {
    changed();
    if (!$('summary').hidden) showSummary();
  };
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
    return Array.isArray(points) && points.length <= 2500 && points.every(p =>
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
    const ring = rings.get(z.id);
    find('[data-ckad]').hidden = !ring;
    if (ring) {
      field('include').disabled = true;
      field('include').placeholder = 'Только по границе на карте';
      field('priority').disabled = true;
      find('[data-ring-label]').textContent = ring.label;
      find('[data-ring-file]').href = '/' + ring.file;
      find('[data-duplicate]').hidden = true;
    }
    function renderDistricts() {
      const omitted = find('[data-omitted]');
      omitted.hidden = !z.omitDistricts?.length;
      omitted.querySelector('.da-chips').replaceChildren(...(z.omitDistricts || []).map(id => {
        const name = coverage?.name(id) || 'Район №' + id;
        const btn = element('button', name + ' ×');
        btn.setAttribute('aria-label', 'Снять исключение ' + name);
        btn.onclick = () => editAreas({ restore:{ zoneId:z.id, id } });
        return btn;
      }));
      const host = find('[data-assigned]');
      host.hidden = !z.districts?.length;
      host.querySelector('.da-chips').replaceChildren(...(z.districts || []).map(id => {
        const name = coverage?.name(id) || 'Район №' + id;
        const btn = element('button', name + ' ×');
        btn.setAttribute('aria-label', 'Убрать из маршрута ' + name);
        btn.onclick = () => {
          entry.data.districts = entry.data.districts.filter(k => k !== id);
          renderDistricts();
          changed();
        };
        return btn;
      }));
    }
    renderDistricts();
    const closed = calendar(find('[data-calendar="closed"]'), z.closed);
    const extra = calendar(find('[data-calendar="extra"]'), z.extra);
    const coords = find('.da-coords textarea');
    const mapHost = find('[data-map]');
    const mapToggle = find('[data-map-toggle]');
    function describePolygon(points) {
      find('[data-vertices]').textContent = !points ? 'Проверьте координаты'
        : points.length ? 'Точек на границе · ' + points.length : 'Граница не задана';
      if (ring) {
        const preset = JSON.stringify(points) === ring.original;
        const restore = find('[data-restore]');
        restore.hidden = preset && !mapHost.querySelector('[data-dm-pending]');
        restore.textContent = (points?.length ? 'Вернуть границу ' : 'Нанести границу ') + ring.title;
        find('[data-outline]').textContent = preset ? 'Граница нанесена по середине между проезжими частями. Проверьте адреса у развязок.'
          : points?.length ? 'Свой контур. Можно вернуть исходную границу, сохранив расписание и тариф.' : 'Для этой зоны доступна готовая граница.';
      }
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
    find('[data-restore]').onclick = () => {
      if ((coords.value.trim() || mapHost.querySelector('[data-dm-pending]')) &&
        !confirm('Заменить текущий контур исходной границей ' + ring.title + ' в черновике? Остальные поля сохранятся.')) return;
      if (!mapHost.hidden) closeMap();
      writePolygon(ring.preset.polygon);
      changed();
      mapToggle.click();
    };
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
      if (['name', 'active', 'days', 'priority'].includes(event.target.name)) {
        if (event.target.name === 'name') search.value = '';
        refresh();
      }
    });

    const days = () => week.filter(box => box.checked).map(box => +box.value);
    const summary = () => ({ ...(z.districts?.length ? { districts:[...z.districts] } : {}),
      ...(z.omitDistricts?.length ? { omitDistricts:[...z.omitDistricts] } : {}),
      name: field('name').value.trim(), warehouse: field('warehouse').value,
      priority: +field('priority').value, days: days(), active: field('active').checked });
    const rules = key => field(key).value.split('\n').map(s => s.trim()).filter(Boolean);
    // Сводка доступна даже во время рисования контура или заполнения полей.
    // Не вызываем read(), который сообщает об ошибках и переводит фокус.
    function inspect() {
      const price = field('price');
      return { id: z.id, ...summary(), cutoff:field('cutoff').value, include: rules('include'), exclude: rules('exclude'),
        polygon: polygon(coords), pending: !!mapHost.querySelector('[data-dm-pending]'),
        price: !price.validity.valid ? NaN : price.value === '' ? null : price.valueAsNumber };
    }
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
      const points = polygon(coords);
      if (mapHost.querySelector('[data-dm-pending]')) invalid(coords, 'Проверьте и примените текст координат на карте.');
      if (!points || (points.length && points.length < 3)) invalid(coords, 'Нужны от 3 до 2500 точек в формате JSON или пустое поле.');
      const result = summary();
      if (result.active) {
        if (!result.days.length) invalid(week[0], 'Выберите дни доставки.');
        if (ring && !points.length) invalid(coords, 'Для ' + ring.title + ' нужна граница зоны.');
        if (!points.length && !rules('include').length && !z.districts?.length) invalid(field('include'), 'Укажите адреса или границу зоны.');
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
    return { panel, read, summary, inspect, field, renderDistricts, remove() { closeMap(); panel.remove(); } };
  }

  function routeButton(row, label) {
    const button = element('button', label, 'da-route-link');
    button.onclick = () => {
      focusZone(row.item);
      $('zone').scrollIntoView({ block: 'start' });
      row.item.editor.field('name').focus({ preventScroll: true });
    };
    return button;
  }

  function showSummary() {
    const rows = zones.map(item => {
      const z = item.editor ? item.editor.inspect() : item.data;
      const noZone = !z.districts?.length && !z.include.length && !(z.polygon?.length >= 3);
      const issues = [];
      if (!z.name) issues.push('Без названия');
      if (!z.days.length) issues.push('Нет дней');
      if (noZone) issues.push('Нет зоны');
      if (!z.active) issues.push('Выключен');
      if (Number.isNaN(z.price)) issues.push('Проверьте цену');
      if (z.omitDistricts?.length) issues.push('Исключено на карте · '+z.omitDistricts.length);
      if (z.pending || !z.polygon || (z.polygon.length && z.polygon.length < 3)) issues.push('Проверьте контур');
      return { item, ...z, issues, noZone };
    });
    $('store-status').textContent = 'Расчёт в магазине ' + (state.config.enabled ? 'включён' : 'выключен');
    $('summary-note').textContent = (dirty ? 'Показан черновик. ' : '') +
      (enabled.checked !== state.config.enabled ? 'После сохранения расчёт будет ' + (enabled.checked ? 'включён. ' : 'выключен. ') : '') +
      'Считаем все маршруты, включая выключенные. Пустая цена означает согласование, 0 ₽ — бесплатную доставку. Нажмите на показатель, чтобы открыть список.';
    const list = $('selection-list'), grid = $('warehouses');
    function select(label, group, active) {
      for (const b of grid.querySelectorAll('button')) b.setAttribute('aria-pressed', String(b === active));
      $('issues').hidden = !active;
      $('selection').textContent = label + ' · ' + group.length;
      list.replaceChildren(...group.map(row => {
        const button = routeButton(row, row.name || 'Новый маршрут');
        const days = row.days.map(d => weekdays[d - 1]).join(', ');
        const fee = row.price === null ? 'По согласованию' : row.price === 0 ? 'Бесплатно' : Number.isFinite(row.price) ? rub(row.price) : '';
        const item = element('div', '', 'da-review');
        item.append(button, element('span', [row.warehouse, days, fee].filter(Boolean).join(' · ')));
        if (row.issues.length) item.append(element('b', row.issues.join(' · '), 'da-warn'));
        return item;
      }));
      if (!group.length) list.append(element('p', 'Нет маршрутов по выбранному условию.', 'da-note'));
    }
    const metrics = [
      ['Дни заданы', row => row.days.length], ['Без дней', row => !row.days.length],
      ['Без зоны', row => row.noZone], ['Выключено', row => !row.active],
      ['По согласованию', row => row.price === null], ['Бесплатно', row => row.price === 0],
    ];
    grid.replaceChildren();
    for (const option of filter.options) {
      const group = rows.filter(row => !option.value || row.warehouse === option.value);
      const card = element('div', '', 'da-warehouse');
      for (const [label, matches] of [[option.text, () => true], ...metrics]) {
        const subset = group.filter(matches);
        const button = element('button', label);
        button.append(element('strong', subset.length));
        button.disabled = !subset.length;
        button.onclick = () => select(label === option.text ? label : option.text + ' · ' + label, subset, button);
        card.append(button);
      }
      grid.append(card);
    }
    $('issues').onclick = () => select('Требуют внимания', rows.filter(row => row.issues.length));
    $('issues').onclick();
    comparePlan(rows);
  }

  function comparePlan(rows) {
    const key = text => text.trim().toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').replace(/\s*\/\s*/g, '/');
    let total = 0, matched = 0, complete = 0;
    $('plan').replaceChildren(...state.regionalPlan.map(({ id, name, day, cities }) => {
      const row = rows.find(r => r.id === id);
      const included = new Set(row?.include.map(key));
      const excluded = new Set(row?.exclude.map(key));
      const issues = [];
      if (!row) issues.push('Рейс отсутствует');
      else {
        if (!row.active) issues.push('Рейс выключен');
        if (row.warehouse !== 'Москва') issues.push('Другой склад · ' + row.warehouse);
        if (!row.days.includes(day)) issues.push(row.days.length ? 'Другой день · ' + row.days.map(d => weekdays[d - 1]).join(', ') : 'Не заданы дни');
      }
      const scheduled = !issues.length;
      const stops = element('div', '', 'da-stops');
      for (const city of cities) {
        const cityKey = key(city.rule), district = key(city.districtRule || ''), alias = key(city.aliasRule || '');
        const blocked = rule => excluded.has(rule) || excluded.has(rule.split('/').pop());
        const limited = row?.omitDistricts?.length && (!coverage?.matches ||
          [city.rule,city.districtRule].some(rule => rule && coverage.matches(rule,row.omitDistricts)));
        const skipped = limited || blocked(cityKey) || (district && blocked(district)) || (alias && blocked(alias));
        const cityOK = (included.has(cityKey) || (alias && included.has(alias))) && !skipped;
        const districtOK = !district || included.has(district);
        total++;
        if (scheduled && cityOK && districtOK) matched++;
        let note = '';
        if (row) {
          if (limited) note = 'проверьте исключения на карте';
          else if (skipped) note = 'исключение';
          else if (!cityOK) note = 'нет правила города';
          else if (!districtOK) note = 'нет правила района';
        }
        stops.append(element('span', city.name + (note ? ' · ' + note : ''), note ? 'da-warn' : ''));
      }
      const line = element('div', '', 'da-plan-row');
      const heading = element('div', '', 'da-plan-day');
      heading.append(element('b', weekdays[day - 1] + ' · №' + id.split('-').pop()));
      const ok = scheduled && !stops.querySelector('.da-warn');
      if (ok) complete++;
      heading.append(element('span', issues.join(' · ') || (ok ? 'Совпадает' : 'Сверьте правила'), ok ? 'da-live' : 'da-warn'));
      line.append(heading, stops);
      if (row) {
        const button = routeButton(row, 'Открыть →');
        button.setAttribute('aria-label', 'Открыть маршрут ' + (row.name || id));
        line.append(button);
      } else {
        const restore = element('button', 'Вернуть рейс', 'da-route-link');
        restore.onclick = () => createZone({ name, warehouse:'Москва', days:[day], cutoff:'14:00', active:false,
          priority:10, include:cities.flatMap(c => [c.rule, c.districtRule, c.aliasRule].filter(Boolean)),
          exclude:[], polygon:[], closed:[], extra:[], min:0, price:null, freeFrom:null }, id);
        line.append(restore);
      }
      return line;
    }));
    $('matched').textContent = 'Совпало направлений — ' + complete + ' из ' + state.regionalPlan.length + ', остановок — ' + matched + ' из ' + total;
  }

  function focusZone(entry) {
    showTab('zones');
    search.value = '';
    filter.value = '';
    current = entry;
    refresh();
  }
  function refresh() {
    const term = searchKey(search.value);
    const rows = zones.map(item => ({ item, ...item.editor?.summary() || item.data }))
      .filter(row => !filter.value || filter.value === row.warehouse)
      .filter(row => {
        if (!term) return true;
        const rules = row.item.editor?.field('include').value ?? row.item.data.include.join('\n');
        return searchKey([row.name, row.warehouse, rules, ...(row.districts || []).map(id => coverage?.name(id))].join('\n')).includes(term);
      });
    if (!rows.some(row => row.item === current)) current = rows[0]?.item;
    $('count').textContent = rows.length;
    $('new').disabled = zones.length >= 100;
    $('add-mkad').hidden = zones.some(item => item.data.id === mkad.id) || (!!filter.value && filter.value !== mkad.warehouse);
    $('add-ckad').hidden = zones.some(item => item.data.id === ckad.id) || (!!filter.value && filter.value !== ckad.warehouse);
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
    $('list').replaceChildren(...(buttons.length ? buttons : [element('p', term ? 'Нет совпадений. Проверьте название и склад.' : 'Для этого склада пока нет маршрутов.', 'da-note')]));
    $('list').scrollTop = pos;
    if (current && !current.editor) current.editor = createEditor(current);
    for (const zone of zones) if (zone.editor) zone.editor.panel.hidden = zone !== current;
    $('zone').hidden = !current;
  }
  filter.onchange = refresh;
  search.oninput = refresh;
  $('add-mkad').onclick = () => createZone(mkad, mkad.id);
  $('add-ckad').onclick = () => createZone(ckad, ckad.id);
  function createZone(data, originalId, stay = false) {
    if (zones.length >= 100) return message('Доступно до 100 маршрутов.', true);
    if (originalId && zones.some(item => item.data.id === originalId)) return;
    const id = originalId || 'zone-' + Array.from(crypto.getRandomValues(new Uint8Array(10)), n => n.toString(16).padStart(2, '0')).join('');
    current = { data: { ...data, id } };
    zones.unshift(current);
    changed();
    if (!stay) showTab('zones');
    search.value = '';
    if (filter.value) filter.value = data.warehouse;
    refresh();
    $('list').scrollTop = 0;
    if (stay) return true;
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
    splits = [...(state.config.splits || [])];
    zones = state.config.zones.map(data => ({ data:{ ...data } }));
    current = zones.find(item => item.data.id === id);
    dirty = false;
    refresh();
    updateTrial();
    coverage?.refresh(true);
    if (!$('summary').hidden) showSummary();
  }
  const draft = () => ({
    ...(splits.length ? { splits } : {}),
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
  function updateTrial() {
    const entry = zones.find(item => item.data.id === ckad.id);
    const route = entry?.editor?.inspect() || entry?.data;
    $('try-ckad').hidden = !route || route.active || !route.days.length || !(route.polygon?.length >= 3);
  }
  function showResult({ quote: q, address: a }, config, total, trial) {
    $('simulation').hidden = !trial;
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
    const display = trial || zone;
    $('preview').hidden = !point && !display?.polygon.length;
    closePreview = mapButton($('preview'), $('preview-map'), () => window.deliveryMap.preview($('preview-map'), {
      polygon: display?.polygon || [], point, warehouse: display?.warehouse || q.warehouse,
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
    const trial = event.submitter?.id === 'da-try-ckad' && config.zones.find(z => z.id === ckad.id);
    // В draft() неоткрытые маршруты ссылаются на оригиналы. Меняем только копию для запроса.
    if (trial) config.zones = config.zones.map(z => z === trial ? { ...z, active:true } : z);
    $('check-status').textContent = compare ? 'Сравниваем Яндекс и DaData…' : 'Проверяем адрес…';
    try {
      const response = await post('/admin/delivery/check', { query: text, goods: total, token, config, compare }, task.signal);
      if (task.signal.aborted) return;
      if (response.comparison) showComparison(response.comparison);
      else showResult(response, config, total, trial);
      $('check-status').textContent = '';
    } catch (error) {
      if (!task.signal.aborted) $('check-status').textContent = error.status ? error.message : 'Не удалось проверить адрес. Попробуйте ещё раз.';
    }
  };
  for (const button of root.querySelectorAll('[data-example]')) button.onclick = () => choose(button.dataset.example);
  goods.value = 0;
  // Меняются только привязки в черновике. Не перезаписываем открытые редакторы
  // их прежними значениями, чтобы не потерять несохранённые тарифы и календарь.
  function editAreas({ cuts = [], remove, restore, merge }) {
    if (saving) return false;
    if (cuts.length) splits = [...splits, ...cuts];
    if (merge) splits = splits.filter(s => s.id !== merge.id);
    for (const entry of zones) {
      const z = entry.data;
      if (rings.has(z.id)) continue;
      const assigned = new Set(z.districts), omitted = new Set(z.omitDistricts);
      for (const split of cuts) {
        if (assigned.has(split.parent)) assigned.add(split.id);
        if (omitted.has(split.parent)) omitted.add(split.id);
      }
      if (merge) {
        assigned.delete(merge.id);
        omitted.delete(merge.id);
      }
      if (restore?.zoneId === z.id) omitted.delete(restore.id);
      if (remove?.zoneId === z.id) {
        for (const id of remove.ids) assigned.delete(id);
        for (const id of remove.implicit) omitted.add(id);
      }
      if (z.districts?.length && !assigned.size) {
        const route = entry.editor?.inspect() || z;
        if (!route.include.length && !route.polygon?.length) {
          z.active = false;
          if (entry.editor) entry.editor.field('active').checked = false;
        }
      }
      if (assigned.size) z.districts = [...assigned];
      else delete z.districts;
      if (omitted.size) z.omitDistricts = [...omitted];
      else delete z.omitDistricts;
      entry.editor?.renderDistricts();
    }
    changed();
    refresh();
    return true;
  }
  hydrate();
  coverage = window.deliveryCoverage({
    plan:state.regionalPlan,
    splits:() => splits,
    editAreas,
    zones:() => zones.map(item => item.editor?.inspect() || item.data),
    labelReady:() => zones.forEach(item => item.editor?.renderDistricts()),
    open(id) {
      const item = zones.find(item => item.data.id === id);
      if (item) {
        focusZone(item);
        item.editor.field('name').focus();
      }
    },
    schedule(id, changes) {
      const item = zones.find(item => item.data.id === id);
      if (!item || saving) return;
      if (!item.editor) item.editor = createEditor(item);
      const { field, panel } = item.editor;
      field('warehouse').value = changes.warehouse;
      field('active').checked = changes.active;
      field('cutoff').value = changes.cutoff;
      field('price').value = changes.price;
      for (const box of panel.querySelectorAll('[name=days]')) box.checked = changes.days.includes(+box.value);
      changed();
      refresh();
    },
    assign(id, ids, create) {
      if (saving) return false;
      if (create) return createZone({
        ...create, active:false, cutoff:'14:00', priority:10, districts:ids,
        include:[], exclude:[], polygon:[], closed:[], extra:[], min:0, price:null, freeFrom:null,
      }, null, true);
      const item = zones.find(item => item.data.id === id);
      if (!item || rings.has(id)) return false;
      item.data.districts = [...new Set([...(item.data.districts || []), ...ids])];
      if (item.data.omitDistricts) item.data.omitDistricts = item.data.omitDistricts.filter(key => !ids.includes(key));
      item.editor?.renderDistricts();
      changed();
      refresh();
      return true;
    },
  });
})();
