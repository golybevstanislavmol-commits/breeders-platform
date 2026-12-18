const { html, rub } = require('./html');
const { ADDR_FIELDS, METHODS, PAYMENTS, deliveryAssets, deliveryPanel } = require('./checkout');
const warehouseLabel = require('./warehouseLabel');
const stores = require('./cities').stores.map(id => [id, warehouseLabel(id)]);

// Номер нужен для оформления на сервере, но при запрете контакта в браузер не передаётся.
const clientForForm = client => client?.stopped ? { ...client, phone: undefined } : client;

function contacts(prefix = '') {
  return html`<div class="df-pair">
    <label>Имя и фамилия<input name="${prefix}name" required maxlength="120"></label>
    <label>Телефон<input type="tel" name="${prefix}phone" required maxlength="30" placeholder="+7 999 000-00-00"></label>
  </div>`;
}

function form({ base, token, key, cfg, days, client, repeat = null }) {
  const methods = Object.keys(METHODS).filter(m => cfg[m]);
  const previous = repeat?.details || {};
  const method = methods.includes(previous.method) ? previous.method : methods[0];
  const address = previous.method === 'courier' ? previous.addr || {} : {};
  const pointChanged = previous.method === 'pickup' && !cfg.pickup_points.includes(previous.point);
  const dynamic = cfg.courier && cfg.delivery?.enabled;
  return html`<link rel="stylesheet" href="/deskForm.css?v=3">
  ${cfg.courier ? deliveryAssets(dynamic) : ''}
  <form class="df" method="post" action="${base}/new" autocomplete="off" data-base="${base}"
    data-delivery="${dynamic ? '' : cfg.courier_price}" data-free="${dynamic ? '' : cfg.free_from}"
    data-client="${JSON.stringify(clientForForm(client) || null)}" data-stores="${JSON.stringify(stores)}">
    <input type="hidden" name="token" value="${token}">
    <input type="hidden" name="key" value="${key}">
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
          <div class="df-info"></div>${!repeat && html`<button type="button" class="df-link" id="df-change">Сменить</button>`}
        </div>
        <div id="df-find">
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
        </fieldset>
      </section>
      <section class="df-box">
        <h2><span>2</span>Товары</h2>
        <small>Остатки справочные. Согласуйте с клиентом количество и сроки.</small>
        <input id="df-product" type="search" placeholder="Название, бренд или артикул" aria-label="Поиск товара" maxlength="100">
        <div class="df-results" id="df-products" aria-live="polite"></div>
        <div id="df-cart"></div>
      </section>
      <section class="df-box">
        <h2><span>3</span>Получение</h2>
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
          <div class="df-addr">
            ${ADDR_FIELDS.map(([k, title, len], i) => html`<label>${k === 'street' ? html`<span data-street-title>${title}</span>` : title}
              <input name="${k}" maxlength="${len}" value="${address[k]}" ${i < 2 && 'required'}></label>`)}
          </div>
          <label>Для курьера<input name="addr_note" maxlength="300" placeholder="Как найти подъезд, код ворот"></label>
          ${dynamic ? deliveryPanel() : html`<div class="df-pair">
            ${days.length > 0 && html`<label>Дата<select name="date"><option value="">Как можно скорее</option>
              ${days.map(d => html`<option value="${d.value}">${d.wd}, ${d.day}</option>`)}
            </select></label>`}
            ${cfg.slots.length > 0 && html`<label>Время<select name="slot"><option value="">Любое</option>
              ${cfg.slots.map(slot => html`<option value="${slot}">${slot}</option>`)}
            </select></label>`}
          </div>`}
          ${cfg.courier_note && html`<small>${cfg.courier_note}</small>`}
          ${!dynamic && cfg.free_from != null && html`<small>Бесплатная доставка от ${rub(cfg.free_from)}</small>`}
        </fieldset>`}
        <label class="df-check"><input type="checkbox" name="who" value="other">Получит другой человек</label>
        <fieldset id="df-other" hidden disabled>${contacts('r_')}</fieldset>
      </section>
      <section class="df-box">
        <h2><span>4</span>Оплата и комментарий</h2>
        <label>Способ оплаты<select name="payment" required>
          ${previous.payment && !cfg.payments.includes(previous.payment) && html`<option value="">Выберите новый способ оплаты</option>`}
          ${cfg.payments.map(p => html`<option value="${p}" ${p === previous.payment && 'selected'}>${PAYMENTS[p][0]}</option>`)}
        </select></label>
        <label>Комментарий к заказу<textarea name="comment" rows="2" maxlength="1000" placeholder="О чём договорились с клиентом"></textarea></label>
      </section>
    </div>
    <aside class="df-box df-total">
      <h2>Сумма заказа</h2>
      <div id="df-buyer"></div>
      <div aria-live="polite">
        <div class="df-row"><span id="df-count"></span><b id="df-cost"></b></div>
        <div class="df-row"><span id="df-method"></span><b id="df-fee"></b></div>
        <div class="df-row df-sum"><span id="df-caption">Итого</span><strong id="df-amount"></strong></div>
      </div>
      <small>Заказ появится в списке новых. Подтвердите его отдельно после проверки.</small>
      <small class="df-warning" id="df-blocked" role="status" hidden></small>
      <div id="df-error" role="alert" tabindex="-1" hidden></div>
      <a id="df-verify" href="${base}?view=all&source=manager" target="_blank" rel="noopener" hidden>Проверить список в новой вкладке ↗</a>
      <button type="submit" class="df-submit" disabled>Создать заказ</button>
    </aside>
  </form>
  <script src="/deskForm.js?v=7" defer></script>`;
}

module.exports = { form, clientForForm };
