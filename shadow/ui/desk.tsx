import './register';
import { createRoot } from 'react-dom/client';
import { useLayoutEffect, useRef } from 'react';
import { createBuyers, deskBuyerLookup } from './Buyers';
import { renderLines } from './OrderLines';
import { formBody } from './formBody';
import { deskAddresses } from './deskAddresses';
import { deskPicking } from './deskPicking';
import { deskSummary } from './deskSummary';
import { controls, transport, searchError, money, DeskError,
  type Buyer, type Cart, type DeskProduct, type Lot, type OrderLine, type Role, type ProductChange } from './deskTypes';
import type { ProductContext } from './ProductInfo';
import { deskPrice } from '../purchaseRules.mts';
import { reduce } from '../discountRules.mts';

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const lineSeries = (choice?: Lot[] | null) => choice?.map(({ key, packs }) => ({ key, packs })) ?? null;
const quantityLimit = () => 999;
const stockText = (label: string, n: number | null) => label +
  (n == null ? ' · нет данных' : n === 0 ? ' · 0 шт. · Под обеспечение' : ' ' + n + ' шт.');

function AccessLost({ login, base }: { login: boolean; base: string }) {
  const ref = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => ref.current?.focus(), []);
  return <section className="df-box">
    <b>{login ? 'Сеанс завершён.' : 'Доступ к форме изменился. Проверьте назначение клиента.'}</b>
    <a ref={ref} href={login ? '/login' : base}>{login ? 'Войти снова' : 'К доступным заказам'}</a>
  </section>;
}

function describe(c: Buyer) {
  const names = c.kennelNames?.length ? c.kennelNames : (c.kennel || '').split(';').map(n => n.trim()).filter(Boolean);
  const account = c.guest || c.subject.startsWith('c') ? 'Уточните привязку к кабинету' : 'Есть кабинет';
  return {
    name: c.name?.trim() || 'Контакт № ' + c.subject.slice(1),
    summary: [!c.stopped && c.phone, c.city, c.subject !== 'new' && account,
      !c.stopped && (c.hasAddresses || !!c.addresses?.length) && 'Есть адрес доставки',
      c.stopped && 'Не связываться'].filter(Boolean).join(' · '),
    warning: c.alternatePhone ? 'Найден по дополнительному номеру. В заказ попадёт основной телефон, указанный выше.' : '',
    kennels: names.length ? (names.length === 1 ? 'Питомник' : 'Питомники') + ' · ' + names.join('; ') : ''
  };
}

// The server supplies the permitted fields for this session. All React
// islands edit one cart and one native form, including repeat and edit.
function mount(form: HTMLFormElement) {
  const { base = '', client = 'null', delivery = '', free = '' } = form.dataset;
  const editing = form.hasAttribute('data-trial-edit');
  const itemsOnly = editing && form.hasAttribute('data-items-only');
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const request = transport(base, status => {
    if (signal.aborted) return;
    lifetime.abort();
    sessionDraft?.close();
    calculator?.destroy();
    const notice = document.createElement('div');
    form.replaceWith(notice);
    createRoot(notice).render(<AccessLost login={status === 401} base={base}/>);
  });
  const desk = { form, signal, request, ...controls(form) };
  const { field, el, show, error } = desk;
  const phone = window.deskPhone.mount(form);
  const submit = form.querySelector<HTMLButtonElement>('.df-submit')!;
  const submitText = submit.textContent;
  const stores: [string, string][] = JSON.parse(form.dataset.stores!);
  const warehouse = field('orderWarehouse');
  const repeat = field('repeat_id');
  const initialLines: OrderLine[] = JSON.parse(repeat?.dataset.lines || '[]');
  const cart: Cart = new Map();
  const agreed = new Map<number, OrderLine>();
  for (const line of initialLines) {
    cart.set(line.p?.id ?? Symbol(), line);
    if (editing && line.p && line.agreedPrice) agreed.set(line.p.id, line);
  }
  let sessionDraft: ReturnType<Window['deskDraft']> | undefined;
  let retryBody: URLSearchParams | null = null;
  let buyer: Buyer | null = null;
  let priceKind: Role | '' = '';
  const pending = () => !!buyer?.pending;
  const canDiscount = () => !editing && !pending();
  const submitCaption = () => pending() ? 'Сохранить заявку' : submitText;
  const addresses = deskAddresses(desk, totals);
  const { fields: addressFields, oneLine } = addresses;
  const dynamic = !!form.querySelector('[data-delivery-checkout]');
  const calculator = dynamic ? window.deliveryCheckout?.(form, totals, addressFields, oneLine, (data, job) => {
    const body = new URLSearchParams({ ...data, goods: String(data.goods), token: field('token').value });
    return request('/quote', { method: 'POST', body, signal: job.signal });
  }) : undefined;
  // Posted orders keep their original server-rendered notes. Never rebuild
  // the text from current delivery, contact or payment templates on save.
  const notes = itemsOnly ? undefined : window.deskNotes?.(form, editing);
  if (itemsOnly) show('delivery-note', field('method').value === 'courier');
  const buyers = createBuyers({
    form, base, describe, selectClient, searchError, canRepeat: !repeat, hasLines: () => cart.size > 0,
    async findClients(value, signal) {
      const phone = deskBuyerLookup.isPhone(value);
      const body = new URLSearchParams(phone ? { phone: value, search: '1' } : { q: value });
      body.set('token', field('token').value);
      const path = phone ? '/clients?info=phone' : '/clients';
      const { items, conflict } = await request<{ items: Buyer[]; conflict?: boolean }>(path, { signal, method: 'POST', body });
      return { items, empty: conflict && !items.length ? deskBuyerLookup.unavailable : 'Среди доступных клиентов совпадений нет.' };
    },
    history(subject, signal) {
      const body = new URLSearchParams({ token: field('token').value, subject });
      return request('/history', { method: 'POST', body, signal });
    }
  });
  const lookup = repeat ? undefined : deskBuyerLookup({ form, field, el, request, selectClient, totals });
  const picking = deskPicking(desk, {
    cart, context, pending, add, totals, priceKind: () => canDiscount() ? priceKind || 'common' : ''
  });
  const summary = deskSummary(desk, { submit: send, input, change });
  function changeKind(kind: string, reset = false) {
    const next = kind === 'breeder' || kind === 'owner' ? kind : '';
    if (next === priceKind && !reset) return;
    priceKind = next;
    if (el('products').hasChildNodes()) picking.clear(false);
  }
  function selectClient(c: Buyer | null, matched = false) {
    lookup?.reset();
    const fresh = c?.subject === 'new';
    const previousPending = pending();
    buyer = c;
    changeKind(fresh ? field('kind').value : c && canDiscount() ? (c.kind === 'owner' ? 'owner' : 'breeder') : '',
      previousPending !== pending());
    field('subject').value = c?.subject || '';
    field('first_phone').value = c?.firstOrder ? c.phone || '' : '';
    show('pending', pending());
    show('find', !c);
    show('selected', !!c);
    show('new', fresh);
    if (pending()) oneLine?.input.setCustomValidity('');
    submit.textContent = submitCaption();
    for (const box of form.querySelectorAll<HTMLElement>('[data-approved-only]')) {
      box.hidden = pending();
      for (const element of box.querySelectorAll<Control>('[required],[data-required]')) {
        element.dataset.required = '1';
        element.required = !pending();
      }
    }
    const needsName = !!c && !fresh && !c.name?.trim();
    show('missing', needsName);
    field('buyer_name').value = matched && needsName ? field('name').value : '';
    field('kennel_names').value = editing ? form.dataset.kennel || '' : '';
    show('kennels', !itemsOnly && !!c && !c.stopped && !c.kennel?.trim() && (!fresh || priceKind === 'breeder'));
    buyers.select(c);
    addresses.select(c);
    if (fresh) {
      field('kind').focus();
      void lookup?.check();
    }
    renderCart();
  }
  el('phone-conflict')?.addEventListener('click', () => el('buyer-lookup').focus(), { signal });
  el('change')?.addEventListener('click', () => {
    addresses.remember();
    delete form.dataset.client;
    for (const n of form.querySelectorAll<Control>('fieldset input, fieldset select, textarea')) {
      if (n instanceof HTMLSelectElement) n.selectedIndex = 0;
      else if (n instanceof HTMLInputElement && n.type === 'radio') n.checked = n.defaultChecked;
      else if (n instanceof HTMLInputElement && n.type === 'checkbox') n.checked = false;
      else n.value = '';
    }
    field('who').checked = false;
    show('other', false);
    phone.reset();
    notes?.reset();
    selectClient(null);
    el('client').focus();
  }, { signal });
  el('create')?.addEventListener('click', () => {
    phone.fromSearch(el<HTMLInputElement>('client').value.trim());
    selectClient({ subject: 'new', name: 'Новый клиент' });
  }, { signal });

  // Only a common promotion has a single price before the buyer is known.
  // A repeat uses current rates. An edit displays the agreed line quote.
  function deskQuote(p: DeskProduct): ReturnType<ProductContext['deskQuote']> {
    const base = +p.price;
    const saved = agreed.get(p.id);
    if (saved?.p && saved.agreedPrice && saved.p.sku === p.sku && saved.p.pack === p.pack) {
      return { price: saved.agreedPrice / 100, percent: saved.discountPercent || 0, before: (saved.before ?? base * 100) / 100 };
    }
    const rates = canDiscount() && !p.manualPrice && p.discountRates;
    if (!rates) return { price: base };
    const amount = (percent: number) => percent ? reduce(Math.round(base * 100), percent) / 100 : base;
    if (priceKind || rates.owner === rates.breeder) {
      const percent = rates[priceKind || 'breeder'];
      return { price: amount(percent), percent };
    }
    const breeder = amount(rates.breeder), owner = amount(rates.owner);
    return { price: breeder === owner ? owner : base, rates, breeder, owner };
  };
  function context(): ProductContext {
    return { money, priceKind, stores, warehouse: warehouse.value, deskQuote, stockText };
  }
  const automaticPrice = (p: DeskProduct) => deskQuote(p).price;
  function unitPrice(line: OrderLine) {
    if (pending()) return 0;
    if (!line.p) return null;
    const amount = line.customPrice === undefined ? automaticPrice(line.p) : deskPrice(line.customPrice);
    return amount && amount > 0 ? amount : null;
  }
  function add(p: DeskProduct) {
    const current = cart.get(p.id);
    const target = el<HTMLInputElement>('product');
    if (current && (current.p?.sku || '') !== (p.sku || '')) {
      return error('Артикул изменился. Удалите прежний товар из заказа.', target);
    }
    if (!current && cart.size >= 100) return error('В заказе может быть до 100 позиций.', target);
    const qty = (current?.qty || 0) + 1;
    if (qty > quantityLimit()) return error('В одной строке до ' + quantityLimit() + ' шт.', target);
    if (current?.p && current.p.price !== p.price) current.previousPrice = current.p.price;
    cart.set(p.id, { ...current, p, qty });
    renderCart(current?.previousPrice != null ? p.id : undefined);
  }
  function renderCart(focusId?: number | symbol) {
    error('');
    renderLines({
      list: el('cart'), cart, ...(focusId !== undefined && { focusId }),
      ctx: context(), pending: pending(), quantityLimit, automaticPrice, unitPrice, renderCart, totals,
      pickerOpen: el('picker-open')
    });
  }
  function totals() {
    if (signal.aborted) return;
    const pickup = field('method').value === 'pickup';
    show('pickup', pickup);
    show('courier', !pickup);
    if (!pickup) addresses.mark();
    let count = 0, cents = 0, invalid = false, invalidPrice = false, changed = false;
    for (const line of cart.values()) {
      const { p, qty } = line;
      if (line.previousPrice != null) changed = true;
      if (!p || !Number.isInteger(qty) || qty < 1 || qty > quantityLimit()) {
        invalid = true;
        continue;
      }
      count += qty;
      const price = unitPrice(line);
      if (price === null) invalidPrice = true;
      else cents += Math.round(price * 100) * qty;
    }
    const goods = cents / 100;
    const priceError = pending() ? '' : invalidPrice ? 'Проверьте цены товаров.'
      : goods >= 1e12 ? 'Сумма товаров слишком велика.' : '';
    if (priceError) invalid = true;
    const lotError = pending() ? '' : picking.lots.sync(warehouse.value, picking.date());
    const blocked = changed ? 'Согласуйте новую цену в разделе «Товары».'
      : priceError || (invalid ? 'В сумму вошли только доступные позиции. Уберите недоступные товары и проверьте количество.' : lotError);
    const routed = dynamic && !pickup && !pending();
    const calc = calculator?.sync(routed, invalid ? 0 : goods);
    const fee = routed ? calc?.price ?? null : pickup || (free !== '' && goods >= +free) ? 0
      : delivery === '' ? null : +delivery;
    const empty = !cart.size && !retryBody;
    const duplicate = !retryBody && !!lookup?.blocked();
    show('phone-conflict', duplicate);
    submit.hidden = empty || duplicate;
    submit.disabled = empty || form.inert || (!retryBody && (!!blocked || (routed && !calc?.ready)));
    const amount = empty ? 0 : (cents + Math.round((fee || 0) * 100)) / 100;
    const fresh = field('subject').value === 'new';
    const name = fresh ? field('name').value.trim() : field('buyer_name').value.trim() || buyer?.name?.trim() || '';
    const phone = fresh ? field('phone').value.trim() : buyer?.phone || '';
    const address = addressFields?.read();
    notes?.update({ pickup, keep: false, dynamic, points: 0, ...(address && { address }), name, phone });
    sessionDraft?.changed();
    summary({
      count, goods, amount, invalid, empty, pickup, blocked, pending: pending(),
      buyer: name || (fresh ? 'Новый клиент' : buyer ? 'Контакт № ' + buyer.subject.slice(1) : 'Покупатель не выбран'),
      routing: warehouse.value ? warehouse.selectedOptions[0]?.textContent || '' : '',
      warehouse: pickup ? form.querySelector<HTMLInputElement>('input[name=point]:checked')?.dataset.place || 'Выберите пункт выдачи' : '',
      fee: routed ? calc?.caption || 'Обновите страницу' : fee == null ? 'Уточнить' : fee ? money(fee) : 'Бесплатно',
      caption: pending() ? 'Заявка без цен' : empty ? 'Итого' : invalid ? 'Промежуточно' : fee == null ? 'Без доставки' : 'Итого'
    });
    picking.sync();
    return { fee };
  }
  function input(event: Event) {
    error('');
    const fieldNode = event.target;
    if (!(fieldNode instanceof HTMLInputElement || fieldNode instanceof HTMLSelectElement)) return;
    if (fieldNode.name === 'who') show('other', field('who').checked);
    if (['method', 'point', 'name', 'buyer_name', 'phone', 'r_phone', 'r_name', 'who', 'payment', 'date', 'slot'].includes(fieldNode.name)
      || (fieldNode instanceof HTMLInputElement && addresses.inputs.includes(fieldNode))) totals();
  }
  function change(event: Event) {
    const target = event.target;
    if (target === warehouse) return renderCart();
    if (target === field('kind') && field('subject').value === 'new') {
      changeKind(field('kind').value);
      show('kennels', priceKind === 'breeder');
      return renderCart();
    }
    if ((target instanceof HTMLInputElement || target instanceof HTMLSelectElement)
      && ['method', 'payment', 'point', 'date', 'slot'].includes(target.name)) totals();
  }
  function payload() {
    const result = totals();
    if (!result || submit.disabled) return;
    if (!itemsOnly && !notes && el('notes')) return error('Не удалось загрузить комментарии 1С. Обновите страницу.');
    const lines = [...cart.values()];
    if (pending()) return new URLSearchParams({
      key: field('key').value, token: field('token').value, subject: field('subject').value,
      name: field('buyer_name').value || buyer?.name?.trim() || '', phone: '', kennel_names: field('kennel_names').value,
      lines: JSON.stringify(lines.map(({ p, qty }) => ({ id: p!.id, sku: p!.sku, qty })))
    });
    const body = formBody(form);
    if (body.has('buyer_name')) {
      body.set('name', body.get('buyer_name') || '');
      body.delete('buyer_name');
    }
    body.set('expected_delivery', result.fee == null ? '' : String(result.fee));
    if (field('who')) body.set('who', field('who').checked ? 'other' : 'me');
    body.set('lines', JSON.stringify(lines.map(({ p, qty, customPrice, seriesChoice }) => {
      const discountPercent = customPrice == null && (priceKind || editing) && deskQuote(p!).percent;
      return { id: p!.id, qty, price: +p!.price, sku: p!.sku, customPrice, seriesChoice: lineSeries(seriesChoice),
        ...(discountPercent && { discountPercent }) };
    })));
    return body;
  }
  function reviewProduct({ id, price, discountRates }: ProductChange) {
    const line = cart.get(id);
    if (!line?.p) return;
    picking.clear();
    line.previousPrice = automaticPrice(line.p);
    if (price == null) {
      cart.delete(id);
      const missing = Symbol();
      cart.set(missing, { name: [line.p.name, line.p.pack, line.p.sku].filter(Boolean).join(' · '),
        qty: line.qty, price: line.previousPrice, p: null });
      return renderCart(missing);
    }
    line.p.price = price;
    line.p.manualPrice = price === 0;
    if (discountRates) line.p.discountRates = discountRates;
    else delete line.p.discountRates;
    renderCart(id);
  }
  async function send(save: (body: URLSearchParams) => Promise<string>) {
    if (!retryBody && lookup?.blocked()) return el('buyer-lookup').focus();
    if (form.inert || submit.disabled || picking.open()) return;
    if (!field('subject').value) return error('Выберите покупателя или добавьте нового.', el<HTMLInputElement>('client'));
    if (!cart.size) {
      el('picker-open').click();
      return error('Добавьте хотя бы один товар.', el<HTMLInputElement>('product'));
    }
    error('');
    const body = retryBody || payload();
    if (!body) return;
    submit.disabled = form.inert = true;
    submit.textContent = editing ? 'Сохраняем изменения…' : pending() ? 'Сохраняем заявку…' :
      form.hasAttribute('data-draft-only') ? 'Сохраняем черновик…' : 'Создаём заказ…';
    try {
      const url = await save(body);
      sessionDraft?.close();
      location.replace(url);
    } catch (err) {
      if (!form.isConnected || signal.aborted) return;
      form.inert = false;
      const problem = err instanceof DeskError ? err : undefined;
      // A lost response may mean success. Retry only the original body and key.
      retryBody = problem?.status === 400 || problem?.status === 409 ? null : body;
      form.querySelector<HTMLElement>('.df-main')!.inert = !!retryBody;
      show('verify', !!retryBody);
      submit.textContent = retryBody ? 'Повторить отправку' : submitCaption();
      if (!retryBody && problem?.phoneConflict && lookup && field('subject').value === 'new') {
        error(problem.message);
        field('phone').focus();
        await lookup.check();
        totals();
        return;
      }
      if (problem?.productChange && cart.has(problem.productChange.id)) return reviewProduct(problem.productChange);
      if (problem?.status === 409 && problem.seriesNotice) {
        picking.lots.reject(problem.seriesNotice);
        totals();
        el('series-notice').focus();
        return;
      }
      if (problem?.status === 409 && [...cart.values()].some(line => line.seriesChoice)) picking.lots.invalidate();
      const message = err instanceof Error ? err.message : 'Не удалось сохранить заказ.';
      if (!retryBody && /доставк|рейс/i.test(message)) calculator?.reload();
      totals();
      error(!retryBody ? message : editing ? 'Ответ не получен. Откройте заказ в новой вкладке и проверьте, сохранились ли изменения.'
        : 'Ответ не получен. Проверьте список заказов. Если заказа нет, повторите отправку из этой формы.');
      el('error').focus();
    }
  }
  selectClient(JSON.parse(client));
  if (editing && el('draft')) sessionDraft = window.deskDraft({
    form, cart, itemsOnly, lineSeries, calculator, addressFields, renderCart, show, request, error, totals
  });
}

const form = document.querySelector<HTMLFormElement>('form.df[data-shadow]');
if (form) mount(form);
