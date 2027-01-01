'use strict';

(() => {
  const mounted = new WeakMap();
  const money = n => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';

  // Only copy the customer's draft. The new key, pickup locations, price
  // and delivery options belong to the new warehouse, even at the same index.
  function restore(form, old) {
    const address = mounted.get(old)?.();
    const selected = old.querySelector('[name=addr]:checked')?.value;
    const radio = Array.from(form.querySelectorAll('[name=addr]')).find(r => r.value === selected);
    const sameBook = old.elements.namedItem('addressVersion')?.value === form.elements.namedItem('addressVersion')?.value;
    if (radio && (sameBook || selected === 'new')) {
      // An imported address without a city is selectable only while editing.
      if (old.elements.namedItem('addr_edit')?.value === '1') {
        radio.disabled = false;
        if (sameBook) form.dataset.savedAddress = old.dataset.savedAddress || '';
      }
      radio.checked = true;
      // Only an untouched city in a blank new address follows the warehouse.
      // A saved address, manual locality or partially entered street stays put.
      const city = old.elements.namedItem('city');
      const useDefault = selected === 'new' && !city.dataset.edited &&
        (address?.city ?? city.value) === old.querySelector('[data-address-book]').dataset.city &&
        !old.querySelector('#df-full-address')?.value.trim() &&
        !Array.from(old.querySelectorAll('.df-addr input:not([name=city])')).some(input => input.value.trim());
      for (const input of old.querySelectorAll('#df-address-editor input[name],[name=addr_edit]')) {
        const target = form.elements.namedItem(input.name);
        if (!target) continue;
        target.value = input === city && useDefault ? form.querySelector('[data-address-book]').dataset.city :
          address?.[input.name] ?? input.value;
        if (input === city && city.dataset.edited) target.dataset.edited = '1';
      }
      const line = form.querySelector('#df-full-address');
      if (line) line.value = old.querySelector('#df-full-address')?.value || '';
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
    const panel = form.querySelector('[data-delivery-checkout]');
    if (panel) panel.dataset.initialDate = form.elements.namedItem('date')?.value || '';
  }

  function mount(form, old) {
    if (!form?.matches('form.df[data-shop]') || mounted.has(form)) return;
    if (old) restore(form, old);
    window.deskPhone?.bind(form);
    const {base, delivery = '', free = ''} = form.dataset;
    const goods = Number(form.dataset.goods);
    const pending = form.dataset.pending === '1';
    const field = name => form.elements.namedItem(name);
    const el = id => form.querySelector('#df-' + id);
    const submit = form.querySelector('.df-submit');
    const dynamic = !!form.querySelector('[data-delivery-checkout]');
    const address = window.checkoutAddress?.(form);
    const oneLine = window.deskAddress?.(form, address, refresh);
    const hints = window.deliveryAddress;
    let closeHints, updateCityNotice;

    const book = form.querySelector('[data-address-book]');
    if (book) {
      const editor = el('address-editor');
      field('city').addEventListener('input', () => { field('city').dataset.edited = '1'; });
      if (old && book.dataset.city) {
        const notice = document.createElement('small');
        notice.setAttribute('role', 'status');
        el('address-title').after(notice);
        updateCityNotice = () => {
          const place = field('city').value.trim();
          notice.textContent = place && place.toLowerCase() !== book.dataset.city.toLowerCase()
            ? 'Город заказа · ' + book.dataset.city + '. В адресе указан другой населённый пункт. Проверьте доставку.' : '';
          notice.hidden = !notice.textContent;
        };
        field('city').addEventListener('change', updateCityNotice);
      }
      const actions = editor.querySelector('[data-address-actions]');
      const remove = editor.querySelector('[data-address-delete]');
      const error = editor.querySelector('[data-address-error]');
      const selected = () => book.querySelector('[name=addr]:checked');
      const row = radio => radio.closest('.addr-item');
      const first = () => book.querySelector('.addr-item input:not([data-missing-city])');
      const fresh = book.querySelector('[value=new]');
      const valid = [...book.querySelectorAll('.addr-item input:not([data-missing-city])')];
      // Opening the editor temporarily checks its radio. Keep the last actual
      // selection, including through a warehouse change, for cancellation.
      let previous = valid.find(input => input.value === form.dataset.savedAddress) ||
        (valid.includes(selected()) ? selected() : first());
      form.dataset.savedAddress = previous?.value || '';
      const entry = item => JSON.parse(item.querySelector('[data-edit-address]').dataset.a);
      function updateNotice() {
        editor.querySelector('[data-address-info]').textContent = field('who')?.checked ?
          'Для другого получателя адрес останется только в этом заказе.' :
          field('addr_edit').value === '1' ? 'Изменения сохранятся после оформления заказа.' :
          'Адрес сохранится после оформления заказа.';
      }
      field('who')?.addEventListener('change', updateNotice);
      function display() {
        const editing = field('addr_edit').value === '1';
        const heading = editor.querySelector('[data-address-heading]');
        const empty = !book.querySelector('.addr-item');
        editor.hidden = !editing && selected() !== fresh;
        fresh.closest('label').hidden = empty;
        heading.hidden = !editing;
        actions.hidden = !editing && !first();
        remove.hidden = !editing;
        error.hidden = true;
        updateNotice();
        for (const button of book.querySelectorAll('[data-edit-address]')) {
          const active = editing && row(selected()) === row(button);
          button.setAttribute('aria-expanded', String(active));
          button.hidden = active;
        }
      }
      function choose(radio, edit = false) {
        closeHints?.();
        const item = row(radio);
        const values = item ? entry(item) : {city:book.dataset.city};
        if (!edit && item && values.city) {
          previous = radio;
          form.dataset.savedAddress = radio.value;
        }
        radio.disabled = false;
        radio.checked = true;
        field('addr_edit').value = edit ? '1' : '0';
        delete field('city').dataset.edited;
        for (const choice of book.querySelectorAll('[data-missing-city]')) choice.disabled = choice !== radio;
        for (const input of editor.querySelectorAll('input[name]')) input.value = values[input.name] || '';
        if (oneLine) {
          oneLine.input.value = '';
          oneLine.input.setCustomValidity('');
          el('address-result').textContent = '';
        }
        address?.load();
        display();
        refresh();
      }
      book.addEventListener('change', event => {
        if (event.target.name === 'addr') choose(event.target);
      });
      book.addEventListener('click', event => {
        const button = event.target.closest('[data-edit-address]');
        if (!button) return;
        choose(row(button).querySelector('input'), true);
        editor.querySelector('[name=street]').focus({preventScroll:true});
        editor.scrollIntoView({block:'nearest'});
      });
      editor.querySelector('[data-address-cancel]').addEventListener('click', () => {
        choose(previous?.isConnected ? previous : first() || fresh);
        selected().focus();
      });
      remove.addEventListener('click', async () => {
        const radio = selected();
        if (form.inert || !row(radio) || !confirm('Удалить этот адрес? В оформленных заказах он сохранится.')) return;
        const picker = document.querySelector('form.shop-city');
        form.inert = true;
        if (picker) picker.inert = true;
        try {
          const version = field('addressVersion');
          const body = new URLSearchParams({token:field('token').value, action:'address-delete',
            id:radio.value, addressVersion:version.value, checkoutKey:field('key').value});
          const response = await fetch('/profile', {method:'POST',body,credentials:'same-origin',mode:'same-origin',
            redirect:'error',cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(15000)});
          if (!response.ok) throw Error();
          const result = await response.json();
          if (!result.addressVersion) throw Error();
          version.value = result.addressVersion;
          row(radio).remove();
          const next = first();
          if (next) row(next).querySelector('[data-primary]').hidden = false;
          choose(next || fresh);
        } catch {
          error.textContent = 'Не удалось подтвердить удаление. Обновите страницу и проверьте список адресов.';
          error.hidden = false;
        } finally {
          form.inert = false;
          if (picker) picker.inert = false;
        }
      });
      display();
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
      updateCityNotice?.();
      const pickup = field('method').value === 'pickup';
      show('pickup', pickup);
      show('courier', !pickup);
      show('other', field('who')?.checked);
      if (pickup) closeHints?.();
      const routed = dynamic && !pickup;
      const quote = calculator && calculator.sync(routed, goods);
      const fee = pickup ? 0 : pending ? null : routed ? quote?.price ?? null :
        free !== '' && goods >= Number(free) ? 0 : delivery === '' ? null : Number(delivery);
      field('expected_delivery').value = fee == null ? '' : String(fee);
      el('method').textContent = pickup ? 'Самовывоз' : 'Доставка';
      el('fee').textContent = pending && !pickup ? 'После расчёта товаров' : routed ? quote?.caption || 'Обновите страницу' :
        fee == null ? 'Уточнить' : fee ? money(fee) : 'Бесплатно';
      el('caption').textContent = pending ? 'Товары с ценой' : fee == null ? 'Без доставки' : 'Итого';
      el('amount').textContent = pending && !goods ? 'Цена уточняется' : money((Math.round(goods * 100) + Math.round((fee || 0) * 100)) / 100);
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
