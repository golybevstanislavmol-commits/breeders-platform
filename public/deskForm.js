(() => {
  'use strict';
  const form = document.querySelector('form.df');
  if (!form) return;
  const { base, client, delivery, free } = form.dataset;
  const shadow=form.hasAttribute('data-shadow');
  const trialEdit=shadow&&form.hasAttribute('data-trial-edit');
  let awaitingApproval=false;
  const pendingBuyer=()=>shadow&&awaitingApproval;
  const field = name => form.elements.namedItem(name);
  const phoneFields = shadow ? window.deskPhone.mount(form) : null;
  const el = id => form.querySelector('#df-' + id);
  const pickerDialog = el('picker');
  const filterDialog = document.getElementById('df-filters');
  const lotsDialog = document.getElementById('df-lots');
  const submit = form.querySelector('.df-submit');
  const submitText = submit.textContent;
  const stores = JSON.parse(form.dataset.stores);
  const orderWarehouse=field('orderWarehouse');
  orderWarehouse.addEventListener('change',()=>loyalty ? loyalty.refresh() : totals());
  form.addEventListener('change',e=>{
    if(['method','payment','point','date','slot'].includes(e.target.name))totals();
  });
  let retryBody = null;
  const cart = new Map();
  const lineSeries = choice => choice?.map(({key, packs}) => ({key, packs})) ?? null;
  const repeat = field('repeat_id');
  const edit = field('version');
  const savedOffer = JSON.parse(edit?.dataset.offer || 'null');
  if (savedOffer) {
    orderWarehouse.disabled = true;
    el('picker-open').hidden = true;
  }
  let lock;
  let sessionDraft;
  const spent = Number(edit?.dataset.points) || 0;
  const initialLines = JSON.parse((edit || repeat)?.dataset.lines || '[]');
  const agreed = new Map(trialEdit ? initialLines.filter(l => l.p && l.agreedPrice).map(l => [l.p.id,l]) : []);
  const savedProducts = new Map(edit ? initialLines.filter(l => l.p).map(({p,qty}) => [p.id, {...p,qty}]) : []);
  const dynamic = !!form.querySelector('[data-delivery-checkout]');
  const addressFields = window.checkoutAddress?.(form);
  const oneLine = window.deskAddress?.(form,addressFields,()=>{markAddress();error('');totals()});
  let clearAddressStatus;
  // The isolated desk uses the same combobox and address parser. No live
  // delivery calculation or checkout ticket may be requested from the shop.
  if(shadow&&oneLine&&window.deliveryAddress){
    const {suggestions,toHouse}=window.deliveryAddress;
    const city=field('city'),street=field('street');
    const status=document.createElement('small');
    status.setAttribute('role','status');
    status.hidden=true;
    el('address-result').after(status);
    const offline=value=>{
      status.hidden=!value;
      status.textContent=value?'Яндекс временно недоступен. Можно выбрать адрес клиента или ввести его вручную.':'';
    };
    clearAddressStatus=()=>offline(false);
    suggestions(city,street,()=>{markAddress();error('');totals()},addressFields,oneLine,{
      async search(input,signal){
        const parts=input===oneLine.input?{city:'',street:toHouse(input.value)}:{
          city:toHouse(addressFields.read().city),street:input===city?'':toHouse(street.value)
        };
        const body=new URLSearchParams({...parts,token:field('token').value});
        const found=new Map();
        const add=a=>{
          const city=toHouse(a.city),street=toHouse(a.street),label=[city,street].filter(Boolean).join(', ');
          if(city&&!found.has(label))found.set(label,{city,street,label,hasHouse:a.hasHouse});
        };
        const terms=[parts.city,parts.street].join(' ').toLowerCase().split(/[,.\s]+/).filter(Boolean);
        for(const {address} of addressRows)if(terms.every(t=>[address.city,address.street].join(' ').toLowerCase().includes(t)))add(address);
        try{
          const r=await request('/addresses/suggest',{method:'POST',body,signal});
          if(!signal.aborted&&r.offline!=null)offline(r.offline);
          for(const a of r.choices)add(a);
        }catch{if(!signal.aborted)offline(true)}
        return {suggestions:[...found.values()].slice(0,8)};
      }
    });
  }
  const calculator = dynamic && window.deliveryCheckout?.(form, totals, addressFields, oneLine,
    shadow?async(data,job)=>{
      const body=new URLSearchParams({...data,token:field('token').value});
      try{return await request('/quote',{method:'POST',body,signal:job.signal})}
      catch{return {error:'Условия доставки недоступны. Обновите расчёт.'}}
    }:undefined);
  const money = n => n.toLocaleString('ru-RU', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 }) + ' ₽';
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

  // На телефоне клавиатура может перекрыть нижнюю часть окна даже при 100dvh.
  function sizePicker() {
    const viewport = window.visualViewport;
    if (!viewport || (!pickerDialog.open && !lotsDialog.open)) return;
    const height = viewport.scale === 1 && viewport.height < innerHeight ? viewport.height + 'px' : '';
    for (const dialog of [pickerDialog, filterDialog, lotsDialog]) dialog.style.setProperty('--picker-height', height);
  }
  window.visualViewport?.addEventListener('resize', sizePicker);
  function closePicker() {
    lotsDialog.close();
    filterDialog.close();
    pickerDialog.close();
  }

  function accessLost(status) {
    closePicker();
    lock?.end();
    sessionDraft?.close();
    const notice = node('section', 'df-box');
    const link = node('a', '', status === 401 ? 'Войти снова' : 'К доступным заказам');
    link.href = status === 401 ? '/login' : base;
    notice.append(node('b', '', status === 401 ? 'Сеанс завершён.' : 'Доступ к форме изменился. Проверьте назначение клиента.'), link);
    form.replaceWith(notice);
    link.focus();
  }

  async function request(url, options) {
    const response = await fetch(base + url, { ...options, headers: { Accept: 'application/json' } });
    if (options.signal?.aborted) throw options.signal.reason;
    if (response.redirected || [401, 403, 404].includes(response.status)) {
      accessLost(response.redirected ? 401 : response.status);
      throw Error('Форма недоступна.');
    }
    const data = await response.json();
    if (data.error || !response.ok) throw Object.assign(Error(data.error || 'Запрос не выполнен.'), {
      status: response.status, productChange: data.productChange, seriesNotice: data.seriesNotice,
      lockLost: data.lockLost, canResume: data.canResume, phoneConflict: data.phoneConflict,
    });
    return data;
  }

  function sessionAutosave() {
    const panel=el('draft');
    const end=message=>{
      draft.close();
      draft.remove.hidden=true;
      panel.classList.add('is-warning');
      panel.querySelector('b').textContent=message;
      panel.querySelector('small').hidden=true;
    };
    const draft=window.deskDraft({form,el,field:name=>field(name==='name'?'buyer_name':name),
      cart,lineSeries,calculator,addressFields,renderCart,show,request,path:'/edit-draft',end});
    draft.open({lease:field('key').value,draft:JSON.parse(panel.dataset.snapshot)});
    delete panel.dataset.snapshot;
    draft.remove.addEventListener('click',async()=>{
      if (!confirm('Удалить несохранённые правки и открыть исходный заказ?')) return;
      form.inert=true;
      try {
        await draft.discard();
        draft.close();
        location.reload();
      } catch (err) {
        form.inert=false;
        if (err.lockLost) end(err.message);
        else error('Не удалось удалить черновик. Попробуйте ещё раз.');
        totals();
      }
    });
    document.addEventListener('visibilitychange',()=>{if(document.hidden)draft.flushLast()});
    // Never expose the previous user's form via the back/forward cache.
    window.addEventListener('pagehide',()=>{draft.flushLast();form.hidden=true});
    window.addEventListener('pageshow',event=>{if(event.persisted)location.reload()});
    return draft;
  }

  // Ключ действителен только в этой вкладке. В другую вкладку с тем же URL
  // или в восстановленную страницу из кэша право на запись не переходит.
  function editLock() {
    const notice = document.getElementById('df-lock');
    const path = form.getAttribute('action').slice(base.length).replace(/\/edit$/, '/lock');
    const token = field('token').value;
    const expired = 'Время редактирования истекло. Ваши правки остались в этой вкладке.';
    const restart = notice.querySelector('.df-resume');
    const compare = notice.querySelector('a');
    let previousLease, previousFocus;
    let lease, expires, timer, pending = false, saving = false, leaving = false, closed = false;
    const idle = notice.querySelector('.df-idle');
    const countdown = idle.querySelector('[role=timer]');
    const draft = window.deskDraft({form, el, field, cart, lineSeries, calculator, addressFields, renderCart, show, request, path, end});
    let firstOpen = true, attempts = 0;
    // Ушедшая страница оставляет в этой вкладке только одноразовый ключ
    // завершения. До pagehide даже дубликат вкладки не может его получить.
    const releaseKey = 'desk:closed:' + base + path;
    let departed;
    try {
      departed = sessionStorage.getItem(releaseKey);
      sessionStorage.removeItem(releaseKey);
    } catch { /* Хранилище отключено. Остаются beacon и срок блокировки. */ }
    let lastAction, reportedAction, warnAfter, idleLimit, idleTimer, renewAgain = false;

    function hideIdle() {
      clearTimeout(idleTimer);
      idle.hidden = true;
      notice.classList.remove('is-idle');
    }
    // Считаем от последнего действия. Браузер может приостанавливать таймеры в фоне.
    function checkIdle() {
      if (!lease || closed || saving || leaving) return;
      clearTimeout(idleTimer);
      const elapsed = Date.now() - lastAction;
      const remaining = idleLimit - elapsed;
      if (remaining <= 0) return end('Блокировка снята из-за бездействия. Ваши правки остались в этой вкладке.', true);
      if (elapsed < warnAfter) {
        idleTimer = setTimeout(checkIdle, warnAfter - elapsed);
        return;
      }
      const seconds = Math.ceil(remaining / 1000);
      // Предупреждение о снятии блокировки находится в самой форме.
      if (idle.hidden) closePicker();
      countdown.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      idle.hidden = false;
      notice.classList.add('is-idle');
      idleTimer = setTimeout(checkIdle, remaining % 1000 || 1000);
    }
    function activity(event) {
      if (!lease || closed || saving || leaving || document.hidden || !event.isTrusted) return;
      const now = Date.now();
      if (now - lastAction >= idleLimit) return checkIdle();
      if (now >= expires) return end(expired, true);
      const resume = !idle.hidden || now - lastAction >= warnAfter;
      lastAction = now;
      if (resume) {
        hideIdle();
        checkIdle();
        // Сразу продлеваем короткий остаток, даже если предыдущий запрос ещё в пути.
        if (pending) renewAgain = true;
        else refresh();
      }
    }
    // Учитываем жест прокрутки, чтобы сдвиг страницы самим интерфейсом
    // (например, появление предупреждения) не продлевал блокировку.
    for (const type of ['input', 'keydown', 'click', 'wheel', 'touchmove']) {
      document.addEventListener(type, activity, {capture:true, passive:true});
    }

    function status(message, warning = false) {
      const label = notice.querySelector('span');
      if (label.textContent !== message) label.textContent = message;
      notice.classList.toggle('is-warning', warning);
      compare.hidden = !warning;
    }
    function release(key) {
      const body = draft.release(key);
      if (!navigator.sendBeacon?.(base + path, body)) {
        fetch(base + path, { method: 'POST', body, keepalive: true }).catch(() => {});
      }
    }
    function end(message, canResume = false) {
      if (closed && message) return;
      closePicker();
      closed = true;
      saving = false;
      renewAgain = false;
      clearTimeout(timer);
      hideIdle();
      if (form.contains(document.activeElement)) previousFocus = document.activeElement;
      form.inert = true;
      submit.disabled = true;
      submit.textContent = submitText;
      restart.hidden = !canResume;
      restart.disabled = pending;
      if (message) {
        status(message, true);
        compare.target = '_blank';
        compare.rel = 'noopener';
        compare.textContent = 'Сверить в новой вкладке';
      } else notice.remove();
      if (lease) {
        previousLease = lease;
        lease = null;
        release(previousLease);
      }
      draft.close();
    }
    // Возвращаем доступ к тому же черновику только после явного нажатия.
    // Само появление связи или возврат на вкладку не занимают заказ снова.
    restart.addEventListener('click', () => {
      if (!closed || pending || leaving || restart.hidden) return;
      closed = false;
      restart.disabled = true;
      status('Проверяем, свободен ли заказ и сохранилась ли его версия…', true);
      refresh(firstOpen ? 'retry' : 'resume');
    });

    draft.remove.addEventListener('click', async () => {
      if (!lease || saving || closed || leaving || retryBody ||
          !confirm('Удалить ваш черновик и открыть сохранённый заказ? Введённые правки будут потеряны.')) return;
      saving = form.inert = true;
      clearTimeout(timer);
      hideIdle();
      const body = new URLSearchParams({token,op:'discard',lease,version:edit.value});
      try {
        await request(path,{method:'POST',body,signal:AbortSignal.timeout(10000)});
        draft.close();
        lease = null;
        location.reload();
      } catch (err) {
        if (closed) return;
        if (err.lockLost) return end(err.message,err.canResume);
        saving = form.inert = false;
        error('Не удалось подтвердить удаление. Проверьте соединение и повторите попытку.');
        checkIdle();
        refresh();
      }
    });

    // При явном выходе сначала снимаем блокировку, иначе карточка успеет
    // загрузиться со старой отметкой. Для закрытия вкладки остаётся pagehide.
    const back = form.querySelector('.df-cancel');
    document.addEventListener('click', async event => {
      const link = event.target.closest('.df-cancel, .ds-nav a, #df-lock a');
      if (!link || link.href !== back.href || link.target || event.defaultPrevented ||
          event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || closed) return;
      event.preventDefault();
      if (leaving || saving) return;
      leaving = true;
      form.inert = true;
      clearTimeout(timer);
      hideIdle();
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1500);
      let dirty = false;
      try {
        if (lease) {
          const body = draft.release(lease);
          dirty = body.has('draft');
          // После финального снимка фоновый таймер не должен выслать ещё один.
          draft.close();
          const result = await fetch(base + path, { method: 'POST', body, signal: controller.signal });
          if (result.ok) lease = null;
          else if (dirty) throw Error();
        }
      } catch {
        if (dirty) {
          leaving = form.inert = false;
          end('Не удалось подтвердить сохранение черновика. Проверьте соединение и продолжите редактирование.',true);
          return;
        }
      } finally {
        clearTimeout(timeout);
      }
      location.assign(link.href);
    });

    async function refresh(mode) {
      if (closed || pending || saving || leaving) return;
      const restarting = mode === 'resume';
      clearTimeout(timer);
      const start = Date.now();
      if (lease && start - lastAction >= idleLimit) return checkIdle();
      if (lease && start >= expires) return end(expired, true);
      pending = true;
      const op = restarting ? 'resume' : lease ? 'renew' : 'acquire';
      const body = new URLSearchParams({ token, version: edit.value, op, revision: field('revision').value });
      if (firstOpen && attempts && departed) body.set('departed',departed);
      if (restarting) {
        draft.resume(body);
        if (previousLease) body.set('lease', previousLease);
      }
      if (lease) body.set('lease', lease);
      const action = lastAction;
      if (lease && action > reportedAction) body.set('activityAgeMs', Math.max(0, start - action));
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), lease ? Math.min(10000, expires - start) : 10000);
      try {
        const data = await request(path, { method: 'POST', body, signal: controller.signal });
        if (closed || leaving) {
          if (data.lease) release(data.lease);
          return;
        }
        if (saving) return;
        expires = start + data.ttl * 1000;
        if (!lease) {
          lease = data.lease;
          if (!lease) return end('Не удалось открыть заказ для редактирования.');
          if (Date.now() >= expires) return end(expired, true);
          warnAfter = (data.warnAfter ?? 300) * 1000;
          idleLimit = (data.idleLimit ?? 420) * 1000;
          lastAction = reportedAction = start;
          checkIdle();
          draft.open(data,restarting);
          productFilters.warehouse();
          firstOpen = false;
          restart.hidden = true;
          compare.removeAttribute('target');
          compare.textContent = 'Вернуться к заказу';
          if (restarting) {
            previousLease = null;
            retryBody = null;
            form.querySelector('.df-main').inert = draft.blocked;
            submit.textContent = submitText;
            show('verify', false);
            error('');
          }
          form.inert = false;
          totals();
        } else reportedAction = action;
        status('Вы редактируете заказ. Коллегам доступен только просмотр.');
        if (restarting && previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
        timer = setTimeout(refresh, 30000);
      } catch (err) {
        if (closed || saving || leaving) return;
        // На перезагрузке даём предыдущей вкладке завершить отправку pagehide.
        if (firstOpen && !lease && err.canResume && attempts++ < 3) {
          timer = setTimeout(refresh, 300 * attempts);
          return;
        }
        if (err.status >= 400 && err.status < 500) return end(err.message, err.canResume);
        if (restarting) return end('Не удалось проверить заказ. Проверьте связь и повторите попытку.', true);
        if (lease && Date.now() >= expires) return end(expired, true);
        status(lease ? 'Не удалось продлить время редактирования. Восстанавливаем связь…'
          : 'Не удалось связаться с сервером. Повторяем попытку…', true);
        timer = setTimeout(refresh, lease ? Math.min(5000, expires - Date.now()) : 5000);
      } finally {
        clearTimeout(timeout);
        pending = false;
        restart.disabled = false;
        if (renewAgain) {
          renewAgain = false;
          refresh();
        }
      }
    }
    window.addEventListener('pagehide', () => {
      if (lease) {
        try { sessionStorage.setItem(releaseKey,lease); } catch { /* Необязательно */ }
      }
      end('Редактирование завершено. Откройте заказ заново.');
    });
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return draft.flushLast();
      checkIdle();
      refresh();
    });
    refresh();
    return {
      end,
      changed: draft.changed,
      get blocked() { return draft.blocked; },
      saved() { draft.close(); lease = null; },
      startSave(body) {
        if (closed || saving || leaving || !lease || draft.blocked) return false;
        if (Date.now() - lastAction >= idleLimit) return checkIdle();
        if (Date.now() >= expires) return end(expired, true);
        saving = true;
        hideIdle();
        clearTimeout(timer);
        body.set('lease', lease);
        if (!body.has('draft') && [...cart.values()].some(line => line.seriesChoice)) draft.attachForSave(body);
        return true;
      },
      resume() {
        saving = false;
        checkIdle();
        refresh();
        return !closed;
      },
    };
  }
  const searchError = e => e instanceof TypeError ? 'Проверьте соединение и повторите поиск.' : e.message;
  const seriesDate = () => field('method').value === 'courier' ? field('date')?.value || '' : '';
  function stockSeries(ids, store, date, signal) {
    const params = new URLSearchParams({ids, store, date});
    if (edit) params.set('order', edit.dataset.order);
    return request('/product-series?' + params, {signal}).then(data=>{
      if(shadow&&!signal.aborted)stamp(data.inventoryAt);
      return data;
    });
  }
  function stamp(at){
    const info=el('stock-info');
    if(!info)return;
    info.textContent=at?'Остатки 1С · '+new Date(at).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',
      day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'})+' мск':'Нет сохранённых остатков. Товары пойдут под обеспечение.';
  }
  if(shadow){
    stamp(el('stock-info')?.dataset.at);
    let next=Date.now()+300000;
    const refresh=()=>{
      if(document.hidden||form.inert||lotsDialog.open||Date.now()<next)return;
      next=Date.now()+300000;
      resetSeries();
      lots.invalidate();
      totals();
    };
    setInterval(refresh,30000);
    document.addEventListener('visibilitychange',refresh);
  }
  function updateStock(item){
    if(!shadow||!Number.isInteger(item?.id))return;
    const p=cart.get(item.id)?.p;
    if(p){p.store_stock=item.store_stock;p.partial=item.partial;}
    for(const badge of form.querySelectorAll(`[data-shadow-stock="${item.id}"] [data-store]`)){
      const store=badge.dataset.store;
      const n=item.store_stock?.[store]??(item.partial||!item.store_stock?null:0);
      const label=stores.find(([id])=>id===store)?.[1]||store;
      badge.textContent=stockText(label,n);
      badge.classList.toggle('df-zero',!n);
    }
  }
  function stockText(label,n){
    return label+(n==null?' · нет данных':n===0&&shadow?' · 0 шт. · Под обеспечение':' '+n+' шт.');
  }
  const lots = window.deskLots({cart, dialog: lotsDialog, form, node, button, stockSeries, totals, sizePicker, stores,updateStock});
  // Сначала отдаём обычный поиск. Чтение партий не задерживает добавление товара.
  let seriesRequest, seriesKey, seriesTimer, seriesFailed, seriesStale;
  function resetSeries(){
    clearTimeout(seriesTimer);
    seriesRequest?.abort();
    seriesRequest=null;
    seriesFailed=false;
    seriesStale=false;
    seriesKey=null;
  }
  function showSeries(box,item,label){
    if(item.unknown){seriesFailed=true;return}
    if(item.noneAvailable)box.textContent=label+' · Нет доступных серий на выбранную дату';
    else box.replaceChildren(...item.series.map(l=>node('div','',label+' · '+l.label+' · '+l.packs+' шт.')));
  }
  function refreshSeries(preview){
    const results=el('products'), store=orderWarehouse.value;
    const date=seriesDate();
    const key=store+'/'+date;
    if(seriesKey!==key){
      resetSeries();
      seriesKey=key;
      for(const box of results.querySelectorAll('.df-series')){
        box.replaceChildren();
        delete box.dataset.loaded;
      }
    }
    const hint=results.querySelector('.df-series-hint');
    if(!hint)return;
    if(!store){
      hint.textContent='Чтобы увидеть доступные серии, выберите склад заказа.';
      return;
    }
    const label=stores.find(([id])=>id===store)?.[1]||store;
    const message=()=>seriesStale?'Остатки и серии не обновлялись больше 10 минут · '+label:
      seriesFailed?'Не все данные о сериях доступны · '+label:'';
    // The warehouse or delivery day may have changed while the page loaded.
    if(shadow&&preview?.store===store&&preview.date===date){
      const items=new Map(preview.items.map(p=>[p.id,p]));
      for(const box of results.querySelectorAll('.df-series:not([data-loaded])')){
        const item=items.get(Number(box.dataset.id));
        if(!item||(item.sku||'')!==box.dataset.sku)continue;
        box.dataset.loaded='1';
        showSeries(box,item,label);
      }
      stamp(preview.inventoryAt);
      if(!seriesRequest)hint.textContent=message();
    }
    if(!pickerDialog.open||seriesRequest||!results.querySelector('.df-series:not([data-loaded])'))return;
    seriesRequest=new AbortController();
    const {signal}=seriesRequest;
    seriesTimer=setTimeout(async()=>{
      const boxes=[...results.querySelectorAll('.df-series:not([data-loaded])')];
      hint.textContent='Проверяем серии · '+label;
      for(let i=0;i<boxes.length;i+=25){
        const batch=boxes.slice(i,i+25);
        for(const box of batch)box.dataset.loaded='1';
        const ids=batch.map(box=>box.dataset.id).join(',');
        try{
          const data=await stockSeries(ids,store,date,signal);
          if(signal.aborted)return;
          if(data.unavailable){seriesFailed=true;continue}
          if(data.stale)seriesStale=true;
          for(const box of batch){
            const item=data.items.find(p=>p.id===Number(box.dataset.id)&&(p.sku||'')===box.dataset.sku);
            if(!item)continue;
            if(shadow)updateStock(item);
            showSeries(box,item,label);
          }
        }catch{
          if(signal.aborted)return;
          seriesFailed=true;
        }
      }
      hint.textContent=message();
      seriesRequest=null;
      refreshSeries();
    },shadow?0:250);
  }
  field('date')?.addEventListener('input',totals);

  function productPath(params) {
    if (shadow) {
      params.set('seriesStore', orderWarehouse.value);
      params.set('seriesDate', seriesDate());
    }
    return '/products?' + params;
  }
  // One page per new form, never shared across accounts or stored on disk.
  // Do not render cards (or request their images) until the picker opens.
  let firstPage;
  function preparePicker(picker) {
    let timer;
    function stop() {
      clearTimeout(timer);
      orderWarehouse.removeEventListener('change', schedule);
    }
    function schedule() {
      clearTimeout(timer);
      if (!orderWarehouse.value) return;
      timer = setTimeout(() => {
        stop();
        if (document.hidden || !form.isConnected || form.inert || pickerDialog.open || !orderWarehouse.value) return;
        picker.sync();
        const path = productPath(picker.params());
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 10000);
        const pending = request(path, {signal:controller.signal, priority:'low'})
          .catch(() => null).finally(() => clearTimeout(timeout));
        firstPage = {path, controller, pending, until:Date.now()+45000};
      }, 500);
    }
    orderWarehouse.addEventListener('change', schedule);
    el('picker-open').addEventListener('click', stop, {once:true});
    schedule();
  }
  async function loadProducts(picker, signal, render) {
    const results = el('products');
    const params = picker.params();
    const load = async () => {
      const path = productPath(params);
      const page = firstPage;
      firstPage = null;
      if (page && page.path === path && Date.now() < page.until) {
        signal.addEventListener('abort', () => page.controller.abort(), {once:true});
        const data = await page.pending;
        if (signal.aborted) throw signal.reason;
        if (data) return data;
      } else page?.controller.abort();
      return request(path, {signal});
    };
    const { items, suggestions = [], total, next, preview } = await load();
    if (signal.aborted) return;

    const summary = node('div', 'df-found');
    summary.setAttribute('role', 'status');
    const smart = suggestions.find(s => s.type === 'smart');
    if (smart) summary.append(node('span', '', smart.label));
    summary.append(node('b', '', items.length ? 'Найдено · ' + (total ?? items.length) : 'Товары не найдены'));
    const hints = node('div', 'df-hints');
    for (const s of suggestions) {
      if (!s.filter && s.type !== 'fix') continue;
      const label = s.type === 'fix' ? 'Возможно, «' + s.label + '»' : s.label;
      const btn = button(label, () => picker.choose(s), 'df-hint');
      if (s.hint) btn.append(node('small', '', s.hint));
      hints.append(btn);
    }
    results.replaceChildren(summary, hints, ...items.map(render));
    if(items.length){
      summary.append(node('span','df-series-hint'));
      refreshSeries(preview);
    }
    results.scrollTop = 0;
    if (next == null) return;

    // У догрузки тот же запрос и сигнал отмены. Новый ввод отменит и её.
    let offset = next;
    const message = node('small', 'df-warning');
    message.setAttribute('role', 'status');
    const more = button('Показать ещё', async () => {
      if (more.hasAttribute('aria-disabled')) return;
      more.setAttribute('aria-disabled', 'true');
      more.textContent = 'Загружаем…';
      message.textContent = '';
      params.set('offset', offset);
      try {
        const page = await load();
        if (signal.aborted) return;
        const rows = page.items.map(render);
        message.before(...rows);
        refreshSeries(page.preview);
        if (document.activeElement === more) rows[0]?.querySelector('button').focus();
        offset = page.next;
        if (offset == null || !rows.length) more.remove();
      } catch (e) {
        if (!signal.aborted) message.textContent = searchError(e);
      } finally {
        more.removeAttribute('aria-disabled');
        more.textContent = 'Показать ещё';
      }
    }, 'df-link df-more');
    results.append(message, more);
  }

  let productFilters;
  function search(input, results, isClient, render) {
    let timer, controller;
    const picker = !isClient && window.deskFilters({
      el, node, button, request, orderWarehouse, stores,
      priceKind: () => canDiscount() ? priceKind || 'common' : '', change: () => update(true)
    });
    if (picker) {
      productFilters = picker;
      if (shadow && !repeat && !edit && !navigator.connection?.saveData) preparePicker(picker);
      el('add-products').addEventListener('click', () => el('picker-open').click());
      el('picker-open').addEventListener('click', () => {
        pickerDialog.showModal();
        sizePicker();
        if (!results.hasChildNodes()) update(true);
        else refreshSeries();
      });
      el('picker-close').addEventListener('click', closePicker);
      el('picker-done').addEventListener('click', closePicker);
      pickerDialog.addEventListener('click', e => {
        if (e.target !== pickerDialog) return;
        const box = pickerDialog.getBoundingClientRect();
        if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom) closePicker();
      });
    }
    function clear() {
      clearTimeout(timer);
      controller?.abort();
      if(!isClient)resetSeries();
      results.replaceChildren();
    }
    function update(browse = false) {
      clear();
      const q = input.value.trim();
      if (picker) {
        picker.sync();
        // Восстановление черновика и смена склада не открывают каталог.
        if (!pickerDialog.open) return;
      } else if (!q) return;
      if (q.length === 1) {
        results.textContent = 'Введите хотя бы два символа';
        return;
      }
      timer = setTimeout(async () => {
        controller = new AbortController();
        const { signal } = controller;
        results.textContent = 'Ищем…';
        try {
          if (picker) return await loadProducts(picker, signal, render);
          const phone = window.deskBuyerLookup?.isPhone(q);
          const body = new URLSearchParams(phone ? {phone:q,search:'1'} : {q});
          body.set('token',field('token').value);
          const { items, conflict } = await request(phone ? '/clients?info=phone' : '/clients', { signal, method:'POST', body });
          if (signal.aborted) return;
          results.replaceChildren(...items.map(render));
          if (!items.length) results.textContent = conflict ? window.deskBuyerLookup.unavailable : 'Среди доступных клиентов совпадений нет.';
        } catch (e) {
          if (!signal.aborted) results.textContent = searchError(e);
        }
      }, isClient ? 250 : browse ? 0 : 150);
    }
    input.addEventListener('input', () => update());
    (isClient ? input : pickerDialog).addEventListener('keydown', e => {
      if (e.key === 'Escape' && !e.isComposing) {
        if (isClient) return clear();
        e.preventDefault();
        return closePicker();
      }
      if (picker && e.target !== input && !results.contains(e.target)) return;
      if (picker && e.target === input && e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        update(true);
        return;
      }
      // Навигация использует кнопки, Enter выбирает только при фокусе на кнопке.
      if (isClient || e.isComposing || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
      const options = [input, ...results.querySelectorAll('button')];
      if (options.length === 1) return;
      e.preventDefault();
      const index = options.indexOf(e.target) + (e.key === 'ArrowDown' ? 1 : -1);
      options[(index + options.length) % options.length].focus();
    });
    return (reset = true) => { if (reset) input.value = ''; clear(); if (picker) picker.sync(); };
  }

  const addressInputs = [...form.querySelectorAll('.df-addr input')];
  const addressList = el('address-list');
  let addressRequest, addressRows = [];
  // Только до закрытия этой формы. Включая домофон, но без примечаний и чужого получателя.
  const addressDrafts = shadow && el('change') && addressInputs.length ? new Map() : null;
  let addressOwner;
  const ownDelivery = () => field('method').value === 'courier' && !field('who')?.checked;
  function rememberAddress() {
    if (!addressOwner || !ownDelivery()) return;
    const full = addressFields?.read();
    const values = Object.fromEntries(addressInputs.map(input =>
      [input.name, full?.[input.name] ?? input.value]));
    addressDrafts.set(addressOwner.subject, { phone: addressOwner.phone, values });
  }
  function fillAddress(address) {
    for (const input of addressInputs) input.value = address[input.name] || '';
    if (field('addr_note')) field('addr_note').value = '';
    addressFields?.load();
  }
  function selectAddressOwner(c) {
    if (!addressDrafts) return;
    const draft = addressDrafts.get(c?.subject);
    addressDrafts.delete(c?.subject);
    const phone = window.deskPhone.normalize(c?.phone);
    addressOwner = phone && c.subject && !c.stopped && !pendingBuyer() ? {subject:c.subject, phone} : null;
    if (!addressOwner || draft?.phone !== phone || !ownDelivery()) return;
    // Если менеджер уже ввёл новый адрес, не смешиваем его с предыдущим.
    if (oneLine?.input.value || addressInputs.some(input => input.value)) return;
    fillAddress(draft.values);
  }
  function markAddress() {
    if (!addressRows.length) return;
    const full = addressFields?.read();
    for (const { address, btn, action } of addressRows) {
      const current = addressInputs.every(input =>
        (full?.[input.name] ?? input.value.trim()) === (address[input.name] || ''));
      if (btn.getAttribute('aria-current') === String(current)) continue;
      btn.setAttribute('aria-current', String(current));
      action.textContent = current ? 'Выбран' : 'Подставить';
    }
  }
  function clearPastedAddress(){
    if(!shadow||!oneLine)return;
    oneLine.input.value='';
    oneLine.input.setCustomValidity('');
    oneLine.input.dispatchEvent(new Event('change'));
    el('address-result').textContent='';
    clearAddressStatus?.();
  }
  function addressRow(address) {
    const btn = button('', () => {
      clearPastedAddress();
      if (btn.getAttribute('aria-current') === 'true') return;
      // Заменяем все поля, включая пустые. Инструкции для старого адреса не переносим.
      fillAddress(address);
      error('');
      totals();
    }, 'df-address');
    const info = node('span', 'df-info');
    const { city, street, flat, entrance, floor, label, day } = address;
    info.append(node('b', '', [city, street, flat && 'кв. ' + flat].filter(Boolean).join(', ')));
    const details = [label, entrance && 'подъезд ' + entrance, floor && 'этаж ' + floor, day && 'Заказ от ' + day].filter(Boolean);
    if (details.length) info.append(node('small', '', details.join(' · ')));
    const action = node('span', 'df-address-action');
    btn.append(info, action);
    return { address, btn, action };
  }
  async function loadAddresses(c) {
    if (!addressList) return;
    addressRequest?.abort();
    addressRows = [];
    addressList.replaceChildren();
    show('addresses', false);
    if (!c || c.stopped || c.subject === 'new' || (shadow && c.pending)) return;
    let items = c.addresses;
    // Локальные заказы Shadow не входят в признак из справочника.
    if (shadow || (!items && c.hasAddresses)) {
      addressRequest = new AbortController();
      const { signal } = addressRequest;
      show('addresses', true);
      addressList.textContent = 'Загружаем адреса…';
      try {
        const body = new URLSearchParams({ token: field('token').value, subject: c.subject });
        const data = await request('/addresses', { signal, method: 'POST', body });
        if (signal.aborted) return;
        items = data.items;
      } catch {
        if (!signal.aborted) addressList.replaceChildren(
          node('small', 'df-warning', 'Не удалось загрузить адреса. Можно ввести адрес вручную.'),
          button('Повторить', () => loadAddresses(c)));
        return;
      }
    }
    addressRows = (items || []).map(addressRow);
    markAddress();
    const buttons = addressRows.map(row => row.btn);
    // В повторе и при правке оставляем адрес исходного заказа на виду.
    const current = buttons.findIndex(btn => btn.getAttribute('aria-current') === 'true');
    if (current > 1) buttons.unshift(...buttons.splice(current, 1));
    addressList.replaceChildren(...buttons.slice(0, 2));
    if (buttons.length > 2) {
      const more = node('details');
      more.append(node('summary', '', 'Другие адреса · ' + (buttons.length - 2)), ...buttons.slice(2));
      addressList.append(more);
    }
    show('addresses', buttons.length > 0);
  }

  const clientName = c => c.name?.trim() || 'Контакт № ' + c.subject.slice(1);
  const kennelNames = c => c.kennelNames?.length ? c.kennelNames : (c.kennel || '').split(';').map(n => n.trim()).filter(Boolean);
  const clientText = c => [!c.stopped && c.phone, c.city,
    c.subject === 'new' ? '' : !shadow && c.subject.startsWith('c') ? 'Архив' : c.guest || c.subject.startsWith('c') ? 'Без кабинета' : 'Есть кабинет',
    c.firstOrder && !shadow && (field('order_manager') ? 'Без ответственного · закрепим за выбранным менеджером 1С'
      : 'Без ответственного · после создания заказа клиент закрепится за вами'),
    !c.stopped && (c.hasAddresses || c.addresses?.length > 0) && 'Есть адрес доставки',
    c.stopped && 'Не связываться'].filter(Boolean).join(' · ');
  function clientInfo(c) {
    if (!c) return [];
    const info = [node('b', '', clientName(c)), node('small', '', clientText(c))];
    if (c.alternatePhone) info.push(node('small','df-warning','Найден по дополнительному номеру. В заказ попадёт основной телефон, указанный выше.'));
    const names = kennelNames(c);
    if (names.length) info.push(node('small', '', (names.length === 1 ? 'Питомник' : 'Питомники') + ' · ' + names.join('; ')));
    return info;
  }
  const loyalty = edit||shadow ? null : window.deskPoints({form, field, el, request, totals, money});
  const offers = shadow?null:window.deskOffers({form, el, node, money, cart, loyalty, saved:savedOffer});
  const notes = window.deskNotes?.(form,edit||trialEdit);
  let selectedPhone = '', selectedName = '', buyerLookup, priceKind = '';
  function setPriceKind(kind, reset = false) {
    if (kind === priceKind && !reset) return;
    priceKind = kind;
    // Preserve the search and filters when the selected buyer or their role changes.
    if (el('products').hasChildNodes()) clearProducts(false);
  }
  if (shadow) field('kind')?.addEventListener('change', () => {
    if (field('subject').value !== 'new') return;
    setPriceKind(field('kind').value);
    show('kennels', priceKind === 'breeder');
    renderCart();
  });
  function selectClient(c, matched = false) {
    buyerLookup?.reset();
    selectedName = c?.name?.trim() || '';
    selectedPhone = c?.phone || '';
    clearClients?.();
    error('');
    const fresh = c?.subject === 'new';
    const previousPending=awaitingApproval;
    awaitingApproval=!!c?.pending;
    if (shadow) {
      const nextKind = fresh ? field('kind').value : c && !trialEdit && !awaitingApproval ?
        (c.kind === 'owner' ? 'owner' : 'breeder') : '';
      setPriceKind(nextKind, previousPending !== awaitingApproval);
    }
    show('pending',awaitingApproval);
    field('subject').value = c?.subject || '';
    if (!edit) field('first_phone').value = c?.firstOrder ? c.phone : '';
    show('find', !c);
    show('selected', !!c);
    show('new', fresh);
    if(shadow){
      if(pendingBuyer())el('full-address')?.setCustomValidity('');
      submit.textContent=pendingBuyer()?'Сохранить заявку':submitText;
      for(const box of form.querySelectorAll('[data-approved-only]')){
        box.hidden=pendingBuyer();
        for(const element of box.querySelectorAll('[required],[data-required]')){
          element.dataset.required='1';
          element.required=!pendingBuyer();
        }
      }
    }
    const needsName = !!c && !fresh && !c.name?.trim();
    show('missing', needsName);
    if (!edit) field('buyer_name').value = matched && needsName ? field('name').value : '';
    field('kennel_names').value = trialEdit ? form.dataset.kennel||'' : '';
    show('kennels', !!c && !c.stopped && !c.kennel?.trim() && (!shadow || !fresh || priceKind === 'breeder'));
    el('selected').querySelector('.df-info').replaceChildren(...clientInfo(c));
    if(shadow&&c&&!fresh&&!pendingBuyer()&&!repeat&&!edit&&!c.stopped){
      const area=el('selected').querySelector('.df-info');
      const history=button('Выбрать прошлый заказ',async()=>{
        history.disabled=true;
        try{
          const body=new URLSearchParams({token:field('token').value,subject:c.subject});
          const data=await request('/history',{method:'POST',body});
          if(!history.isConnected)return;
          const choices=node('div','df-results');
          const date=node('select');
          date.setAttribute('aria-label','Дата прошлого заказа');
          date.append(new Option('Все даты · '+data.items.length,''));
          for(const day of new Set(data.items.map(r=>r.day).filter(Boolean)))date.append(new Option(day,day));
          function list(){
            const rows=date.value?data.items.filter(row=>row.day===date.value):data.items;
            choices.replaceChildren();
            choices.scrollTop=0;
            if(!rows.length)choices.textContent='Нет заказов для повтора.';
            let start=0;
            function more(){
              const batch=rows.slice(start,start+20);
              start+=batch.length;
              for(const row of batch){
                const a=node('a','df-match',[row.label,row.day,'Повторить заказ'].filter(Boolean).join(' · '));
                a.href=base+'/new?'+new URLSearchParams({repeat:row.ref,subject:c.subject});
                a.addEventListener('click',event=>{
                  if(cart.size&&!confirm('Заменить текущий состав товарами из прошлого заказа?'))event.preventDefault();
                });
                choices.append(a);
              }
              if(start<rows.length)choices.append(button('Показать ещё · '+(rows.length-start),event=>{
                event.currentTarget.remove();
                more();
              }));
            }
            more();
          }
          date.addEventListener('change',list);
          list();
          if(date.options.length>2)history.before(date);
          history.replaceWith(choices);
        }catch{history.disabled=false;history.textContent='Загрузить заказы ещё раз'}
      });
      area.append(history);
    }
    if (!shadow && c && !c.firstOrder && !fresh && !repeat && !edit) {
      const orders=node('a','df-history','Выбрать прошлый заказ');
      orders.href=base+'?view=all&subject='+encodeURIComponent(c.subject);
      el('selected').querySelector('.df-info').append(orders);
    }
    selectAddressOwner(c);
    if (field('city') && !field('city').value) {
      field('city').value = c?.city || '';
      addressFields?.load();
    }
    loadAddresses(c);
    if (fresh) {
      (shadow ? field('kind') : field('name')).focus();
      buyerLookup?.check();
    }
    if(shadow)renderCart();
    if (loyalty) loyalty.refresh(true);
    else totals();
  }
  const clearClients = !edit ? search(el('client'), el('clients'), true, c => {
    const btn = button('', () => selectClient(c), 'df-match');
    btn.append(...clientInfo(c));
    return btn;
  }) : null;
  if (!edit && !repeat) {
    buyerLookup = window.deskBuyerLookup?.({form, field, el, request, selectClient, clientInfo, totals});
    el('phone-conflict')?.addEventListener('click', () => el('buyer-lookup').focus());
  }
  el('change')?.addEventListener('click', () => {
    // Адрес и контакты прошлого покупателя не должны попасть в чужой заказ.
    rememberAddress();
    clearPastedAddress();
    delete form.dataset.client;
    for (const n of form.querySelectorAll('fieldset input, fieldset select, textarea')) {
      if (n.tagName === 'SELECT') n.selectedIndex = 0;
      else if (n.type === 'radio') n.checked = n.defaultChecked;
      else if (n.type === 'checkbox') n.checked = false;
      else n.value = '';
    }
    field('who').checked = false;
    show('other', false);
    phoneFields?.reset();
    notes?.reset();
    selectClient(null);
    el('client').focus();
  });
  el('create')?.addEventListener('click', () => {
    const q = el('client').value.trim();
    if (phoneFields) phoneFields.fromSearch(q);
    else if (window.deskBuyerLookup?.isPhone(q) || /^[+0-9() -]+$/.test(q)) field('phone').value = q.slice(0, 30);
    selectClient({ subject: 'new', name: 'Новый клиент' });
  });

  function canDiscount() {
    return shadow && !trialEdit && !edit && !pendingBuyer();
  }
  // A shared price can be quoted before buyer selection. Never infer a buyer
  // role for checkout or treat a role-specific promotion as a common price.
  function deskQuote(p) {
    const base = +p.price;
    const saved = agreed.get(p.id);
    if (saved && saved.p.sku === p.sku && saved.p.pack === p.pack)
      return {price:saved.agreedPrice/100,percent:saved.discountPercent,before:saved.before/100};
    const rates = canDiscount() && !p.manualPrice && p.discountRates;
    if (!rates) return {price:base};
    const amount = percent => percent ? window.deskPrice.reduce(Math.round(base * 100), percent) / 100 : base;
    if (priceKind || rates.owner === rates.breeder) {
      const percent = rates[priceKind || 'breeder'];
      return {price:amount(percent),percent};
    }
    const breeder = amount(rates.breeder), owner = amount(rates.owner);
    return {price:breeder === owner ? owner : base, rates, breeder, owner};
  }
  const automaticPrice = p => deskQuote(p).price;
  function product(p, inCart = false) {
    const info = node('div', 'df-info');
    const name=p.brand && !p.name.toLowerCase().startsWith(p.brand.toLowerCase()) ? p.brand+' · '+p.name : p.name;
    const link = !p.unavailable && !(shadow && p.manualPrice);
    const title = node(link ? 'a' : 'b', '', name);
    if (link) {
      title.className = 'ds-product';
      title.href = shadow?'/catalog?kind='+(priceKind||'breeder')+'&id='+p.id:'/app/product/' + p.id;
      title.target = '_blank';
      title.rel = 'noopener';
      title.title = 'Открыть товар в новой вкладке';
    }
    const quote = deskQuote(p);
    info.append(title, node('small', '',
      [p.pack, p.sku && 'Арт. ' + p.sku, !inCart && !pendingBuyer() && (p.manualPrice?'Без цены':money(quote.price))].filter(Boolean).join(' · ')));
    if (quote.percent || quote.rates) {
      const condition = role => quote.rates[role] ? '−' + quote.rates[role] + '%' +
        (quote.breeder === quote.owner ? '' : ' (' + money(quote[role]) + ')') : 'без скидки';
      const badge = node('small', 'df-discount', quote.percent ? 'Скидка ' + quote.percent + '%' :
        'Заводчик ' + condition('breeder') + ' · Владелец ' + condition('owner'));
      const before = quote.before ?? +p.price;
      if (quote.price < before) badge.append(' · ',node('s', '', money(before)));
      info.append(badge);
    }
    offers?.attach(info,p,inCart);
    // В снимке 1С отсутствующие строки означают ноль. Без снимка остаток по складам неизвестен.
    if (p.unavailable) {
      info.append(node('small', 'df-warning', 'Товар больше недоступен. Можно оставить прежнее количество, уменьшить его или убрать товар.'));
    } else if (p.store_stock || shadow&&inCart) {
      const stock = node('small', 'df-stock');
      for (const [id, label] of stores) {
        const n = p.store_stock?.[id] ?? (shadow && p.partial!==false ? null : 0);
        const badge=node('span', n > 0 ? '' : 'df-zero', stockText(label,n));
        badge.dataset.store=id;
        badge.classList.toggle('df-chosen',id===orderWarehouse.value);
        stock.append(badge);
      }
      if(shadow)stock.dataset.shadowStock=p.id;
      info.append(stock);
      if(!inCart){
        const series=node('div','df-series');
        series.dataset.id=p.id;
        series.dataset.sku=p.sku||'';
        info.append(series);
      }
    } else info.append(node('small', '', p.stock != null ? 'По каталогу · ' + p.stock + ' шт.' : 'Остатки · нет данных'));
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
  const quantityLimit = p => p.unavailable ? Math.min(savedProducts.get(p.id).qty, 999) : 999;
  const inOrder = qty => Number.isInteger(qty) && qty > 0 ? 'В заказе ' + qty + ' шт.' : '';
  function showQuantity(id, qty) {
    if (typeof id !== 'number') return;
    const label = el('in-order-' + id);
    if (label && label.textContent !== inOrder(qty)) label.textContent = inOrder(qty);
  }
  const clearProducts = search(el('product'), el('products'), false, p => {
    const saved = savedProducts.get(p.id);
    if (saved && (saved.sku || '') === (p.sku || '')) {
      p.price = saved.price;
      p.unavailable = saved.unavailable;
    }
    const row = product(p);
    const add = button('+ Добавить', () => {
      const current = cart.get(p.id);
      if (current && (current.p.sku || '') !== (p.sku || '')) return error('Артикул изменился. Удалите прежний товар из заказа.', el('product'));
      if (!current && cart.size >= 100) return error('В заказе может быть до 100 позиций.', el('product'));
      const qty = (current?.qty || 0) + 1;
      const maxQty = quantityLimit(p);
      if (qty > maxQty) return error('В одной строке до ' + maxQty + ' шт.', el('product'));
      if (current && current.p.price !== p.price) current.previousPrice = current.p.price;
      cart.set(p.id, { ...current, p, qty });
      // Оставляем выдачу, прокрутку и фокус на выбранной позиции.
      renderCart(current?.previousPrice != null ? p.id : undefined);
    }, 'df-link df-add');
    const count = node('span', 'df-in-order', inOrder(cart.get(p.id)?.qty));
    count.id = 'df-in-order-' + p.id;
    count.setAttribute('aria-live', 'polite');
    add.append(count);
    add.setAttribute('aria-describedby', count.id);
    add.setAttribute('aria-label', 'Добавить ' + [p.name, p.pack, p.sku].filter(Boolean).join(' · '));
    row.append(add);
    return row;
  });

  function unitPrice(line){
    if(pendingBuyer())return 0;
    const amount=line.customPrice===undefined?automaticPrice(line.p):window.deskPrice(line.customPrice);
    return shadow&&!(amount>0)?null:amount;
  }
  function renderCart(focusId) {
    error('');
    const list = el('cart');
    let focus;
    list.replaceChildren();
    for (const [id, line] of cart) {
      const { p } = line;
      const title = p ? [p.name, p.pack, p.sku].filter(Boolean).join(' · ') : line.name;
      const remove = button('Убрать', () => {
        cart.delete(id);
        showQuantity(id, 0);
        renderCart();
        el('picker-open').focus();
      }, 'df-delete');
      remove.setAttribute('aria-label', 'Убрать из заказа ' + title);
      if (!p) {
        const row = node('div', 'df-item df-unavailable');
        const info = node('div', 'df-info');
        info.append(node('b', '', line.name || 'Товар из прошлого заказа'),
          node('small', '', ['Количество ' + line.qty, line.price != null && 'Ранее ' + money(+line.price) + ' за шт.'].filter(Boolean).join(' · ')),
          node('small', 'df-warning', 'Товар недоступен. Уберите его и при необходимости подберите замену.'));
        row.append(info, remove);
        list.append(row);
        if (focusId === id) focus = remove;
        continue;
      }
      const row = product(p, true);
      const series = node('div', 'df-lot-block');
      series.id = 'df-lot-' + id;
      series.hidden = true;
      if (savedOffer) {
        const original = initialLines.find(l=>l.p?.id===id);
        const total = original?.offerTotal ?? line.qty * Math.round(p.price * 100) / 100;
        row.querySelector('.df-info').append(node('b', 'df-fixed-price', line.qty+' шт. · '+money(total)+
          (original?.offerGiftQty?' · В подарок '+original.offerGiftQty+' шт.':'')));
        row.append(series);
        list.append(row);
        continue;
      }
      if (line.previousPrice != null) {
        const accept = button('Согласовано', () => {
          delete line.previousPrice;
          renderCart(id);
        });
        const notice = node('div', 'df-check-price');
        const explanation = node('span', '', 'Цена за шт. изменилась с ' + money(+line.previousPrice) + ' до ' + money(automaticPrice(p)) + '. Согласуйте с клиентом.');
        explanation.id = 'df-change-' + id;
        accept.setAttribute('aria-describedby', explanation.id);
        notice.append(explanation, accept);
        row.append(notice);
        if (focusId === id) focus = accept;
      } else if (shadow && p.manualPrice && line.price>0) {
        row.querySelector('.df-info').append(node('small','df-change-price',
          'В прошлом заказе · '+money(+line.price)+' за шт. Укажите текущую цену.'));
      } else if (line.price != null && +line.price !== +p.price) {
        row.querySelector('.df-info').append(node('small', 'df-change-price',
          'Цена за шт. изменилась с ' + money(+line.price) + ' до ' + money(+p.price)));
      }
      const maxQty = quantityLimit(p);
      const shortage = node('small', 'df-warning', 'Уменьшите количество до ' + maxQty + ' шт. или удалите товар.');
      row.querySelector('.df-info').append(shortage);
      const controls = node('div', 'df-controls');
      const amount = node('b', 'df-line-total');
      amount.id = 'df-amount-' + id;
      const pricing = node('div', 'df-pricing');
      const label = node('label', '', 'Цена за шт., ₽');
      const price = node('input');
      price.inputMode = 'decimal';
      price.autocomplete = 'off';
      price.required = true;
      price.setAttribute('aria-label', 'Цена за шт., ₽ — ' + title);
      const manual=shadow&&p.manualPrice;
      const automatic = automaticPrice(p);
      const badge = row.querySelector('.df-discount');
      const original = manual?'':String(automatic).replace('.', ',');
      if(pendingBuyer()){price.disabled=true;pricing.hidden=amount.hidden=true;}
      price.value = line.customPrice ?? original;
      label.append(price);
      function setPrice(value) {
        if (value === original) delete line.customPrice;
        else line.customPrice = value;
        price.value = value;
        update();
        totals();
      }
      const reset = button('Вернуть ' + money(automatic), () => setPrice(original));
      const warning = node('small', 'df-warning', shadow?'Укажите цену за упаковку больше нуля.':'Введите цену от 0 ₽ с точностью до копейки.');
      price.addEventListener('input', () => setPrice(price.value));
      pricing.append(label, reset, warning);
      row.append(pricing);
      const qty = node('input');
      qty.type = 'number';
      qty.inputMode = 'numeric';
      qty.min = 1;
      qty.max = maxQty;
      qty.required = true;
      qty.value = line.qty;
      qty.setAttribute('aria-label', 'Количество — ' + title);
      const minus = button('−', () => adjust(-1));
      const plus = button('+', () => adjust(1));
      minus.setAttribute('aria-label', 'Уменьшить количество — ' + title);
      plus.setAttribute('aria-label', 'Увеличить количество — ' + title);
      if (focusId === id && !focus) focus = qty;
      function adjust(delta) {
        qty.value = Math.max(1, Math.min(maxQty, line.qty + delta));
        update();
        totals();
      }
      function update() {
        line.qty = qty.valueAsNumber || 0;
        showQuantity(id, line.qty);
        shortage.hidden = !qty.validity.rangeOverflow;
        qty.setAttribute('aria-invalid', String(!qty.validity.valid));
        minus.disabled = line.qty <= 1;
        plus.disabled = line.qty >= maxQty;
        const value = unitPrice(line);
        price.setCustomValidity(value === null ? warning.textContent : '');
        price.setAttribute('aria-invalid', String(value === null));
        warning.hidden = value !== null;
        reset.hidden = !!manual || (shadow ? line.customPrice == null : value === automatic);
        if (badge) badge.hidden = line.customPrice != null;
        amount.textContent = amount.dataset.original = !qty.validity.valid || value === null ? '—'
          : value === 0 ? 'Подарок' : money(line.qty * Math.round(value * 100) / 100);
      }
      qty.addEventListener('input', () => { update(); totals(); });
      controls.append(minus, qty, plus, amount, remove);
      row.append(controls, series);
      list.append(row);
      update();
    }
    totals();
    focus?.focus();
  }

  function keepDelivery(goods) {
    const toggle = el('recalculate');
    if (!toggle) return false;
    // В поле виден населённый пункт, но заказ хранит также область и округ.
    const address = addressFields?.read();
    const same = goods === +edit.dataset.total && ['city', 'street'].every(key => {
      const input = field(key);
      return (address?.[key] ?? input.value.trim()) === input.defaultValue.trim();
    });
    const keep = same && !toggle.checked;
    show('preserve', same);
    show('reason', !same);
    show('schedule', !keep);
    el('terms').textContent = keep ? 'Сохраняем маршрут и стоимость' : 'Прежние условия доставки';
    return keep;
  }
  function totals() {
    const pickup = field('method').value === 'pickup';
    show('pickup', pickup);
    show('courier', !pickup);
    if (!pickup) markAddress();
    let count = 0, cents = 0, blocked = false, invalidPrice = false;
    const lines = [];
    for (const line of cart.values()) {
      const { p, qty } = line;
      if (!p || !Number.isInteger(qty) || qty < 1 || qty > quantityLimit(p)) {
        blocked = true;
        continue;
      }
      count += qty;
      const price = unitPrice(line);
      if (price === null) invalidPrice = true;
      else {
        cents += Math.round(price * 100) * qty;
        if (loyalty) lines.push({id:p.id,brand:p.brand,name:p.name,pack:p.pack,sku:p.sku,qty,price,manual:price!==+p.price});
      }
    }
    const priceChanged = [...cart.values()].some(line => line.previousPrice != null);
    const quote = offers?.sync(lines,!blocked && !invalidPrice && !priceChanged && cents<1e14);
    if (quote?.offer) {
      cents = Math.round(quote.total*100);
      count += quote.offer.giftQty || 0;
    } else if (savedOffer) cents = Math.round(+edit.dataset.total*100);
    const goods = cents / 100;
    const priceError = pendingBuyer()?'':invalidPrice ? 'Проверьте цены товаров.'
      : goods >= 1e12 ? 'Сумма товаров слишком велика.'
      : !blocked && count && !cents ? 'К подарку нужно добавить хотя бы один платный товар.' : '';
    if (priceError) blocked = true;
    const maxPct = Math.max(0, Math.min(100, Number(edit?.dataset.maxPct || 100)));
    const limit = Math.floor(cents * Math.round(maxPct * 100) / 1000000);
    const redemption = loyalty?.sync(blocked || priceChanged ? null : quote?.items || lines, goods);
    const points = redemption?.amount ?? spent;
    const pointsConflict = redemption ? redemption.blocked
      : spent > 0 && (goods < spent || (goods < +edit.dataset.total && spent > limit));
    const lotError = pendingBuyer()?'':lots.sync(orderWarehouse.value, seriesDate());
    show('blocked', blocked || priceChanged || pointsConflict || lotError);
    el('blocked').textContent = priceChanged ? 'Согласуйте новую цену в разделе «Товары».'
      : priceError ? priceError
      : blocked ? 'В сумму вошли только доступные позиции. Уберите недоступные товары и проверьте количество.'
      : lotError ? lotError
      : redemption?.blocked ? 'Проверьте списание баллов в разделе «Оплата и комментарий».'
      : pointsConflict ? 'При такой сумме списано больше баллов, чем разрешено. Проверьте состав заказа или обратитесь к администратору.' : '';
    const keep = !pickup && keepDelivery(goods);
    const routed = dynamic && !pickup && !keep && !pendingBuyer();
    const calc = calculator && calculator.sync(routed, blocked ? 0 : goods);
    const fee = keep ? (edit.dataset.fee === '' ? null : +edit.dataset.fee)
      : routed ? calc?.price ?? null : pickup || (free !== '' && goods >= +free) ? 0 : delivery === '' ? null : +delivery;
    const empty = !cart.size && !retryBody;
    show('add-products', empty);
    show('delivery-cost', !empty);
    const duplicate = !retryBody && !!buyerLookup?.blocked();
    show('phone-conflict', duplicate);
    submit.hidden = empty || duplicate;
    submit.disabled = empty || form.inert || lock?.blocked || (!retryBody && (blocked || priceChanged || pointsConflict || lotError || loyalty?.pending || (routed && !calc?.ready)));
    const amount = (cents - points * 100 + Math.round((fee || 0) * 100)) / 100;
    const person = edit || field('subject').value === 'new';
    notes?.update({pickup,keep,dynamic,points,address:addressFields?.read(),
      name:person ? field('name')?.value.trim() : field('buyer_name')?.value.trim() || selectedName,
      phone:person ? field('phone')?.value.trim() : selectedPhone});
    lock?.changed();
    sessionDraft?.changed();
    el('buyer').textContent = field('subject').value === 'new' ? field('name').value || 'Новый клиент'
      : (edit ? field('name') : field('buyer_name'))?.value || el('selected').querySelector('b')?.textContent || 'Покупатель не выбран';
    if (!shadow) {
      const phones = [edit || field('subject').value === 'new' ? field('phone')?.value : selectedPhone];
      if (field('who')?.checked) phones.push(field('r_phone')?.value);
      el('phone-warning').hidden = !phones.some(v => v?.trim() && !/^[78]?9\d{9}$/.test(v.replace(/\D/g,'')));
    }
    el('count').textContent = (quote?.offer || savedOffer ? 'До скидки · ' : 'Товары · ') + count + ' шт.';
    el('cost').textContent = money(savedOffer?.subtotal ?? quote?.subtotal ?? goods);
    el('picker-count').textContent = 'В заказе · ' + count + ' шт.';
    el('picker-cost').textContent = blocked ? 'Проверьте состав' : money(goods);
    if(shadow){
      el('picker-cost').hidden=el('cost').hidden=el('amount').hidden=pendingBuyer();
      el('delivery-cost').hidden=empty||pendingBuyer();
    }
    el('method').textContent = pickup ? 'Самовывоз' : 'Доставка';
    refreshSeries();
    show('routing',!!orderWarehouse.value);
    el('routing').textContent=orderWarehouse.selectedOptions[0]?.textContent || '';
    for(const badge of form.querySelectorAll('.df-stock [data-store]'))
      badge.classList.toggle('df-chosen',badge.dataset.store===orderWarehouse.value);
    show('warehouse', pickup);
    el('warehouse').textContent = pickup
      ? form.querySelector('input[name=point]:checked')?.dataset.place || 'Выберите пункт выдачи' : '';
    el('fee').textContent = routed ? calc?.caption || 'Обновите страницу' : fee == null ? 'Уточнить' : fee ? money(fee) : 'Бесплатно';
    el('caption').textContent = pendingBuyer() ? 'Заявка без цен' : empty ? 'Итого' : blocked ? 'Промежуточно' : fee == null ? 'Без доставки' : edit ? 'К оплате' : 'Итого';
    el('amount').textContent = pointsConflict ? '—' : money(amount);
    return { fee, keep, points, quote };
  }
  form.addEventListener('input', e => {
    error('');
    if (addressInputs.includes(e.target)) markAddress();
    if (e.target.name === 'who') show('other', field('who').checked);
    if (['method', 'point', 'name', 'buyer_name', 'phone', 'r_phone', 'r_name', 'who', 'payment', 'date', 'slot'].includes(e.target.name)
        || addressInputs.includes(e.target) || e.target === el('recalculate')) totals();
  });
  form.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault();
  });
  function payload() {
    const { fee, keep, points, quote } = totals();
    if (submit.disabled) return;
    if (!notes && el('notes')) return error('Не удалось загрузить комментарии 1С. Обновите страницу.');
    const body = new URLSearchParams(new FormData(form));
    if (body.has('buyer_name')) {
      body.set('name', body.get('buyer_name'));
      body.delete('buyer_name');
    }
    if(pendingBuyer()){
      return new URLSearchParams({key:field('key').value,token:field('token').value,subject:field('subject').value,
        name:field('buyer_name').value||selectedName,phone:'',kennel_names:field('kennel_names').value,
        lines:JSON.stringify([...cart.values()].map(({p,qty})=>({id:p.id,sku:p.sku,qty})))});
    }
    body.set('expected_delivery', fee == null ? '' : String(fee));
    if (!edit&&!shadow) body.set('points', String(points));
    if (quote?.offer) body.set('expected_offer', offerStamp(quote));
    if (keep) body.set('keep_delivery', '1');
    if (field('who')) body.set('who', field('who').checked ? 'other' : 'me');
    body.set('lines', JSON.stringify([...cart.values()].map(({ p, qty, customPrice, seriesChoice }) => {
      const discountPercent = customPrice == null && (priceKind || trialEdit) && deskQuote(p).percent;
      return { id: p.id, qty, price: +p.price, sku: p.sku, customPrice, seriesChoice: lineSeries(seriesChoice),
        ...(discountPercent && {discountPercent}) };
    })));
    return body;
  }
  function reviewProduct({ id, price, discountRates }) {
    const line = cart.get(id);
    clearProducts();
    line.previousPrice = automaticPrice(line.p);
    if (price == null) {
      // Заменённый артикул можно добавить вручную, только как отдельную строку.
      cart.delete(id);
      id = Symbol();
      cart.set(id, { name: [line.p.name, line.p.pack, line.p.sku].filter(Boolean).join(' · '), qty: line.qty, price: line.previousPrice, p: null });
    } else {
      line.p.price = price;
      if(shadow){
        line.p.manualPrice = price===0;
        line.p.discountRates = discountRates;
      }
    }
    renderCart(id);
  }
  form.addEventListener('submit', async e => {
    e.preventDefault();
    if (!retryBody && buyerLookup?.blocked()) return el('buyer-lookup').focus();
    if (submit.disabled || pickerDialog.open || lotsDialog.open) return;
    if (!field('subject').value) return error('Выберите покупателя или добавьте нового.', el('client'));
    if (!cart.size) {
      el('picker-open').click();
      return error('Добавьте хотя бы один товар.', el('product'));
    }
    error('');
    const body = retryBody || payload();
    if (!body || (lock && !lock.startSave(body))) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30000);
    submit.disabled = true;
    form.inert = true;
    submit.textContent = edit||trialEdit ? 'Сохраняем изменения…' : pendingBuyer() ? 'Сохраняем заявку…' :
      form.hasAttribute('data-draft-only') ? 'Сохраняем черновик…' : 'Создаём заказ…';
    try {
      const path = edit ? form.getAttribute('action').slice(base.length) + location.search : '/new';
      const { url } = await request(path, { method: 'POST', body, signal: controller.signal });
      if (!url || new URL(url, location.href).origin !== location.origin) throw Error('Не удалось открыть заказ. Проверьте список заказов.');
      lock?.saved();
      sessionDraft?.close();
      location.replace(url);
    } catch (err) {
      if (!form.isConnected) return;
      if (lock && err.lockLost) return lock.end(err.message, err.canResume);
      if (lock && !lock.resume()) return;
      form.inert = false;
      // При потере ответа заказ мог сохраниться. Повторяем только исходное тело с тем же ключом.
      retryBody = err.status === 400 || err.status === 409 ? null : body;
      form.querySelector('.df-main').inert = !!retryBody;
      show('verify', !!retryBody);
      submit.textContent = retryBody ? 'Повторить отправку' : submitText;
      if (!retryBody) loyalty?.refresh();
      if (!retryBody && err.phoneConflict && buyerLookup && field('subject').value === 'new') {
        error(err.message);
        field('phone').focus();
        await buyerLookup.check();
        return;
      }
      if (err.productChange && cart.has(err.productChange.id)) return reviewProduct(err.productChange);
      if (err.status === 409 && err.seriesNotice) {
        resetSeries();
        lots.reject(err.seriesNotice);
        totals();
        el('series-notice').focus();
        return;
      }
      if (err.status === 409 && [...cart.values()].some(line => line.seriesChoice)) lots.invalidate();
      if (!retryBody && calculator && /доставк|рейс/i.test(err.message)) calculator.reload();
      totals();
      error(!retryBody ? err.message : edit ? 'Ответ не получен. Откройте заказ в новой вкладке и проверьте, сохранились ли изменения.'
        : 'Ответ не получен. Проверьте список заказов. Если заказа нет, повторите отправку из этой формы.');
      el('error').focus();
    } finally { clearTimeout(timeout); }
  });
  for (const line of initialLines) {
    // Несопоставленные строки не имеют идентификатора товара и удаляются по отдельности.
    cart.set(line.p?.id ?? Symbol(), line);
  }
  selectClient(JSON.parse(client));
  renderCart();
  if (edit) lock = editLock();
  if (trialEdit && el('draft')) sessionDraft = sessionAutosave();
})();
