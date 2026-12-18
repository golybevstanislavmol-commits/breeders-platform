(() => {
  'use strict';
  const form = document.querySelector('form.df');
  if (!form) return;
  const { base, client, delivery, free } = form.dataset;
  const field = name => form.elements.namedItem(name);
  const el = id => form.querySelector('#df-' + id);
  const submit = form.querySelector('.df-submit');
  const cart = new Map();
  const repeat = field('repeat_id');
  const dynamic = !!form.querySelector('[data-delivery-checkout]');
  const addressFields = window.checkoutAddress?.(form);
  const calculator = dynamic && window.deliveryCheckout?.(form, totals, addressFields);
  const money = n => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
  const node = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  function button(label, fn, cls = 'df-link') {
    const btn = node('button', cls, label);
    btn.type = 'button';
    btn.addEventListener('click', fn);
    return btn;
  }
  function show(id, visible) {
    const n = el(id);
    if (!n) return;
    n.hidden = !visible;
    if (n.tagName === 'FIELDSET') n.disabled = !visible;
  }
  function error(message, target) {
    el('error').textContent = message;
    show('error', !!message);
    if (target) {
      target.setCustomValidity(message);
      target.reportValidity();
      target.setCustomValidity('');
    }
  }

  async function request(url, options) {
    const response = await fetch(base + url, { ...options, headers: { Accept: 'application/json' } });
    if (response.redirected || response.status === 401) throw Error('Сеанс завершён. Войдите снова.');
    const data = await response.json();
    if (data.error || !response.ok) throw Error(data.error || 'Запрос не выполнен.');
    return data;
  }
  function search(input, results, isClient, render) {
    let timer, controller;
    function clear() {
      clearTimeout(timer);
      controller?.abort();
      results.replaceChildren();
    }
    input.addEventListener('input', () => {
      clear();
      const q = input.value.trim();
      if (!q) return;
      if (q.length < 2) {
        results.textContent = 'Введите хотя бы два символа';
        return;
      }
      timer = setTimeout(async () => {
        controller = new AbortController();
        const { signal } = controller;
        results.textContent = 'Ищем…';
        try {
          const { items } = isClient
            ? await request('/clients', { signal, method: 'POST', body: new URLSearchParams({ q, token: field('token').value }) })
            : await request('/products?q=' + encodeURIComponent(q), { signal });
          if (signal.aborted) return;
          results.replaceChildren(...items.map(render));
          if (!items.length) results.textContent = isClient ? 'Среди доступных клиентов совпадений нет.' : 'Товары не найдены';
        } catch (e) {
          if (!signal.aborted) results.textContent = e instanceof TypeError ? 'Проверьте соединение и повторите поиск.' : e.message;
        }
      }, 250);
    });
    input.addEventListener('keydown', e => {
      if (e.key === 'Escape') clear();
    });
    return () => { input.value = ''; clear(); };
  }

  const clientText = c => [c.name && c.phone, c.kennel, c.city,
    c.subject === 'new' ? '' : c.subject.startsWith('c') ? 'Архив' : c.guest ? 'Без кабинета' : 'Есть кабинет',
    c.stopped && 'Не связываться'].filter(Boolean).join(' · ');
  function selectClient(c) {
    clearClients();
    error('');
    const fresh = c?.subject === 'new';
    field('subject').value = c?.subject || '';
    show('find', !c);
    show('selected', !!c);
    show('new', fresh);
    show('missing', !!c && !fresh && !c.name?.trim());
    el('selected').querySelector('.df-info').replaceChildren(
      node('b', '', c?.name || c?.phone), node('small', '', c && clientText(c)));
    if (c && !fresh && !repeat) {
      const orders=node('a','df-history','Выбрать прошлый заказ');
      orders.href=base+'?view=all&subject='+encodeURIComponent(c.subject);
      el('selected').querySelector('.df-info').append(orders);
    }
    if (field('city') && !field('city').value) {
      field('city').value = c?.city || '';
      addressFields?.load();
    }
    if (fresh) field('name').focus();
    totals();
  }
  const clearClients = search(el('client'), el('clients'), true, c => {
    const btn = button('', () => selectClient(c), 'df-match');
    btn.append(node('b', '', c.name || c.phone), node('small', '', clientText(c)));
    return btn;
  });
  el('change')?.addEventListener('click', () => {
    // Адрес и контакты прошлого покупателя не должны попасть в чужой заказ.
    for (const n of form.querySelectorAll('fieldset input, fieldset select, textarea')) {
      if (n.tagName === 'SELECT') n.selectedIndex = 0;
      else if (n.type === 'checkbox') n.checked = false;
      else n.value = '';
    }
    field('who').checked = false;
    show('other', false);
    selectClient(null);
    el('client').focus();
  });
  el('create').addEventListener('click', () => {
    const q = el('client').value.trim();
    if (/^[+0-9() -]+$/.test(q)) field('phone').value = q.slice(0, 30);
    selectClient({ subject: 'new', name: 'Новый клиент' });
  });

  function product(p) {
    const info = node('div', 'df-info');
    const name=p.brand && !p.name.toLowerCase().startsWith(p.brand.toLowerCase()) ? p.brand+' · '+p.name : p.name;
    info.append(node('b', '', name), node('small', '',
      [p.pack, p.sku && 'Арт. ' + p.sku, money(+p.price)].filter(Boolean).join(' · ')));
    const stock = Object.entries(p.store_stock || {}).map(([warehouse, n]) => {
      const city = ({ Варшавка: 'Москва', СПБ: 'Санкт-Петербург' })[warehouse] || warehouse;
      return city + ' ' + n;
    });
    if (stock.length) info.append(node('small', 'df-stock', stock.join(' · ')));
    else if (p.stock != null) info.append(node('small', 'df-stock', 'Доступно ' + p.stock + ' шт.'));
    const row = node('div', 'df-row df-item');
    if (typeof p.image === 'string' && /^(https?:\/\/|\/[^/])/i.test(p.image)) {
      const img = node('img');
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => img.remove());
      img.src = p.image;
      row.append(img);
    }
    row.append(info);
    return row;
  }
  const maxQty = 999;
  const clearProducts = search(el('product'), el('products'), false, p => {
    const row = product(p);
    const add = button('+ Добавить', () => {
      const qty = (cart.get(p.id)?.qty || 0) + 1;
      if (qty > maxQty) return error('В одной строке до ' + maxQty + ' шт.', el('product'));
      cart.set(p.id, { ...cart.get(p.id), p, qty });
      clearProducts();
      renderCart();
      el('product').focus({ preventScroll: true });
    });
    row.append(add);
    return row;
  });

  function renderCart() {
    error('');
    const list = el('cart');
    list.replaceChildren();
    if (!cart.size) list.append(node('small', '', 'Найдите товар, чтобы добавить его в заказ.'));
    for (const [id, line] of cart) {
      const { p } = line;
      const remove = button('Удалить', () => { cart.delete(id); renderCart(); }, 'df-delete');
      if (!p) {
        const row = node('div', 'df-item df-unavailable');
        const info = node('div', 'df-info');
        info.append(node('b', '', line.name || p?.name || 'Товар из прошлого заказа'),
          node('small', '', ['Количество ' + line.qty, line.price != null && 'Ранее ' + money(+line.price) + ' за шт.'].filter(Boolean).join(' · ')),
          node('small', 'df-warning', 'Товар недоступен для повтора. Удалите его из нового заказа.'));
        row.append(info, remove);
        list.append(row);
        continue;
      }
      const row = product(p);
      if (line.price != null && +line.price !== +p.price) {
        row.querySelector('.df-info').append(node('small', 'df-change-price',
          'Цена за шт. изменилась с ' + money(+line.price) + ' до ' + money(+p.price)));
      }
      const shortage = node('small', 'df-warning', 'Уменьшите количество до ' + maxQty + ' шт. или удалите товар.');
      row.querySelector('.df-info').append(shortage);
      const controls = node('div', 'df-controls');
      const amount = node('b', 'df-line-total');
      const qty = node('input');
      qty.type = 'number';
      qty.inputMode = 'numeric';
      qty.min = 1;
      qty.max = maxQty;
      qty.required = true;
      qty.value = line.qty;
      qty.setAttribute('aria-label', 'Количество — ' + p.name);
      const minus = button('−', () => adjust(-1));
      const plus = button('+', () => adjust(1));
      function adjust(delta) {
        qty.value = Math.max(1, Math.min(maxQty, line.qty + delta));
        update();
        totals();
      }
      function update() {
        line.qty = qty.valueAsNumber || 0;
        shortage.hidden = !qty.validity.rangeOverflow;
        qty.setAttribute('aria-invalid', String(!qty.validity.valid));
        minus.disabled = line.qty <= 1;
        plus.disabled = line.qty >= maxQty;
        amount.textContent = qty.validity.valid ? money(line.qty * p.price) : '—';
      }
      qty.addEventListener('input', () => { update(); totals(); });
      controls.append(minus, qty, plus, amount, remove);
      row.append(controls);
      list.append(row);
      update();
    }
    totals();
  }

  function totals() {
    const pickup = field('method').value === 'pickup';
    show('pickup', pickup);
    show('courier', !pickup);
    let count = 0, cents = 0, blocked = false;
    for (const { p, qty } of cart.values()) {
      if (!p || !Number.isInteger(qty) || qty < 1 || qty > maxQty) {
        blocked = true;
        continue;
      }
      count += qty;
      cents += Math.round(+p.price * 100) * qty;
    }
    if (repeat) {
      show('blocked', blocked);
      el('blocked').textContent = blocked ? 'В сумму вошли только доступные позиции. Удалите недоступные товары и проверьте количество.' : '';
      submit.disabled = blocked;
    }
    const goods = cents / 100;
    const calc = calculator && calculator.sync(!pickup, blocked ? 0 : goods);
    const routed = dynamic && !pickup;
    const fee = routed ? calc?.price ?? null : pickup || (free !== '' && goods >= +free) ? 0 : delivery === '' ? null : +delivery;
    if (dynamic) submit.disabled = form.inert || blocked || (routed && !calc?.ready);
    el('buyer').textContent = field('subject').value === 'new' ? field('name').value || 'Новый клиент'
      : field('buyer_name').value || el('selected').querySelector('b')?.textContent || 'Покупатель не выбран';
    el('count').textContent = 'Товары · ' + count + ' шт.';
    el('cost').textContent = money(goods);
    el('method').textContent = pickup ? 'Самовывоз' : 'Доставка';
    el('fee').textContent = routed ? calc?.caption || 'Обновите страницу' : fee == null ? 'Уточнить' : fee ? money(fee) : 'Бесплатно';
    el('caption').textContent = blocked ? 'Промежуточно' : fee == null ? 'Без доставки' : 'Итого';
    el('amount').textContent = money((cents + Math.round((fee || 0) * 100)) / 100);
    return fee;
  }
  form.addEventListener('input', e => {
    error('');
    if (e.target.name === 'who') show('other', field('who').checked);
    if (['method', 'name', 'buyer_name'].includes(e.target.name)) totals();
  });
  if (dynamic) form.addEventListener('change', e => {
    if (e.target.name === 'method') totals();
  });
  form.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault();
  });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (submit.disabled) return;
    if (!field('subject').value) return error('Выберите покупателя или добавьте нового.', el('client'));
    if (!cart.size) return error('Добавьте хотя бы один товар.', el('product'));
    error('');
    const fee = totals();
    if (submit.disabled) return;
    const body = new URLSearchParams(new FormData(form));
    if (body.has('buyer_name')) {
      body.set('name', body.get('buyer_name'));
      body.delete('buyer_name');
    }
    body.set('expected_delivery', fee == null ? '' : String(fee));
    body.set('who', field('who').checked ? 'other' : 'me');
    body.set('lines', JSON.stringify([...cart.values()].map(({ p, qty }) => ({ id: p.id, qty, price: +p.price }))));
    submit.disabled = true;
    form.inert = true;
    submit.textContent = 'Создаём заказ…';
    try {
      const { url } = await request('/new', { method: 'POST', body });
      if (!url || new URL(url, location.href).origin !== location.origin) throw Error('Не удалось открыть заказ. Проверьте список заказов.');
      location.assign(url);
    } catch (err) {
      form.inert = false;
      submit.disabled = false;
      submit.textContent = 'Создать заказ';
      if (calculator && /доставк|рейс/i.test(err.message)) calculator.reload();
      error(err instanceof TypeError || err instanceof SyntaxError
        ? 'Нет ответа от сервера. Проверьте список заказов перед повторной отправкой.' : err.message);
    }
  });
  selectClient(JSON.parse(client));
  if (repeat) {
    for (const line of JSON.parse(repeat.dataset.lines)) {
      // Несопоставленные строки не имеют идентификатора товара и удаляются по отдельности.
      cart.set(line.p?.id ?? Symbol(), line);
    }
  }
  submit.disabled = false;
  renderCart();
})();
