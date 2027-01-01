import { renderToStaticMarkup } from 'react-dom/server';

type Markup = { content: string };
type Layout = {
  screen: 'page'; content: Markup; scope: string; main: boolean;
  active: string; tabs: [string, string][]; nonce?: string;
};
type Pickup = {
  screen: 'pickup'; token: string; revision: string; error?: string; pickup: Markup;
  routed: boolean; courier: boolean;
  fields: { courier_note: string; courier_price: number | string; free_from: number | string; slots: string; days: number | string };
};
type Selector = {
  name: 'warehouse' | 'route'; selected: string; unavailable: boolean; choices: [string, string][];
};
type Screen = Layout | Pickup | { screen: 'selectors'; filters: Selector[] }
  | { screen: 'title' } | { screen: 'order'; label: string; href?: string };

function LogisticsPage({ scope, active, main, tabs, content, nonce }: Layout) {
  const navigation = renderToStaticMarkup(<>
    <nav aria-label="Логистика">
      {tabs.map(([href, label]) => <a key={href} href={href} aria-current={active === href ? 'page' : undefined}>{label}</a>)}
    </nav>
    {main && <h1>Логистика</h1>}
  </>);
  return <>
    <link rel="stylesheet" href="/logistics.css?v=1" />
    <div className="ll-logistics" data-scope={scope} dangerouslySetInnerHTML={{ __html: navigation + content.content }} />
    {!main && nonce && <script src="/logisticsForms.js" nonce={nonce} defer />}
  </>;
}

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

function PickupSettings(props: Pickup) {
  // Keep the shared warehouse template and its sole submit button in the same native form.
  const fields = renderToStaticMarkup(<Courier {...props} />) + props.pickup.content;
  return <>
    <link rel="stylesheet" href="/logisticsPickup.css?v=1" />
    <section className="ll-pickup">
      <h1>Курьер и самовывоз</h1>
      {props.error && <p role="alert">{props.error}</p>}
      <form className="co-admin" action="/admin/checkout" method="post" dangerouslySetInnerHTML={{ __html: fields }} />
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

export function logisticsScreen(props: Screen) {
  switch (props.screen) {
    case 'page': return renderToStaticMarkup(<LogisticsPage {...props} />);
    case 'pickup': return renderToStaticMarkup(<PickupSettings {...props} />);
    case 'selectors': return renderToStaticMarkup(<>{props.filters.map(row => <RunField key={row.name} {...row} />)}</>);
    case 'title': return renderToStaticMarkup(<h1>Заказы по рейсам</h1>);
    case 'order': {
      const label = <b>Заказ {props.label}</b>;
      return renderToStaticMarkup(props.href ? <a href={props.href}>{label}</a> : label);
    }
  }
}
