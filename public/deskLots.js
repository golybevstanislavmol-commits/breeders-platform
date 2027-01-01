'use strict';

(() => {
  // Если подарок уже был в заказе, для отгрузки учитываем обе части строки.
  const lotQty = line => line.offerQty ?? line.qty;
  // Разные фасовки могут расходовать один запас. Сначала учитываем все ручные
  // назначения в единицах 1С, затем по очереди подбираем остальные строки.
  function planRows(cart, stock, resetLine) {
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
      if (!manual && (item?.disabled || !(item?.stockOnly || item?.stockUnknown ||
        item?.tracked || item?.noneAvailable || item?.series?.length))) continue;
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
      const qty = Number.isInteger(lotQty(entry.line)) && lotQty(entry.line) > 0 ? lotQty(entry.line) : 0;
      let left = Math.min(limit, qty);
      entry.shortage = qty - left;
      entry.choice = [];
      if (entry.item.stockOnly) {
        // Остаток без партионного учёта тоже общий для всех фасовок.
        entry.used.total += left * entry.units;
        continue;
      }
      for (const lot of options) {
        if (left <= 0) break;
        const packs = Math.min(left, lot.packs);
        if (packs > 0) entry.choice.push({...lot, packs});
        left -= packs;
      }
      entry.unassigned = left;
      // В тени недостающие годные партии также идут под обеспечение.
      if (entry.item.supply) entry.shortage += left;
      consume(entry, entry.choice);
    }
    return result;
  }

  // Shadow пересчитывает тот же план на свежем снимке перед сохранением.
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {planRows};
    return;
  }

// Снимок нужен для предварительного подбора. Окончательная проверка — в 1С.
window.deskLots = function ({cart, dialog, form, node, button, stockSeries, totals, sizePicker, stores, updateStock}) {
  const shadow = form.hasAttribute('data-shadow');
  const priceEdit = shadow && form.hasAttribute('data-price-edit');
  const el = name => dialog.querySelector('#df-lot-' + name);
  const stock = new Map();
  const rendered = new WeakMap();
  const banner = form.querySelector('#df-series-notice');
  const replace = banner.querySelector('#df-lot-replace');
  const refresh = banner.querySelector('#df-lot-refresh');
  const submitText = form.querySelector('.df-submit').textContent;
  let notice = JSON.parse(banner.dataset.notice), amended;
  let context, loading, timer, warehouse;
  const count = rows => rows.reduce((n, row) => n + row.packs, 0);

  function invalidate() {
    clearTimeout(timer);
    loading?.abort();
    loading = null;
    stock.clear();
  }
  function reject(data) {
    notice = data;
    amended = null;
    invalidate();
  }
  function apply(line, selection) {
    line.seriesChoice = selection;
    if (notice?.productId === line.p.id) amended = {line, context};
    totals();
  }
  function showNotice(entries) {
    if (!notice) return;
    const {productId, message, qty, choice} = notice;
    const line = cart.get(productId), entry = entries.get(productId);
    const item = stock.get(productId);
    const done = line && amended?.line === line && amended.context === context &&
      (!line.seriesChoice || (entry && !warning(entry)));
    let hint = '';
    if (done) hint = 'Проверьте состав и нажмите «' + submitText + '».';
    else if (!line?.p || line.p.unavailable || lotQty(line) !== qty) {
      hint = 'Состав или количество изменились. Сверьте заказ и при необходимости восстановите черновик или исправьте товары вручную.';
    } else if (!warehouse) hint = 'Выберите склад заказа.';
    else if (!item) hint = 'Проверяем остатки по сериям…';
    else if (item.stale || item.unknown) hint = 'Для замены нужны свежие остатки. Обновите их или выберите автоподбор.';
    else if (item.disabled || !entry || !choice?.length || count(choice) !== qty)
      hint = 'Проверьте серии в строке товара и при необходимости измените распределение вручную.';
    replace.disabled = !!hint;
    replace.hidden = !!done;
    refresh.hidden = done || !(item?.stale || item?.unknown);
    banner.hidden = false;
    banner.classList.toggle('is-amended', !!done);
    const set = (selector, text) => {
      const target = banner.querySelector(selector);
      if (target.textContent !== text) target.textContent = text;
    };
    set('b', done ? 'Выбор серий изменён в форме' : 'Проверьте выбранные серии');
    set('div', done ? [line.p.name, lotQty(line) + ' шт.'].join(' · ') : message);
    set('small', hint || 'Покажем отклонённый вариант. Для переноса замены в форму нажмите «Применить».');
  }
  replace.onclick = () => open(notice.productId, notice.choice);
  refresh.onclick = () => { invalidate(); totals(); };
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
          // Не подменяем сбой чтения подтверждённым нулём.
        }
        if (signal.aborted || !form.isConnected) return;
        for (const p of batch) {
          const item = data?.items?.find(row => row.id === p.id && (row.sku || '') === (p.sku || ''));
          stock.set(p.id, item || {unknown: true, stockUnknown: shadow});
          if(item)updateStock?.(item);
        }
      }
      loading = null;
      totals();
    }, 120);
  }

  const plan = resetLine => planRows(cart, stock, resetLine);

  function warning({line, item, manual, options, limit}) {
    if (!manual) return '';
    if (!warehouse) return 'Выберите склад для проверки серий.';
    if (!item) return 'Проверяем выбранные серии…';
    if (item.stockOnly && !item.limit) return 'На выбранном складе нет доступных упаковок. Автоподбор отправит строку под обеспечение.';
    if (item.stale || item.unknown || item.disabled) return 'Не удалось проверить серии. Обновите остатки или вернитесь к автоподбору.';
    if (count(manual) !== lotQty(line)) return 'Распределите по сериям все ' + lotQty(line) + ' шт.';
    if (lotQty(line) > limit || manual.some(s => s.packs > options.find(o => o.key === s.key)?.packs))
      return 'Выбранных серий не хватает на эту дату. Измените распределение.';
    return '';
  }

  function display(box, entry) {
    const {line, item, manual, choice} = entry;
    const problem = warning(entry);
    const state = JSON.stringify([context, lotQty(line), manual, choice, problem, entry.shortage, entry.unassigned,
      item?.stale, item?.unknown, item?.noneAvailable, item?.stockOnly, item?.stockUnknown]);
    if (rendered.get(box) === state) return problem;
    rendered.set(box, state);
    if (item?.stockUnknown && !manual) {
      box.replaceChildren(node('small', 'df-warning', priceEdit ? 'Цену можно сохранить. Перед сборкой проверьте остатки.' : 'Нет свежих данных по складу. Обновите остатки.'),
        button('Обновить остатки', () => { invalidate(); totals(); }));
      return '';
    }
    const supply = (shadow ? 'Под обеспечение · ' : 'К обеспечению · ') + entry.shortage + ' шт.';
    if (item?.stockOnly && !manual) {
      box.replaceChildren();
      if (entry.shortage) box.append(node('b', '', supply));
      if (item.stale || item.unknown) box.append(node('small', 'df-warning', 'Серии временно недоступны. Используем общий остаток склада.'),
        button('Обновить остатки', () => { invalidate(); totals(); }));
      return '';
    }
    const head = node('div', 'df-row');
    head.append(node('b', '', manual ? 'Серии · Вручную' : 'Серии · Автоматически'));
    const edit = button('Изменить', () => open(line.p.id), 'df-link df-lot-edit');
    edit.setAttribute('aria-haspopup', 'dialog');
    edit.setAttribute('aria-controls', dialog.id);
    edit.disabled = !item || item.unknown || item.stale || item.stockOnly || item.disabled || !Number.isInteger(lotQty(line)) || lotQty(line) < 1;
    if (manual || !item?.noneAvailable) head.append(edit);
    box.replaceChildren(head);
    for (const lot of choice) box.append(node('div', '', lot.label + ' · ' + lot.packs + ' шт.'));
    if (item?.unknown && !manual) box.append(node('small', '', 'Серии временно недоступны.'));
    else if (!manual) {
      if (item.noneAvailable) box.append(node('small', '', 'На выбранную дату нет доступных серий.'));
      if (entry.shortage) box.append(node('div', '', supply));
      if (entry.unassigned) box.append(node('small', 'df-warning', 'Не хватает годных серий · ' + entry.unassigned + ' шт.'));
    }
    if (problem) box.append(node('small', 'df-warning', problem));
    if (item?.stale) box.append(node('small', 'df-warning', 'Остатки не обновлялись больше 10 минут.'));
    if (problem) box.append(button('Вернуться к автоподбору', () => apply(line, null)));
    if (item?.stale || item?.unknown || (problem && item && count(choice) === lotQty(line)))
      box.append(button('Обновить остатки', () => { invalidate(); totals(); }));
    return problem;
  }

  function sync(store, date) {
    load(store, date);
    const entries = plan();
    showNotice(entries);
    let error = '';
    for (const [id, line] of cart) {
      if (!line.p) continue;
      const box = document.getElementById('df-lot-' + id);
      if (!box) continue;
      const entry = entries.get(id);
      box.hidden = !entry || !!(entry.item?.stockOnly && !entry.manual && !entry.shortage && !entry.item.unknown && !entry.item.stale);
      if (!box.hidden && display(box, entry)) error = 'Проверьте выбранные серии в разделе «Товары».';
      if (entry?.item?.stockUnknown && (!priceEdit || entry.manual)) error = 'Обновите остатки в разделе «Товары».';
    }
    return error;
  }

  function open(id, rejected) {
    const entry = plan().get(id);
    const {line, manual, choice, options, limit} = entry;
    const openedContext = context;
    const initial = rejected || choice;
    // В редакторе может оставаться ранее проведённый вариант заказа.
    // Отклонённый вариант живёт только в окне, пока не нажали «Применить».
    for (const lot of rejected || []) {
      if (!options.some(o => o.key === lot.key))
        options.push({...lot, label: lot.label || 'Недоступная серия', packs: 0});
    }
    const autoPlan = manual ? plan(line).get(id) : entry;
    const auto = autoPlan?.choice || [];
    el('product').textContent = [line.p.name, line.p.pack, line.p.sku].filter(Boolean).join(' · ');
    el('context').textContent = warehouse + ' · Необходимо ' + lotQty(line) + ' шт.';
    const table = el('rows');
    table.replaceChildren();
    el('limit').hidden = count(options) <= limit;
    el('limit').textContent = 'Общий остаток по всем сериям · ' + limit + ' шт. Больше выбрать нельзя.';
    let isManual = !!(rejected || manual);
    const inputs = options.map(lot => {
      const row = node('div', 'df-lot-row');
      const title = node('div');
      title.append(node('b', '', lot.label), node('small', '', 'Доступно · ' + lot.packs + ' шт.'));
      const input = node('input');
      input.type = 'number';
      input.min = 0;
      input.max = Math.min(lot.packs, lotQty(line));
      input.inputMode = 'numeric';
      input.placeholder = '0';
      input.setAttribute('aria-label', 'Количество · ' + lot.label);
      input.value = initial.find(c => c.key === lot.key)?.packs ?? '';
      input.addEventListener('input', update);
      const all = button('Всё', () => {
        for (const field of inputs) field.input.value = field.input === input ? lotQty(line) : '';
        mode(true);
      }, 'df-lot-all');
      all.disabled = lot.packs < lotQty(line);
      all.setAttribute('aria-label', 'Всё количество · ' + lot.label);
      const preview = node('strong', '', (auto.find(c => c.key === lot.key)?.packs || 0) + ' шт.');
      const fill = button('', () => {
        for (const field of inputs) {
          const kept = Math.min(field.lot.packs, field.input.valueAsNumber || 0);
          field.input.value = (field === current ? kept + field.add : kept) || '';
        }
        update();
        const next = inputs.find(f => !f.fill.hidden);
        (next?.fill || el('apply')).focus({preventScroll:true});
      }, 'df-lot-fill');
      const current = {lot, input, preview, fill};
      row.append(title, input, preview, all, fill);
      table.append(row);
      return current;
    });
    function update() {
      let invalid = false, selected = 0, seriesCount = 0, available = 0, malformed = false;
      for (const {input, lot} of inputs) {
        input.setAttribute('aria-invalid', String(!input.validity.valid));
        if (!input.validity.valid) invalid = true;
        if (input.validity.badInput || input.validity.rangeUnderflow || input.validity.stepMismatch) malformed = true;
        if (input.valueAsNumber > 0) seriesCount++;
        selected += input.valueAsNumber || 0;
        available += Math.min(lot.packs, input.valueAsNumber || 0);
      }
      // При замене оставляем всё доступное в выбранных партиях. Добавляем
      // недостающее только из партии, на которую указал менеджер.
      const deficit = lotQty(line) - available;
      const suggest = isManual && !malformed && deficit > 0 && selected <= lotQty(line) &&
        lotQty(line) <= limit && !!(rejected || (manual && warning(entry)));
      for (const field of inputs) {
        const free = field.lot.packs - (field.input.valueAsNumber || 0);
        field.add = suggest ? Math.min(free, deficit) : 0;
        field.fill.hidden = field.add <= 0;
        if (!field.fill.hidden) {
          const label = 'Добавить ' + field.add + ' шт.';
          field.fill.textContent = label;
          field.fill.setAttribute('aria-label', label + ' · ' + field.lot.label);
        }
      }
      const note = el('shortage');
      note.hidden = !suggest && !rejected;
      note.classList.toggle('is-ready', !isManual || (!invalid && selected === lotQty(line) && selected <= limit));
      if (!note.hidden) {
        if (!isManual) note.textContent = form.hasAttribute('data-shadow')?'Автоподбор не резервирует товар в 1С.':'Автоподбор заново распределит всю строку при отправке в 1С.';
        else if (lotQty(line) > limit) note.textContent = 'Общего остатка не хватает. Выберите автоподбор или измените количество в заказе.';
        else if (suggest) note.textContent = 'Можно сохранить ' + available + ' из ' + lotQty(line) + ' шт. ' +
          (count(options) < lotQty(line) ? 'Других годных серий не хватает.' : 'Выберите, из какой серии добавить ещё ' + deficit + ' шт.');
        else note.textContent = 'Проверьте распределение перед применением. Заказ пока не изменится.';
      }
      const amount = isManual ? selected : count(auto);
      const sum = el('count');
      const blocked = isManual && (invalid || amount !== lotQty(line) || amount > limit || seriesCount > 100);
      sum.textContent = 'Распределено ' + amount + ' из ' + lotQty(line) + ' шт.';
      if (isManual && seriesCount > 100) sum.textContent += ' Можно выбрать до 100 серий.';
      else if (isManual && lotQty(line) > limit) sum.textContent = 'На складе доступно ' + limit + ' из ' + lotQty(line) + ' шт.';
      else if (isManual && invalid) sum.textContent = suggest
        ? 'Из выбранных серий доступно ' + available + ' из ' + lotQty(line) + ' шт.' : 'Проверьте количество в строках.';
      else if (!isManual && shadow && autoPlan?.shortage) sum.textContent += ' Под обеспечение · ' + autoPlan.shortage + ' шт.';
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
        : form.hasAttribute('data-shadow')?'Сначала серии с ближайшим сроком годности.':
          'Сначала подбираем серии с ближайшим сроком годности. При оформлении проверим остатки в 1С.';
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
      if (openedContext !== context || cart.get(id) !== line || entry.item !== stock.get(id)) {
        el('count').textContent = 'Данные заказа изменились. Откройте подбор серий заново.';
        el('apply').disabled = true;
        return;
      }
      dialog.close();
      apply(line, isManual ? inputs.filter(f => f.input.valueAsNumber > 0)
        .map(({input, lot}) => ({key: lot.key, label: lot.label, packs: input.valueAsNumber})) : null);
      document.querySelector('#df-lot-' + id + ' .df-lot-edit')?.focus({preventScroll:true});
    };
    mode(isManual);
    dialog.showModal();
    sizePicker();
    dialog.querySelector('.df-filter-body').scrollTop = 0;
  }
  el('close').onclick = () => dialog.close();
  return {sync, invalidate, reject};
};
})();
