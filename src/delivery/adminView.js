const { html } = require('../html');
const { regionalPlan, ckadFile, ckadTemplate, mkadFile, mkadTemplate } = require('./config');

const warehouses = ['Москва', 'Санкт-Петербург', 'Краснодар'];
const days = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const options = () => warehouses.map(w => html`<option>${w}</option>`);
const money = (name, label, hint) => html`<label>${label}
  <input name="${name}" type="number" min="0" max="9999999.99" step="0.01" inputmode="decimal"
    placeholder="${hint || '0'}" ${hint ? '' : 'required'}></label>`;

function dates(name, label) {
  return html`<div class="da-calendar" data-calendar="${name}">
    <label>${label}<input type="date" name="${name}"></label>
    <button type="button" class="da-secondary">Добавить</button>
    <div class="da-chips"></div>
  </div>`;
}

function zoneTemplate() {
  return html`<template id="da-template">
    <section class="panel da-editor">
      <div class="da-row">
        <h2>Маршрут</h2>
        <div class="da-buttons">
          <button type="button" class="da-secondary" data-duplicate>Создать копию</button>
          <button type="button" class="da-remove" data-delete>Удалить</button>
        </div>
      </div>
      <div class="da-fields">
        <label>Название маршрута<input name="name" maxlength="120" required placeholder="Например, Истра и окрестности"></label>
        <div class="da-columns">
          <label>Склад<select name="warehouse">${options()}</select></label>
          <label>Приоритет<input name="priority" type="number" min="-10000" max="10000" step="1" required></label>
          <label class="da-toggle"><input name="active" type="checkbox">Маршрут активен</label>
        </div>
        <p class="da-note">Внутри МКАД и между МКАД и ЦКАД действуют отдельные зоны. За их пределами контур важнее названия, среди равных совпадений учитывается приоритет.</p>

        <h3>Зона доставки</h3>
        <p class="da-note">По одному значению на строку. Подойдут город, район, идентификатор ФИАС или название с регионом, например «Московская область / Истра».</p>
        <div class="da-columns da-two">
          <label>Куда доставляем<textarea name="include" rows="4" placeholder="Истра&#10;Дедовск"></textarea></label>
          <label>Исключения<textarea name="exclude" rows="4" placeholder="Города или районы"></textarea></label>
        </div>
        <div data-assigned hidden>
          <strong>Районы по границе на карте</strong>
          <div class="da-chips"></div>
          <p class="da-note">Крестик убирает только границу района из маршрута. Текстовые правила и нарисованный контур сохраняются.</p>
        </div>
        <div data-omitted hidden>
          <strong>Исключены на карте</strong>
          <div class="da-chips"></div>
          <p class="da-note">Даже если адрес совпадает с текстом или контуром рейса. Нажмите ×, чтобы снять исключение.</p>
        </div>
        <div class="da-ckad" data-ckad hidden>
          <strong data-ring-label></strong>
          <p data-outline></p>
          <div class="da-buttons">
            <button type="button" class="da-secondary" data-restore>Вернуть границу ЦКАД</button>
            <a data-ring-file download>Скачать исходный GeoJSON</a>
          </div>
          <p class="da-note">Граница отделяет зону от районов. Если отключить рейс, для этих адресов придётся согласовать маршрут.</p>
        </div>
      </div>
      <div class="da-row">
        <button type="button" class="da-secondary" data-map-toggle aria-expanded="false">Открыть карту</button>
        <span class="da-note" data-vertices></span>
      </div>
      <div data-map hidden></div>
      <details class="da-coords">
        <summary>Указать границу по координатам</summary>
        <label>Список точек в JSON, сначала долгота, затем широта
          <textarea rows="3" spellcheck="false" placeholder="[[37.3,55.6],[37.6,55.9],[37.8,55.6]]"></textarea>
        </label>
        <p class="da-note">От 3 до 2500 точек. Чтобы удалить границу, очистите поле.</p>
      </details>

      <div class="da-fields">
        <h3>Расписание</h3>
        <fieldset class="da-week">
          <legend>Дни доставки</legend>
          ${days.map((day, i) => html`<label><input type="checkbox" name="days" value="${i + 1}"><span>${day}</span></label>`)}
        </fieldset>
        <label>Заказы на завтра принимаются до, МСК<input type="time" name="cutoff" required></label>
        <div class="da-columns da-two">
          ${dates('closed', 'Отменить доставку')}
          ${dates('extra', 'Добавить рейс')}
        </div>
        <h3>Стоимость и ограничения</h3>
        <div class="da-columns">
          ${money('price', 'Доставка, ₽', 'Бесплатно')}
          ${money('min', 'Заказ от, ₽')}
          ${money('freeFrom', 'Бесплатно от, ₽', 'Без порога')}
        </div>
        <p class="da-note">Для бесплатной доставки оставьте цену пустой или укажите 0 ₽. Если доставка платная, в поле «Бесплатно от» можно задать сумму заказа, при которой доставка станет бесплатной.</p>
      </div>
    </section>
  </template>`;
}

function coverage() {
  return html`<section id="da-coverage" class="dc">
    <div class="dc-top">
      <select id="dc-region" aria-label="Округ или регион"><option value="">Все регионы</option></select>
      <select id="dc-warehouse" aria-label="Склад покрытия"><option value="">Все склады</option>${options()}</select>
      <div id="dc-day" role="group" aria-label="День рейса">
        ${['Вся неделя', ...days].map((day,i) => html`<button type="button" aria-pressed="${i===0?'true':'false'}" data-day="${i}">${day}</button>`)}
      </div>
      <label id="dc-try" class="da-toggle" hidden><input type="checkbox" id="dc-trial">Примерить ЦКАД</label>
    </div>
    <div id="dc-filters" role="group" aria-label="Покрытие районов"></div>
    <div id="dc-rings" aria-label="Зоны Москвы и Подмосковья"></div>
    <p id="dc-info" role="status">Загружаем границы районов…</p>
    <div id="dc-board" hidden>
      <div class="dc-map">
        <div id="dc-map" aria-label="Карта районов доставки"></div>
        <button id="dc-fit" class="da-secondary" type="button">Показать все</button>
        <div id="dc-hover" hidden></div>
      </div>
      <aside class="dc-dock">
        <div class="dc-search">
          <input type="search" autocomplete="off" id="dc-search" aria-label="Найти район или город" placeholder="Район или город">
          <div class="da-row">
            <b id="dc-found" aria-live="polite"></b>
            <button type="button" class="da-route-link" id="dc-bulk">Выбрать все</button>
          </div>
        </div>
        <div id="dc-list" aria-label="Районы"></div>
        <section id="dc-detail" hidden>
          <div class="da-row">
            <strong id="dc-picked"></strong>
            <button class="da-route-link" type="button" id="dc-clear">Снять выбор</button>
          </div>
          <div id="dc-chosen"></div>
          <div id="dc-links"></div>
          <div id="dc-assignment">
          <select id="dc-route" aria-label="Назначить на маршрут"></select>
          <div id="dc-new" hidden>
            <input id="dc-name" aria-label="Название нового маршрута" maxlength="120" placeholder="Название маршрута">
            <select id="dc-store" aria-label="Склад нового маршрута">${options()}</select>
            <fieldset class="da-week">
              <legend>Дни доставки</legend>
              ${days.map((day, i) => html`<label><input type="checkbox" value="${i + 1}"><span>${day}</span></label>`)}
            </fieldset>
          </div>
          <p class="da-note" id="dc-note"></p>
          <button type="button" class="btn small" id="dc-assign">Добавить в маршрут</button>
          </div>
        </section>
      </aside>
    </div>
    <dialog id="dc-split-dialog" aria-labelledby="dc-split-title">
      <div class="dc-split-body">
        <div class="da-row">
          <h2 id="dc-split-title">Разделить район</h2>
          <button type="button" class="da-secondary" id="dc-split-cancel">Отмена</button>
        </div>
        <p id="dc-split-origin"></p>
        <p class="da-note">Можно выходить за границы выбранных районов. Соседние территории останутся без изменений.</p>
        <div id="dc-split-map" data-map></div>
        <div class="dc-split-fields">
          <label>Название новой части<input id="dc-split-name" maxlength="120" required placeholder="Например, северная часть"></label>
          <label>Рейсы новой части<select id="dc-split-route"></select></label>
        </div>
        <div class="da-row">
          <p id="dc-split-info" role="status"></p>
          <button type="button" id="dc-split-apply" class="btn" disabled>Разделить в черновике</button>
        </div>
      </div>
    </dialog>
    <div class="dc-notes">
      <span id="dc-caption"></span>
      <details>
        <summary>Как считаем покрытие</summary>
        <p>Выберите округ целиком или отдельный регион. Склад показывает свои районы и назначенные ему рейсы в соседних регионах. Для нового рейса склад подставляется автоматически, его можно сменить. До настройки рейса у района нет дней доставки.</p>
        <p>МКАД и ЦКАД задают две самостоятельные зоны. По умолчанию обе обслуживаются каждый день, заказы на завтра принимаются до 14:00 МСК. В счётчики районов входят только территории вне колец. Если дорога делит район, для назначения доступна только внешняя часть.</p>
        <p>Показана типовая неделя черновика без разовых дат. Учитываем районы, контуры и совпадения названий. Отдельный город, исключения или пересечение с частью района дают частичное покрытие. Выключенные рейсы не учитываются в днях доставки.</p>
        <p>Назначенный район действует по координатам дома. Для спорных адресов, пересечений рейсов и границ используйте проверку адреса. Кнопка «Примерить ЦКАД» меняет только вид карты.</p>
        <p>Выберите район и нажмите «Разделить район». Для нескольких районов используйте «Разделить территорию». Обведите новую часть и задайте название. Её можно сразу убрать из одного рейса. Остальная территория сохранит прежние настройки. Чтобы убрать район целиком, нажмите «Убрать из маршрута» у нужного рейса.</p>
        <p>Границы упрощены для карты · <a href="/districts/index.json" target="_blank" rel="noopener">Справочник</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors · ODbL 1.0</a></p>
      </details>
    </div>
    <details id="dc-unmatched" hidden><summary></summary><div></div></details>
  </section>`;
}

const scripts = [
  'deliveryMap.js?v=6', 'deliveryNames.js?v=1', 'deliveryDistricts.js?v=2',
  'deliveryOverlap.js?v=1', 'vendor/polygon-clipping.umd.min.js?v=0.15.7',
  'deliveryRings.js?v=1', 'deliveryParts.js?v=1', 'deliveryCoverageModel.js?v=4',
  'deliverySplitEditor.js?v=1', 'deliveryAtlas.js?v=4', 'deliveryCoverage.js?v=5', 'deliveryAdmin.js?v=8',
];
const styles = ['deliveryAdmin.css?v=4', 'deliveryCoverage.css?v=4', 'deliveryMap.css?v=2'];

function adminView({ config, revision, token, status, mapKey = '', offline = false, nonce }) {
  const ckad = ckadTemplate(), mkad = mkadTemplate();
  for (const preset of [mkad, ckad]) {
    const current = config.zones?.find(z => z.id === preset.id);
    if (JSON.stringify(current?.polygon) === JSON.stringify(preset.polygon)) delete preset.polygon;
  }
  const css = offline ? [...styles, 'logisticsMap.css'] : styles;
  const js = offline ? ['logisticsMapLocal.js', ...scripts.map(src => src.split('?')[0])] : scripts;
  const providers = [['Геосаджест', status.suggestYandex], ['Геокодер', status.yandex], ['DaData', status.dadata]];
  if (!offline) providers.unshift(['Яндекс Карты', mapKey]);
  return html`${css.map(url => html`<link rel="stylesheet" href="/${url}">`)}
  <section id="delivery-admin" data-state="${JSON.stringify({ config, revision, status, ckad, mkad, ckadFile, mkadFile, regionalPlan: regionalPlan() })}" data-token="${token}"${offline && html` data-local-map="true"`}>
    <noscript>Для проверки адресов и настройки маршрутов включите JavaScript.</noscript>
    <div id="da-controls">
      ${!offline && html`<div class="da-row da-title">
        <h1>Логистика</h1>
        <a href="/admin/checkout#pickup">Склады самовывоза</a>
        <a href="/admin/delivery/runs">Заказы по рейсам →</a>
      </div>`}
      <div class="da-row da-header">
        <div class="da-switch" role="group" aria-label="Доставка">
          <button type="button" aria-controls="da-coverage" aria-pressed="true">Карта покрытия</button>
          <button type="button" aria-controls="da-check" aria-pressed="false">Проверка адреса</button>
          <button type="button" aria-controls="da-zones" aria-pressed="false">Зоны и маршруты</button>
          <button type="button" aria-controls="da-summary" aria-pressed="false">Сводка маршрутов</button>
        </div>
        <label class="da-toggle"><input id="da-enabled" type="checkbox" ${config.enabled ? 'checked' : ''}>
          Расчёт доставки в магазине</label>
      </div>
      ${coverage()}
      <section id="da-check" hidden>
        <div class="panel da-check-panel">
          <div class="da-row">
            <h2>Проверка адреса</h2>
            <div class="da-buttons">
              ${providers.map(([name, ok]) =>
                html`<span class="da-tag ${ok ? 'da-good' : ''}">${name} · ${ok ? 'ключ задан' : 'выключен'}</span>`)}
            </div>
          </div>
          <p class="da-note">Проверка учитывает несохранённые изменения и работает даже при выключенном расчёте в магазине.</p>
          <form id="da-lookup" autocomplete="off" method="post">
            <div class="da-query">
              <label>Адрес или координаты
                <input name="query" maxlength="300" role="combobox" aria-controls="da-suggestions" aria-expanded="false" aria-autocomplete="list"
                  placeholder="Рязанская область, Рязань, ул. Ленина, 5" autocomplete="off" required>
              </label>
              <div id="da-suggestions" role="listbox" aria-label="Подсказки адреса" hidden></div>
            </div>
            ${money('goods', 'Сумма товаров, ₽')}
            <button type="submit" class="btn">Проверить</button>
          </form>
          <div class="da-buttons da-examples"><span class="da-note">Примеры</span>
            <button type="button" class="da-secondary" data-example="Рязанская область, Рязань, ул. Ленина, 5">Адрес в Рязани</button>
            <button type="button" class="da-secondary" data-example="55.75, 37.61">55.75, 37.61</button>
            <button type="submit" class="da-secondary" form="da-lookup" id="da-try-ckad" hidden>Проверить с ЦКАД</button>
            ${status.dadata && (status.yandex || status.suggestYandex) ? html`
              <button id="da-compare" type="submit" form="da-lookup" class="da-secondary">Сравнить Яндекс и DaData</button>` : ''}
          </div>
          <p class="da-note">Для проверки точки на карте укажите широту и долготу через запятую.</p>
          <p id="da-check-status" role="status"></p>
        </div>
        <section id="da-comparison" class="panel" hidden aria-live="polite">
          <h2>Сравнение сервисов</h2>
          <p class="da-note">Каждый сервис проверяет адрес независимо. В магазине при необходимости используется резервный поиск.</p>
          <div class="da-result-grid" id="da-providers"></div>
        </section>
        <section id="da-result" class="panel" hidden>
          <b id="da-simulation" class="da-note" hidden>Пробный расчёт с ЦКАД. Маршрут включён только для этой проверки.</b>
          <div class="da-row">
            <h2 id="da-verdict"></h2>
            <button type="button" id="da-edit" class="da-secondary">Открыть маршрут</button>
          </div>
          <p id="da-reason" class="da-note"></p>
          <div class="da-result-grid">
            <div>
              <dl id="da-fees"></dl>
              <h3>Ближайшие даты</h3>
              <div id="da-dates"></div>
            </div>
            <div>
              <h3 id="da-label"></h3>
              <dl id="da-address"></dl>
              <button type="button" id="da-preview" class="da-secondary" aria-expanded="false">Открыть карту</button>
            </div>
          </div>
          <div id="da-preview-map" hidden></div>
        </section>
      </section>

      <section id="da-zones" hidden>
        <aside class="panel da-browser">
          <div class="da-row">
            <h2>Маршруты <span id="da-count"></span></h2>
            <button type="button" id="da-new" class="btn small">+ Добавить</button>
          </div>
          <label>Склад<select id="da-filter"><option value="">Все склады</option>${options()}</select></label>
          <label>Найти маршрут<input type="search" id="da-search" placeholder="Город, район или маршрут" autocomplete="off"></label>
          <div id="da-list"></div>
          <button type="button" id="da-add-mkad" class="da-secondary" hidden>Вернуть зону МКАД</button>
          <button type="button" id="da-add-ckad" class="da-secondary" hidden>Вернуть зону ЦКАД</button>
        </aside>
        <div id="da-zone"></div>
      </section>
      <section id="da-summary" hidden>
        <div class="panel">
          <div class="da-row">
            <h2>Маршруты по складам</h2>
            <span class="da-tag" id="da-store-status"></span>
          </div>
          <p class="da-note" id="da-summary-note"></p>
          <div id="da-warehouses"></div>
          <div class="da-row">
            <h3 id="da-selection" aria-live="polite"></h3>
            <button type="button" class="da-secondary" id="da-issues">Что требует внимания</button>
          </div>
          <div id="da-selection-list"></div>
        </div>
        <div class="panel">
          <div class="da-row">
            <h2>Рейсы из Москвы</h2>
            <strong id="da-matched"></strong>
          </div>
          <p class="da-note">Сверяем склад, день недели и текстовые правила городов и районов с исходным графиком.
            Сверка привязана к исходным рейсам. При переносе города в другой рейс или переходе на полигоны проверьте адреса вручную. Разовые изменения дат здесь не учитываются.</p>
          <div id="da-plan"></div>
        </div>
      </section>
      ${zoneTemplate()}
      <p class="da-note da-credit">Границы районов и оси <a href="https://www.openstreetmap.org/relation/2094222" target="_blank" rel="noopener noreferrer">МКАД</a> и ЦКАД · <a href="https://www.openstreetmap.org/relation/2615355" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">ODbL</a></p>
    </div>
    <div id="da-save-bar" hidden>
      <div class="da-messages">
        <p role="status" id="da-save-status"></p>
        <p role="alert" id="da-error"></p>
      </div>
      <div class="da-buttons">
        <button type="button" class="da-secondary" id="da-export" hidden>Скачать черновик</button>
        <button type="button" class="da-remove" id="da-reset">Сбросить</button>
        <button type="button" class="btn" id="da-save">Сохранить</button>
      </div>
    </div>
  </section>
  ${js.map(url => html`<script defer${nonce && html` nonce="${nonce}"`}${!offline && url.startsWith('deliveryMap.js?') &&
    html` id="delivery-yandex-map" data-key="${mapKey}"`} src="/${url}"></script>`)}`;
}

module.exports = { adminView, scripts, styles };
