const { html, rub } = require('./html');
const { isCustomPayment, onReceipt, paymentNote, paymentOption } = require('./paymentMethods');
const { editPaymentConfig } = require('./deskPayments');
const { ADDR_FIELDS, METHODS, deliveryAssets, deliveryPanel, deliveryDay, deliveryCost, deliveryPrice } = require('./checkout');
const warehouseLabel = require('./warehouseLabel');
const { SORTS } = require('./catalog');
const { locations, describe } = require('./pickup');
const stores = require('./cities').stores.map(id => [id, warehouseLabel(id)]);

// При запрете контакта не передаём в браузер телефон и адресную книгу.
const clientForForm = client => client?.stopped
  ? { ...client, phone: undefined, addresses: undefined, hasAddresses: undefined } : client;

function contacts(prefix = '', person = {}) {
  return html`<div class="df-pair">
    <label>Имя и фамилия<input name="${prefix}name" required maxlength="120" value="${person.name}"></label>
    <label>Телефон<input type="tel" name="${prefix}phone" required maxlength="30" value="${person.phone}" placeholder="+7 999 000-00-00"></label>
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

function pickupOptions(cfg, previous, linked) {
  const points = locations(cfg);
  const hadPickup = previous.method === 'pickup';
  const old = previous.pickup_location;
  const current = hadPickup && points.find(p => p.point === previous.point);
  // Ключ склада сохраняется даже после переезда. Прежний адрес нельзя подтвердить молча.
  const moved = old && current && (old.address !== current.address || old.city !== current.city);
  const reselect = hadPickup && (!current || moved || (!old && current.address));
  const last = describe(previous);
  const selected = reselect ? null : current || (points.length === 1 && points[0]);
  return html`<fieldset id="df-pickup" aria-labelledby="df-warehouse-title">
    <div class="df-row"><b id="df-warehouse-title">Пункт самовывоза</b><small>Бесплатно</small></div>
    ${reselect && html`<div class="df-repeat df-warning">
      <b>${!current ? 'Прежний пункт самовывоза недоступен' : moved ? 'Адрес склада изменился' : 'Проверьте адрес склада'}</b>
      ${last && html`<span>В заказе · ${last}</span>`}
      <span>Уточните адрес у клиента и выберите пункт выдачи.</span>
    </div>`}
    ${points.map((p, i) => html`<label class="df-warehouse">
      <input type="radio" name="point" value="${i}" ${linked && p.point!==previous.point && 'disabled'} data-place="${[p.city,p.address].filter(Boolean).join(', ')}" data-hours="${p.hours}" required ${p === selected && 'checked'}>
      <span class="df-location">
        <b>${p.city}</b>
        ${p.address && html`<span>${p.address}</span>`}
        ${p.hours && html`<small>Выдача · ${p.hours}</small>`}
        ${p.note && html`<small class="df-pickup-note">${p.note}</small>`}
      </span>
    </label>`)}
  </fieldset>`;
}

function orderFields(previous,linked,managers=[],actorId) {
  const {warehouseFor}=require('./onec/intake');
  const {warehouse}=require('./onec/orderRouting');
  const current=previous.orderWarehouse || (linked && warehouse(previous));
  const available=stores.filter(([id])=>warehouseFor(id));
  return html`<section class="df-box">
    <h2><span>2</span>Данные заказа</h2>
    ${!!managers.length&&html`<label>Менеджер 1С
      <select name="order_manager" required>
        ${!managers.some(m=>m.id===actorId)&&html`<option value="" disabled selected>Выберите менеджера</option>`}
        ${managers.map(m=>html`<option value="${m.id}:${m.revision}" ${m.id===actorId&&'selected'}>${m.name}</option>`)}
      </select>
      <small>Укажем в заказе и счёте 1С. При первом заказе закрепим за ним клиента, если ответственного ещё нет.</small>
    </label>`}
    <label>Склад заказа
      <select name="orderWarehouse" ${linked||!available.length?'disabled':'required'}>
        ${(!linked||!available.some(([key])=>key===current))&&html`<option value="">${linked?warehouseLabel(current)||'По данным 1С':available.length?'Выберите склад':'Нет связи со складами 1С'}</option>`}
        ${available.map(([id,name])=>html`<option value="${id}" ${current===id&&'selected'}>${name}</option>`)}
      </select>
    </label>
    <small>${linked?'Склад зафиксирован в проведённом заказе 1С.':'Резерв оформляется на выбранном складе. Пункт выдачи и маршрут выбираются отдельно.'}</small>
  </section>`;
}

function productPicker() {
  return html`<button type="button" id="df-picker-open" class="df-link" aria-controls="df-picker" aria-haspopup="dialog">
    <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
      <circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5 5"/>
    </svg>Подобрать товары
  </button>
  <dialog id="df-picker" aria-labelledby="df-picker-title">
    <header class="df-row">
      <h2 id="df-picker-title">Подбор товаров</h2>
      <button type="button" id="df-picker-close" class="df-close" aria-label="Закрыть подбор товаров">×</button>
    </header>
    <div class="df-find-product">
      <input id="df-product" type="search" placeholder="Название, артикул, штрихкод" aria-label="Поиск товара"
        aria-controls="df-products" enterkeyhint="search" maxlength="100" autofocus>
    </div>
    <div class="df-tools">
      <button type="button" id="df-filters-open" aria-controls="df-filters" aria-haspopup="dialog">
        <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true">
          <path d="M2 6h3m4 0h9M2 14h9m4 0h3"/><circle cx="7" cy="6" r="2"/><circle cx="13" cy="14" r="2"/>
        </svg>Фильтры<b id="df-filters-count" hidden></b>
      </button>
      <select id="df-sort" aria-label="Сортировка товаров">
        ${Object.entries(SORTS).map(([value,label])=>html`<option value="${value}" ${value==='popular'?'selected':''}>${label}</option>`)}
      </select>
      <label class="df-check" id="df-available-wrap" hidden><input type="checkbox" id="df-available"><span></span></label>
    </div>
    <div id="df-chips" aria-label="Выбранные фильтры"></div>
    <div class="df-results" id="df-products" role="group" aria-label="Результаты поиска товаров"></div>
    <footer class="df-row">
      <div role="status" aria-atomic="true"><small id="df-picker-count"></small><strong id="df-picker-cost"></strong>
        <small id="df-picker-offer" hidden></small></div>
      <button type="button" id="df-picker-done" class="btn">К заказу</button>
    </footer>
  </dialog>`;
}

// У фильтров своя форма. Выбор товара не изменяет поля заказа или его черновик.
function productFilters() {
  return html`<dialog id="df-filters" aria-labelledby="df-filters-title">
    <form class="df-filter-panel" autocomplete="off">
      <header><h2 id="df-filters-title">Фильтры</h2>
        <button type="button" class="df-close" aria-label="Закрыть фильтры" autofocus>×</button></header>
      <div class="df-filter-context"></div>
      <div class="df-filter-body">
        <p role="status" class="df-filter-note"></p>
        <div class="df-filter-groups"></div>
        <fieldset class="df-filter-range"><legend>Цена, ₽</legend>
          <input name="pmin" type="number" min="0" max="9999999" inputmode="numeric" placeholder="От" aria-label="Цена от">
          <input name="pmax" type="number" min="0" max="9999999" inputmode="numeric" placeholder="До" aria-label="Цена до">
        </fieldset>
      </div>
      <footer><button class="btn ghost" type="button" id="df-filters-reset">Сбросить</button>
        <button class="btn" id="df-filters-apply" type="submit" aria-live="polite">Показать</button></footer>
    </form>
  </dialog>`;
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

function comments(cfg, edit, stopped) {
  if (edit && !edit.notes) return html`<label>Комментарий к заказу<textarea name="comment" rows="2" maxlength="1000" placeholder="О чём договорились с клиентом">${edit.comment}</textarea></label>`;
  if (edit && stopped) return '';
  const d=edit?.details || {};
  const saved={method:d.method,date:d.date,slot:d.slot,review:d.payment_review,
    number:edit && require('./onec/simulator').number(edit.id),
    payment:d.payment,checkPayment:!!edit && require('./orderFlow').reviewPayment({details:d,points_used:edit.points})};
  const box=(key,label,value)=>html`<div class="df-note">
    <label>${label}<textarea name="${key}" rows="5" maxlength="2000" wrap="soft">
${value}</textarea></label>
    <button class="df-link" type="button" data-refresh-note="${key}" aria-label="${'Восстановить шаблон поля «'+label+'»'}" hidden>Восстановить шаблон</button>
  </div>`;
  return html`<fieldset id="df-notes" data-saved="${JSON.stringify(saved)}">
    <small>В 1С уйдёт текст из этих полей. Можно изменить или удалить любую строку.${!edit && ' Вместо {номер} подставится номер заказа сайта.'}</small>
    ${box('onec_comment','Комментарий к заказу в 1С',edit?.notes?.order)}
    ${cfg.courier && html`<fieldset id="df-delivery-note">
      ${box('onec_delivery','Дополнительная информация по доставке',edit?.notes?.delivery)}
    </fieldset>`}
  </fieldset>`;
}

function form({ base, token, key, cfg, client, managers, actorId, repeat = null, edit = null }) {
  const methods = Object.keys(METHODS).filter(m => cfg[m]);
  const previous = edit?.details || repeat?.details || {};
  const paymentCfg = edit ? editPaymentConfig(cfg, previous, edit.linked) : cfg;
  const { payments } = paymentCfg;
  const preferred = repeat && ['cash', 'qr'].includes(previous.payment) ? 'qr_cash' : previous.payment;
  const payment = preferred || payments[0];
  const other = !!edit && !!previous.for_other;
  const courier = !!edit && previous.method === 'courier';
  const points = edit?.points || 0;
  const method = methods.includes(previous.method) ? previous.method : methods[0];
  const address = previous.method === 'courier' ? previous.addr || {} : {};
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  const today = require('./delivery/runs').moscowDay();
  const initialDate = courier && previous.date >= today ? previous.date : '';
  return html`<link rel="stylesheet" href="/deskForm.css?v=25">
  <link rel="stylesheet" href="/deskLots.css?v=2">
  ${cfg.courier ? deliveryAssets(dynamic) : ''}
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
    ${edit && 'inert'}
    data-delivery="${dynamic ? '' : deliveryPrice(cfg, 'courier', 0)}" data-free="${dynamic ? '' : cfg.free_from}"
    data-client="${JSON.stringify(clientForForm(client) || null)}" data-stores="${JSON.stringify(stores)}">
    <input type="hidden" name="token" value="${token}">
    ${edit ? html`<input type="hidden" name="version" value="${edit.version}" data-order="${edit.id}" data-lines="${JSON.stringify(edit.lines)}"
      data-total="${edit.total}" data-fee="${previous.delivery_price}" data-points="${points}" data-max-pct="${edit.maxPct}"
      data-offer="${JSON.stringify(previous.offer || null)}">`
      : html`<input type="hidden" name="key" value="${key}">`}
    <input type="hidden" name="revision" value="${require('./services/checkoutConfig').checkoutRevision(cfg,'desk')}">
    <input type="hidden" name="subject">
    ${!edit && html`<input type="hidden" name="first_phone">`}
    ${repeat && html`<input type="hidden" name="repeat_id" value="${repeat.id}" data-lines="${JSON.stringify(repeat.lines)}">`}
    <noscript>Для оформления заказа включите JavaScript в браузере.</noscript>
    ${edit && html`<div class="df-draft" id="df-draft">
      <div><b role="status">Черновик сохранится автоматически</b>
        <small>Только для вас. Заказ изменится после нажатия «Сохранить изменения».</small></div>
      <button type="button" class="df-link" hidden>Удалить черновик</button>
      <details hidden><summary>Посмотреть мой черновик</summary></details>
    </div>`}
    <div class="df-main">
      ${repeat && html`<div class="df-repeat">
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
            <input id="df-client" type="search" aria-label="Поиск клиента" placeholder="Телефон, имя или питомник" maxlength="100">
            <button type="button" class="df-link" id="df-create">+ Новый клиент</button>
          </div>
          <div class="df-results" id="df-clients" aria-live="polite"></div>
        </div>
        <fieldset id="df-missing" hidden disabled>
          <label>Имя и фамилия для заказа<input name="buyer_name" required maxlength="120"></label>
        </fieldset>
        <fieldset id="df-new" hidden disabled>
          ${contacts()}
          <div id="df-buyer-lookup" class="df-lookup" role="status" tabindex="-1" hidden></div>
        </fieldset>`}
        <fieldset id="df-kennels" hidden disabled>
          <label>Название питомника
            <input name="kennel_names" maxlength="150" aria-describedby="df-kennel-help">
            <small id="df-kennel-help">Несколько названий через точку с запятой</small>
          </label>
        </fieldset>
      </section>
      ${orderFields(previous,edit?.linked,edit?[]:managers,actorId)}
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
        ${!edit && html`<small id="df-offer-status" role="status" hidden></small>`}
        ${productPicker()}
        <div id="df-cart"></div>
        ${!edit && html`<div id="df-offer-gift" class="df-offer" hidden></div>`}
      </section>
      <section class="df-box">
        <h2><span>4</span>Получение</h2>
        ${edit && edit.address && (!previous.method || (courier && !address.street)) && html`<small class="df-warning">Адрес в заказе · ${edit.address}. Проверьте способ получения и заполните адрес по полям.</small>`}
        ${previous.method && previous.method !== method && html`<small class="df-warning">Прежний способ получения недоступен. Согласуйте новый с клиентом.</small>`}
        <div class="df-switch" role="radiogroup" aria-label="Способ получения">${methods.map(m => html`<label>
          <input type="radio" name="method" value="${m}" ${edit?.linked && m!==previous.method && 'disabled'} ${m === method && 'checked'}><span>${METHODS[m]}</span></label>`)}
        </div>
        ${cfg.pickup && pickupOptions(cfg, previous, edit?.linked)}
        ${cfg.courier && html`<fieldset id="df-courier">
          <div id="df-addresses" role="group" aria-labelledby="df-address-title" hidden>
            <b id="df-address-title">Адреса клиента</b>
            <div id="df-address-list" aria-live="polite"></div>
            <small>Проверьте адрес у клиента. Изменения сохранятся только в этом заказе.</small>
          </div>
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
              ${cfg.slots.map(slot => html`<option value="${slot}" ${courier && previous.slot === slot && 'selected'}>${slot}</option>`)}
            </select></label>`}
          </div>`}
          ${cfg.courier_note && html`<small>${cfg.courier_note}</small>`}
          ${!dynamic && cfg.courier_price > 0 && cfg.free_from > 0 && html`<small>Бесплатная доставка от ${rub(cfg.free_from)}</small>`}
          </fieldset>
          <label>Дата доставки
            <input type="date" name="date" data-desk-date min="${today}" value="${initialDate}" ${initialDate && 'required'}>
            <small>Можно выбрать сегодня или любой будущий день, даже вне графика рейсов.</small>
          </label>
        </fieldset>`}
        ${(!edit || !client.stopped) && html`<label class="df-check"><input type="checkbox" name="who" value="other" ${other && 'checked'}>Получит другой человек</label>
        <fieldset id="df-other" ${!other && 'hidden disabled'}>${contacts('r_', other ? previous : {})}</fieldset>`}
      </section>
      <section class="df-box">
        <h2><span>5</span>Оплата и комментарий</h2>
        <label>Способ оплаты<select name="payment" required>
          ${!payments.includes(payment) && html`<option value="" disabled selected>Выберите новый способ оплаты</option>`}
          ${payments.map(p => {
            const [label] = paymentOption(paymentCfg, p);
            const note = paymentNote(p, isCustomPayment(p) ? label : undefined);
            return html`<option value="${p}" data-receipt="${onReceipt(p)?1:0}" data-payment-note="${note}" ${p === payment && 'selected'}>${label}</option>`;
          })}
        </select></label>
        ${edit?.linked && payment==='online' && html`<small>Способ оплаты изменить нельзя. Сумма к оплате обновится после сверки с 1С.</small>`}
        ${!edit && html`<div id="df-points" hidden>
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
        ${comments(cfg,edit,client?.stopped)}
      </section>
    </div>
    <aside class="df-box df-total">
      <h2>${edit ? 'Заказ № ' + edit.id : 'Сумма заказа'}</h2>
      <div id="df-buyer"></div>
      <small id="df-routing" hidden></small>
      ${edit && html`<div class="df-row df-before"><span>${courier && previous.delivery_price == null ? 'Было без доставки' : 'Было к оплате'}</span>
        <b>${rub(edit.total - points + (previous.delivery_price || 0))}</b></div>`}
      <div aria-live="polite">
        <div class="df-row"><span id="df-count"></span><b id="df-cost"></b></div>
        <div id="df-offer" class="df-offer" hidden></div>
        ${points > 0 && html`<div class="df-row"><span>Списано баллами</span><b>−${rub(points)}</b></div>`}
        ${!edit && html`<div class="df-row" id="df-points-used" hidden><span>Баллами</span><b></b></div>`}
        <div class="df-row" id="df-delivery-cost"><span id="df-method"></span><b id="df-fee"></b></div>
        <small id="df-warehouse" hidden></small>
        <div class="df-row df-sum"><span id="df-caption">Итого</span><strong id="df-amount"></strong></div>
      </div>
      ${edit && html`<small id="df-draft-summary" hidden></small>`}
      ${edit?.linked&&html`<small>Изменения отправятся в тот же заказ 1С. Склад и способ получения остаются прежними. При автоматическом подборе недостающее количество уйдёт в 1С «К обеспечению».</small>`}
      <small class="df-warning" id="df-phone-warning" role="status" hidden>Нестандартный формат телефона. Проверьте номер перед отправкой в 1С.</small>
      <small class="df-warning" id="df-blocked" role="status" hidden></small>
      <div id="df-error" role="alert" tabindex="-1" hidden></div>
      ${!edit && !repeat && html`<button type="button" class="df-link" id="df-phone-conflict" aria-controls="df-buyer-lookup" hidden>Номер уже есть в базе · К покупателю ↑</button>`}
      <a id="df-verify" href="${edit ? edit.href : base + '?view=all&source=manager'}" target="_blank" rel="noopener" hidden>Проверить ${edit ? 'заказ' : 'список'} в новой вкладке ↗</a>
      <button type="button" id="df-add-products" aria-controls="df-picker" aria-haspopup="dialog" hidden>＋ Добавить товары</button>
      <button type="submit" class="df-submit" disabled>${edit ? 'Сохранить изменения' : 'Создать заказ'}</button>
      ${edit && html`<a class="df-cancel" href="${edit.href}">Вернуться к заказу</a>`}
    </aside>
  </form>
  ${productFilters()}
  ${lotPicker()}
  ${edit && html`<script src="/deskDraft.js?v=8" defer></script>`}
  <script src="/deskAddress.js?v=3" defer></script>
  <script src="/deskNotes.js?v=4" defer></script>
  <script src="/deskPrice.js?v=1" defer></script>
  <script src="/deskFilters.js?v=2" defer></script>
  <script src="/deskLots.js?v=3" defer></script>
  ${!edit && html`<script src="/loyaltyPoints.js?v=1" defer></script>
    <script src="/deskRedemption.js?v=3" defer></script>
    <script src="/productOffers.js?v=1" defer></script>
    <script src="/deskPoints.js?v=4" defer></script>`}
  <script src="/deskOffers.js?v=1" defer></script>
  ${!edit && !repeat && html`<script src="/deskBuyerLookup.js?v=1" defer></script>`}
  <script src="/deskForm.js?v=41" defer></script>`;
}

module.exports = { form, clientForForm };
