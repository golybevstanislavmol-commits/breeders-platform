'use strict';
// The authorised V2 options are the whole catalog for this dialog. Keep
// option values opaque, including the signed keys on membership requests.
window.v2DeskPicker = function ({form, select, quantity, change}) {
  const draft = form.hasAttribute('data-call-draft');
  const el = key => document.getElementById('df-' + key);
  const dialog = el('picker'), input = el('product'), results = el('products');
  const sort = el('sort'), cost = el('picker-cost'), offer = el('picker-offer');
  const normalize = s => s.trim().toLowerCase().replaceAll('ё','е').replaceAll(',', '.');
  const collator = new Intl.Collator('ru', {numeric:true, sensitivity:'base'});
  const rub = cents => (cents / 100).toLocaleString('ru-RU') + ' ₽';
  // A selected manual item is disabled only in the one-at-a-time fallback.
  const catalog = Array.from(select.options).filter(o => o.value).map(option => {
    const {sku = '', brand = '', name = '', pack = ''} = option.dataset;
    const manual = !draft && option.dataset.manual === 'true';
    const cents = !draft && !manual && +option.dataset.price > 0 ? Math.round(option.dataset.price * 100) : null;
    const title = brand && !normalize(name).startsWith(normalize(brand)) ? brand + ' ' + name : name;
    const text = normalize([title, sku, pack, pack.replace(/\s/g,'')].join(' '));
    return {value:option.value, sku, brand, pack, title, text, code:normalize(sku), cents,
      pricing:manual ? 'Без цены' : cents ? 'По прайсу' : ''};
  });
  cost.hidden = draft;
  sort.querySelector('[value=popular]').textContent = 'По каталогу';

  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function button(label, click, cls = 'df-link') {
    const b = node('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', click);
    return b;
  }

  const facets = [['brand','Бренд'], ['pack','Фасовка']];
  if (!draft && catalog.some(p => p.pricing === 'Без цены')) facets.push(['pricing','Цена']);
  function filtered(params) {
    const q = normalize(params.get('q') || ''), terms = q.split(/\s+/);
    const low = Math.round(params.get('pmin') * 100), high = Math.round(params.get('pmax') * 100);
    const choices = facets.map(([key]) => [key, new Set(params.getAll(key))]);
    const base = catalog.filter(p => terms.every(term => p.text.includes(term)) &&
      (!low || p.cents >= low) && (!high || (p.cents && p.cents <= high)));
    const matches = (p, except) => choices.every(([key, values]) =>
      key === except || !values.size || values.has(p[key]));
    return {q, base, matches, items:base.filter(p => matches(p))};
  }

  // deskFilters expects a faceted response. Count against the in-page
  // catalog, omitting each group's own constraint for multiselect.
  function counts(path) {
    const params = new URLSearchParams(path.slice(path.indexOf('?') + 1));
    const {base, matches, items} = filtered(params);
    const groups = facets.map(([key,label]) => {
      const totals = new Map(params.getAll(key).map(value => [value,0]));
      for (const p of base) {
        const value = p[key];
        if (value) totals.set(value, (totals.get(value) || 0) + Number(matches(p, key)));
      }
      const values = [...totals].sort(([a],[b]) => collator.compare(a,b))
        .map(([value,count]) => ({value,label:value,count}));
      return {key,label,view:key === 'brand' ? 'list' : 'chips',limit:10,values};
    });
    return {groups, stops:[], total:items.length};
  }
  const filters = window.deskFilters({
    el, node, button, request:counts, change:render,
    orderWarehouse:node('select'), stores:[]
  });

  function summary() {
    let count = 0, total = 0, manual = false;
    for (const p of catalog) {
      const qty = Number(quantity(p.value));
      if (!qty) continue;
      count += qty;
      if (p.cents) total += qty * p.cents;
      else if (!draft) manual = true;
    }
    el('picker-count').textContent = (draft ? 'В заявке · ' : 'В заказе · ') + count + ' шт.';
    cost.textContent = draft || !total ? '' : (manual ? 'По прайсу · ' : '') + rub(total);
    offer.textContent = manual ? 'Цена вручную' : '';
    offer.hidden = !manual;
  }
  function row(p) {
    const item = node('div','df-row df-item'), info = node('div','df-info');
    const price = p.cents ? rub(p.cents) : draft ? '' : 'Без цены';
    const detail = [p.pack, p.sku && 'Арт. ' + p.sku, price].filter(Boolean).join(' · ');
    info.append(node('b','',p.title), node('small','',detail));
    const warning = node('small','df-warning');
    warning.setAttribute('role','alert');
    warning.hidden = true;
    info.append(warning);
    const add = button('+ Добавить', () => set(1), 'df-link df-add');
    const controls = node('div','df-controls');
    const down = button('−', () => set(current() - 1));
    const up = button('+', () => set(current() + 1));
    const qty = node('input');
    Object.assign(qty, {type:'number', min:'0', max:'999', step:'1', inputMode:'numeric'});
    const label = [p.title, p.pack, p.sku].filter(Boolean).join(' · ');
    for (const [control, action] of [[add,'Добавить'], [down,'Уменьшить'], [up,'Увеличить'], [qty,'Количество']]) {
      control.setAttribute('aria-label', action + ' · ' + label);
    }
    const current = () => Number(quantity(p.value)) || 0;
    function sync() {
      const n = current();
      add.hidden = n > 0;
      controls.hidden = !n;
      qty.value = n;
      up.disabled = n >= 999;
    }
    function set(n) {
      const wasAdded = add.hidden;
      const valid = Number.isInteger(n) && n >= 0 && n <= 999;
      const ok = valid && (n === current() || change(p.value, n));
      warning.textContent = !valid ? 'Введите количество от 0 до 999.' :
        ok ? '' : 'Не удалось изменить количество. Проверьте выбранные товары.';
      warning.hidden = !!ok;
      sync();
      summary();
      if (wasAdded !== add.hidden) (add.hidden ? up : add).focus({preventScroll:true});
    }
    qty.addEventListener('change', () => set(qty.valueAsNumber));
    controls.append(down, qty, up);
    item.append(info, add, controls);
    sync();
    return item;
  }
  function render() {
    filters.sync();
    const {items,q} = filtered(filters.params());
    const rank = p => p.code === q ? 0 : p.code.startsWith(q) ? 1 : p.text.startsWith(q) ? 2 : 3;
    if (sort.value === 'relevance') items.sort((a,b) => rank(a) - rank(b));
    if (sort.value === 'name') items.sort((a,b) => collator.compare(a.title,b.title));
    if (sort.value === 'cheap' || sort.value === 'expensive') {
      const direction = sort.value === 'cheap' ? 1 : -1;
      items.sort((a,b) => a.cents && b.cents ? direction * (a.cents - b.cents) : Number(!a.cents) - Number(!b.cents));
    }
    const found = node('div','df-found');
    found.setAttribute('role','status');
    found.append(node('b','',items.length ? 'Найдено · ' + items.length : 'Товары не найдены'));
    let offset = 0;
    const more = button('Показать ещё', append, 'df-link df-more');
    function append() {
      const rows = items.slice(offset, offset + 24).map(row);
      offset += rows.length;
      more.before(...rows);
      if (document.activeElement === more) rows[0]?.querySelector('button:not([hidden])')?.focus();
      if (offset >= items.length) more.remove();
    }
    results.replaceChildren(found, more);
    append();
    results.scrollTop = 0;
  }

  function fit() {
    const viewport = window.visualViewport;
    if (!viewport || !dialog.open) return;
    const height = viewport.scale === 1 && viewport.height < innerHeight ? viewport.height + 'px' : '';
    for (const box of [dialog, el('filters')]) box.style.setProperty('--picker-height',height);
  }
  window.visualViewport?.addEventListener('resize', fit);
  input.addEventListener('input', render);
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target.tagName === 'INPUT' && !event.isComposing) {
      event.preventDefault();
      event.target.blur();
    }
  });
  el('picker-open').addEventListener('click', () => {
    render();
    summary();
    dialog.showModal();
    fit();
  });
  el('picker-done').addEventListener('click', () => dialog.close());
  el('picker-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const box = dialog.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) dialog.close();
  });
  el('picker-open').hidden = false;
};
