const { html, rub } = require('./html');
const { ADDR_FIELDS, METHODS, PAYMENTS, deliveryAssets, deliveryPanel, deliveryDay, deliveryCost } = require('./checkout');
const warehouseLabel = require('./warehouseLabel');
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

function form({ base, token, key, cfg, days, client, repeat = null, edit = null }) {
  const methods = Object.keys(METHODS).filter(m => cfg[m]);
  const previous = edit?.details || repeat?.details || {};
  const other = !!edit && !!previous.for_other;
  const courier = !!edit && previous.method === 'courier';
  const points = edit?.points || 0;
  const method = methods.includes(previous.method) ? previous.method : methods[0];
  const address = previous.method === 'courier' ? previous.addr || {} : {};
  const pointChanged = previous.method === 'pickup' && !cfg.pickup_points.includes(previous.point);
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  return html`<link rel="stylesheet" href="/deskForm.css?v=5">
  ${cfg.courier ? deliveryAssets(dynamic) : ''}
  <form class="df" method="post" action="${base}${edit ? '/' + edit.id + '/edit' : '/new'}" autocomplete="off" data-base="${base}"
    data-delivery="${dynamic ? '' : cfg.courier_price}" data-free="${dynamic ? '' : cfg.free_from}"
    data-client="${JSON.stringify(clientForForm(client) || null)}" data-stores="${JSON.stringify(stores)}">
    <input type="hidden" name="token" value="${token}">
    ${edit ? html`<input type="hidden" name="version" value="${edit.version}" data-lines="${JSON.stringify(edit.lines)}"
      data-total="${edit.total}" data-fee="${previous.delivery_price}" data-points="${points}" data-max-pct="${edit.maxPct}">`
      : html`<input type="hidden" name="key" value="${key}">`}
    <input type="hidden" name="revision" value="${require('./services/checkoutConfig').checkoutRevision(cfg,'desk')}">
    <input type="hidden" name="subject">
    ${repeat && html`<input type="hidden" name="repeat_id" value="${repeat.id}" data-lines="${JSON.stringify(repeat.lines)}">`}
    <noscript>Для оформления заказа включите JavaScript в браузере.</noscript>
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
          <label class="df-check"><input type="checkbox" name="consent" value="yes" required>
            Клиент согласился на обработку персональных данных для оформления заказа</label>
          <small>Без личного кабинета и СМС. Номер останется неподтверждённым.</small>
        </fieldset>`}
      </section>
      <section class="df-box">
        <h2><span>2</span>Товары</h2>
        ${edit && html`<small>Для товаров из заказа сохраняется их цена. Новые позиции добавляются по цене каталога.</small>`}
        <small>Остатки справочные. Согласуйте с клиентом количество и сроки.</small>
        <input id="df-product" type="search" placeholder="Название, бренд или артикул" aria-label="Поиск товара" maxlength="100">
        <div class="df-results" id="df-products" aria-live="polite"></div>
        <div id="df-cart"></div>
      </section>
      <section class="df-box">
        <h2><span>3</span>Получение</h2>
        ${edit && edit.address && (!previous.method || (courier && !address.street)) && html`<small class="df-warning">Адрес в заказе · ${edit.address}. Проверьте способ получения и заполните адрес по полям.</small>`}
        ${previous.method && previous.method !== method && html`<small class="df-warning">Прежний способ получения недоступен. Согласуйте новый с клиентом.</small>`}
        <div class="df-switch" role="radiogroup" aria-label="Способ получения">${methods.map(m => html`<label>
          <input type="radio" name="method" value="${m}" ${m === method && 'checked'}><span>${METHODS[m]}</span></label>`)}
        </div>
        ${cfg.pickup && html`<fieldset id="df-pickup">
          <label>Пункт самовывоза<select name="point" required>
            ${(cfg.pickup_points.length > 1 || pointChanged) && html`<option value="">Выберите пункт</option>`}
            ${cfg.pickup_points.map((p, i) => html`<option value="${i}" ${p === previous.point && 'selected'}>${warehouseLabel(p)}</option>`)}
          </select></label>
          ${pointChanged && html`<small class="df-warning">Прежнего пункта самовывоза нет в списке. Уточните адрес у клиента.</small>`}
        </fieldset>`}
        ${cfg.courier && html`<fieldset id="df-courier">
          <div id="df-addresses" role="group" aria-labelledby="df-address-title" hidden>
            <b id="df-address-title">Адреса клиента</b>
            <div id="df-address-list" aria-live="polite"></div>
            <small>Проверьте адрес у клиента. Изменения сохранятся только в этом заказе.</small>
          </div>
          <div class="df-addr">
            ${ADDR_FIELDS.map(([k, title, len], i) => html`<label>${k === 'street' ? html`<span data-street-title>${title}</span>` : title}
              <input name="${k}" maxlength="${len}" value="${address[k]}" ${i < 2 && 'required'}></label>`)}
          </div>
          <label>Для курьера<input name="addr_note" maxlength="300" value="${courier && (previous.addr_note || address.note)}" placeholder="Как найти подъезд, код ворот"></label>
          ${courier && html`<div class="df-repeat">
            <b id="df-terms">Доставка в заказе</b>
            <span>${[deliveryDay(previous), previous.slot, previous.delivery?.route, deliveryCost(previous)].filter(Boolean).join(' · ')}</span>
            <label id="df-preserve" class="df-check"><input id="df-recalculate" type="checkbox">Пересчитать доставку${(dynamic || days.length > 0) && ' и выбрать дату'}</label>
            <small id="df-reason" hidden>После изменения адреса или суммы товаров проверьте новые условия доставки.</small>
          </div>`}
          <fieldset id="df-schedule">
          ${dynamic ? deliveryPanel(courier && previous.date) : html`<div class="df-pair">
            ${days.length > 0 && html`<label>Дата<select name="date"><option value="">Как можно скорее</option>
              ${days.map(d => html`<option value="${d.value}" ${courier && previous.date === d.value && 'selected'}>${d.wd}, ${d.day}</option>`)}
            </select></label>`}
            ${cfg.slots.length > 0 && html`<label>Время<select name="slot"><option value="">Любое</option>
              ${cfg.slots.map(slot => html`<option value="${slot}" ${courier && previous.slot === slot && 'selected'}>${slot}</option>`)}
            </select></label>`}
          </div>`}
          ${cfg.courier_note && html`<small>${cfg.courier_note}</small>`}
          ${!dynamic && cfg.free_from != null && html`<small>Бесплатная доставка от ${rub(cfg.free_from)}</small>`}
          </fieldset>
        </fieldset>`}
        ${(!edit || !client.stopped) && html`<label class="df-check"><input type="checkbox" name="who" value="other" ${other && 'checked'}>Получит другой человек</label>
        <fieldset id="df-other" ${!other && 'hidden disabled'}>${contacts('r_', other ? previous : {})}</fieldset>`}
      </section>
      <section class="df-box">
        <h2><span>4</span>Оплата и комментарий</h2>
        <label>Способ оплаты<select name="payment" required>
          ${previous.payment && !cfg.payments.includes(previous.payment) && html`<option value="">Выберите новый способ оплаты</option>`}
          ${cfg.payments.map(p => html`<option value="${p}" ${p === previous.payment && 'selected'}>${PAYMENTS[p][0]}</option>`)}
        </select></label>
        <label>Комментарий к заказу<textarea name="comment" rows="2" maxlength="1000" placeholder="О чём договорились с клиентом">${edit?.comment}</textarea></label>
      </section>
    </div>
    <aside class="df-box df-total">
      <h2>${edit ? 'Заказ № ' + edit.id : 'Сумма заказа'}</h2>
      <div id="df-buyer"></div>
      ${edit && html`<div class="df-row df-before"><span>${courier && previous.delivery_price == null ? 'Было без доставки' : 'Было к оплате'}</span>
        <b>${rub(edit.total - points + (previous.delivery_price || 0))}</b></div>`}
      <div aria-live="polite">
        <div class="df-row"><span id="df-count"></span><b id="df-cost"></b></div>
        ${points > 0 && html`<div class="df-row"><span>Списано баллами</span><b>−${rub(points)}</b></div>`}
        <div class="df-row"><span id="df-method"></span><b id="df-fee"></b></div>
        <div class="df-row df-sum"><span id="df-caption">Итого</span><strong id="df-amount"></strong></div>
      </div>
      ${!edit && html`<small>Заказ появится в списке новых. Подтвердите его отдельно после проверки.</small>`}
      <small class="df-warning" id="df-blocked" role="status" hidden></small>
      <div id="df-error" role="alert" tabindex="-1" hidden></div>
      <a id="df-verify" href="${edit ? edit.href : base + '?view=all&source=manager'}" target="_blank" rel="noopener" hidden>Проверить ${edit ? 'заказ' : 'список'} в новой вкладке ↗</a>
      <button type="submit" class="df-submit" disabled>${edit ? 'Сохранить изменения' : 'Создать заказ'}</button>
      ${edit && html`<a class="df-cancel" href="${edit.href}">Вернуться без сохранения</a>`}
    </aside>
  </form>
  <script src="/deskForm.js?v=9" defer></script>`;
}

module.exports = { form, clientForForm };
