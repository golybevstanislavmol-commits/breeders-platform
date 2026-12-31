'use strict';
// Данные остаются на сервере. На общем компьютере следующий сотрудник
// не должен увидеть чужой черновик через хранилище браузера.
window.deskDraft = function ({form, el, field, cart, lineSeries, calculator, addressFields, renderCart, show, request, path, end}) {
  const panel = el('draft');
  const status = panel.querySelector('b');
  const remove = panel.querySelector('button');
  const sessionOnly = form.hasAttribute('data-trial-edit');
  const labels = {
    orderWarehouse:'Склад заказа', name:'Покупатель', phone:'Телефон', contact:'Способ связи', method:'Получение', point:'Пункт',
    ...(!el('kennels').disabled && {kennel_names:'Название питомника'}),
    city:'Населённый пункт', street:'Улица и дом', flat:'Квартира', entrance:'Подъезд', floor:'Этаж',
    intercom:'Домофон', addr_note:'Для курьера', date:'Дата', slot:'Время', who:'Другой получатель',
    r_name:'Имя получателя', r_phone:'Телефон получателя', payment:'Оплата', comment:'Комментарий',
    onec_comment:'Комментарий к заказу в 1С', onec_delivery:'Дополнительная информация по доставке в 1С',
    ...(sessionOnly && {order_manager:'Менеджер 1С'}),
  };
  const time = stamp => new Date(stamp).toLocaleString('ru-RU', {
    day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow',
  })+' МСК';
  let lease, writer, baseWriter, confirmed, timer, sending, seq = 0, conflict = false, uncertain = false, lastSent = 0;

  function message(text,warning=false) {
    const summary = el('draft-summary');
    if (summary) {
      summary.hidden = false;
      summary.textContent = text;
      summary.classList.toggle('df-warning',warning);
    }
    status.textContent = text;
    panel.classList.toggle('is-warning',warning);
  }
  function snapshot() {
    const fields = {};
    for (const key of Object.keys(labels)) {
      const input = field(key);
      if (!input) continue;
      if (key === 'date' && calculator) continue;
      if (key === 'point' || key === 'method') fields[key] = form.querySelector('input[name="'+key+'"]:checked')?.value || '';
      else fields[key] = key === 'who' ? (input.checked ? 'other' : 'me') : input.value;
    }
    Object.assign(fields,addressFields?.read());
    if (calculator) fields.date = calculator.selectedDate() || '';
    fields.recalculate = el('recalculate')?.checked ? '1' : '0';
    fields.query = el('product').value;
    const lines = [...cart.values()].map(({p,qty,name,price,previousPrice,customPrice,seriesChoice}) => p
      ? {id:p.id,sku:p.sku || '',price:+p.price,qty,previousPrice,customPrice,seriesChoice:lineSeries(seriesChoice)}
      : {name:(name || '').slice(0,500),qty,price:+price || 0});
    if (sessionOnly) {
      const manager=fields.order_manager;
      delete fields.order_manager;
      return JSON.stringify({fields,lines,manager,address:el('full-address')?.value});
    }
    return JSON.stringify({fields,lines});
  }

  function restore({fields,lines,savedAt,address}) {
    let unavailable = false, paymentUnavailable = false;
    for (const key of Object.keys(labels)) {
      const input = field(key);
      if (!input || fields[key] == null || (calculator && key === 'date')) continue;
      if (key === 'point' || key === 'method') {
        for (const radio of form.querySelectorAll('input[name="'+key+'"]')) radio.checked = radio.value === fields[key];
      } else if (key === 'who') input.checked = fields.who === 'other';
      else {
        input.value = fields[key];
        if (key === 'payment' && !input.value) {
          // Не отправляем старый способ оплаты и не подставляем его в инструкцию курьеру.
          const placeholder = new Option('Выберите способ оплаты', '', false, true);
          placeholder.disabled = true;
          input.add(placeholder, 0);
          paymentUnavailable = true;
        } else if (input.tagName === 'SELECT' && input.value !== fields[key]) {
          // Не заменяем устаревшую дату на «как можно скорее» без подтверждения.
          input.add(new Option('Недоступно · выберите заново',fields[key],false,true));
          input.setCustomValidity('Выберите доступный вариант.');
          input.addEventListener('change',()=>input.setCustomValidity(''),{once:true});
          unavailable = true;
        }
      }
    }
    show('other',!!field('who')?.checked);
    if (sessionOnly) {
      field('r_phone')?.dispatchEvent(new Event('input'));
      const full=el('full-address');
      if (address && full) {
        full.value=address;
        full.setCustomValidity('Нажмите «Разобрать» или очистите строку.');
      }
    }
    addressFields?.load();
    if (el('recalculate')) el('recalculate').checked = fields.recalculate === '1';
    if (calculator) calculator.restoreDate(fields.date || '');
    cart.clear();
    for (const line of lines) cart.set(line.p?.id ?? Symbol(),line);
    renderCart();
    if (fields.query) {
      el('product').value = fields.query;
      el('product').dispatchEvent(new Event('input'));
    }
    message('Черновик восстановлен · '+time(savedAt)+(paymentUnavailable?' · Выберите способ оплаты.':'')+
      (unavailable?' · Проверьте дату и условия доставки.':''),unavailable || paymentUnavailable);
  }

  function compare({fields,lines,savedAt}) {
    conflict = true;
    form.querySelector('.df-main').inert = true;
    message('Заказ или условия оформления изменились. Черновик от '+time(savedAt)+' не применён.',true);
    panel.querySelector('small').textContent = 'Ниже открыт актуальный заказ. Сверьте данные и удалите старый черновик, чтобы начать новую правку.';
    if (!fields) return;
    const details = panel.querySelector('details');
    details.hidden = false;
    const add = text => {
      const row = document.createElement('div');
      row.textContent = text;
      details.append(row);
    };
    for (const {p,name,qty,customPrice,seriesChoice} of lines) add([p?.name||name,p?.pack,p?.sku,qty+' шт.',
      customPrice && customPrice+' ₽ за шт.',
      seriesChoice?.map(s=>(s.label || 'Серия')+' · '+s.packs+' шт.').join(', ')].filter(Boolean).join(' · '));
    for (const [key,label] of Object.entries(labels)) {
      const value = fields[key];
      if (!value || key === 'point' || key === 'who') continue;
      const option = [...(field(key)?.options||[])].find(o=>o.value===value);
      add(label+' · '+(option?.textContent || ({pickup:'Самовывоз',courier:'Курьером'})[value] || value));
    }
  }

  function params(op,key) {
    if (sessionOnly) return new URLSearchParams({token:field('token').value,op,key,
      version:panel.dataset.version,revision:panel.dataset.revision});
    return new URLSearchParams({token:field('token').value,op,lease:key,version:field('version').value,revision:field('revision').value});
  }
  function attach(body,data) {
    body.set('draft',data);
    body.set('seq',++seq);
  }
  function schedule(delay) {
    if (!lease || conflict || timer || sending) return;
    // Первую правку после паузы отправляем сразу. При наборе текста
    // объединяем промежуточные изменения в один запрос за 600 мс.
    const wait = delay ?? (600 - (Date.now() - lastSent));
    if (wait <= 0) queueMicrotask(flush);
    else timer = setTimeout(flush,wait);
  }
  async function flush(urgent=false) {
    clearTimeout(timer);
    timer = null;
    if (!lease || conflict || (sending && !urgent)) return;
    const data = snapshot();
    if (sending ? sending.data === data : confirmed === data && !uncertain) return;
    const job = sending = {data};
    lastSent = Date.now();
    const body = params('draft',lease);
    attach(body,data);
    if(sessionOnly&&urgent)body.set('final','1');
    remove.hidden = false;
    message('Сохраняем черновик…');
    const controller = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),10000);
    try {
      const result = await request(path,{method:'POST',body,signal:controller.signal,keepalive:body.toString().length<30000});
      if (sending !== job) return;
      confirmed = data;
      uncertain = false;
      if (confirmed === snapshot()) message('Черновик сохранён · '+time(result.savedAt));
    } catch (err) {
      if (sending !== job) return;
      uncertain = true;
      if (err.lockLost && !form.inert) return end(err.message,err.canResume);
      message('Черновик не сохранён. Оставьте вкладку открытой, повторяем попытку…',true);
    } finally {
      clearTimeout(timeout);
      if (sending === job) {
        sending = null;
        if (uncertain || confirmed !== snapshot()) schedule(uncertain ? 4000 : 500);
      }
    }
  }
  const changed = () => schedule();
  for (const type of ['input','change']) form.addEventListener(type,changed);
  // При быстром закрытии последний ввод может ещё ждать таймера или ответа.
  // Отправляем его до pagehide, не запрашивая подтверждения выхода у браузера.
  const flushLast = () => flush(true);
  window.addEventListener('online',flushLast);
  window.addEventListener('beforeunload',flushLast);
  return {
    changed,flushLast,remove,
    async discard() {
      await request(path,{method:'POST',body:params('discard',lease)});
    },
    // Состав уже есть в теле отправки. Запоминаем остальные поля формы,
    // даже если менеджер нажал сохранить до очередного автосохранения.
    attachForSave(body) {
      attach(body,JSON.stringify({fields:JSON.parse(snapshot()).fields}));
    },
    get blocked() { return conflict; },
    resume(body) {
      if (writer) body.set('writer',writer);
      if (baseWriter) body.set('baseWriter',baseWriter);
    },
    open(data,restarting) {
      if (!restarting) {
        const d = data.draft;
        if (d) {
          remove.hidden = false;
          if (d.stale) compare(d);
          else restore(d);
        }
        confirmed = snapshot();
        baseWriter = d?.writer;
      } else baseWriter = data.baseWriter;
      writer = data.writer;
      lease = data.lease;
      if (restarting) schedule();
    },
    release(key) {
      const body = params('release',key);
      if (lease === key && !conflict) {
        const data = snapshot();
        if (sending || uncertain || confirmed !== data) attach(body,data);
      }
      return body;
    },
    close() {
      if (sending) uncertain = true;
      clearTimeout(timer);
      timer = sending = lease = null;
    },
  };
};
