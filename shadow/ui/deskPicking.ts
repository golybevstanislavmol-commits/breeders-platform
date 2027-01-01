import { createPicker } from './Picker';
import { query } from './query';
import { searchError, type Cart, type Desk, type DeskProduct } from './deskTypes';
import type { ProductContext } from './ProductInfo';
import type { Stock } from './deskSeries';

type Options = {
  cart: Cart; context(): ProductContext; pending(): boolean; priceKind(): string;
  add(product: DeskProduct): void; totals(): void;
};
type Search = Parameters<ReturnType<typeof createPicker>['load']>[0];
type Page = Awaited<ReturnType<Search['fetchPage']>>;
type Inventory = { items?: Stock[]; stale?: boolean; unavailable?: boolean; inventoryAt?: string };
const refreshAfter = 300_000;

export function deskPicking(desk: Desk, options: Options) {
  const { el, field, request, signal, form } = desk;
  const { context, cart, totals, pending, add, priceKind } = options;
  const { stores } = context();
  const orderWarehouse = field('orderWarehouse');
  const picker = el<HTMLDialogElement>('picker');
  const filters = document.querySelector<HTMLDialogElement>('#df-filters')!;
  const lotsDialog = document.querySelector<HTMLDialogElement>('#df-lots')!;
  const input = el<HTMLInputElement>('product');
  const root = el('products');
  const open = el('picker-open');
  const date = () => field('method').value === 'courier' ? field('date')?.value || '' : '';
  function close() {
    lotsDialog.close();
    filters.close();
    picker.close();
  }
  function sizePicker() {
    const viewport = window.visualViewport;
    if (!viewport || (!picker.open && !lotsDialog.open)) return;
    const height = viewport.scale === 1 && viewport.height < innerHeight ? viewport.height + 'px' : '';
    for (const dialog of [picker, filters, lotsDialog]) dialog.style.setProperty('--picker-height', height);
  }
  window.visualViewport?.addEventListener('resize', sizePicker, { signal });
  const info = el('stock-info');
  function stamp(at?: string) {
    if (!info) return;
    info.textContent = at ? 'Остатки 1С · ' + new Date(at).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow',
      day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
    }) + ' мск' : 'Нет сохранённых остатков. Товары пойдут под обеспечение.';
  }
  stamp(info?.dataset.at);
  const lots = window.deskLots({
    cart, dialog: lotsDialog, form, totals, sizePicker, stores,
    async stockSeries(ids, store, date, signal) {
      const params = new URLSearchParams({ ids, store, date });
      const result = await request<Inventory>('/product-series?' + params, { signal });
      stamp(result.inventoryAt);
      return result;
    }
  });
  // The order and the preview share the same snapshot and the same series reader.
  let next = Date.now() + refreshAfter;
  function refresh() {
    if (document.hidden || form.inert || lotsDialog.open || Date.now() < next) return;
    next = Date.now() + refreshAfter;
    lots.invalidate();
    totals();
  }
  const interval = window.setInterval(refresh, 30_000);
  document.addEventListener('visibilitychange', refresh, { signal });

  const view = createPicker({ root, context, pending, cart, add, searchError });
  const controls = window.deskFilters({
    el, request, orderWarehouse, stores, priceKind, change: () => search(true)
  });
  function path(params: URLSearchParams) {
    params.set('seriesStore', orderWarehouse.value);
    params.set('seriesDate', date());
    return '/products?' + params;
  }
  // Warm one page per new form. Do not mount results or download images yet.
  let first: { url: string; until: number; pending: Promise<Page | null> } | undefined;
  let warmTimer: number | undefined;
  const warmKey = ['desk-initial-products'];
  const cancelWarm = () => void query.cancelQueries({ queryKey: warmKey, exact: true });
  function stop() {
    clearTimeout(warmTimer);
    orderWarehouse.removeEventListener('change', schedule);
  }
  function schedule() {
    clearTimeout(warmTimer);
    if (!orderWarehouse.value) return;
    warmTimer = window.setTimeout(() => {
      stop();
      if (document.hidden || !form.isConnected || form.inert || picker.open || !orderWarehouse.value) return;
      controls.sync();
      const url = path(controls.params());
      const timeout = window.setTimeout(cancelWarm, 10_000);
      const pending = query.fetchQuery({
        queryKey: warmKey,
        queryFn: ({ signal }) => request<Page>(url, { signal, priority: 'low' })
      }).catch(() => null).finally(() => clearTimeout(timeout));
      first = { url, until: Date.now() + 45_000, pending };
    }, 500);
  }
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!field('repeat_id') && !connection?.saveData) {
    orderWarehouse.addEventListener('change', schedule, { signal });
    schedule();
  }
  let timer: number | undefined;
  function clear(reset = true) {
    if (reset) input.value = '';
    clearTimeout(timer);
    view.message('');
    controls.sync();
  }
  function search(browse = false) {
    clear(false);
    if (!picker.open) return;
    if (input.value.trim().length === 1) return view.message('Введите хотя бы два символа');
    timer = window.setTimeout(() => {
      const params = controls.params();
      view.load({
        choose: controls.choose,
        async fetchPage(offset, signal) {
          if (offset !== null) params.set('offset', String(offset));
          const url = path(params);
          const warm = first;
          first = undefined;
          if (warm && warm.url === url && Date.now() < warm.until) {
            signal.addEventListener('abort', cancelWarm, { once: true });
            const data = await warm.pending;
            signal.throwIfAborted();
            if (data) return data;
          } else if (warm) cancelWarm();
          return request<Page>(url, { signal });
        }
      });
    }, browse ? 0 : 150);
  }
  function sync() { if (picker.open) view.sync(); }
  el('add-products').addEventListener('click', () => open.click(), { signal });
  open.addEventListener('click', () => {
    stop();
    picker.showModal();
    sizePicker();
    if (!root.hasChildNodes()) search(true);
    else sync();
  }, { signal });
  el('picker-close').addEventListener('click', close, { signal });
  el('picker-done').addEventListener('click', close, { signal });
  picker.addEventListener('click', event => {
    if (event.target !== picker) return;
    const box = picker.getBoundingClientRect();
    if (event.clientX < box.left || event.clientX > box.right ||
        event.clientY < box.top || event.clientY > box.bottom) close();
  }, { signal });
  input.addEventListener('input', () => search(), { signal });
  picker.addEventListener('keydown', event => {
    const target = event.target;
    if (event.isComposing || !(target instanceof HTMLElement)) return;
    if (event.key === 'Escape') { event.preventDefault(); return close(); }
    if (target !== input && !root.contains(target)) return;
    if (target === input && event.key === 'Enter') { event.preventDefault(); return search(true); }
    if (!['ArrowUp', 'ArrowDown'].includes(event.key) || target.matches('.dd-input')) return;
    const buttons: HTMLElement[] = [input, ...[...root.querySelectorAll<HTMLButtonElement>('button:enabled')]
      .filter(button => button.getClientRects().length)];
    if (buttons.length < 2) return;
    event.preventDefault();
    const index = buttons.indexOf(target) + (event.key === 'ArrowDown' ? 1 : -1);
    buttons[(index + buttons.length) % buttons.length]?.focus();
  }, { signal });
  signal.addEventListener('abort', () => {
    stop(); close(); clearTimeout(timer); clearInterval(interval);
    view.message(''); cancelWarm(); lots.invalidate(); controls.dispose();
  }, { once: true });
  return { clear, sync, lots, date, open: () => picker.open || lotsDialog.open };
}
