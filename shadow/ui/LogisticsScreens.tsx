import { renderToStaticMarkup } from 'react-dom/server';
import { LogisticsMapScreen, type MapScreen } from './LogisticsMapScreen';

type Layout = {
  scope: string; main: boolean;
  active: string; tabs: [string, string][]; nonce?: string;
};
type Location = { city: string; enabled: boolean; address: string; hours: string; note: string; legacy?: boolean };
type Pickup = {
  screen: 'pickup'; token: string; revision: string; error?: string;
  locations: Location[]; limits: Record<'address' | 'hours' | 'note', number>;
  routed: boolean; courier: boolean;
  fields: { courier_note: string; courier_price: number | string; free_from: number | string; slots: string; days: number | string };
};
type Selector = {
  name: 'warehouse' | 'route'; selected: string; unavailable: boolean; choices: [string, string][];
};
type Delivery = {
  label: string; href?: string; status: string; amount: string; feePending: boolean;
  datePending: boolean; address: string | null; interval: string | null;
};
type Route = {
  warehouse: string | null; route: string | null; grams: number; estimated: number;
  missing: number; total: string; orders: Delivery[];
};
type Runs = {
  screen: 'runs'; day: string; today: string; tomorrow: string; days: { day: string; n: number }[];
  filters: Selector[]; filterQuery: string; groups: Route[];
};
type Screen = Pickup | MapScreen | Runs;

function Courier({ token, revision, courier, routed, fields, error }: Pickup) {
  return <>
    <input type="hidden" name="token" value={token} />
    <input type="hidden" name="revision" value={revision} />
    <section className="panel ll-courier" aria-labelledby="courier-title">
      <div className="pickup-heading">
        <h2 id="courier-title">Доставка курьером</h2>
        <label className="pickup-toggle">
          <input type="checkbox" name="courier" value="1" aria-label="Доставка курьером" defaultChecked={courier} />
          <span className="co-tgl" aria-hidden="true" /><span className="pickup-on">Включена</span><span className="pickup-off">Выключена</span>
        </label>
      </div>
      <label>Подсказка под адресом<input name="courier_note" maxLength={300} defaultValue={fields.courier_note}
        placeholder="Что важно знать покупателю" /></label>
      {routed && <p>Стоимость и даты определяются по маршруту. Общие условия начнут действовать, если отключить расчёт по зонам.</p>}
      <details open={!routed || !!error}>
        <summary>Общие условия доставки</summary>
        <div className="co-grid">
          <label>Стоимость, ₽<input type="number" inputMode="numeric" name="courier_price" min={0} max={9999999999}
            defaultValue={fields.courier_price} />
            <small>Оставьте пустым или укажите 0 для бесплатной доставки.</small></label>
          <label>Бесплатно от суммы, ₽<input type="number" inputMode="numeric" name="free_from" min={0} max={9999999999}
            defaultValue={fields.free_from} />
            <small>Без порога оставьте поле пустым.</small></label>
          <label>Интервалы доставки<textarea name="slots" rows={4} defaultValue={fields.slots} />
            <small>По одному в строке. До 30 интервалов по 40 символов.</small></label>
          <label>На сколько дней вперёд можно выбрать дату
            <input name="days" type="number" inputMode="numeric" min={0} max={14} required defaultValue={fields.days} />
            <small>От 1 до 14 дней с завтрашнего дня по Москве. Укажите 0, чтобы скрыть выбор даты у покупателя.</small></label>
        </div>
      </details>
    </section>
  </>;
}

function PickupStores({ locations, limits }: Pickup) {
  return <section id="pickup" className="pickup-settings" aria-labelledby="pickup-title">
    <h2 id="pickup-title">Самовывоз со склада</h2>
    <p className="muted small">Укажите адрес и включите выдачу в нужном городе. Скрытый склад можно заполнить заранее. Самовывоз бесплатный.</p>
    {locations.map(({ city, enabled, address, hours, note, legacy }, i) =>
      <fieldset key={i} className="pickup-store" aria-label={city}>
        <div className="pickup-heading">
          <b>{city}</b>
          <label className="pickup-toggle">
            <input type="checkbox" name={'pickup_enabled_' + i} value="1" aria-label={'Самовывоз · ' + city} defaultChecked={enabled} />
            <span className="co-tgl" aria-hidden="true" /><span className="pickup-on">Включён</span><span className="pickup-off">Выключен</span>
          </label>
        </div>
        <label>Адрес склада<input name={'pickup_address_' + i} maxLength={limits.address}
          defaultValue={address} placeholder="Улица, дом, корпус" autoComplete="off" /></label>
        <div className="co-grid">
          <label>Часы выдачи<input name={'pickup_hours_' + i} maxLength={limits.hours}
            defaultValue={hours} placeholder="Дни недели и время" /></label>
          <label>Как найти склад<input name={'pickup_note_' + i} maxLength={limits.note}
            defaultValue={note} placeholder="Въезд, проходная, ориентир" /></label>
        </div>
        {enabled && legacy && !address && <small>Пункт из прежних настроек. Проверьте адрес перед изменением.</small>}
      </fieldset>)}
    <button className="btn" type="submit">Сохранить настройки</button>
  </section>;
}

function PickupSettings(props: Pickup) {
  return <>
    <link rel="stylesheet" href="/logisticsPickup.css?v=1" />
    <link rel="stylesheet" href="/pickup.css?v=1" />
    <section className="ll-pickup">
      <h1>Курьер и самовывоз</h1>
      {props.error && <p role="alert">{props.error}</p>}
      <form className="co-admin" action="/admin/checkout" method="post">
        <Courier {...props} />
        <PickupStores {...props} />
      </form>
    </section>
  </>;
}

function RunField({ name, choices, selected, unavailable }: Selector) {
  const warehouse = name === 'warehouse';
  return <label>{warehouse ? 'Склад' : 'Маршрут'}
    <select name={name} defaultValue={selected}>
      <option value="">{warehouse ? 'Все склады' : 'Все маршруты'}</option>
      {unavailable && <option value="unavailable" disabled>Больше недоступен</option>}
      {choices.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select>
  </label>;
}

const formatDate = (day: string) => day.split('-').reverse().join('.');
const weight = (grams: number) => (grams / 1000).toLocaleString('ru-RU', { maximumFractionDigits: 3 }) + ' кг';

function RunOrder({ order }: { order: Delivery }) {
  const label = <b>Заказ {order.label}</b>;
  return <p className="run-order">
    {order.href ? <a href={order.href}>{label}</a> : label} · {order.status} · {order.amount}
    {order.feePending && ' · согласовать стоимость доставки'}
    {order.datePending && ' · дата на согласовании'}
    {(order.address || order.interval) && <><br />{order.address} {order.interval}</>}
  </p>;
}

function RunGroup({ warehouse, route, orders, total, estimated, missing, grams }: Route) {
  return <section className="panel run-group">
    <h2>{[warehouse, route || 'Без назначенного маршрута'].filter(Boolean).join(' · ')}</h2>
    <p><b>Заказов — {orders.length} · {total}
      {(grams > 0 || !missing) && <> · {estimated > 0 && estimated === grams && '≈ '}{weight(grams)}</>}</b>
      {estimated > 0 && estimated < grams && <span className="muted"> · из них по фасовке ≈ {weight(estimated)}</span>}
      {missing > 0 && <span className="muted"> · без данных о весе — {missing} шт.</span>}
    </p>
    {orders.map((order, i) => <RunOrder key={i} order={order} />)}
  </section>;
}

function DeliveryRuns({ day, days, today, tomorrow, filters, filterQuery, groups }: Runs) {
  const counts = new Map(days.map(row => [row.day, row.n]));
  const dates = new Map([[today, 'Сегодня'], [tomorrow, 'Завтра'], ['', 'Без даты']]);
  for (const date of counts.keys()) if (!dates.has(date)) dates.set(date, formatDate(date));
  const count = groups.reduce((sum, group) => sum + group.orders.length, 0);
  return <>
    <h1>Заказы по рейсам</h1>
    <section className="panel">
      <form className="filters" method="get">
        <label>День доставки <input name="day" type="date" defaultValue={day} required={!!day} /></label>
        {filters.map(row => <RunField key={row.name} {...row} />)}
        <button className="btn small">Показать</button>
      </form>
      <p className="filters">{Array.from(dates, ([value, label]) =>
        <a key={value} href={'?day=' + (value || 'pending') + filterQuery}
          className={'btn small ' + (day === value ? 'run-selected' : 'ghost')} aria-current={day === value ? 'date' : undefined}>
          {label} · {counts.get(value) ?? 0}
        </a>)}</p>
      <p>{day ? formatDate(day) : 'Согласовать дату'} · Заказов в работе — {count}</p>
      <p className="muted">Указана стоимость товаров без доставки. Если вес с упаковкой неизвестен, даём оценку по фасовке в граммах или килограммах. Отменённые и полученные заказы исключены.</p>
    </section>
    {groups.map((group, i) => <RunGroup key={i} {...group} />)}
  </>;
}

function LogisticsContent(props: Screen) {
  switch (props.screen) {
    case 'map': return <LogisticsMapScreen {...props} />;
    case 'pickup': return <PickupSettings {...props} />;
    case 'runs': return <DeliveryRuns {...props} />;
  }
}

export function logisticsScreen(props: Screen & { layout?: Layout }) {
  const content = <LogisticsContent {...props} />;
  if (!props.layout) return renderToStaticMarkup(content);
  const { active, main, nonce, scope, tabs } = props.layout;
  return renderToStaticMarkup(<>
    <link rel="stylesheet" href="/logistics.css?v=1" />
    <div className="ll-logistics" data-scope={scope}>
      <nav aria-label="Логистика">
        {tabs.map(([href, label]) => <a key={href} href={href} aria-current={active === href ? 'page' : undefined}>{label}</a>)}
      </nav>
      {main && <h1>Логистика</h1>}
      {content}
    </div>
    {!main && nonce && <script src="/logisticsForms.js" nonce={nonce} defer />}
  </>);
}
