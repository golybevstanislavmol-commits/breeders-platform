import { AddressPaste } from './AddressPaste';
import type { ReactNode } from 'react';
import { NoteField } from './CheckoutTermsNote';
import type {
  Address, CheckoutConfig, CheckoutRepeat, CheckoutRules, Destinations, Point, Previous, Settings
} from '../checkoutTypes.mts';

export type { CheckoutConfig, CheckoutRepeat, CheckoutRules } from '../checkoutTypes.mts';
export type CustomerTermsProps = {
  settings: Settings & Destinations; points: Point[]; values: Address; rules: CheckoutRules;
};
type DeskTermsProps = { itemsOnly?: boolean; cfg: CheckoutConfig; rules: CheckoutRules; repeat?: CheckoutRepeat | null };
type TermsProps = {
  settings: Settings; previous: Previous; rules: CheckoutRules; points: Point[];
  itemsOnly?: boolean; book?: Destinations; repeat?: boolean; changing?: boolean; fixed?: boolean; linked?: boolean; working?: boolean;
};

export function Contacts({ recipient, name = '', phone = '' }: {
  recipient?: boolean; name?: string | undefined; phone?: string | undefined;
}) {
  return <div className="df-pair">
    <label>Имя и фамилия<input name={recipient ? 'r_name' : 'name'} required maxLength={120} defaultValue={name} /></label>
    <label>Телефон<input type="tel" name={recipient ? 'r_phone' : 'phone'} required inputMode="tel"
      autoComplete={recipient ? 'section-recipient tel' : 'section-buyer tel'}
      placeholder="+7 (999) 000-00-00" defaultValue={phone} /></label>
  </div>;
}

function Pickup({ points, previous, rules, linked, book }: TermsProps) {
  const last = previous.pickup_location;
  const current = previous.method === 'pickup' && points.find(p => p.point === previous.point);
  // A warehouse key can stay the same after a move. Have staff confirm its new address.
  const moved = !!(last && current && (last.address !== current.address || last.city !== current.city));
  const reselect = previous.method === 'pickup' && (!current || moved || (!last && !!current.address));
  const selected = book ? points[Number(previous.pointIndex)] || points[0] :
    reselect ? null : current || (points.length === 1 && points[0]);
  const before = !book && reselect && rules.describe(previous);
  const labels = points.map((p, index) => {
    const showName = book && !rules.stores.includes(p.point) && p.point !== p.city && !p.point.includes(p.address || p.city);
    return <label key={index} className="df-warehouse">
      <input type="radio" name="point" value={index} disabled={!!linked && !!previous.point && p.point !== previous.point}
        data-place={[p.city, p.address].filter(Boolean).join(', ')} data-hours={p.hours} required defaultChecked={p === selected} />
      <span className="df-location">
        <b>{showName && p.point + ' · '}{p.city}</b>
        {p.address && <span>{p.address}</span>}
        {p.hours && <small>Выдача · {p.hours}</small>}
        {p.note && <small className="df-pickup-note">{p.note}</small>}
      </span>
    </label>;
  });
  return <fieldset id="df-pickup" aria-labelledby="df-warehouse-title">
    <div className="df-row"><b id="df-warehouse-title">Пункт самовывоза</b><small>Бесплатно</small></div>
    {!book && reselect && <div className="df-repeat df-warning">
      <b>{!current ? 'Прежний пункт самовывоза недоступен' : moved ? 'Адрес склада изменился' : 'Проверьте адрес склада'}</b>
      {before && <span>В заказе · {before}</span>}
      <span>Уточните адрес у клиента и выберите пункт выдачи.</span>
    </div>}
    {!book && labels.length > 1 ? <details className="desk-places"><summary />{labels}</details> : labels}
  </fieldset>;
}

export function addressLine(a: Address, city = true) {
  return [city && a.city, a.street, a.flat && 'кв. / офис ' + a.flat,
    a.entrance && 'подъезд ' + a.entrance, a.floor && 'этаж ' + a.floor].filter(Boolean).join(', ');
}

function AddressInputs({ fields, address, profile = false, label }: {
  fields: CheckoutRules['fields']; address: Address; profile?: boolean; label?: string | undefined;
}) {
  return <>
    <label>Название адреса<input name={profile ? 'label' : 'addr_label'} maxLength={40} placeholder="Дом, питомник или работа"
      autoComplete="off" defaultValue={address.addr_label ?? label ?? ''} /></label>
    <div data-address-line=""><AddressPaste /></div>
    <div className="df-addr">
      {fields.map(([key, title, max]) => <label key={key}>
        {key === 'street' ? <span data-street-title="">{title}</span> : title}
        <input name={key} maxLength={max} required={key === 'city' || key === 'street'} defaultValue={address[key] ?? ''} />
      </label>)}
    </div>
  </>;
}

export function CustomerAddressFields({ fields, address, profile = false }: {
  fields: CheckoutRules['fields']; address: Address; profile?: boolean;
}) {
  return <>
    <AddressInputs fields={fields} address={address} profile={profile} label={address.label} />
    <label>Комментарий к адресу<textarea name={profile ? 'note' : 'addr_note'} rows={4} maxLength={300}
      placeholder="Например, вход со двора" defaultValue={address.addr_note ?? address.note ?? ''} /></label>
  </>;
}

function AddressEntry({ children, address, saved = false, selected = false }: {
  children: ReactNode; address: Address; saved?: boolean; selected?: boolean;
}) {
  // City alone is a default from the profile or warehouse, not a delivery address.
  const empty = !saved && !['street', 'flat', 'entrance', 'floor', 'intercom', 'addr_label', 'addr_note']
    .some(key => address[key]?.trim());
  return <details id="df-address-editor" hidden={selected} open={!empty && !selected} className="ll-address-add">
    <summary id="df-add-address" className="df-link" role="button" hidden={!empty}>
      <span aria-hidden="true">+ </span>Добавить адрес
    </summary>
    <fieldset>{children}</fieldset>
  </details>;
}

function DestinationsForm({ book, fields, values }: { book: Destinations; fields: CheckoutRules['fields']; values: Address }) {
  const { addresses = [], addressVersion, addressCity } = book;
  const selected = addresses.find(a => a.id === values.addr);
  const editing = !!selected && values.addr_edit === '1';
  const current = selected && !editing ? selected : values;
  return <>
    <div className="df-note" data-address-book="" data-city={addressCity ?? ''}>
      <input type="hidden" name="addressVersion" value={addressVersion ?? ''} />
      <input type="hidden" name="addr_edit" value={editing ? '1' : '0'} />
      <b id="df-address-title">Адрес доставки</b>
      <div className="df-destinations" role="radiogroup" aria-labelledby="df-address-title">
        {addresses.map((a, i) => {
          const checked = a === selected;
          // Serialize only the permitted fields used by the address editor and tariff calculator.
          const row = Object.fromEntries(fields.map(([k]) => [k, a[k] || '']));
          return <div key={a.id} className="addr-item">
            <label>
              <input type="radio" name="addr" value={a.id} defaultChecked={checked}
                data-missing-city={!a.city ? '' : undefined} disabled={!a.city && !checked} />
              <span>{a.label && <b>{a.label}</b>}{addressLine(a)}
                {!a.city ? <small>Уточните город</small> : <small data-primary="" hidden={i > 0}>Основной</small>}
              </span>
            </label>
            <button type="button" className="addr-edit" data-edit-address={a.id} aria-controls="df-address-editor"
              data-a={JSON.stringify({ ...row, addr_label: a.label || '', addr_note: a.note || '' })}>Изменить</button>
          </div>;
        })}
        <label className="df-new-address" hidden={!addresses.length}>
          <input type="radio" name="addr" value="new" defaultChecked={!selected} />+ Новый адрес
        </label>
      </div>
    </div>
    <AddressEntry address={current} saved={!!addresses.length} selected={!!selected && !editing}>
      <b data-address-heading="" hidden={!editing}>Изменить адрес</b>
      <CustomerAddressFields fields={fields} address={current} />
      <small data-address-info="">Адрес сохранится после оформления заказа.</small>
      <div className="df-row" data-address-actions="" hidden={!editing && !addresses.some(a => a.city)}>
        <button type="button" className="df-link" data-address-cancel="">Отмена</button>
        <button type="button" data-address-delete="" hidden={!editing}>Удалить адрес</button>
      </div>
      <small role="alert" data-address-error="" hidden />
    </AddressEntry>
  </>;
}

function Courier({ settings, previous, changing, rules, book, method, itemsOnly }: TermsProps & { method: string | undefined }) {
  const { delivery, days, slots, courier_note, courier_price, free_from } = settings;
  const dynamic = !!delivery?.enabled;
  const dates = book && !dynamic && Number.isInteger(days) ? rules.dayOptions(settings) : null;
  const today = rules.moscowDay();
  const { date } = previous;
  const initial = (book || changing) && method === 'courier' && date && rules.validDay(date) && (itemsOnly || date >= today) &&
    (!dates || dates.some(day => day.value === date)) ? date : '';
  const address = (book || previous.method === 'courier') && previous.addr || {};
  return <fieldset id="df-courier">
    {book ? <DestinationsForm book={book} fields={rules.fields} values={address} /> : <>
      <div id="df-addresses" role="group" aria-labelledby="df-address-title" hidden>
        <b id="df-address-title">Адреса клиента</b>
        <div id="df-address-list" aria-live="polite" />
        <small>Проверьте адрес у клиента. После оформления адрес покупателя можно будет выбрать снова.</small>
      </div>
      <AddressEntry address={address}>
        <AddressInputs fields={rules.fields} address={address} />
      </AddressEntry>
    </>}
    <fieldset id="df-schedule">
      {dynamic ? <div className="dc" data-delivery-checkout="" data-initial-date={initial}>
        <input type="hidden" name="delivery_ticket" value="" />
        <div className="dc-status" role="status" aria-live="polite">Чтобы рассчитать доставку, включите JavaScript и укажите адрес.</div>
        <div className="dc-days" role="group" aria-label="Дата доставки" />
        <button className="dc-retry" type="button" hidden>Обновить расчёт</button>
      </div> : <div className="df-pair">
        {slots.length > 0 && <label>Время<select name="slot" defaultValue={(changing || book) && previous.slot || ''}>
          <option value="">Любое</option>
          {slots.map((slot, i) => <option key={i} value={slot}>{slot}</option>)}
        </select></label>}
      </div>}
      {courier_note && <small>{courier_note}</small>}
      {!dynamic && (courier_price ?? 0) > 0 && free_from != null && free_from > 0 &&
        <small>Бесплатная доставка от {rules.rub(free_from)}</small>}
    </fieldset>
    {dates?.length === 0 ? <small>Дату доставки согласует менеджер.</small> : <label>
      {book ? 'Желаемая дата доставки' : 'Дата доставки'}
      <input type="date" name="date" data-desk-date="" readOnly={itemsOnly} min={itemsOnly ? undefined : dates?.[0]?.value || today}
        max={dates?.at(-1)?.value} defaultValue={initial} required={!!initial && !dates} />
      {itemsOnly ? null : dates ? <small>Оставьте поле пустым, чтобы получить заказ как можно скорее.</small>
        : book ? dynamic && <small>Если выберете дату вне расписания, её согласует менеджер.</small>
        : <small>Можно выбрать сегодня или любой будущий день, даже вне графика рейсов.</small>}
    </label>}
  </fieldset>;
}

function Notes({ changing, previous, working, settings }: TermsProps) {
  const d = changing ? previous : {};
  const saved = { method: d.method, date: d.date, slot: d.slot, review: d.payment_review, payment: d.payment, checkPayment: false };
  return <fieldset id="df-notes" data-saved={JSON.stringify(saved)}>
    <small>{changing ? 'Служебные комментарии видны только сотрудникам.' : !working ? 'Комментарии сохранятся в черновике.' :
      'В 1С уйдёт текст из этих полей. Можно изменить или удалить любую строку. Вместо {номер} подставится номер заказа сайта.'}</small>
    <div className="df-note"><NoteField name="onec_comment" value={d.notes?.order ?? ''} /></div>
    {settings.courier && <fieldset id="df-delivery-note">
      <div className="df-note"><NoteField name="onec_delivery" value={d.notes?.delivery ?? ''} /></div>
    </fieldset>}
  </fieldset>;
}

function Payment(props: TermsProps) {
  const { book, settings, rules, previous, repeat, fixed } = props;
  const config = fixed ? rules.editPaymentConfig(settings, previous, true) : settings;
  const preferred = repeat && !fixed && ['cash', 'qr'].includes(previous.payment || '') ? 'qr_cash' : previous.payment;
  const selected = preferred || config.payments[0] || '';
  const available = config.payments.includes(selected);
  return <section className="df-box" inert={props.itemsOnly} data-approved-only={book ? undefined : ''}>
    <h2><span>{book ? 2 : 5}</span>{book ? 'Оплата' : 'Оплата и комментарий'}</h2>
    {props.itemsOnly && <small>Только для просмотра</small>}
    <label>Способ оплаты<select name="payment" disabled={fixed} required={!fixed} defaultValue={available ? selected : ''}>
      {!available && <option value="" disabled>Выберите новый способ оплаты</option>}
      {config.payments.map(key => {
        const [label] = rules.paymentOption(config, key);
        return <option key={key} value={key} data-receipt={book ? undefined : Number(rules.onReceipt(key))}
          data-payment-note={book ? undefined : rules.paymentNote(key, rules.isCustomPayment(key) ? label : undefined)}>
          {label}
        </option>;
      })}
    </select></label>
    {fixed && !props.itemsOnly && <small>Чтобы изменить способ оплаты, откройте карточку заказа.</small>}
    {!book && <Notes {...props} />}
  </section>;
}

function Terms(props: TermsProps) {
  const { rules, settings, points, book, previous, changing, linked } = props;
  const methods = rules.methods.filter(([m]) => m === 'pickup' ? points.length > 0 : settings.courier);
  const method = methods.find(([m]) => m === previous.method)?.[0] || methods[0]?.[0];
  const other = !!((book || changing) && previous.for_other);
  return <>
    <section className="df-box" inert={props.itemsOnly} data-approved-only={book ? undefined : ''}>
      <h2><span>{book ? 1 : 4}</span>Получение</h2>
      {props.itemsOnly && <small>Только для просмотра</small>}
      {!book && previous.method && previous.method !== method &&
        <small className="df-warning">Прежний способ получения недоступен. Согласуйте новый с клиентом.</small>}
      <div className="df-switch" role="radiogroup" aria-label="Способ получения">
        {methods.map(([key, title]) => <label key={key}>
          <input type="radio" name="method" value={book && key === 'courier' ? 'delivery' : key}
            disabled={!!linked && key !== previous.method} defaultChecked={key === method} /><span>{title}</span>
        </label>)}
      </div>
      {points.length > 0 && <Pickup {...props} />}
      {settings.courier && <Courier {...props} method={method} />}
      <label className="df-check"><input type="checkbox" name="who" value="other" defaultChecked={other} />Получит другой человек</label>
      <fieldset id="df-other" hidden={!other} disabled={!other}>
        <Contacts recipient name={other ? previous.name : ''} phone={other ? previous.phone : ''} />
      </fieldset>
    </section>
    <Payment {...props} />
  </>;
}

export function CustomerTerms({ settings, points, values, rules }: CustomerTermsProps) {
  const previous = {
    method: values.method === 'delivery' ? 'courier' : values.method, addr: values, pointIndex: values.point,
    date: values.date, slot: values.slot, payment: values.payment, for_other: values.who === 'other',
    name: values.r_name, phone: values.r_phone
  };
  return <Terms settings={settings} points={points} book={settings} rules={rules} previous={previous} />;
}

export function CheckoutTerms({ cfg, rules, repeat, itemsOnly = false }: DeskTermsProps) {
  const changing = !!repeat?.editVersion;
  const fixed = changing && repeat.change;
  return <Terms settings={cfg} rules={rules} points={cfg.pickup ? rules.locations(cfg) : []}
    previous={repeat?.details || {}} working={cfg.shadow.working} repeat={!!repeat} changing={changing}
    itemsOnly={itemsOnly} fixed={!!fixed} linked={!!(fixed && fixed.linked)} />;
}
