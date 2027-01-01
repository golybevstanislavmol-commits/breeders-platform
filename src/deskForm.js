const { html, rub } = require('./html');
const { isCustomPayment, onReceipt, paymentNote, paymentOption } = require('./paymentMethods');
const { editPaymentConfig } = require('./deskPayments');
const { ADDR_FIELDS, METHODS, deliveryAssets, deliveryPanel, deliveryPrice } = require('./checkoutFields');
const warehouseLabel = require('./warehouseLabel');
const { productPicker, productFilters } = require('./deskPicker');
const { locations, describe } = require('./pickup');
const stores = require('./cities').stores.map(id => [id, warehouseLabel(id)]);

// При запрете контакта не передаём в браузер телефон и адресную книгу.
const clientForForm = client => client?.stopped
  ? { ...client, phone: undefined, addresses: undefined, hasAddresses: undefined } : client;

function contacts(prefix = '', person = {}, shadow = false) {
  const attributes = shadow
    ? html`inputmode="tel" autocomplete="section-${prefix ? 'recipient' : 'buyer'} tel" placeholder="+7 (999) 000-00-00"`
    : html`maxlength="30" placeholder="+7 999 000-00-00"`;
  return html`<div class="df-pair">
    <label>Имя и фамилия<input name="${prefix}name" required maxlength="120" value="${person.name}"></label>
    <label>Телефон<input type="tel" name="${prefix}phone" required ${attributes} value="${person.phone}"></label>
  </div>`;
}

function buyerFields(client, previous) {
  if (client.stopped) return html`<small>Связь с клиентом запрещена. Контакты в заказе сохранятся.</small>`;
  const person = previous.buyer || previous;
  const channels = { '': 'Не указан', call: 'Звонок', telegram: 'Telegram', whatsapp: 'WhatsApp' };
  return html`<small>Изменения контактов действуют только для этого заказа.</small>
    ${contacts('', {name: person.name || client.name, phone: person.phone || client.phone})}
    <label>Как связаться с покупателем<select name="contact">
      ${Object.entries(channels).map(([v, title]) => html`<option value="${v}" ${v === previous.contact && 'selected'}>${title}</option>`)}
    </select></label>`;
}

function pickupOptions(cfg, previous, linked, customer=false) {
  const points = locations(cfg);
  const hadPickup = previous.method === 'pickup';
  const old = previous.pickup_location;
  const current = hadPickup && points.find(p => p.point === previous.point);
  // Ключ склада сохраняется даже после переезда. Прежний адрес нельзя подтвердить молча.
  const moved = old && current && (old.address !== current.address || old.city !== current.city);
  const reselect = hadPickup && (!current || moved || (!old && current.address));
  const last = describe(previous);
  const selected = customer ? points[Number(previous.pointIndex)] || points[0] : reselect ? null : current || (points.length === 1 && points[0]);
  return html`<fieldset id="df-pickup" aria-labelledby="df-warehouse-title">
    <div class="df-row"><b id="df-warehouse-title">Пункт самовывоза</b><small>Бесплатно</small></div>
    ${!customer && reselect && html`<div class="df-repeat df-warning">
      <b>${!current ? 'Прежний пункт самовывоза недоступен' : moved ? 'Адрес склада изменился' : 'Проверьте адрес склада'}</b>
      ${last && html`<span>В заказе · ${last}</span>`}
      <span>Уточните адрес у клиента и выберите пункт выдачи.</span>
    </div>`}
    ${points.map((p, i) => html`<label class="df-warehouse">
      <input type="radio" name="point" value="${i}" ${linked && p.point!==previous.point && 'disabled'} data-place="${[p.city,p.address].filter(Boolean).join(', ')}" data-hours="${p.hours}" required ${p === selected && 'checked'}>
      <span class="df-location">
        <b>${customer && !require('./cities').stores.includes(p.point) && p.point!==p.city && !p.point.includes(p.address||p.city) && html`${p.point} · `}${p.city}</b>
        ${p.address && html`<span>${p.address}</span>`}
        ${p.hours && html`<small>Выдача · ${p.hours}</small>`}
        ${p.note && html`<small class="df-pickup-note">${p.note}</small>`}
      </span>
    </label>`)}
  </fieldset>`;
}

function orderFields(previous,linked,managers=[],actorId,desk) {
  const current=desk?.defaults?.warehouse?.id || previous.orderWarehouse || (linked && require('./onec/orderRouting').warehouse(previous));
  const available=desk?desk.warehouses.map(w=>[w.id,w.name]):stores.filter(([id])=>require('./onec/intake').warehouseFor(id));
  return html`<section class="df-box"${desk&&" data-approved-only"}>
    <h2><span>2</span>Данные заказа</h2>
    ${desk?.pinned?html`<p>Менеджер 1С · <b>${desk.pinned.name}</b></p>`:
      !!managers.length&&html`<label>Менеджер 1С
      <select name="order_manager" required>
        ${!managers.some(m=>m.id===actorId)&&html`<option value="" disabled selected>Выберите менеджера</option>`}
        ${managers.map(m=>html`<option value="${m.id}:${m.revision}" ${m.id===actorId&&'selected'}>${m.name}</option>`)}
      </select>
      ${!desk&&html`<small>Укажем в заказе и счёте 1С. При первом заказе закрепим за ним клиента, если ответственного ещё нет.</small>`}
    </label>`}
    ${desk&&!managers.length&&html`<p class="df-warning">Нет менеджеров с действующей привязкой к 1С.</p>`}
    <label>Склад заказа
      <select name="orderWarehouse" ${linked||!available.length?'disabled':'required'}>
        ${(!linked||!available.some(([key])=>key===current))&&html`<option value="">${linked?warehouseLabel(current)||'По данным 1С':available.length?'Выберите склад':'Нет связи со складами 1С'}</option>`}
        ${available.map(([id,name])=>html`<option value="${id}" ${current===id&&'selected'}>${name}</option>`)}
      </select>
    </label>
    ${desk?.defaults&&html`<small class="desk-defaults">
      <span role="status" ${desk.remember&&'data-remember'}>${desk.defaults.stale?'Склад или привязка менеджера изменились. Обновите настройки.':
        desk.remember?'Первый выбор склада и менеджера сохраним для новых заказов.':
        desk.defaults.first?'Склад и менеджера можно задать в профиле.':'Изменения действуют только для этого заказа.'}</span>
      <a href="/profile" target="_blank" rel="noopener">Настройки заказов ↗</a>
    </small>`}
    ${desk&&html`<small id="df-stock-info" data-at="${desk.inventoryAt}"></small>`}
    <small>${linked?'Склад зафиксирован в проведённом заказе 1С.':desk?'Склад определяет остатки и доступные серии. Пункт выдачи выбирается отдельно.':'Резерв оформляется на выбранном складе. Пункт выдачи и маршрут выбираются отдельно.'}</small>
  </section>`;
}

function lotPicker() {
  return html`<dialog id="df-lots" aria-labelledby="df-lots-title">
    <div class="df-filter-panel">
      <header><h2 id="df-lots-title">Выбор серий</h2>
        <button type="button" id="df-lot-close" class="df-close" aria-label="Закрыть без изменений" autofocus>×</button>
      </header>
      <div id="df-lot-context" class="df-filter-context"></div>
      <div class="df-filter-body">
        <b id="df-lot-product"></b>
        <div class="df-lot-modes" role="group" aria-label="Подбор серий">
          <button type="button" id="df-lot-auto">Автоматически</button>
          <button type="button" id="df-lot-manual">Вручную</button>
        </div>
        <p id="df-lot-hint"></p>
        <p id="df-lot-limit" hidden></p>
        <p id="df-lot-shortage" role="status" hidden></p>
        <div id="df-lot-rows"></div>
      </div>
      <footer>
        <div role="status" id="df-lot-count"></div>
        <button type="button" class="btn ghost" id="df-lot-reset">Сбросить</button>
        <button type="button" class="btn" id="df-lot-apply">Применить</button>
      </footer>
    </div>
  </dialog>`;
}

function isDraftOnly(cfg) {
  return !!cfg.shadow && !cfg.shadow.working;
}

function comments(cfg, edit, stopped, savedTrial) {
  if (edit && !edit.notes) return html`<label>Комментарий к заказу<textarea name="comment" rows="2" maxlength="1000" placeholder="О чём договорились с клиентом">${edit.comment}</textarea></label>`;
  if (edit && stopped) return '';
  const d=edit?.details || savedTrial || {};
  const saved={method:d.method,date:d.date,slot:d.slot,review:d.payment_review,
    number:edit && require('./onec/simulator').number(edit.id),
    payment:d.payment,checkPayment:!!edit && require('./orderFlow').reviewPayment({details:d,points_used:edit.points})};
  const box=(key,label,value)=>html`<div class="df-note">
    <label>${label}<textarea name="${key}" rows="5" maxlength="2000" wrap="soft">
${value}</textarea></label>
    <button class="df-link" type="button" data-refresh-note="${key}" aria-label="${'Восстановить шаблон поля «'+label+'»'}" hidden>Восстановить шаблон</button>
  </div>`;
  return html`<fieldset id="df-notes" data-saved="${JSON.stringify(saved)}">
    ${cfg.shadow?.changing?html`<small>Служебные комментарии видны только сотрудникам.</small>`:
      isDraftOnly(cfg)?html`<small>Комментарии сохранятся в черновике.</small>`:
      html`<small>В 1С уйдёт текст из этих полей. Можно изменить или удалить любую строку.${!edit && ' Вместо {номер} подставится номер заказа сайта.'}</small>`}
    ${box('onec_comment','Комментарий к заказу в 1С',edit?.notes?.order??savedTrial?.notes?.order)}
    ${cfg.courier && html`<fieldset id="df-delivery-note">
      ${box('onec_delivery','Дополнительная информация по доставке',edit?.notes?.delivery??savedTrial?.notes?.delivery)}
    </fieldset>`}
  </fieldset>`;
}

function addressInputs(address) {
  return html`
    <div>
      <div class="df-address-paste">
        <label>Адрес одной строкой<input id="df-full-address" maxlength="520" autocomplete="off" placeholder="Город, улица, дом" aria-describedby="df-address-result"></label>
        <button class="df-secondary" type="button" id="df-parse-address">Разобрать</button>
      </div>
      <small role="status" id="df-address-result"></small>
    </div>
    <div class="df-addr">
      ${ADDR_FIELDS.map(([k, title, len], i) => html`<label>${k === 'street' ? html`<span data-street-title>${title}</span>` : title}
        <input name="${k}" maxlength="${len}" value="${address[k]}" ${i < 2 && 'required'}></label>`)}
    </div>
  `;
}

function customerAddressBook({addresses=[],addressVersion,addressCity},values) {
  const selected=addresses.find(a=>a.id===values.addr);
  const editing=!!selected&&values.addr_edit==='1';
  const current=selected&&!editing?selected:values;
  const saved=addresses.some(a=>a.city);
  return html`<div class="df-note" data-address-book data-city="${addressCity}">
    <input type="hidden" name="addressVersion" value="${addressVersion}">
    <input type="hidden" name="addr_edit" value="${editing?'1':'0'}">
    <b id="df-address-title">Адрес доставки</b>
    <div class="df-destinations" role="radiogroup" aria-labelledby="df-address-title">
      ${addresses.map((a,i)=>{
        // The tariff calculator reads the selected row through .addr-edit.
        const fields=Object.fromEntries(ADDR_FIELDS.map(([k])=>[k,a[k]||'']));
        const line=[a.city,a.street,a.flat&&'кв. / офис '+a.flat,a.entrance&&'подъезд '+a.entrance,
          a.floor&&'этаж '+a.floor].filter(Boolean).join(', ');
        return html`<div class="addr-item">
          <label><input type="radio" name="addr" value="${a.id}" ${a.id===selected?.id&&'checked'}
            ${!a.city&&html`data-missing-city ${a.id!==selected?.id&&'disabled'}`}>
            <span>${a.label&&html`<b>${a.label}</b>`}${line}
              ${!a.city?html`<small>Уточните город</small>`:html`<small data-primary ${i>0&&'hidden'}>Основной</small>`}</span>
          </label>
          <button type="button" class="addr-edit" data-edit-address="${a.id}" aria-controls="df-address-editor"
            data-a="${JSON.stringify({...fields,addr_label:a.label||'',addr_note:a.note||''})}">Изменить</button>
        </div>`;
      })}
      <label class="df-new-address" ${!addresses.length&&'hidden'}>
        <input type="radio" name="addr" value="new" ${!selected&&'checked'}>+ Новый адрес
      </label>
    </div>
  </div>
  <fieldset id="df-address-editor" ${selected&&!editing&&'hidden'}>
    <b data-address-heading ${!editing&&'hidden'}>Изменить адрес</b>
    <label>Название адреса<input name="addr_label" maxlength="40" placeholder="Дом, питомник или работа"
      value="${current.addr_label??current.label}"></label>
    ${addressInputs(current)}
    <label>Комментарий к адресу<input name="addr_note" maxlength="300" placeholder="Например, вход со двора"
      value="${current.addr_note??current.note}"></label>
    <small data-address-info>Адрес сохранится после оформления заказа.</small>
    <div class="df-row" data-address-actions ${!editing&&!saved&&'hidden'}>
      <button type="button" class="df-link" data-address-cancel>Отмена</button>
      <button type="button" data-address-delete ${!editing&&'hidden'}>Удалить адрес</button>
    </div>
    <small role="alert" data-address-error hidden></small>
  </fieldset>`;
}

// Both order paths render the same address, recipient and payment controls.
// Customer submissions have their own cart-backed identity and no desk notes.
function receivingAndPayment({cfg,client,edit,repeat,previous,changing,customer=false}) {
  const {deliveryDay,deliveryCost}=edit?require('./checkout'):{};
  const methods = Object.keys(METHODS).filter(m => cfg[m]);
  const fixed=changing&&repeat?.change;
  const linked=edit?.linked||fixed?.linked;
  const paymentCfg = edit||fixed ? editPaymentConfig(cfg, previous, !!fixed||edit.linked||edit.bankHistory) : cfg;
  const { payments } = paymentCfg;
  const preferred = repeat && !fixed && ['cash', 'qr'].includes(previous.payment) ? 'qr_cash' : previous.payment;
  const payment = preferred || payments[0];
  const other = (!!edit||changing||customer) && !!previous.for_other;
  const courier = !!edit && previous.method === 'courier';
  const method = methods.includes(previous.method) ? previous.method : methods[0];
  const address = (customer || previous.method === 'courier') ? previous.addr || {} : {};
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  const today = require('./delivery/runs').moscowDay();
  const days = customer && !dynamic && Number.isInteger(cfg.days) ? require('./checkout').dayOptions(cfg) : null;
  const initialDate = (courier || (customer||changing) && method==='courier') && previous.date >= today &&
    (!days || days.some(day=>day.value===previous.date)) ? previous.date : '';
  return html`
      <section class="df-box"${!customer&&cfg.shadow&&" data-approved-only"}>
        <h2><span>${customer?1:4}</span>Получение</h2>
        ${edit && edit.address && (!previous.method || (courier && !address.street)) && html`<small class="df-warning">Адрес в заказе · ${edit.address}. Проверьте способ получения и заполните адрес по полям.</small>`}
        ${!customer && previous.method && previous.method !== method && html`<small class="df-warning">Прежний способ получения недоступен. Согласуйте новый с клиентом.</small>`}
        <div class="df-switch" role="radiogroup" aria-label="Способ получения">${methods.map(m => html`<label>
          <input type="radio" name="method" value="${customer && m==='courier'?'delivery':m}" ${linked && m!==previous.method && 'disabled'} ${m === method && 'checked'}><span>${METHODS[m]}</span></label>`)}
        </div>
        ${cfg.pickup && pickupOptions(cfg, previous, linked&&(!fixed||previous.point), customer)}
        ${cfg.courier && html`<fieldset id="df-courier">
          ${customer && customerAddressBook(cfg,address)}
          ${!customer && html`<div id="df-addresses" role="group" aria-labelledby="df-address-title" hidden>
            <b id="df-address-title">Адреса клиента</b>
            <div id="df-address-list" aria-live="polite"></div>
            <small>Проверьте адрес у клиента. ${cfg.shadow?'После оформления адрес покупателя можно будет выбрать снова.':'Изменения сохранятся только в этом заказе.'}</small>
          </div>`}
          ${!customer && addressInputs(address)}
          ${edit && !edit.notes && html`<label>Для курьера<input name="addr_note" maxlength="300" value="${courier && (previous.addr_note || address.note)}" placeholder="Как найти подъезд, код ворот"></label>`}
          ${courier && html`<div class="df-repeat">
            <b id="df-terms">Доставка в заказе</b>
            <span>${[deliveryDay(previous), previous.slot, previous.delivery?.route, deliveryCost(previous)].filter(Boolean).join(' · ')}</span>
            <label id="df-preserve" class="df-check"><input id="df-recalculate" type="checkbox">Пересчитать доставку</label>
            <small id="df-reason" hidden>После изменения адреса или суммы товаров проверьте новые условия доставки.</small>
          </div>`}
          <fieldset id="df-schedule">
          ${dynamic ? deliveryPanel(initialDate) : html`<div class="df-pair">
            ${cfg.slots.length > 0 && html`<label>Время<select name="slot"><option value="">Любое</option>
              ${cfg.slots.map(slot => html`<option value="${slot}" ${(courier||changing||customer) && previous.slot === slot && 'selected'}>${slot}</option>`)}
            </select></label>`}
          </div>`}
          ${cfg.courier_note && html`<small>${cfg.courier_note}</small>`}
          ${!dynamic && cfg.courier_price > 0 && cfg.free_from > 0 && html`<small>Бесплатная доставка от ${rub(cfg.free_from)}</small>`}
          </fieldset>
          ${days?.length===0 ? html`<small>Дату доставки согласует менеджер.</small>` : html`<label>${customer?'Желаемая дата доставки':'Дата доставки'}
            <input type="date" name="date" data-desk-date min="${days?.[0].value || today}"${days && html` max="${days.at(-1).value}"`} value="${initialDate}" ${initialDate && !days && 'required'}>
            ${days ? html`<small>Оставьте поле пустым, чтобы получить заказ как можно скорее.</small>`
              : customer ? dynamic&&html`<small>Если выберете дату вне расписания, её согласует менеджер.</small>`
              : html`<small>Можно выбрать сегодня или любой будущий день, даже вне графика рейсов.</small>`}
          </label>`}
        </fieldset>`}
        ${(!edit || !client.stopped) && html`<label class="df-check"><input type="checkbox" name="who" value="other" ${other && 'checked'}>Получит другой человек</label>
        <fieldset id="df-other" ${!other && 'hidden disabled'}>${contacts('r_', other ? previous : {}, cfg.shadow)}</fieldset>`}
      </section>
      <section class="df-box"${!customer&&cfg.shadow&&" data-approved-only"}>
        <h2><span>${customer?2:5}</span>${customer?'Оплата':'Оплата и комментарий'}</h2>
        <label>Способ оплаты<select name="payment" ${fixed?'disabled':'required'}>
          ${!payments.includes(payment) && html`<option value="" disabled selected>Выберите новый способ оплаты</option>`}
          ${payments.map(p => {
            const [label] = paymentOption(paymentCfg, p);
            const note = paymentNote(p, isCustomPayment(p) ? label : undefined);
            return html`<option value="${p}" ${!customer && html`data-receipt="${onReceipt(p)?1:0}" data-payment-note="${note}"`} ${p === payment && 'selected'}>${label}</option>`;
          })}
        </select></label>
        ${(edit?.linked||fixed) && html`<small>Чтобы изменить способ оплаты, откройте карточку заказа.</small>`}
        ${!edit && !cfg.shadow && html`<div id="df-points" hidden>
          <b id="df-points-balance">Баллы покупателя</b>
          <small id="df-points-status" role="status"></small>
          <button type="button" class="df-link" id="df-points-retry" hidden>Обновить баланс</button>
          <div id="df-points-controls" hidden>
            <div class="df-row">
              <label for="df-points-input">Списать баллов</label>
              <button type="button" id="df-points-clear" hidden>Не списывать</button>
            </div>
            <div class="df-row">
              <input type="text" inputmode="numeric" autocomplete="off" placeholder="0" name="points"
                id="df-points-input" aria-describedby="df-points-status df-points-error">
              <button type="button" class="df-link" id="df-points-max">Максимум</button>
            </div>
          </div>
          <small id="df-points-error" class="df-warning" role="status" hidden></small>
          <button type="button" class="df-link" id="df-points-apply" hidden></button>
        </div>`}
        ${!customer && comments(cfg,edit,client?.stopped,changing&&previous)}
      </section>`;
}

function customerSections(settings,points,values) {
  const cfg={...settings,shadow:true,pickup:points.length>0,pickup_points:points.map(p=>p.point),
    pickup_locations:points.map(p=>({...p,enabled:true}))};
  const previous={method:values.method==='delivery'?'courier':values.method,addr:values,
    pointIndex:values.point,date:values.date,slot:values.slot,payment:values.payment,
    for_other:values.who==='other',name:values.r_name,phone:values.r_phone};
  return receivingAndPayment({cfg,previous,customer:true});
}

function form({ base, token, key, cfg, client, managers, actorId, repeat = null, edit = null }) {
  const changing=!!(cfg.shadow&&repeat?.editVersion);
  const autosave=changing&&cfg.shadow.autosave;
  const previous = edit?.details || repeat?.details || {};
  const courier = !!edit && previous.method === 'courier';
  const points = edit?.points || 0;
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  return html`<link rel="stylesheet" href="/deskForm.css?v=25">
  <link rel="stylesheet" href="/deskLots.css?v=2">
  ${cfg.courier ? deliveryAssets(dynamic||!!cfg.shadow) : ''}
  ${edit && html`<div class="df-lock" id="df-lock">
    <span role="status">Проверяем, свободен ли заказ…</span>
    <div class="df-idle" hidden>
      <div><strong role="alert">Вы ещё редактируете заказ?</strong>
        <div>Блокировка снимется через <b role="timer"></b></div></div>
      <button class="ds-btn" type="button">Продолжить работу</button>
    </div>
    <button class="ds-btn df-resume" type="button" hidden>Продолжить редактирование</button>
    <a href="${edit.href}" hidden>Вернуться к заказу</a>
    <noscript>Для редактирования включите JavaScript в браузере.</noscript>
  </div>`}
  <form class="df" method="post" action="${base}${edit ? '/' + edit.id + '/edit' : '/new'}" autocomplete="off" data-base="${base}"
    ${edit && 'inert'} ${cfg.shadow&&'data-shadow'} ${isDraftOnly(cfg)&&'data-draft-only'} ${changing&&'data-trial-edit'} ${cfg.shadow?.priceEdit&&'data-price-edit'}
    ${changing&&html`data-kennel="${previous.kennel}"`}
    data-delivery="${(dynamic||cfg.shadow&&!cfg.shadow.settings) ? '' : deliveryPrice(cfg, 'courier', 0)}" data-free="${dynamic ? '' : cfg.free_from}"
    data-client="${JSON.stringify(clientForForm(client) || null)}" data-stores="${JSON.stringify(stores)}">
    <input type="hidden" name="token" value="${token}">
    ${edit ? html`<input type="hidden" name="version" value="${edit.version}" data-order="${edit.id}" data-lines="${JSON.stringify(edit.lines)}"
      data-total="${edit.total}" data-fee="${previous.delivery_price}" data-points="${points}" data-max-pct="${edit.maxPct}"
      data-offer="${JSON.stringify(previous.offer || null)}">`
      : html`<input type="hidden" name="key" value="${key}">`}
    <input type="hidden" name="revision" value="${cfg.shadow?'shadow':require('./services/checkoutConfig').checkoutRevision(cfg,'desk')}">
    <input type="hidden" name="subject">
    ${!edit && html`<input type="hidden" name="first_phone">`}
    ${repeat && html`<input type="hidden" name="repeat_id" value="${repeat.id}" data-lines="${JSON.stringify(repeat.lines)}">`}
    <noscript>Для оформления заказа включите JavaScript в браузере.</noscript>
    ${(edit||autosave) && html`<div class="df-draft" id="df-draft"
      ${autosave&&html`data-version="${repeat.editVersion}" data-revision="${autosave.revision}" data-snapshot="${JSON.stringify(autosave.draft||null)}"`}>
      <div><b role="status">Черновик сохранится автоматически</b>
        <small>${autosave?'Только в этом сеансе.':'Только для вас.'} Заказ изменится после нажатия «Сохранить изменения».</small></div>
      <button type="button" class="df-link" hidden>Удалить черновик</button>
      ${edit&&html`<details hidden><summary>Посмотреть мой черновик</summary></details>`}
    </div>`}
    <div class="df-main">
      ${changing?html`<div class="df-repeat">
        <b>${isDraftOnly(cfg)?'Черновик заказа':'Заказ'} · Версия ${repeat.editVersion}</b>
        <span>Проверьте цены, остатки и способ получения.</span>
      </div>`:repeat && html`<div class="df-repeat">
        <b>Повтор заказа <a href="${repeat.href || base + '/' + repeat.id}" target="_blank" rel="noopener">${repeat.label || '№ ' + repeat.id}</a></b>
        <span>Цены обновлены. Исходный заказ останется без изменений.</span>
      </div>`}
      <section class="df-box">
        <h2><span>1</span>Покупатель</h2>
        <div class="df-row" id="df-selected" hidden>
          <div class="df-info"></div>${!repeat && !edit && html`<button type="button" class="df-link" id="df-change">Сменить</button>`}
        </div>
        ${edit ? buyerFields(client, previous) : html`<div id="df-find">
          <div class="df-row">
            <input id="df-client" type="search" aria-label="Поиск клиента" placeholder="${cfg.shadow?'Заказ сайта или 1С, имя, питомник, телефон':'Питомник, имя или телефон'}" maxlength="160">
            <button type="button" class="df-link" id="df-create">+ Новый клиент</button>
          </div>
          <div class="df-results" id="df-clients" aria-live="polite"></div>
        </div>
        <fieldset id="df-missing" hidden disabled>
          <label>Имя и фамилия для заказа<input name="buyer_name" required maxlength="120"></label>
        </fieldset>
        <fieldset id="df-new" hidden disabled>
          ${cfg.shadow&&html`<label>Тип клиента
            <select name="kind" required>
              <option value="" disabled selected>Выберите тип клиента</option>
              <option value="breeder">Заводчик</option>
              <option value="owner">Владелец питомца</option>
            </select>
          </label>`}
          ${contacts('', {}, cfg.shadow)}
          <div id="df-buyer-lookup" class="df-lookup" role="status" tabindex="-1" hidden></div>
        </fieldset>`}
        <fieldset id="df-kennels" hidden disabled>
          <label>Название питомника
            <input name="kennel_names" maxlength="150" aria-describedby="df-kennel-help">
            <small id="df-kennel-help">Несколько названий через точку с запятой</small>
          </label>
        </fieldset>
      </section>
      ${cfg.shadow&&html`<small id="df-pending" hidden>Сохраним заявку без цен. Оформление доступно после одобрения.</small>`}
      ${orderFields(previous,edit?.linked||changing&&repeat.change?.linked&&!!previous.orderWarehouse,edit?[]:managers,actorId,cfg.shadow)}
      <section class="df-box">
        <h2><span>3</span>Товары</h2>
        <div id="df-series-notice" tabindex="-1" role="status" hidden data-notice="${JSON.stringify(edit?.seriesNotice || null)}">
          <b></b><div></div><small></small>
          <button id="df-lot-replace" class="df-link" type="button" aria-controls="df-lots" aria-haspopup="dialog">Подобрать замену</button>
          <button id="df-lot-refresh" class="df-link" type="button" hidden>Обновить остатки</button>
        </div>
        ${edit && (previous.offer
          ? html`<small class="df-offer">Состав, склад и цены закреплены по акции «${previous.offer.title}». Чтобы изменить товары, повторите заказ с актуальными акциями.</small>`
          : html`<small>Для товаров из заказа сохраняется их цена. Новые позиции добавляются по цене каталога.</small>`)}
        ${!edit && !cfg.shadow && html`<small id="df-offer-status" role="status" hidden></small>`}
        ${productPicker()}
        <div id="df-cart"></div>
        ${!edit && !cfg.shadow && html`<div id="df-offer-gift" class="df-offer" hidden></div>`}
      </section>
      ${receivingAndPayment({cfg,client,edit,repeat,previous,changing})}
    </div>
    <aside class="df-box df-total">
      <h2>${edit ? 'Заказ № ' + edit.id : 'Сумма заказа'}</h2>
      <div id="df-buyer"></div>
      <small id="df-routing" hidden></small>
      ${changing&&repeat.total>0&&html`<div class="df-row df-before"><span>До изменений</span><b>${rub(repeat.total)}</b></div>`}
      ${edit && html`<div class="df-row df-before"><span>${courier && previous.delivery_price == null ? 'Было без доставки' : 'Было к оплате'}</span>
        <b>${rub(edit.total - points + (previous.delivery_price || 0))}</b></div>`}
      <div aria-live="polite">
        <div class="df-row"><span id="df-count"></span><b id="df-cost"></b></div>
        ${!cfg.shadow&&html`<div id="df-offer" class="df-offer" hidden></div>`}
        ${points > 0 && html`<div class="df-row"><span>Списано баллами</span><b>−${rub(points)}</b></div>`}
        ${!edit && !cfg.shadow && html`<div class="df-row" id="df-points-used" hidden><span>Баллами</span><b></b></div>`}
        <div class="df-row" id="df-delivery-cost"><span id="df-method"></span><b id="df-fee"></b></div>
        <small id="df-warehouse" hidden></small>
        <div class="df-row df-sum"><span id="df-caption">Итого</span><strong id="df-amount"></strong></div>
      </div>
      ${edit && html`<small id="df-draft-summary" hidden></small>`}
      ${edit?.linked&&html`<small>Изменения отправятся в тот же заказ 1С. Склад и способ получения остаются прежними. При автоматическом подборе недостающее количество уйдёт в 1С «К обеспечению».</small>`}
      <small class="df-warning" id="df-phone-warning" role="status" hidden>Нестандартный формат телефона. Проверьте номер перед оформлением.</small>
      <small class="df-warning" id="df-blocked" role="status" hidden></small>
      <div id="df-error" role="alert" tabindex="-1" hidden></div>
      ${!edit && !repeat && html`<button type="button" class="df-link" id="df-phone-conflict" aria-controls="df-buyer-lookup" hidden>Номер уже есть в базе · К покупателю ↑</button>`}
      <a id="df-verify" href="${edit ? edit.href : changing?repeat.href:cfg.shadow?base:base + '?view=all&source=manager'}" target="_blank" rel="noopener" hidden>Проверить ${edit||changing ? 'заказ' : 'список'} в новой вкладке ↗</a>
      <button type="button" id="df-add-products" aria-controls="df-picker" aria-haspopup="dialog" hidden>＋ Добавить товары</button>
      <button type="submit" class="df-submit" disabled>${edit||changing ? 'Сохранить изменения' : isDraftOnly(cfg) ? 'Сохранить черновик' : 'Создать заказ'}</button>
      ${edit && html`<a class="df-cancel" href="${edit.href}">Вернуться к заказу</a>`}
    </aside>
  </form>
  ${productFilters()}
  ${lotPicker()}
  ${(edit||autosave) && html`<script src="/deskDraft.js?v=9" defer></script>`}
  <script src="/deskAddress.js?v=3" defer></script>
  <script src="/deskNotes.js?v=4" defer></script>
  <script src="/deskPrice.js?v=1" defer></script>
  <script src="/deskFilters.js?v=2" defer></script>
  <script src="/deskLots.js?v=4" defer></script>
  ${!edit && !cfg.shadow && html`<script src="/loyaltyPoints.js?v=1" defer></script>
    <script src="/deskRedemption.js?v=3" defer></script>
    <script src="/productOffers.js?v=1" defer></script>
    <script src="/deskPoints.js?v=4" defer></script>`}
  ${!cfg.shadow&&html`<script src="/deskOffers.js?v=1" defer></script>`}
  ${cfg.shadow && html`<script src="/deskPhone.js" defer></script>`}
  ${!edit && !repeat && html`<script src="/deskBuyerLookup.js?v=1" defer></script>`}
  <script src="/deskForm.js?v=45" defer></script>`;
}

module.exports = { form, clientForForm, customerSections };
