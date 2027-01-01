import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useMutation } from '@tanstack/react-query';
import { query } from './query';
import { Icon } from './ProductInfo';
import { enter } from './motion';

const get = <T extends HTMLElement = HTMLElement,>(id: string) => document.getElementById('df-' + id) as T;
const slot = () => {
  const mount = document.createElement('span');
  mount.className = 'desk-mount';
  return mount;
};
function focus(target?: HTMLElement | null) {
  if (!target) return;
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: 'center' });
}
function disclosure(labels: HTMLLabelElement[], style: string) {
  const details = document.createElement('details');
  details.className = style;
  const summary = document.createElement('summary');
  labels[0]!.before(details);
  details.append(summary, ...labels);
  return { details, summary };
}

// Keep the native form fields and their names. The existing submit handler
// remains the only owner of the order, quote, address and customer.
function connect(form: HTMLFormElement) {
  const warehouse = form.elements.namedItem('orderWarehouse') as HTMLSelectElement;
  const manager = form.elements.namedItem('order_manager') as HTMLSelectElement | null;
  const settings = warehouse.closest('section')!;
  const review = document.querySelector<HTMLElement>('.desk-review')!;
  const summary = form.querySelector<HTMLElement>('.df-total')!;
  const check = document.getElementById('desk-check')!;
  const checkTitle = check.querySelector('b')!.textContent;
  const find = form.querySelector<HTMLInputElement>('#df-client');
  const cart = get('cart');
  const picker = slot(), city = slot(), person = slot(), search = slot();
  const points = [...form.querySelectorAll<HTMLInputElement>('input[name=point]')];
  const places = points.length > 1 ? disclosure(points.map(radio => radio.closest('label')!), 'desk-places') : null;
  const kennel = get('kennels').querySelector('label')!;
  const optional = disclosure([kennel], 'desk-kennel');
  optional.details.open = !!kennel.querySelector('input')?.value;
  get('available-wrap').before(picker);
  get('selected').prepend(person);
  get('product').before(search);
  get('buyer').after(city);
  get('blocked').before(check);
  check.replaceChildren();
  summary.tabIndex = -1;
  settings.classList.add('desk-settings');
  for (const input of [warehouse, manager]) {
    const empty = input?.querySelector('option[value=""]');
    if (empty && !input?.disabled) empty.textContent = 'Выберите';
  }
  if (find) {
    find.placeholder = '№ сайта или 1С, имя, телефон';
    find.setAttribute('aria-label', '№ заказа сайта или 1С, имя, телефон или питомник');
  }
  const notice = document.querySelector('.desk-safety');
  if (notice) summary.append(notice);
  if (form.elements.namedItem('repeat_id') && !get('pending').hidden) {
    const hint = form.querySelector('.df-main > .df-repeat > span');
    if (hint) hint.textContent = 'Проверьте состав заявки. Исходный заказ останется без изменений.';
    summary.querySelector('h2')!.textContent = 'Состав заявки';
    if (notice) notice.textContent = 'Заявка сохранится как черновик и не поступит в обработку.';
  }
  const first = settings.querySelector<HTMLElement>('[data-remember]');
  return {
    form, warehouse, manager, settings, cart, find, review, summary, city, search, person, optional, places,
    check, checkTitle, first, points, picker, firstText: first?.textContent, goods: cart.closest('section')!.querySelector('h2')!,
    nav: document.querySelector(".ll-nav [href='/manager/v2-orders'] span")
  };
}
type Desk = ReturnType<typeof connect>;
const plural = new Intl.PluralRules('ru');
function amount(n: number) {
  const rule = plural.select(n);
  return n + (rule === 'one' ? ' упаковка' : rule === 'many' ? ' упаковок' : ' упаковки');
}

function Defaults({ desk }: { desk: Desk }) {
  const { first, firstText, warehouse, manager, form, settings } = desk;
  const once = useRef(false);
  const { mutate, data, isPending, isError } = useMutation({
    mutationFn: async () => {
      const token = form.querySelector<HTMLInputElement>('[name=token]')!.value;
      const body = new URLSearchParams({ token, action: 'remember', orderWarehouse: warehouse.value,
        order_manager: manager?.value || '' });
      const response = await fetch('/profile', { method: 'POST', body, keepalive: true, redirect: 'error' });
      if (!response.ok) throw Error('defaults');
      const result: { saved: boolean } = await response.json();
      return result.saved;
    },
    onError: () => { once.current = false; }
  }, query);
  useLayoutEffect(() => {
    if (!first) return;
    const remember = () => {
      if (once.current || settings.hidden || !warehouse.value || (manager && !manager.value)) return;
      once.current = true;
      mutate();
    };
    warehouse.addEventListener('change', remember);
    manager?.addEventListener('change', remember);
    return () => {
      warehouse.removeEventListener('change', remember);
      manager?.removeEventListener('change', remember);
    };
  }, [first, warehouse, manager, settings, mutate]);
  if (!first) return null;
  const message = isPending ? 'Сохраняем выбор…' :
    isError ? 'Не удалось сохранить выбор. Проверьте настройки в профиле.' :
    data == null ? firstText : data ? 'Первый выбор сохранён. Дальнейшие изменения действуют только для этого заказа.' :
      'В профиле уже есть настройки. Изменения действуют только для этого заказа.';
  return createPortal(message, first);
}

function Warehouse({ desk, draft }: { desk: Desk; draft: boolean }) {
  const { warehouse, settings, picker } = desk;
  const [selected, setSelected] = useState(warehouse.value);
  useLayoutEffect(() => {
    const open = get('picker-open');
    function validate(event: MouseEvent) {
      if (settings.hidden || !warehouse.validity.valueMissing) return;
      event.stopImmediatePropagation();
      focus(warehouse);
      warehouse.reportValidity();
    }
    const changed = () => setSelected(warehouse.value);
    open.addEventListener('click', validate, true);
    warehouse.addEventListener('change', changed);
    return () => {
      open.removeEventListener('click', validate, true);
      warehouse.removeEventListener('change', changed);
    };
  }, [settings, warehouse]);
  return createPortal(<select id="desk-store" aria-label="Склад заказа для подбора товаров"
    disabled={warehouse.disabled} value={selected} hidden={draft} onChange={event => {
      warehouse.value = event.currentTarget.value;
      warehouse.dispatchEvent(new Event('change', { bubbles: true }));
    }}>
    {[...warehouse.options].map(option => <option key={option.value} value={option.value}
      disabled={option.disabled || !option.value}>{option.text}</option>)}
  </select>, picker);
}

function Place({ desk, value }: { desk: Desk; value: string }) {
  const { places } = desk;
  useLayoutEffect(() => {
    if (!places) return;
    const { details, summary } = places;
    function reveal() { details.open = true; }
    function select() {
      details.open = false;
      summary.focus({ preventScroll: true });
    }
    details.addEventListener('invalid', reveal, true);
    details.addEventListener('change', select);
    return () => {
      details.removeEventListener('invalid', reveal, true);
      details.removeEventListener('change', select);
    };
  }, [places]);
  return places && createPortal(value, places.summary);
}

// Read computed values, not a second order total. A change to the delivery
// quote, cart, address, buyer or warehouse updates the same summary.
function read(desk: Desk) {
  const { cart, points, warehouse } = desk;
  const total = get('amount'), subtotal = get('cost');
  if (!get('add-products').hidden && !total.hidden && total.textContent !== subtotal.textContent)
    total.textContent = subtotal.textContent;
  const selected = get('selected').querySelector<HTMLElement>('[data-buyer-city]');
  const point = points.find(radio => radio.checked);
  const place = point ? [point.dataset.place, point.dataset.hours, point.closest('label')?.querySelector('.df-pickup-note')?.textContent]
    .filter(Boolean).join(' · ') : 'Выберите пункт самовывоза';
  const items = [...cart.querySelectorAll<HTMLElement>('.df-item')];
  const qty = items.reduce((n, row) => n + (row.querySelector<HTMLInputElement>('.df-controls input')?.valueAsNumber || 0), 0);
  const price = cart.querySelector<HTMLInputElement>('.df-pricing input[aria-invalid=true]:enabled');
  const lots = [...cart.querySelectorAll<HTMLElement>('.df-lot-block')];
  const due = lots.reduce((n, box) => n + Number(box.dataset.supply || 0), 0);
  const custom = lots.filter(box => box.dataset.manual === '1');
  const partial = !total.hidden && !price && get('caption').textContent === 'Без доставки';
  const blocked = get('blocked');
  const ready = lots.every(box => box.dataset.checked === '1');
  const message = !blocked.hidden ? blocked.textContent : !warehouse.value ? 'Выберите склад для проверки остатков.' :
    lots.some(box => box.dataset.checked === 'unknown') ? 'Остатки не проверены. Можно сохранить цену.' :
    !ready ? 'Проверяем остатки…' : due ? 'Под обеспечение · ' + amount(due) + ' из ' + qty + '. Уточните срок поступления.' :
      'Все товары есть на складе.';
  const input = custom[0]?.closest('.df-item')?.querySelector<HTMLInputElement>('.df-pricing input');
  const value = input?.dataset.manualLabel;
  const manual = custom.length ? 'Цена вручную · ' + (custom[0]?.dataset.sku || 'товар') + (value ? ' · ' + value : '') +
    (custom.length > 1 ? ' и ещё ' + (custom.length - 1) : '') : '';
  return {
    qty, city: selected?.dataset.buyerCity, place, draft: total.hidden, empty: !items.length, message, manual,
    target: price || input, ready: blocked.hidden && !!warehouse.value && !due && ready,
    label: amount(qty) + (partial ? ' · без доставки' : ''),
    total: total.hidden ? 'Заявка без цен' : price ? 'Нужна цена' : total.textContent
  };
}

function Review({ desk }: { desk: Desk }) {
  const { check, review, summary, form, cart, find } = desk;
  const [state, setState] = useState(() => read(desk));
  useLayoutEffect(() => {
    const totals = new MutationObserver(() => setState(read(desk)));
    totals.observe(get('amount'), { childList: true });
    const visible = new IntersectionObserver(([entry]) => {
      review.classList.toggle('desk-at-total', !!entry?.isIntersecting);
    }, { rootMargin: '0px 0px -76px 0px' });
    visible.observe(summary);
    return () => { totals.disconnect(); visible.disconnect(); };
  }, [desk, summary, review]);
  useLayoutEffect(() => {
    review.hidden = state.empty;
    check.hidden = state.empty || state.draft;
    check.classList.toggle('desk-ready', state.ready);
  }, [review, check, state]);
  useLayoutEffect(() => { if (!review.hidden) enter(review); }, [review, state.empty]);
  function inspect() {
    if (!form.querySelector<HTMLInputElement>('[name=subject]')?.value && find) return focus(find);
    const invalid = [...form.querySelectorAll<HTMLInputElement>(':invalid')].find(e => e.willValidate && e.getClientRects().length);
    const issue = !get('blocked').hidden && cart.querySelector('.df-lot-block .df-warning')?.parentElement;
    focus(invalid || issue || summary);
  }
  function adjust() {
    const target = state.target;
    if (!target) return;
    target.closest('.df-item')?.querySelector<HTMLButtonElement>('.dd-pencil')?.click();
    focus(target);
  }
  return <>
    <Defaults desk={desk} />
    <Warehouse desk={desk} draft={state.draft} />
    <Place desk={desk} value={state.place} />
    {createPortal('Название питомника', desk.optional.summary)}
    {createPortal(<Icon name="person" />, desk.person)}
    {createPortal(<Icon name="search" />, desk.search)}
    {createPortal(<span className="dd-city">{state.city}</span>, desk.city)}
    {createPortal(<small className="desk-packs" hidden={!state.qty}>{amount(state.qty)}</small>, desk.goods)}
    {desk.nav && createPortal(<sup hidden={!state.qty}>{state.qty}</sup>, desk.nav)}
    {createPortal(<>
      <b>{desk.checkTitle}</b><span>{state.message}</span>
      {state.manual && <button type="button" className="desk-manual" onClick={adjust}>{state.manual}</button>}
    </>, check)}
    <div><small>{state.label}</small><strong>{state.total}</strong></div>
    <button type="button" onClick={inspect}>Проверить</button>
  </>;
}

const form = document.querySelector<HTMLFormElement>('form.df[data-shadow]');
if (form) {
  const desk = connect(form);
  if (desk.first) desk.first.replaceChildren();
  flushSync(() => createRoot(desk.review).render(<Review desk={desk} />));
}
