import { weekdays, type Settings, type Zone } from './logisticsModel';

type Preset = Omit<Zone, 'polygon'> & Partial<Pick<Zone, 'polygon'>>;
export type MapScreen = {
  screen: 'map'; token: string; nonce?: string;
  settings: Omit<Settings, 'mkad' | 'ckad'> & { mkad: Preset; ckad: Preset };
  scripts: string[]; styles: string[]; warehouses: string[];
};

type Warehouses = Pick<MapScreen, 'warehouses'>;
function WarehouseOptions({ warehouses }: Warehouses) {
  return <>{warehouses.map(name => <option key={name}>{name}</option>)}</>;
}

type Amount = { name: 'price' | 'min' | 'freeFrom' | 'goods'; label: string; hint?: string };
function Money({ name, label, hint }: Amount) {
  return <label>{label}
    <input name={name} type="number" min="0" max="9999999.99" step="0.01" inputMode="decimal"
      placeholder={hint ?? '0'} required={!hint} />
  </label>;
}

function Calendar({ name, label }: { name: 'closed' | 'extra'; label: string }) {
  return <div className="da-calendar" data-calendar={name}>
    <label>{label}<input type="date" name={name} /></label>
    <button type="button" className="da-secondary">Добавить</button>
    <div className="da-chips" />
  </div>;
}

// One inert panel. The route editor keeps a live copy only for each visited
// route so switching tabs never resets partially entered dates or coordinates.
function ZoneTemplate({ warehouses }: Warehouses) {
  return <template id="da-template">
    <section className="panel da-editor">
      <div className="da-row">
        <h2>Маршрут</h2>
        <div className="da-buttons">
          <button type="button" className="da-secondary" data-duplicate="">Создать копию</button>
          <button type="button" className="da-remove" data-delete="">Удалить</button>
        </div>
      </div>
      <div className="da-fields">
        <label>Название маршрута<input name="name" maxLength={120} required placeholder="Например, Истра и окрестности" /></label>
        <div className="da-columns">
          <label>Склад<select name="warehouse"><WarehouseOptions warehouses={warehouses} /></select></label>
          <label>Приоритет<input name="priority" type="number" min="-10000" max="10000" step="1" required /></label>
          <label className="da-toggle"><input name="active" type="checkbox" />Маршрут активен</label>
        </div>
        <p className="da-note">Внутри МКАД и между МКАД и ЦКАД действуют отдельные зоны. За их пределами контур важнее названия, среди равных совпадений учитывается приоритет.</p>
        <h3>Зона доставки</h3>
        <p className="da-note">По одному значению на строку. Подойдут город, район, идентификатор ФИАС или название с регионом, например «Московская область / Истра».</p>
        <div className="da-columns da-two">
          <label>Куда доставляем<textarea name="include" rows={4} placeholder={'Истра\nДедовск'} /></label>
          <label>Исключения<textarea name="exclude" rows={4} placeholder="Города или районы" /></label>
        </div>
        <div data-assigned="" hidden>
          <strong>Районы по границе на карте</strong>
          <div className="da-chips" />
          <p className="da-note">Крестик убирает только границу района из маршрута. Текстовые правила и нарисованный контур сохраняются.</p>
        </div>
        <div data-omitted="" hidden>
          <strong>Исключены на карте</strong>
          <div className="da-chips" />
          <p className="da-note">Даже если адрес совпадает с текстом или контуром рейса. Нажмите ×, чтобы снять исключение.</p>
        </div>
        <div className="da-ckad" data-ckad="" hidden>
          <strong data-ring-label="" />
          <p data-outline="" />
          <div className="da-buttons">
            <button type="button" className="da-secondary" data-restore="">Вернуть границу ЦКАД</button>
            <a data-ring-file="" download>Скачать исходный GeoJSON</a>
          </div>
          <p className="da-note">Граница отделяет зону от районов. Если отключить рейс, для этих адресов придётся согласовать маршрут.</p>
        </div>
      </div>
      <div className="da-row">
        <button type="button" className="da-secondary" data-map-toggle="" aria-expanded="false">Открыть карту</button>
        <span className="da-note" data-vertices="" />
      </div>
      <div data-map="" hidden />
      <details className="da-coords">
        <summary>Указать границу по координатам</summary>
        <label>Список точек в JSON, сначала долгота, затем широта
          <textarea rows={3} spellCheck={false} placeholder="[[37.3,55.6],[37.6,55.9],[37.8,55.6]]" />
        </label>
        <p className="da-note">От 3 до 2500 точек. Чтобы удалить границу, очистите поле.</p>
      </details>
      <div className="da-fields">
        <h3>Расписание</h3>
        <fieldset className="da-week">
          <legend>Дни доставки</legend>
          {weekdays.map((day, i) => <label key={day}><input type="checkbox" name="days" value={i + 1} /><span>{day}</span></label>)}
        </fieldset>
        <label>Заказы на завтра принимаются до, МСК<input type="time" name="cutoff" required /></label>
        <div className="da-columns da-two">
          <Calendar name="closed" label="Отменить доставку" />
          <Calendar name="extra" label="Добавить рейс" />
        </div>
        <h3>Стоимость и ограничения</h3>
        <div className="da-columns">
          <Money name="price" label="Доставка, ₽" hint="Бесплатно" />
          <Money name="min" label="Заказ от, ₽" />
          <Money name="freeFrom" label="Бесплатно от, ₽" hint="Без порога" />
        </div>
        <p className="da-note">Для бесплатной доставки оставьте цену пустой или укажите 0 ₽. Если доставка платная, в поле «Бесплатно от» можно задать сумму заказа, при которой доставка станет бесплатной.</p>
      </div>
    </section>
  </template>;
}

function Coverage() {
  return <section id="da-coverage" className="dc">
    <div id="dc-root" />
    <div className="dc-notes">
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
  </section>;
}

function AddressPanel({ status }: Pick<Settings, 'status'>) {
  const providers = [
    ['Геосаджест', status.suggestYandex], ['Геокодер', status.yandex], ['DaData', status.dadata]
  ] as const;
  return <section id="da-check" hidden>
    <div className="panel da-check-panel">
      <div className="da-row">
        <h2>Проверка адреса</h2>
        <div className="da-buttons">
          {providers.map(([name, ok]) => <span key={name} className={ok ? 'da-tag da-good' : 'da-tag'}>
            {name} · {ok ? 'ключ задан' : 'выключен'}
          </span>)}
        </div>
      </div>
      <p className="da-note">Проверка учитывает несохранённые изменения и работает даже при выключенном расчёте в магазине.</p>
      <form id="da-lookup" autoComplete="off" method="post">
        <div className="da-query">
          <label>Адрес или координаты
            <input name="query" maxLength={300} role="combobox" aria-controls="da-suggestions"
              aria-expanded="false" aria-autocomplete="list" placeholder="Рязанская область, Рязань, ул. Ленина, 5"
              autoComplete="off" required />
          </label>
          <div id="da-suggestions" role="listbox" aria-label="Подсказки адреса" hidden />
        </div>
        <Money name="goods" label="Сумма товаров, ₽" />
        <button type="submit" className="btn">Проверить</button>
      </form>
      <div className="da-buttons da-examples">
        <span className="da-note">Примеры</span>
        <button type="button" className="da-secondary" data-example="Рязанская область, Рязань, ул. Ленина, 5">Адрес в Рязани</button>
        <button type="button" className="da-secondary" data-example="55.75, 37.61">55.75, 37.61</button>
        <button type="submit" className="da-secondary" form="da-lookup" id="da-try-ckad" hidden>Проверить с ЦКАД</button>
        {status.dadata && (status.yandex || status.suggestYandex) &&
          <button id="da-compare" type="submit" form="da-lookup" className="da-secondary">Сравнить Яндекс и DaData</button>}
      </div>
      <p className="da-note">Для проверки точки на карте укажите широту и долготу через запятую.</p>
      <p id="da-check-status" role="status" />
    </div>
    <section id="da-comparison" className="panel" hidden aria-live="polite">
      <h2>Сравнение сервисов</h2>
      <p className="da-note">Каждый сервис проверяет адрес независимо. В магазине при необходимости используется резервный поиск.</p>
      <div className="da-result-grid" id="da-providers" />
    </section>
    <section id="da-result" className="panel" hidden>
      <b id="da-simulation" className="da-note" hidden>Пробный расчёт с ЦКАД. Маршрут включён только для этой проверки.</b>
      <div className="da-row">
        <h2 id="da-verdict" />
        <button type="button" id="da-edit" className="da-secondary">Открыть маршрут</button>
      </div>
      <p id="da-reason" className="da-note" />
      <div className="da-result-grid">
        <div>
          <dl id="da-fees" />
          <h3>Ближайшие даты</h3>
          <div id="da-dates" />
        </div>
        <div>
          <h3 id="da-label" />
          <dl id="da-address" />
          <button type="button" id="da-preview" className="da-secondary" aria-expanded="false">Открыть карту</button>
        </div>
      </div>
      <div id="da-preview-map" hidden />
    </section>
  </section>;
}

function ZoneBrowser({ warehouses }: Warehouses) {
  return <section id="da-zones" hidden>
    <aside className="panel da-browser">
      <div className="da-row">
        <h2>Маршруты <span id="da-count" /></h2>
        <button type="button" id="da-new" className="btn small">+ Добавить</button>
      </div>
      <label>Склад<select id="da-filter">
        <option value="">Все склады</option>
        <WarehouseOptions warehouses={warehouses} />
      </select></label>
      <label>Найти маршрут<input type="search" id="da-search" placeholder="Город, район или маршрут" autoComplete="off" /></label>
      <div id="da-list" />
      <button type="button" id="da-add-mkad" className="da-secondary" hidden>Вернуть зону МКАД</button>
      <button type="button" id="da-add-ckad" className="da-secondary" hidden>Вернуть зону ЦКАД</button>
    </aside>
    <div id="da-zone" />
  </section>;
}

function SummaryPanel() {
  return <section id="da-summary" hidden>
    <div className="panel">
      <div className="da-row">
        <h2>Маршруты по складам</h2>
        <span className="da-tag" id="da-store-status" />
      </div>
      <p className="da-note" id="da-summary-note" />
      <div id="da-warehouses" />
      <div className="da-row">
        <h3 id="da-selection" aria-live="polite" />
        <button type="button" className="da-secondary" id="da-issues">Что требует внимания</button>
      </div>
      <div id="da-selection-list" />
    </div>
    <div className="panel">
      <div className="da-row">
        <h2>Рейсы из Москвы</h2>
        <strong id="da-matched" />
      </div>
      <p className="da-note">Сверяем склад, день недели и текстовые правила городов и районов с исходным графиком.
        Сверка привязана к исходным рейсам. При переносе города в другой рейс или переходе на полигоны проверьте адреса вручную. Разовые изменения дат здесь не учитываются.</p>
      <div id="da-plan" />
    </div>
  </section>;
}

export function LogisticsMapScreen({ token, settings, nonce, styles, scripts, warehouses }: MapScreen) {
  return <>
    {styles.map(url => <link key={url} rel="stylesheet" href={'/' + url} />)}
    <section id="delivery-admin" data-state={JSON.stringify(settings)} data-token={token} data-local-map="true">
      <noscript>Для проверки адресов и настройки маршрутов включите JavaScript.</noscript>
      <div id="da-controls">
        <div className="da-row da-header">
          <div className="da-switch" role="group" aria-label="Доставка">
            <button type="button" aria-controls="da-coverage" aria-pressed="true">Карта покрытия</button>
            <button type="button" aria-controls="da-check" aria-pressed="false">Проверка адреса</button>
            <button type="button" aria-controls="da-zones" aria-pressed="false">Зоны и маршруты</button>
            <button type="button" aria-controls="da-summary" aria-pressed="false">Сводка маршрутов</button>
          </div>
          <label className="da-toggle"><input id="da-enabled" type="checkbox" defaultChecked={settings.config.enabled} />
            Расчёт доставки в магазине</label>
        </div>
        <Coverage />
        <AddressPanel status={settings.status} />
        <ZoneBrowser warehouses={warehouses} />
        <SummaryPanel />
        <ZoneTemplate warehouses={warehouses} />
        <p className="da-note da-credit">Границы районов и оси <a href="https://www.openstreetmap.org/relation/2094222" target="_blank" rel="noopener noreferrer">МКАД</a> и ЦКАД · <a href="https://www.openstreetmap.org/relation/2615355" target="_blank" rel="noopener noreferrer">© OpenStreetMap contributors</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">ODbL</a></p>
      </div>
      <div id="da-save-bar" hidden>
        <div className="da-messages">
          <p role="status" id="da-save-status" />
          <p role="alert" id="da-error" />
        </div>
        <div className="da-buttons">
          <button type="button" className="da-secondary" id="da-export" hidden>Скачать черновик</button>
          <button type="button" className="da-remove" id="da-reset">Сбросить</button>
          <button type="button" className="btn" id="da-save">Сохранить</button>
        </div>
      </div>
    </section>
    {scripts.map(url => <script key={url} src={'/' + url} nonce={nonce} defer />)}
  </>;
}
