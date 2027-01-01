// Расчёт один для витрины и рабочего места. В браузере нет правил зон и ключей геокодера.
(() => {
  'use strict';
  const money = n => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
  const day = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', timeZone: 'UTC' });
  const date = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });

  // Для подсказок нужен только адрес до дома, как в delivery/geo.js.
  function toHouse(value) {
    return (value || '').replace(/[\s\x00-\x1f]+/g, ' ').trim()
      .split(/(?:^|[\s,;]|(?<=\d[а-яёa-z]?))(?:кв(?:артира)?|оф(?:ис)?|подъезд|под-д|под(?=\.|\s*№?\s*\d)|этаж|эт|домофон|код|помещение|тел(?:ефон)?|комната)(?=[.\s:№\d]|$)|[;#]|\+?[78](?:[ ()-]*\d){10}|[\w.+-]+@/iu)[0]
      .replace(/[ ,]+$/, '');
  }

  async function post(path, payload, controller) {
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch('/app/delivery/' + path, {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (response.redirected || response.status === 401) return { error: 'Сеанс завершён. Войдите снова.' };
      const result = await response.json();
      if (!response.ok && !result.error) throw Error();
      return result;
    } catch {
      return { error: 'Не удалось рассчитать доставку. Повторите попытку.' };
    } finally { clearTimeout(timeout); }
  }

  function suggestions(city, street, refresh, fields, oneLine, adapter) {
    const list = document.createElement('div');
    list.className = 'dc-suggestions';
    list.id = 'dc-suggestions';
    list.hidden = true;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Варианты адреса');
    const inputs = [city, street];
    if (oneLine) {
      inputs.push(oneLine.input);
      oneLine.input.addEventListener('change', close);
    }
    for (const input of inputs) {
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-controls', list.id);
      input.setAttribute('aria-expanded', 'false');
      input.autocomplete = 'off';
      input.addEventListener('blur', close);
      input.addEventListener('input', search);
      input.addEventListener('keydown', navigate);
    }
    if (!adapter) {
      street.maxLength = 200;
      city.maxLength = 80;
    }
    let timer, pending, selected = -1;
    function close() {
      clearTimeout(timer);
      pending?.abort();
      pending = null;
      selected = -1;
      list.hidden = true;
      list.replaceChildren();
      for (const input of inputs) {
        input.setAttribute('aria-expanded', 'false');
        input.removeAttribute('aria-activedescendant');
      }
    }
    function choose(input, item) {
      close();
      if (adapter?.choose) return adapter.choose(input, item);
      if (input === oneLine?.input) return oneLine.choose(item);
      // В рабочем месте часто уточняют только город из прошлого заказа.
      // read() сохраняет и исходное написание дома, если в поле виден лишь номер.
      const line = item.street || (input === city && oneLine ? fields?.read().street ?? street.value : '');
      if (fields) fields.load(item.city, line);
      else { city.value = item.city; street.value = line; }
      for (const field of [city, street]) if (field.value) field.classList.remove('invalid');
      refresh();
    }
    function query(input) {
      if (input !== street) return toHouse(input.value);
      const value = toHouse(street.value);
      return value.length >= 2 || /^\d$/.test(value) ?
        [toHouse(fields?.read().city || city.value), value].filter(Boolean).join(', ') : '';
    }
    function search({ target: input }) {
      close();
      const text = query(input);
      if (adapter ? text.length < 2 : text.length < 3 || text.length > 300) return;
      timer = setTimeout(async () => {
        const job = pending = new AbortController();
        const data = adapter ? await adapter.search(input, job.signal) : await post('suggest', { query: text }, job);
        if (job !== pending || query(input) !== text || document.activeElement !== input) return;
        const seen = new Set();
        for (const item of data.suggestions || []) {
          if (!item.city || item.city.length > city.maxLength || item.street?.length > street.maxLength || (input === street && !item.street)) continue;
          const label = item.label;
          if (!label || seen.has(label)) continue;
          seen.add(label);
          const option = document.createElement('div');
          option.id = 'dc-address-' + list.childElementCount;
          option.setAttribute('role', 'option');
          const view = fields?.display(item.city, item.street || '');
          if (view) {
            option.textContent = [view.place, view.houseOnly ? 'дом ' + view.line : view.line].filter(Boolean).join(', ');
            if (view.context) {
              const context = document.createElement('small');
              context.textContent = view.context;
              option.append(context);
            }
          } else option.textContent = label;
          option.addEventListener('click', () => choose(input, item));
          list.append(option);
        }
        if (input === oneLine?.input) input.closest('.df-address-paste').append(list);
        else input.closest('label').after(list);
        list.hidden = !list.childElementCount;
        input.setAttribute('aria-expanded', String(!list.hidden));
      }, 250);
    }
    // Сохраняем фокус на поле при выборе мышью или касанием.
    list.addEventListener('mousedown', e => e.preventDefault());
    function navigate(e) {
      if (e.key === 'Escape') return close();
      if (list.hidden) return;
      if (e.key === 'Enter' && selected >= 0) {
        e.preventDefault();
        list.children[selected].click();
      }
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
      e.preventDefault();
      const n = list.childElementCount;
      selected = e.key === 'ArrowDown' ? (selected + 1) % n : (selected > 0 ? selected : n) - 1;
      const active = list.children[selected];
      for (const option of list.children) option.setAttribute('aria-selected', String(option === active));
      e.target.setAttribute('aria-activedescendant', active.id);
      active.scrollIntoView({ block: 'nearest' });
    }
    return close;
  }

  // V2 supplies a same-origin lookup and applies selections to its own
  // fields. The legacy quote and delivery-ticket flow is not started.
  window.deliveryAddress = {toHouse, suggestions};

  window.deliveryCheckout = function (form, refresh, fields, oneLine, localQuote) {
    const panel = form.querySelector('[data-delivery-checkout]');
    const ticket = panel.querySelector('[name=delivery_ticket]');
    const status = panel.querySelector('.dc-status');
    const days = panel.querySelector('.dc-days');
    const calendar = form.querySelector('[data-desk-date]');
    const retry = panel.querySelector('.dc-retry');
    const field = name => form.elements.namedItem(name);
    const city = field('city'), street = field('street');
    const closeSuggestions = localQuote?()=>{}:suggestions(city, street, refresh, fields, oneLine);
    let timer, pending, key, lastAddress, selected = panel.dataset.initialDate;
    const awaitingPrice = !!localQuote && form.dataset.pending === '1';
    const warehouse = localQuote && !form.hasAttribute('data-shop') ? field('orderWarehouse') : null;
    let state, current, calculatedAt, checkWarehouse;
    // В рабочем месте дата остаётся доступна и при сохранении прежнего тарифа.
    // В заказ отправляется только значение календаря, рейсы служат подсказками.
    calendar?.addEventListener('input', () => {
      selected = calendar.value;
      for (const choice of days.querySelectorAll('input')) choice.checked = choice.value === selected;
    });
    function address() {
      const id = field('addr')?.value;
      const saved = id && id !== 'new';
      if (saved && field('addr_edit')?.value !== '1') {
        const edit = form.querySelector('[name=addr]:checked')?.closest('.addr-item')?.querySelector('.addr-edit');
        if (!edit) return null;
        const row = JSON.parse(edit.dataset.a);
        // Старые адреса могут быть одной строкой. Для подписи передаём ровно
        // те же два поля, которые сервер возьмёт из сохранённой записи.
        return { city: row.city || '', street: row.street || '' };
      }
      const full = fields?.read();
      const place = (full?.city ?? city.value).trim().slice(0, 80);
      if (!saved && !place) return null;
      return { city: place, street: (full?.street ?? street.value).trim().slice(0, 200) };
    }

    function message(text, warning = false) {
      status.textContent = text;
      status.classList.toggle('dc-warn', warning);
    }
    function reset(text, caption) {
      current = null;
      checkWarehouse = null;
      days.hidden = false;
      ticket.value = '';
      days.replaceChildren();
      if (calendar) calendar.required = !!calendar.defaultValue;
      retry.hidden = true;
      message(text);
      state = { ready: false, price: null, caption };
    }
    function showQuote(result, goods) {
      const q = result.quote;
      if (!q || typeof q.matched !== 'boolean' || !result.ticket || !Array.isArray(q.dates)) {
        message(result.error || 'Не удалось рассчитать доставку.', true);
        retry.hidden = false;
        state.caption = 'Нет расчёта';
        return;
      }
      const unknown=!!localQuote&&(awaitingPrice || !q.matched || q.price == null);
      const price = unknown?null:q.price ?? 0;
      const caption = unknown?'Уточнить':price ? money(price) : 'Бесплатно';
      const dates = q.matched ? q.dates.slice(0, 3) : [];
      const notes = [awaitingPrice?'Менеджер уточнит стоимость доставки после назначения цен.':unknown?'Стоимость доставки нужно согласовать.':price ? 'Доставка — ' + caption + '.' : 'Доставка бесплатная.'];
      if (warehouse && q.matched && q.route) notes.unshift('Маршрут · ' + q.route + '.');
      if (!q.matched) {
        if (/^(Укажите|Уточните) /.test(q.reason)) notes.push(q.reason);
        if (calendar && !form.hasAttribute('data-shop')) notes.push('Маршрут не найден. Дату доставки можно выбрать вручную.');
      }
      if (q.freeFrom != null && goods < q.freeFrom && price !== 0) notes.push('Бесплатно от ' + money(q.freeFrom) + '.');
      if (!dates.length && !calendar) notes.push('Дату доставки согласует менеджер.');
      if (awaitingPrice && q.belowMinimum) notes.push('Минимум для доставки — ' + money(q.min) + '.');
      const belowMinimum = !awaitingPrice && q.belowMinimum;
      if (belowMinimum) {
        const left = Math.round((q.min - goods) * 100) / 100;
        notes.unshift('Минимум для доставки — ' + money(q.min) + '. Добавьте товаров ещё на ' + money(left) + '.');
      }
      const text = notes.join(' ');
      if (!selected && dates.length) selected = dates[0];
      if (calendar) {
        calendar.value = selected;
        calendar.required = !!(dates.length || calendar.defaultValue);
      }
      let lastWarehouse;
      function commit() {
        if (warehouse) {
          lastWarehouse = warehouse.value;
          const label = warehouse.selectedOptions[0]?.textContent.trim();
          const mismatch = !!(q.matched && q.warehouse && lastWarehouse && label !== q.warehouse);
          days.hidden = mismatch;
          if (mismatch) {
            message('Для этого адреса выберите склад ' + q.warehouse + '.', true);
            state = {ready:false, price:null, caption:'Проверьте склад'};
            ticket.value = '';
            return;
          }
        }
        const stale = !calendar && dates.length && !dates.includes(selected);
        message(stale ? 'Выбранная дата недоступна. Выберите другую дату. ' + text : text, !!(stale || belowMinimum));
        state = { ready: !stale && !belowMinimum, price, caption };
        ticket.value = state.ready ? result.ticket : '';
      }
      // The address and subtotal determine the route. Reuse that quote when
      // switching the source warehouse, but never add the wrong route's fee.
      if (warehouse) checkWarehouse = () => { if (lastWarehouse !== warehouse.value) commit(); };
      current = result;
      calculatedAt = Date.now();
      if (!dates.length && !calendar) {
        const empty = document.createElement('input');
        empty.type = 'hidden';
        empty.name = 'date';
        empty.value = '';
        days.append(empty);
      }
      for (const iso of dates) {
        const when = new Date(iso + 'T00:00:00Z');
        const label = document.createElement('label');
        const choice = document.createElement('input');
        const title = document.createElement('span');
        const weekday = document.createElement('small');
        weekday.textContent = day.format(when);
        title.append(weekday, date.format(when));
        choice.type = 'radio';
        choice.name = calendar ? 'suggested_date' : 'date';
        choice.value = iso;
        choice.checked = selected === iso;
        choice.addEventListener('change', () => {
          if (current !== result || !choice.checked) return;
          selected = iso;
          if (calendar) calendar.value = iso;
          commit();
          refresh();
        });
        label.append(choice, title);
        days.append(label);
      }
      commit();
    }

    // Ключ не зависит от баллов и номера квартиры. Смена суммы, адреса или
    // способа получения сразу сбрасывает подпись, даже до следующего запроса.
    function sync(active, goods) {
      const addr = active ? address() : null;
      const place = addr?.street ? JSON.stringify(addr) : '';
      const next = active ? place + '|' + goods : 'pickup';
      // Серверная подпись действует полчаса. При возвращении к старой форме
      // проверяем дату и сумму ещё раз, не подменяя выбор пользователя.
      if (key === next && (!current || Date.now() - calculatedAt < 29 * 60 * 1000)) {
        checkWarehouse?.();
        return state;
      }
      key = next;
      ticket.disabled = !active;
      clearTimeout(timer);
      pending?.abort();
      pending = null;
      if (!active || field('addr')?.value !== 'new' && field('addr_edit')?.value === '0') closeSuggestions();
      if (place) {
        if (!calendar && lastAddress && lastAddress !== place) selected = '';
        lastAddress = place;
      }
      if (!active || !place) reset('Укажите населённый пункт и дом. Если есть улица, добавьте её название.', 'По адресу');
      else if (!goods && !awaitingPrice) reset('Добавьте товары для расчёта доставки.', 'Нет товаров');
      else {
        reset('Рассчитываем стоимость и даты доставки…', 'Расчёт…');
        timer = setTimeout(async () => {
          const job = pending = new AbortController();
          const result = localQuote?await localQuote({...addr,goods},job):await post('quote', { ...addr, goods }, job);
          if (pending !== job) return;
          pending = null;
          showQuote(result, goods);
          refresh();
        }, 450);
      }
      return state;
    }

    function reload() {
      key = null;
      refresh();
    }
    retry.addEventListener('click', reload);
    function onVisibility() {
      if (!document.hidden && !form.inert && !form.dataset.sent) refresh();
    }
    document.addEventListener('visibilitychange', onVisibility);
    for (const input of [city, street]) {
      input.addEventListener('input', refresh);
      input.addEventListener('change', refresh);
    }
    return { sync, reload, selectedDate: () => selected,
      destroy() {
        document.removeEventListener('visibilitychange', onVisibility);
        clearTimeout(timer);
        pending?.abort();
        pending = null;
        closeSuggestions();
      },
      restoreDate(value) {
        selected = value;
        if (calendar) calendar.value = value;
        lastAddress = key = null;
      },
    };
  };
})();
