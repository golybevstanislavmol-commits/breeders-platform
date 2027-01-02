import {useLayoutEffect, useState} from 'react';
import {createPortal, flushSync} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {useMutation} from '@tanstack/react-query';
import {query} from './query';
import {addressEntry} from './addressEntry';

type Form = HTMLFormElement;
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
type Address = {city: string; street: string};
type Choice = Address & {hasHouse: boolean};
type Fields = NonNullable<ReturnType<Window['checkoutAddress']>>;
type OneLine = NonNullable<ReturnType<Window['deskAddress']>>;
type Quote = {price: number | null; caption: string; ready: boolean};
type Calculator = {
  sync(active: boolean, goods: number): Quote; destroy(): void; reload(): void;
  selectedDate(): string; restoreDate(value: string): void;
};
type Refresh = () => void;
type Common = {
  deskPhone?: {bind(form: Form): void};
  deliveryAddress: {
    toHouse(text: string): string;
    suggestions: typeof import('./AddressSuggestions').suggestions;
  };
  deliveryCheckout?(form: Form, refresh: Refresh, fields: Fields | undefined, oneLine: OneLine | undefined,
    load: (data: Address & {goods: number}, job: AbortController) => Promise<unknown>): Calculator;
};

declare global { interface Window extends Common {} }
const common = window;
const mounted = new WeakMap<Form, () => Address | undefined>();
const money = (n: number) => n.toLocaleString('ru-RU', {maximumFractionDigits: 2}) + ' ₽';
const input = (form: Form, name: string) => form.querySelector<HTMLInputElement>('[name="' + name + '"]')!;
const selected = (form: Form, name: string) => form.querySelector<HTMLInputElement>('[name="' + name + '"]:checked');
const find = <T extends HTMLElement = HTMLElement>(el: HTMLElement, selector: string) => el.querySelector<T>(selector)!;
const cityOf = (form: Form) => form.querySelector<HTMLElement>('[data-address-book]')?.dataset.city || '';

// Restore only fields the customer entered. The server supplies a new key,
// delivery options, payment choices and pickup locations for the new warehouse.
function restore(form: Form, old: Form) {
  const line = old.querySelector<HTMLInputElement>('#df-full-address')?.value || '';
  const parsed = mounted.get(old)?.();
  const id = selected(old, 'addr')?.value;
  const radio = [...form.querySelectorAll<HTMLInputElement>('[name=addr]')].find(r => r.value === id);
  const sameBook = input(old, 'addressVersion')?.value === input(form, 'addressVersion')?.value;
  if (radio && (sameBook || id === 'new')) {
    if (input(old, 'addr_edit').value === '1') {
      radio.disabled = false;
      if (sameBook) form.dataset.savedAddress = old.dataset.savedAddress || '';
    }
    radio.checked = true;
    const city = input(old, 'city');
    const useDefault = id === 'new' && !city.dataset.edited && (parsed?.city ?? city.value) === cityOf(old)
      && !line.trim() && ![...old.querySelectorAll<HTMLInputElement>('.df-addr input:not([name=city])')].some(el => el.value.trim());
    for (const el of old.querySelectorAll<Control>('#df-address-editor [name],[name=addr_edit]')) {
      const target = form.querySelector<Control>('[name="' + el.name + '"]');
      if (!target) continue;
      const value = el.name === 'city' || el.name === 'street' ? parsed?.[el.name] : undefined;
      target.value = el === city && useDefault ? cityOf(form) : value ?? el.value;
      if (el === city && city.dataset.edited) target.dataset.edited = '1';
    }
    const next = form.querySelector<HTMLInputElement>('#df-full-address');
    if (next) next.value = line;
    if (id === 'new' && find<HTMLDetailsElement>(old, '#df-address-editor').open) {
      find<HTMLDetailsElement>(form, '#df-address-editor').open = true;
    }
  }
  const method = selected(old, 'method')?.value;
  for (const el of form.querySelectorAll<HTMLInputElement>('[name=method]')) {
    if (el.value === method && !el.disabled) el.checked = true;
  }
  for (const name of ['who', 'r_name', 'r_phone', 'email', 'payment', 'comment', 'date', 'slot']) {
    const selector = '[name="' + name + '"]';
    const from = old.querySelector<Control>(selector), to = form.querySelector<Control>(selector);
    if (!from || !to) continue;
    if (to instanceof HTMLInputElement && from instanceof HTMLInputElement && to.type === 'checkbox') to.checked = from.checked;
    else if (!(to instanceof HTMLSelectElement) || [...to.options].some(o => o.value === from.value && !o.disabled)) {
      to.value = from.value;
    }
  }
  const panel = form.querySelector<HTMLElement>('[data-delivery-checkout]');
  if (panel) panel.dataset.initialDate = input(form, 'date')?.value || '';
}

// The shared address picker and route calculator already debounce reads.
// Keep address text and tokens out of query keys. A new selection cancels
// the active request through the controller supplied by the same helpers.
let serial = 0;
function read<T>(form: Form, path: string, parts: Record<string, string>, signal: AbortSignal) {
  return query.fetchQuery({
    queryKey: ['checkout', path, ++serial],
    queryFn: async ({signal: active}): Promise<T> => {
      const body = new URLSearchParams({...parts, token: input(form, 'token').value});
      const response = await fetch(form.dataset.base + path, {
        method: 'POST', body, signal: AbortSignal.any?.([active, signal]) ?? signal, mode: 'same-origin',
        credentials: 'same-origin', redirect: 'error', cache: 'no-store', headers: {Accept: 'application/json'}
      });
      if (!response.ok) throw Error('checkout');
      return response.json();
    }
  });
}

function connectAddress(form: Form, refresh: Refresh) {
  const fields = common.checkoutAddress?.(form);
  const line = common.deskAddress?.(form, fields, refresh);
  const hints = common.deliveryAddress;
  let close: ReturnType<Common['deliveryAddress']['suggestions']> | undefined;
  if (line && hints) {
    const city = input(form, 'city'), street = input(form, 'street');
    close = hints.suggestions(city, street, refresh, fields, line, {
      offline: line.offline,
      async search(_input, signal, parts) {
        const result = await read<{choices: Choice[]; offline?: boolean}>(form, '/addresses/suggest', parts, signal);
        return {suggestions: result.choices, offline: !!result.offline};
      }
    });
    if (line.input.value) line.input.dispatchEvent(new Event('input'));
    for (const el of [city, street]) el.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) e.preventDefault();
    });
  }
  return {fields, line, close};
}

function connect(form: Form, refresh: Refresh) {
  common.deskPhone?.bind(form);
  const entry = addressEntry(form);
  const {fields, line, close} = connectAddress(form, refresh);
  const hints = common.deliveryAddress;
  const dynamic = !!form.querySelector('[data-delivery-checkout]');
  const calculator = dynamic ? common.deliveryCheckout?.(form, refresh, fields, line, async (data, job) => {
    const timer = setTimeout(() => job.abort(), 15000);
    try {
      return await read(form, '/quote', {
        city: hints.toHouse(data.city), street: hints.toHouse(data.street), goods: String(data.goods)
      }, job.signal);
    } catch {
      return {error: 'Условия доставки недоступны. Обновите расчёт.'};
    } finally { clearTimeout(timer); }
  }) : undefined;

  const goods = Number(form.dataset.goods);
  const pending = form.dataset.pending === '1';
  const {delivery = '', free = ''} = form.dataset;

  function summary() {
    const pickup = selected(form, 'method')?.value === 'pickup';
    const other = !!input(form, 'who')?.checked;
    if (pickup) close?.();
    const routed = dynamic && !pickup;
    const quote = calculator?.sync(routed, goods);
    const fee = pickup ? 0 : pending ? null : routed ? quote?.price ?? null :
      free !== '' && goods >= Number(free) ? 0 : delivery === '' ? null : Number(delivery);
    return {
      pickup, other, fee, blocked: routed && !quote?.ready,
      city: input(form, 'city')?.value.trim() || '',
      feeText: pending && !pickup ? 'После расчёта товаров' : routed ? quote?.caption || 'Обновите страницу' :
        fee == null ? 'Уточнить' : fee ? money(fee) : 'Бесплатно',
      caption: pending ? 'Товары с ценой' : fee == null ? 'Без доставки' : 'Итого',
      amount: pending && !goods ? 'Цена уточняется' : money((Math.round(goods * 100) + Math.round((fee || 0) * 100)) / 100)
    };
  }
  return {form, fields, line, close, calculator, summary, entry};
}
type Checkout = ReturnType<typeof connect>;
type Summary = ReturnType<Checkout['summary']>;

function loadAddress(checkout: Checkout, radio: HTMLInputElement, editing: boolean) {
  const {form, close, fields, line} = checkout;
  const item = radio.closest('.addr-item');
  const values: Record<string, string> = item ?
    JSON.parse(item.querySelector<HTMLElement>('[data-edit-address]')!.dataset.a!) : {city: cityOf(form)};
  close?.();
  radio.disabled = false;
  radio.checked = true;
  input(form, 'addr_edit').value = editing ? '1' : '0';
  delete input(form, 'city').dataset.edited;
  for (const choice of form.querySelectorAll<HTMLInputElement>('[data-missing-city]')) choice.disabled = choice !== radio;
  for (const el of form.querySelectorAll<Control>('#df-address-editor [name]')) el.value = values[el.name] || '';
  line?.clear();
  fields?.load();
}

async function removeAddress(form: Form, radio: HTMLInputElement) {
  const version = input(form, 'addressVersion');
  const body = new URLSearchParams({token: input(form, 'token').value, action: 'address-delete',
    id: radio.value, addressVersion: version.value, checkoutKey: input(form, 'key').value});
  const response = await fetch('/profile', {method: 'POST', body, credentials: 'same-origin', mode: 'same-origin',
    redirect: 'error', cache: 'no-store', headers: {Accept: 'application/json'}, signal: AbortSignal.timeout(15000)});
  if (!response.ok) throw Error('delete');
  const result = await response.json();
  if (!result.addressVersion) throw Error('version');
  version.value = result.addressVersion;
}

type Selection = {radio: HTMLInputElement; editing: boolean; previous: HTMLInputElement | undefined};
function AddressBook({checkout, book, other, refresh}: {
  checkout: Checkout; book: HTMLElement; other: boolean; refresh: Refresh;
}) {
  const {form} = checkout;
  const editor = find(form, '#df-address-editor');
  const fresh = find<HTMLInputElement>(book, '[value=new]');
  const first = () => book.querySelector<HTMLInputElement>('.addr-item input:not([data-missing-city])') || undefined;
  const [choice, setChoice] = useState<Selection>(() => {
    const radio = selected(form, 'addr') || fresh;
    const valid = [...book.querySelectorAll<HTMLInputElement>('.addr-item input:not([data-missing-city])')];
    const previous = valid.find(el => el.value === form.dataset.savedAddress) || (valid.includes(radio) ? radio : first());
    return {radio, previous, editing: input(form, 'addr_edit').value === '1'};
  });
  const {editing, radio, previous} = choice;

  function choose(next: HTMLInputElement, edit = false) {
    loadAddress(checkout, next, edit);
    const saved = !edit && next !== fresh ? next : previous?.isConnected ? previous : first();
    setChoice({radio: next, editing: edit, previous: saved});
    remove.reset();
    refresh();
  }
  const remove = useMutation({
    gcTime: 0,
    mutationFn: (el: HTMLInputElement) => removeAddress(form, el),
    onSuccess(_, el) {
      el.closest('.addr-item')?.remove();
      const next = first();
      if (next) find(next.closest<HTMLElement>('.addr-item')!, '[data-primary]').hidden = false;
      choose(next || fresh);
      if (!book.querySelector('.addr-item')) checkout.entry?.('add');
    },
    onSettled() {
      form.inert = false;
      const picker = document.querySelector<HTMLElement>('form.shop-city');
      if (picker) picker.inert = false;
    }
  }, query);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const {signal} = controller;
    const city = input(form, 'city');
    city.addEventListener('input', () => {city.dataset.edited = '1';}, {signal});
    city.addEventListener('change', refresh, {signal});
    book.addEventListener('change', event => {
      if (event.target instanceof HTMLInputElement && event.target.name === 'addr') choose(event.target);
    }, {signal});
    book.addEventListener('click', event => {
      const button = event.target instanceof Element && event.target.closest('[data-edit-address]');
      if (!button) return;
      choose(button.closest('.addr-item')!.querySelector('input')!, true);
      input(form, 'street').focus({preventScroll: true});
      editor.scrollIntoView({block: 'nearest'});
    }, {signal});
    find(editor, '[data-address-cancel]').addEventListener('click', () => {
      const next = previous?.isConnected ? previous : first() || fresh;
      choose(next);
      next.focus();
    }, {signal});
    find(editor, '[data-address-delete]').addEventListener('click', () => {
      if (form.inert || !radio.closest('.addr-item') || !confirm('Удалить этот адрес? В оформленных заказах он сохранится.')) return;
      const picker = document.querySelector<HTMLElement>('form.shop-city');
      form.inert = true;
      if (picker) picker.inert = true;
      remove.mutate(radio);
    }, {signal});
    return () => controller.abort();
  }, [choice, book, checkout, refresh]);

  useLayoutEffect(() => {
    form.dataset.savedAddress = previous?.value || '';
    const hasAddresses = !!book.querySelector('.addr-item');
    if (hasAddresses) checkout.entry?.(editing || radio === fresh ? 'editor' : 'saved');
    fresh.closest('label')!.hidden = !hasAddresses;
    find(editor, '[data-address-heading]').hidden = !editing;
    find(editor, '[data-address-actions]').hidden = !editing && !first();
    find(editor, '[data-address-delete]').hidden = !editing;
    find(editor, '[data-address-error]').hidden = !remove.isError;
    for (const button of book.querySelectorAll<HTMLElement>('[data-edit-address]')) {
      const active = editing && button.closest('.addr-item') === radio.closest('.addr-item');
      button.setAttribute('aria-expanded', String(active));
      button.hidden = active;
    }
  }, [choice, remove.isError]);

  const notice = other ? 'Для другого получателя адрес останется только в этом заказе.' :
    editing ? 'Изменения сохранятся после оформления заказа.' : 'Адрес сохранится после оформления заказа.';
  return <>
    {createPortal(notice, find(editor, '[data-address-info]'))}
    {remove.isError && createPortal('Не удалось подтвердить удаление. Обновите страницу и проверьте список адресов.',
      find(editor, '[data-address-error]'))}
  </>;
}

function CheckoutView({checkout, totals, refresh, notice}: {
  checkout: Checkout; totals: Summary; refresh: Refresh; notice: HTMLElement | undefined;
}) {
  const {form} = checkout;
  const {pickup, other, fee, blocked, city} = totals;
  const book = form.querySelector<HTMLElement>('[data-address-book]');
  useLayoutEffect(() => {
    const show = (selector: string, enabled: boolean) => {
      const box = form.querySelector<HTMLFieldSetElement>(selector);
      if (box) box.hidden = box.disabled = !enabled;
    };
    show('#df-pickup', pickup);
    show('#df-courier', !pickup);
    show('#df-other', other);
    input(form, 'expected_delivery').value = fee == null ? '' : String(fee);
    find<HTMLButtonElement>(form, '.df-submit').disabled = blocked;
    if (notice) notice.hidden = !city || city.toLowerCase() === cityOf(form).toLowerCase();
  }, [form, pickup, other, fee, blocked, city, notice]);
  return <>
    {book && <AddressBook checkout={checkout} book={book} other={other} refresh={refresh} />}
    {notice && createPortal('Город заказа · ' + cityOf(form) + '. В адресе указан другой населённый пункт. Проверьте доставку.', notice)}
    {createPortal(pickup ? 'Самовывоз' : 'Доставка', find(form, '#df-method'))}
    {createPortal(totals.feeText, find(form, '#df-fee'))}
    {createPortal(totals.caption, find(form, '#df-caption'))}
    {createPortal(totals.amount, find(form, '#df-amount'))}
  </>;
}

function mount(form: Form | null, old?: Form) {
  if (!form?.matches('form.df[data-shop]') || mounted.has(form)) return;
  if (old) restore(form, old);
  const root = createRoot(document.createDocumentFragment());
  const checkout = connect(form, refresh);
  let notice: HTMLElement | undefined;
  if (old && cityOf(form)) {
    notice = document.createElement('small');
    notice.setAttribute('role', 'status');
    find(form, '#df-address-title').after(notice);
  }
  // Keep all controls native, including their disabled state and validation.
  // The original labels remain useful while this deferred bundle is loading.
  for (const el of form.querySelectorAll('#df-method,#df-fee,#df-caption,#df-amount,[data-address-info]')) el.replaceChildren();
  function refresh() {
    if (!form?.isConnected) return;
    const totals = checkout.summary();
    flushSync(() => root.render(<CheckoutView {...{checkout, totals, refresh, notice}} />));
  }
  form.addEventListener('change', event => {
    if (event.target instanceof HTMLInputElement && ['method', 'point', 'who'].includes(event.target.name)) refresh();
  });
  form.addEventListener('submit', event => {
    refresh();
    if (form.inert || find<HTMLButtonElement>(form, '.df-submit').disabled) event.preventDefault();
  });
  form.addEventListener('formdata', ({formData}) => {
    formData.delete('suggested_date');
    formData.delete('delivery_ticket');
  });
  mounted.set(form, () => {
    checkout.close?.dispose();
    checkout.calculator?.destroy();
    root.unmount();
    mounted.delete(form);
    const address = checkout.fields?.read();
    checkout.line?.dispose();
    checkout.fields?.dispose();
    return address;
  });
  refresh();
}

const editor = document.querySelector<Form>('form.ll-address-edit');
if (editor) connectAddress(editor, () => {});

Object.assign(window, {shopCheckout: mount});
mount(document.querySelector<Form>('form.df[data-shop]'));
