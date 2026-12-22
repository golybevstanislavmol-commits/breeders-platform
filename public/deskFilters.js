'use strict';
// Панель хранит только условия подбора. Поиск и «Показать ещё» читают один
// набор параметров, а несохранённый выбор в окне не влияет на выдачу.
window.deskFilters = function ({el, node, button, request, orderWarehouse, stores, change}) {
  const dialog = document.getElementById('df-filters');
  const panel = dialog.querySelector('form');
  const groups = panel.querySelector('.df-filter-groups');
  const body = panel.querySelector('.df-filter-body');
  const reset = panel.querySelector('#df-filters-reset');
  const apply = panel.querySelector('[type=submit]');
  const note = panel.querySelector('.df-filter-note');
  const input = el('product'), sort = el('sort'), available = el('available');
  const labels = new Map();
  let applied = new URLSearchParams(), pending, timer, explicitSort = false;
  const weight = n => String(+n < 1000 ? +n : n / 1000).replace('.', ',') + (+n < 1000 ? ' г' : ' кг');
  const price = n => Number(n).toLocaleString('ru-RU') + ' ₽';
  const labelKey = (key, value) => key + ':' + value;

  function warehouse() {
    const store = stores.find(([id]) => id === orderWarehouse.value);
    el('available-wrap').hidden = !store;
    if (!store) available.checked = false;
    el('available-wrap').querySelector('span').textContent = 'В наличии · ' + (store?.[1] || '');
  }
  warehouse();
  orderWarehouse.addEventListener('change', () => {
    const refresh = available.checked;
    warehouse();
    if (refresh) change();
  });
  available.addEventListener('change', change);
  sort.addEventListener('change', () => { explicitSort = true; change(); });
  el('browse').addEventListener('click', change);
  function sync() {
    const q = input.value.trim();
    warehouse();
    sort.querySelector('[value=relevance]').hidden = !q;
    if (!q && sort.value === 'relevance') explicitSort = false;
    if (!explicitSort) sort.value = q ? 'relevance' : 'popular';
    el('browse').textContent = q || applied.size || available.checked ? 'Найти' : 'Все товары';
    return !!(applied.size || available.checked);
  }
  function params(filters = applied) {
    const p = new URLSearchParams(filters);
    p.set('browse', '1');
    p.set('q', input.value.trim());
    p.set('sort', sort.value);
    if (available.checked && orderWarehouse.value) p.set('available', orderWarehouse.value);
    return p;
  }
  function chips() {
    const list = el('chips');
    list.replaceChildren();
    function add(text, remove) {
      const chip = button(text + ' ×', () => {
        remove();
        chips();
        change();
        input.focus({preventScroll:true});
      }, 'chip-x');
      chip.setAttribute('aria-label', 'Убрать фильтр ' + text);
      list.append(chip);
    }
    for (const [key, value] of applied) {
      if (/^[wp]m(in|ax)$/.test(key)) continue;
      add(labels.get(labelKey(key,value)) || value, () => applied.delete(key,value));
    }
    for (const [key,fmt] of [['w',weight],['p',price]]) {
      const min = applied.get(key+'min'), max = applied.get(key+'max');
      if (!min && !max) continue;
      const text = min && max ? (min === max ? fmt(min) : fmt(min)+' — '+fmt(max)) : min ? 'от '+fmt(min) : 'до '+fmt(max);
      add(text, () => { applied.delete(key+'min'); applied.delete(key+'max'); });
    }
    el('filters-count').hidden = !list.childElementCount;
    el('filters-count').textContent = list.childElementCount;
    if (list.childElementCount) list.append(button('Сбросить', () => {
      applied = new URLSearchParams();
      chips();
      change();
      el('filters-open').focus();
    }, 'df-clear'));
  }
  function choose(s) {
    if (s.filter) {
      const {key,value} = s.filter;
      if (!applied.getAll(key).includes(value)) applied.append(key,value);
      labels.set(labelKey(key,value),s.label);
      input.value = '';
      chips();
    } else input.value = s.label;
    input.focus({preventScroll:true});
    change();
  }

  // Изменяем счётчики и доступность на месте, сохраняя фокус, ввод и прокрутку.
  const counters = new Map();
  function choices(group) {
    const {key,label,view,limit,hideEmpty,values} = group;
    const section = node('fieldset','df-facet');
    section.append(node('legend','',label));
    const list = node('div',view === 'chips' ? 'fchips' : 'df-options');
    const search = node('input','brand-search');
    search.type = 'search';
    search.placeholder = 'Поиск по брендам';
    search.setAttribute('aria-label',search.placeholder);
    if (key === 'brand') section.append(search);
    const empty = node('small','muted','Бренд не найден');
    const more = button('', () => { expanded = !expanded; display(); }, 'df-expand');
    let expanded = false;
    const options = new Map();
    for (const {value,label} of values) {
      labels.set(labelKey(key,value),label);
      const row = node('label',view === 'chips' ? 'fchip' : 'check');
      const box = node('input');
      box.type = 'checkbox';
      box.name = key;
      box.value = value;
      box.checked = applied.getAll(key).includes(value);
      const n = node('em');
      row.append(box,node('span','',label),n);
      list.append(row);
      options.set(value,{row,box,n,label});
    }
    function display() {
      const q = search.value.trim().toLowerCase();
      let count = 0, extra = 0;
      for (const {box,row,label} of options.values()) {
        row.classList.toggle('on',box.checked);
        row.hidden = (hideEmpty && box.disabled) || !label.toLowerCase().includes(q);
        if (row.hidden) continue;
        if (++count > limit && limit && !q && !box.checked) {
          row.hidden = !expanded;
          extra++;
        }
      }
      empty.hidden = !q || !!count;
      more.hidden = !extra;
      more.textContent = expanded ? 'Свернуть' : 'Ещё ' + extra;
      more.setAttribute('aria-expanded',String(expanded));
      section.hidden = !count && !q;
    }
    search.addEventListener('input',display);
    search.addEventListener('keydown',e=>{
      if(e.key==='Enter')e.preventDefault();
      if(e.key==='Escape' && search.value){e.preventDefault();search.value='';display();}
    });
    list.addEventListener('change',display);
    counters.set(key,values=>{
      const counts = new Map(values.map(v=>[v.value,v.count]));
      for (const [value,{box,n,row}] of options) {
        const total = counts.get(value) || 0;
        n.textContent = total;
        box.disabled = !total && !box.checked;
        row.classList.toggle('off',box.disabled);
      }
      display();
    });
    section.append(list,empty,more);
    return section;
  }

  function weights(stops) {
    const range = node('fieldset','df-filter-range');
    range.append(node('legend','','Вес'));
    for (const [key,label] of [['wmin','От'],['wmax','До']]) {
      const select = node('select');
      select.name = key;
      select.setAttribute('aria-label','Вес '+label.toLowerCase());
      select.add(new Option(label,''));
      for (const n of stops) select.add(new Option(label+' '+weight(n),n));
      select.value = applied.get(key) || '';
      range.append(select);
    }
    return range;
  }
  function read() {
    const filters = new URLSearchParams();
    for (const [key,value] of new FormData(panel)) {
      if (!value || (key === 'pmin' || key === 'pmax') && +value === 0) continue;
      filters.append(key,value);
    }
    return filters;
  }
  function validate() {
    for (const key of ['w','p']) {
      const lo = panel.elements.namedItem(key+'min'), hi = panel.elements.namedItem(key+'max');
      if (lo && hi) hi.setCustomValidity(hi.value && +hi.value < +lo.value ? 'Верхняя граница меньше нижней.' : '');
    }
    return panel.checkValidity();
  }
  function cancelCount() {
    clearTimeout(timer);
    pending?.abort();
  }
  function recount(initial = false) {
    cancelCount();
    apply.textContent = initial ? 'Загрузка…' : 'Показать';
    apply.disabled = reset.disabled = initial;
    body.inert = initial;
    note.textContent = '';
    if (!initial && !validate()) return;
    const filters = initial ? applied : read();
    if ([...new Set(filters.keys())].some(key=>filters.getAll(key).length>30)) {
      apply.disabled = true;
      note.textContent = 'В одном фильтре можно выбрать до 30 значений.';
      return;
    }
    const p = params(filters);
    p.set('facets','1');
    const {signal} = pending = new AbortController();
    timer = setTimeout(async () => {
      try {
        const data = await request('/products?'+p,{signal});
        if (signal.aborted || !dialog.open) return;
        if (initial) {
          counters.clear();
          groups.replaceChildren();
          for (const group of data.groups) {
            if (group.key === 'pack' && group.view === 'slider' && data.stops.length > 1) groups.append(weights(data.stops));
            if (group.values.length) groups.append(choices(group));
          }
          panel.elements.pmin.value = applied.get('pmin') || '';
          panel.elements.pmax.value = applied.get('pmax') || '';
          body.inert = false;
          body.scrollTop = 0;
          validate();
        }
        for (const group of data.groups) counters.get(group.key)?.(group.values);
        apply.disabled = reset.disabled = false;
        apply.textContent = 'Показать · ' + data.total;
        note.textContent = data.total ? '' : 'Нет совпадений. Снимите часть фильтров или измените поиск.';
      } catch {
        if (signal.aborted) return;
        note.textContent = initial ? 'Не удалось загрузить фильтры. Закройте и откройте их снова.' : 'Не удалось обновить количество.';
      }
    },initial ? 0 : 180);
  }
  el('filters-open').addEventListener('click', () => {
    groups.replaceChildren();
    panel.reset();
    const context = [input.value.trim() && 'Поиск «'+input.value.trim()+'»',
      available.checked && el('available-wrap').textContent.trim()];
    panel.querySelector('.df-filter-context').textContent = context.filter(Boolean).join(' · ');
    dialog.showModal();
    recount(true);
  });
  dialog.querySelector('.df-close').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',cancelCount);
  dialog.addEventListener('click',e=>{if(e.target===dialog)dialog.close();});
  panel.addEventListener('input',e=>{
    if(e.target.name) recount();
  });
  reset.addEventListener('click',()=>{
    panel.reset();
    for (const box of panel.querySelectorAll('[type=checkbox]')) box.checked=false;
    recount();
  });
  panel.addEventListener('submit',e=>{
    e.preventDefault();
    if (apply.disabled || !validate()) return;
    applied = read();
    chips();
    dialog.close();
    change();
  });
  sync();
  return {params,sync,choose,warehouse};
};
