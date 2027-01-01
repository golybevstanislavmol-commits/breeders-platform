import { createRoot } from 'react-dom/client';
import { toHouse } from '../../src/delivery/geo.js';
import { suggestions } from './AddressSuggestions';
import { query } from './query';

type Address = { city: string; street: string };
type Fields = { read(): Address };
type Quote = {
  matched: boolean; price: number | null; dates: string[]; route?: string; warehouse?: string;
  belowMinimum?: boolean; min: number; freeFrom?: number; reason?: string;
};
type Response = { quote?: Quote; error?: string; ticket?: string };
type Result = { ready: boolean; price: number | null; caption: string };
type View = { text: string; warn?: boolean; failed?: boolean; dates?: string[] };
type Load = (input: Address & { goods: number }, job: AbortController) => Promise<Response>;
const weekday = new Intl.DateTimeFormat('ru-RU', { weekday: 'short', timeZone: 'UTC' });
const day = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const money = (n: number) => n.toLocaleString('ru-RU', { maximumFractionDigits: 2 }) + ' ₽';
const unavailable = 'Условия доставки недоступны. Обновите расчёт.';
let sequence = 0;

function Delivery({ view, calendar, selected, choose, retry }: {
  view: View; calendar: boolean; selected: string; choose(iso: string): void; retry(): void;
}) {
  const { text, warn, failed, dates } = view;
  return <>
    <div role="status" aria-live="polite" className={'dc-status' + (warn ? ' dc-warn' : '')}>
      <span key={text} className="ll-enter">{text}</span>
    </div>
    <div className="dc-days" role="group" aria-label="Дата доставки">
      {!calendar && dates?.length === 0 && <input type="hidden" name="date" value="" />}
      {dates?.map(iso => {
        const when = new Date(iso + 'T00:00:00Z');
        return <label key={iso} className="ll-enter">
          <input type="radio" name={calendar ? 'suggested_date' : 'date'} value={iso}
            checked={selected === iso} onChange={() => choose(iso)} />
          <span><small>{weekday.format(when)}</small>{day.format(when)}</span>
        </label>;
      })}
    </div>
    <button className="dc-retry" type="button" hidden={!failed} onClick={retry}>Обновить расчёт</button>
  </>;
}

// Customer and manager forms share one projection of the server's quote.
// The form consumes sync() immediately. Keep its ticket and readiness in
// sync even before React paints, e.g. when Enter follows a warehouse change.
function deliveryCheckout(form: HTMLFormElement, refresh: () => void, fields: Fields | undefined,
  _line: unknown, load: Load) {
  const panel = form.querySelector<HTMLElement>('[data-delivery-checkout]')!;
  const ticket = panel.querySelector<HTMLInputElement>('[name=delivery_ticket]')!;
  const calendar = form.querySelector<HTMLInputElement>('[data-desk-date]');
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | RadioNodeList | null;
  const city = field('city') as HTMLInputElement, street = field('street') as HTMLInputElement;
  const buyer = form.hasAttribute('data-shop');
  const warehouse = buyer ? null : form.querySelector<HTMLSelectElement>('[name=orderWarehouse]');
  const awaiting = form.dataset.pending === '1';
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const host = document.createElement('div');
  host.className = 'll-delivery-controls';
  panel.replaceChildren(ticket, host);
  const root = createRoot(host);
  let selected = panel.dataset.initialDate || '';
  let addressKey = '', key = '', lastWarehouse = '', calculatedAt = 0, timer = 0;
  let pending: AbortController | undefined, current: { quote: Quote; ticket: string; goods: number } | undefined;
  let result: Result;
  function render(view: View) {
    if (signal.aborted) return;
    root.render(<Delivery view={view} selected={selected} calendar={!!calendar} retry={reload}
      choose={iso => {
        if (!current?.quote.dates.includes(iso) || !view.dates?.includes(iso)) return;
        selected = iso;
        if (calendar) calendar.value = iso;
        commit();
        refresh();
      }} />);
  }
  function reset(text: string, caption: string, failed = false, warn = failed) {
    ticket.value = '';
    result = { ready: false, price: null, caption };
    render({ text, warn, failed });
  }
  function address(): Address | null {
    const id = field('addr')?.value;
    const saved = id && id !== 'new';
    if (saved && field('addr_edit')?.value !== '1') {
      const edit = form.querySelector('[name=addr]:checked')?.closest('.addr-item')?.querySelector<HTMLElement>('[data-edit-address], .addr-edit');
      if (!edit?.dataset.a) return null;
      const row: Address = JSON.parse(edit.dataset.a);
      return { city: row.city || '', street: row.street || '' };
    }
    const full = fields?.read();
    const place = (full?.city ?? city.value).trim().slice(0, 80);
    if (!saved && !place) return null;
    return { city: place, street: (full?.street ?? street.value).trim().slice(0, 200) };
  }
  function commit() {
    if (!current) return;
    const { quote: q, goods } = current;
    lastWarehouse = warehouse?.value || '';
    if (lastWarehouse && q.matched && q.warehouse && warehouse?.selectedOptions[0]?.textContent.trim() !== q.warehouse) {
      reset('Для этого адреса выберите склад ' + q.warehouse + '.', 'Проверьте склад', false, true);
      return;
    }
    const price = awaiting || !q.matched ? null : q.price;
    const caption = price == null ? 'Уточнить' : price ? money(price) : 'Бесплатно';
    const dates = q.matched ? q.dates.slice(0, 3) : [];
    const notes = [awaiting ? 'Менеджер уточнит стоимость доставки после назначения цен.' :
      price == null ? 'Стоимость доставки нужно согласовать.' : price ? 'Доставка — ' + caption + '.' : 'Доставка бесплатная.'];
    if (warehouse && q.matched && q.route) notes.unshift('Маршрут · ' + q.route + '.');
    if (!q.matched) {
      if (q.reason && /^(Укажите|Уточните) /.test(q.reason)) notes.push(q.reason);
      if (calendar && !buyer) notes.push('Маршрут не найден. Дату доставки можно выбрать вручную.');
    }
    if (q.freeFrom != null && goods < q.freeFrom && price !== 0) notes.push('Бесплатно от ' + money(q.freeFrom) + '.');
    if (!dates.length && !calendar) notes.push('Дату доставки согласует менеджер.');
    if (q.belowMinimum) {
      const minimum = 'Минимум для доставки — ' + money(q.min) + '.';
      if (awaiting) notes.push(minimum);
      else notes.unshift(minimum + ' Добавьте товаров ещё на ' + money(Math.round((q.min - goods) * 100) / 100) + '.');
    }
    const stale = !calendar && dates.length > 0 && !dates.includes(selected);
    if (stale) notes.unshift('Выбранная дата недоступна. Выберите другую дату.');
    const ready = !stale && (awaiting || !q.belowMinimum);
    result = { ready, price, caption };
    ticket.value = ready ? current.ticket : '';
    render({ dates, text: notes.join(' '), warn: !ready });
  }
  async function calculate(addr: Address, goods: number) {
    const job = pending = new AbortController();
    let response: Response;
    try {
      if (buyer) response = await load({ ...addr, goods }, job); // checkout.read already uses Query
      else response = await query.fetchQuery({
        queryKey: ['desk-quote', ++sequence],
        queryFn: ({ signal }) => {
          signal.addEventListener('abort', () => job.abort(), { once: true });
          return load({ ...addr, goods }, job);
        }
      });
    } catch { response = { error: unavailable }; }
    if (pending !== job || signal.aborted) return;
    pending = undefined;
    const { quote, ticket: value } = response;
    if (!quote || typeof quote.matched !== 'boolean' || !value || !Array.isArray(quote.dates)) {
      reset(response.error || unavailable, 'Нет расчёта', true);
    } else {
      current = { quote, ticket: value, goods };
      calculatedAt = Date.now();
      if (!selected && quote.matched) selected = quote.dates[0] || '';
      if (calendar) {
        calendar.value = selected;
        calendar.required = !!(quote.matched && quote.dates.length || calendar.defaultValue);
      }
      commit();
    }
    refresh();
  }
  function cancel() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
  }
  function sync(active: boolean, goods: number) {
    const addr = active ? address() : null;
    const place = addr?.street ? JSON.stringify(addr) : '';
    const next = active ? place + '|' + goods : 'pickup';
    if (next === key && (!current || Date.now() - calculatedAt < 29 * 60000)) {
      if (current && warehouse && warehouse.value !== lastWarehouse) commit();
      return result;
    }
    key = next;
    cancel();
    current = undefined;
    ticket.disabled = !active;
    if (calendar) calendar.required = !!calendar.defaultValue;
    if (place) {
      if (!calendar && addressKey && addressKey !== place) selected = '';
      addressKey = place;
    }
    if (!addr || !place) reset('Укажите населённый пункт и дом. Если есть улица, добавьте её название.', 'По адресу');
    else if (!goods && !awaiting) reset('Добавьте товары для расчёта доставки.', 'Нет товаров');
    else {
      reset('Рассчитываем стоимость и даты доставки…', 'Расчёт…');
      timer = window.setTimeout(() => void calculate(addr, goods), 450);
    }
    return result;
  }
  function reload() { key = ''; refresh(); }
  calendar?.addEventListener('input', () => { selected = calendar.value; commit(); }, { signal });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !form.inert && !form.dataset.sent) refresh();
  }, { signal });
  for (const input of [city, street]) {
    input.addEventListener('input', refresh, { signal });
    input.addEventListener('change', refresh, { signal });
  }
  return {
    sync, reload, selectedDate: () => selected,
    restoreDate(value: string) {
      selected = value;
      if (calendar) calendar.value = value;
      key = addressKey = '';
    },
    destroy() { lifetime.abort(); cancel(); queueMicrotask(() => root.unmount()); }
  };
}

Object.assign(window, { deliveryAddress: { toHouse, suggestions }, deliveryCheckout });
