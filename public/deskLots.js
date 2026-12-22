'use strict';

// Снимок нужен для предварительного подбора. Окончательная проверка — в 1С.
window.deskLots = function ({cart, dialog, form, node, button, stockSeries, totals, sizePicker, stores}) {
  const el = name => dialog.querySelector('#df-lot-' + name);
  const stock = new Map();
  const rendered = new WeakMap();
  let context, loading, timer, warehouse;
  const count = rows => rows.reduce((n, row) => n + row.packs, 0);

  function invalidate() {
    clearTimeout(timer);
    loading?.abort();
    loading = null;
    stock.clear();
  }
  function load(store, date) {
    const key = store + '/' + date;
    if (context !== key) {
      invalidate();
      context = key;
      warehouse = stores.find(([id]) => id === store)?.[1] || store;
    }
    if (!store || loading) return;
    const products = [...cart.values()].map(l => l.p).filter(p => p && !stock.has(p.id));
    if (!products.length) return;
    loading = new AbortController();
    const {signal} = loading;
    timer = setTimeout(async () => {
      for (let i = 0; i < products.length; i += 25) {
        const batch = products.slice(i, i + 25);
        const ids = batch.map(p => p.id).join(',');
        let data;
        try {
          data = await stockSeries(ids, store, date, signal);
        } catch {
          // Недоступность снимка не должна менять выбор или мешать автоподбору.
        }
        if (signal.aborted || !form.isConnected) return;
        for (const p of batch) {
          const item = data?.items?.find(row => row.id === p.id && (row.sku || '') === (p.sku || ''));
          stock.set(p.id, item || {unknown: true});
        }
      }
      loading = null;
      totals();
    }, 120);
  }

  // Разные фасовки могут расходовать один запас. Сначала учитываем все ручные
  // назначения в единицах 1С, затем по очереди подбираем остальные строки.
  function plan(resetLine) {
    const result = new Map(), groups = new Map();
    function consume(entry, choice, sign = 1) {
      const {used, units} = entry;
      for (const {key, packs} of choice) {
        const n = sign * packs * units;
        used.total += n;
        used.lots.set(key, (used.lots.get(key) || 0) + n);
      }
    }
    for (const [id, line] of cart) {
      if (!line.p) continue;
      const item = stock.get(id);
      const manual = line === resetLine ? null : line.seriesChoice;
      if (!manual && (item?.disabled || !(item?.tracked || item?.noneAvailable || item?.series?.length))) continue;
      const group = item?.group || id;
      if (!groups.has(group)) groups.set(group, {total: 0, lots: new Map()});
      const entry = {line, item, manual, units: item?.units || 1, used: groups.get(group)};
      if (manual) consume(entry, manual);
      result.set(id, entry);
    }
    function availability({item, used, units}) {
      const free = (total, taken) => Math.max(0, Math.floor((total - taken) / units));
      const limit = free(item?.availableUnits ?? (item?.limit ?? Infinity) * units, used.total);
      const options = (item?.series || []).map(lot => ({
        ...lot, packs: Math.min(limit, free(lot.freeUnits ?? lot.packs * units, used.lots.get(lot.key) || 0)),
      }));
      return {limit, options};
    }
    for (const entry of result.values()) {
      const {manual} = entry;
      if (manual) consume(entry, manual, -1);
      Object.assign(entry, availability(entry));
      if (manual) {
        entry.choice = manual.map(row => {
          const lot = entry.options.find(l => l.key === row.key);
          if (!lot) entry.options.push({...row, label: row.label || 'Недоступная серия', packs: 0});
          return {...row, label: lot?.label || row.label || 'Недоступная серия'};
        });
        consume(entry, manual);
      }
    }
    for (const entry of result.values()) {
      if (entry.manual) continue;
      const {options, limit} = availability(entry);
      const qty = Number.isInteger(entry.line.qty) && entry.line.qty > 0 ? entry.line.qty : 0;
      let left = Math.min(limit, qty);
      entry.shortage = qty - left;
      entry.choice = [];
      for (const lot of options) {
        if (left <= 0) break;
        const packs = Math.min(left, lot.packs);
        if (packs > 0) entry.choice.push({...lot, packs});
        left -= packs;
      }
      entry.unassigned = left;
      consume(entry, entry.choice);
    }
    return result;
  }

  function warning({line, item, manual, options, limit}) {
    if (!manual) return '';
    if (!warehouse) return 'Выберите склад для проверки серий.';
    if (!item) return 'Проверяем выбранные серии…';
    if (item.stale || item.unknown || item.disabled) return 'Не удалось проверить серии. Обновите остатки или вернитесь к автоподбору.';
    if (count(manual) !== line.qty) return 'Распределите по сериям все ' + line.qty + ' шт.';
    if (line.qty > limit || manual.some(s => s.packs > options.find(o => o.key === s.key)?.packs))
      return 'Выбранных серий не хватает на эту дату. Измените распределение.';
    return '';
  }

  function display(box, entry) {
    const {line, item, manual, choice} = entry;
    const problem = warning(entry);
    const state = JSON.stringify([context, line.qty, manual, choice, problem, entry.shortage, item?.stale, item?.unknown, item?.noneAvailable]);
    if (rendered.get(box) === state) return problem;
    rendered.set(box, state);
    const head = node('div', 'df-row');
    head.append(node('b', '', manual ? 'Серии · Вручную' : 'Серии · Автоматически'));
    const edit = button('Изменить', () => open(line.p.id), 'df-link df-lot-edit');
    edit.setAttribute('aria-haspopup', 'dialog');
    edit.setAttribute('aria-controls', dialog.id);
    edit.disabled = !item || item.unknown || item.stale || item.disabled || !Number.isInteger(line.qty) || line.qty < 1;
    if (manual || !item?.noneAvailable) head.append(edit);
    box.replaceChildren(head);
    for (const lot of choice) box.append(node('div', '', lot.label + ' · ' + lot.packs + ' шт.'));
    if (item?.unknown && !manual) box.append(node('small', '', 'Серии временно недоступны.'));
    else if (!manual) {
      if (item.noneAvailable) box.append(node('small', '', 'На выбранную дату нет доступных серий.'));
      if (entry.shortage) box.append(node('div', '', 'К обеспечению · ' + entry.shortage + ' шт.'));
      if (entry.unassigned) box.append(node('small', 'df-warning', 'Не хватает годных серий · ' + entry.unassigned + ' шт.'));
    }
    if (problem) box.append(node('small', 'df-warning', problem));
    if (item?.stale) box.append(node('small', 'df-warning', 'Остатки не обновлялись больше 10 минут.'));
    if (problem) box.append(button('Вернуться к автоподбору', () => { line.seriesChoice = null; totals(); }));
    if (item?.stale || item?.unknown || (problem && item && count(choice) === line.qty))
      box.append(button('Обновить остатки', () => { invalidate(); totals(); }));
    return problem;
  }

  function sync(store, date) {
    load(store, date);
    const entries = plan();
    let error = '';
    for (const [id, line] of cart) {
      if (!line.p) continue;
      const box = document.getElementById('df-lot-' + id);
      if (!box) continue;
      const entry = entries.get(id);
      box.hidden = !entry;
      if (entry && display(box, entry)) error = 'Проверьте выбранные серии в разделе «Товары».';
    }
    return error;
  }

  function open(id) {
    const entry = plan().get(id);
    const {line, manual, choice, options, limit} = entry;
    const autoPlan = manual ? plan(line).get(id) : entry;
    const auto = autoPlan?.choice || [];
    el('product').textContent = [line.p.name, line.p.pack, line.p.sku].filter(Boolean).join(' · ');
    el('context').textContent = warehouse + ' · Необходимо ' + line.qty + ' шт.';
    const table = el('rows');
    table.replaceChildren();
    let isManual = !!manual;
    const inputs = options.map(lot => {
      const row = node('div', 'df-lot-row');
      const title = node('div');
      title.append(node('b', '', lot.label), node('small', '', 'Доступно · ' + lot.packs + ' шт.'));
      const input = node('input');
      input.type = 'number';
      input.min = 0;
      input.max = Math.min(lot.packs, line.qty);
      input.inputMode = 'numeric';
      input.placeholder = '0';
      input.setAttribute('aria-label', 'Количество · ' + lot.label);
      input.value = choice.find(c => c.key === lot.key)?.packs ?? '';
      input.addEventListener('input', update);
      const all = button('Всё', () => {
        for (const field of inputs) field.input.value = field.input === input ? line.qty : '';
        mode(true);
      }, 'df-lot-all');
      all.disabled = lot.packs < line.qty;
      all.setAttribute('aria-label', 'Всё количество · ' + lot.label);
      const preview = node('strong', '', (auto.find(c => c.key === lot.key)?.packs || 0) + ' шт.');
      row.append(title, input, preview, all);
      table.append(row);
      return {lot, input, preview};
    });
    function update() {
      let invalid = false, selected = 0, seriesCount = 0;
      for (const {input} of inputs) {
        input.setAttribute('aria-invalid', String(!input.validity.valid));
        if (!input.validity.valid) invalid = true;
        if (input.valueAsNumber > 0) seriesCount++;
        selected += input.valueAsNumber || 0;
      }
      const amount = isManual ? selected : count(auto);
      const sum = el('count');
      const blocked = isManual && (invalid || amount !== line.qty || amount > limit || seriesCount > 100);
      sum.textContent = 'Распределено ' + amount + ' из ' + line.qty + ' шт.';
      if (isManual && seriesCount > 100) sum.textContent += ' Можно выбрать до 100 серий.';
      else if (isManual && invalid) sum.textContent += ' Проверьте количество в строках.';
      else if (isManual && line.qty > limit) sum.textContent += ' Доступно всего ' + limit + ' шт.';
      else if (!isManual && autoPlan?.unassigned) sum.textContent += ' Не хватает годных серий.';
      else if (!isManual && autoPlan?.shortage) sum.textContent += ' К обеспечению · ' + autoPlan.shortage + ' шт.';
      sum.classList.toggle('df-lot-error', !!blocked);
      el('apply').disabled = !!blocked;
    }
    function mode(value) {
      isManual = value;
      el('auto').setAttribute('aria-pressed', String(!value));
      el('manual').setAttribute('aria-pressed', String(value));
      el('reset').disabled = !value;
      el('hint').textContent = value ? 'Укажите количество в каждой серии или нажмите «Всё» для одной серии.'
        : 'Сначала подбираем серии с ближайшим сроком годности. При оформлении проверим остатки в 1С.';
      for (const {input, preview} of inputs) {
        input.hidden = !value;
        preview.hidden = value;
      }
      update();
    }
    el('manual').disabled = !options.length;
    el('auto').onclick = () => mode(false);
    el('manual').onclick = () => mode(true);
    el('reset').onclick = () => {
      for (const {input} of inputs) input.value = '';
      update();
    };
    el('apply').onclick = () => {
      line.seriesChoice = isManual ? inputs.filter(f => f.input.valueAsNumber > 0)
        .map(({input, lot}) => ({key: lot.key, label: lot.label, packs: input.valueAsNumber})) : null;
      dialog.close();
      totals();
      document.querySelector('#df-lot-' + id + ' .df-lot-edit')?.focus({preventScroll:true});
    };
    mode(isManual);
    dialog.showModal();
    sizePicker();
    dialog.querySelector('.df-filter-body').scrollTop = 0;
  }
  el('close').onclick = () => dialog.close();
  return {sync, invalidate};
};
