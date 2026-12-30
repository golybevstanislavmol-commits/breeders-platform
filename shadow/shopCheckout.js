'use strict';

(() => {
  const mounted = new WeakMap();
  const money = n => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';

  // Only copy the customer's draft. The new key, pickup locations, price
  // and delivery options belong to the new warehouse, even at the same index.
  function restore(form, old) {
    const address = mounted.get(old)?.();
    const fields = old.querySelectorAll('.df-addr input');
    if (old.querySelector('[data-address-book]') ||
        Array.from(fields).some(f => f.value !== f.defaultValue || f.name !== 'city' && f.value)) {
      for (const input of fields) {
        const target = form.elements.namedItem(input.name);
        if (target) target.value = address?.[input.name] ?? input.value;
      }
    }
    const method = old.querySelector('[name=method]:checked')?.value;
    for (const radio of form.querySelectorAll('input[name=method]')) {
      if (radio.value === method && !radio.disabled) radio.checked = true;
    }
    for (const name of ['who','r_name','r_phone','email','payment','comment','date','slot']) {
      const from = old.elements.namedItem(name), to = form.elements.namedItem(name);
      if (!from || !to) continue;
      if (to.type === 'checkbox') to.checked = from.checked;
      else if (!to.options || Array.from(to.options).some(option => option.value === from.value && !option.disabled))
        to.value = from.value;
    }
    const line = form.querySelector('#df-full-address');
    if (line) line.value = old.querySelector('#df-full-address')?.value || '';
    const panel = form.querySelector('[data-delivery-checkout]');
    if (panel) panel.dataset.initialDate = form.elements.namedItem('date')?.value || '';
  }

  function mount(form, old) {
    if (!form?.matches('form.df[data-shop]') || mounted.has(form)) return;
    if (old) restore(form, old);
    window.deskPhone?.bind(form);
    const {base, delivery = '', free = ''} = form.dataset;
    const goods = Number(form.dataset.goods);
    const field = name => form.elements.namedItem(name);
    const el = id => form.querySelector('#df-' + id);
    const submit = form.querySelector('.df-submit');
    const dynamic = !!form.querySelector('[data-delivery-checkout]');
    const address = window.checkoutAddress?.(form);
    const oneLine = window.deskAddress?.(form, address, refresh);
    const hints = window.deliveryAddress;
    let closeHints;

    // On validation errors and warehouse changes the fields are authoritative.
    // Only a deliberate choice may replace the buyer's current draft.
    const saved = el('saved-address');
    const entries = saved && JSON.parse(saved.closest('[data-address-book]').dataset.addressBook);
    const inputs = Array.from(form.querySelectorAll('.df-addr input'));
    function markAddress() {
      if (!saved) return;
      const full = address?.read();
      const match = entries.find(row => inputs.every(input =>
        (full?.[input.name] ?? input.value) === row[input.name]));
      saved.value = oneLine?.input.value ? '' : match?.id ?? (inputs.some(input => input.value) ? '' : 'new');
    }
    if (saved) {
      for (const input of inputs) input.addEventListener('input', markAddress);
      oneLine?.input.addEventListener('input', markAddress);
      saved.addEventListener('change', () => {
        const row = entries.find(item => item.id === saved.value);
        if (!row && saved.value !== 'new') return;
        closeHints?.();
        if (oneLine) {
          oneLine.input.value = '';
          oneLine.input.setCustomValidity('');
          el('address-result').textContent = '';
        }
        for (const input of inputs) input.value = row?.[input.name] ?? '';
        address?.load();
        refresh();
      });
    }

    // Use the common address parser, combobox and tariff panel. Both requests
    // are confined to this checkout, never the old site's delivery endpoints.
    async function request(path, parts, signal) {
      const body = new URLSearchParams({...parts, token:field('token').value});
      const response = await fetch(base + path, {
        method:'POST', body, signal, mode:'same-origin', credentials:'same-origin',
        redirect:'error', cache:'no-store', headers:{Accept:'application/json'}
      });
      if (!response.ok) throw Error();
      return response.json();
    }
    if (oneLine && hints) {
      const {suggestions, toHouse} = hints;
      const city = field('city'), street = field('street');
      closeHints = suggestions(city, street, refresh, address, oneLine, {
        async search(input, signal) {
          const parts = input === oneLine.input ? {city:'', street:toHouse(input.value)} : {
            city:toHouse(address?.read().city ?? city.value), street:input === city ? '' : toHouse(street.value)
          };
          try {
            const result = await request('/addresses/suggest', parts, signal);
            return {suggestions:result.choices.map(({city, street, hasHouse}) => ({
              city, street, hasHouse, label:[city, street].filter(Boolean).join(', ')
            }))};
          } catch {
            // Single-line parsing and manual entry also work offline.
            return {suggestions:[]};
          }
        }
      });
      if (oneLine.input.value) oneLine.input.dispatchEvent(new Event('input'));
      for (const input of [city, street]) input.addEventListener('keydown', event => {
        if (event.key === 'Enter' && !event.isComposing) event.preventDefault();
      });
    }
    const calculator = dynamic && window.deliveryCheckout?.(form, refresh, address, oneLine, async (data, job) => {
      const timer = setTimeout(() => job.abort(), 15000);
      try {
        return await request('/quote', {
          city:hints.toHouse(data.city), street:hints.toHouse(data.street), goods:data.goods
        }, job.signal);
      } catch {
        return {error:'Условия доставки недоступны. Обновите расчёт.'};
      } finally { clearTimeout(timer); }
    });

    function show(id, enabled) {
      const box = el(id);
      if (box) box.hidden = box.disabled = !enabled;
    }
    function refresh() {
      markAddress();
      const pickup = field('method').value === 'pickup';
      show('pickup', pickup);
      show('courier', !pickup);
      show('other', field('who')?.checked);
      if (pickup) closeHints?.();
      const routed = dynamic && !pickup;
      const quote = calculator && calculator.sync(routed, goods);
      const fee = pickup ? 0 : routed ? quote?.price ?? null :
        free !== '' && goods >= Number(free) ? 0 : delivery === '' ? null : Number(delivery);
      field('expected_delivery').value = fee == null ? '' : String(fee);
      el('method').textContent = pickup ? 'Самовывоз' : 'Доставка';
      el('fee').textContent = routed ? quote?.caption || 'Обновите страницу' :
        fee == null ? 'Уточнить' : fee ? money(fee) : 'Бесплатно';
      el('caption').textContent = fee == null ? 'Без доставки' : 'Итого';
      el('amount').textContent = money((Math.round(goods * 100) + Math.round((fee || 0) * 100)) / 100);
      submit.disabled = routed && !quote?.ready;
    }
    form.addEventListener('change', event => {
      if (['method','point','who'].includes(event.target.name)) refresh();
    });
    form.addEventListener('submit', event => {
      refresh();
      if (form.inert || submit.disabled) event.preventDefault();
    });
    form.addEventListener('formdata', ({formData}) => {
      // The calendar holds the chosen day, the quote is rechecked on submit.
      formData.delete('suggested_date');
      formData.delete('delivery_ticket');
    });
    mounted.set(form, () => {
      closeHints?.();
      calculator?.destroy?.();
      mounted.delete(form);
      return address?.read();
    });
    refresh();
  }
  window.shopCheckout = mount;
  mount(document.querySelector('form.df[data-shop]'));
})();
