import { useLayoutEffect, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { query } from './query';
import { waitForInput } from './catalogApi';
import type { Product } from './ProductInfo';
import type { Line } from './OrderLines';

type Lot = { key: string; label: string; packs: number };
type Sale = Line & { p: Product; seriesChoice?: Lot[] | null };
export type Stock = {
  series?: Pick<Lot, 'label' | 'packs'>[]; store_stock?: Record<string, number>; partial?: boolean;
  id?: number; sku?: string; unknown?: boolean; stockUnknown?: boolean; stockOnly?: boolean;
  stale?: boolean; disabled?: boolean; noneAvailable?: boolean;
};
type Entry = {
  line: Sale; item?: Stock; manual?: Lot[] | null; options: Lot[];
  choice: Lot[]; limit: number; shortage?: number;
};
type Cart = Map<number, Sale>;
type Notice = { productId: number; message: string };
type Args = {
  cart: Cart; dialog: HTMLDialogElement; form: HTMLFormElement;
  stockSeries(ids: string, warehouse: string, date: string, signal: AbortSignal): Promise<{items?: Stock[]; unavailable?: boolean; stale?: boolean} | undefined>;
  updateStock?(item: Stock): void;
  totals(): void; sizePicker(): void; stores: [string, string][];
};

// v2Checkout injects the server's exact allocator from deskPlan in this closure.
declare function planRows(cart: Cart, stock: Map<number, Stock>, resetLine?: Sale): Map<number, Entry>;
const count = (lots: Lot[]) => lots.reduce((sum, lot) => sum + lot.packs, 0);
const available = (item?: Stock) => !!item && !item.stockUnknown && !item.unknown &&
  !item.stale && !item.disabled && !item.stockOnly && !item.noneAvailable;

function warning({ line, item, manual, options, limit }: Entry, warehouse: string, pricing: boolean) {
  if (!item) return warehouse ? 'Проверяем остатки…' : 'Выберите склад заказа.';
  if (item.stockUnknown) return pricing && !manual
    ? 'Цену можно сохранить. Перед сборкой проверьте остатки.' : 'Нет свежих данных по складу. Обновите остатки.';
  if (!manual) return '';
  if (item.stale || item.unknown || item.disabled || item.stockOnly)
    return 'Не удалось проверить выбранные серии. Обновите остатки или вернитесь к автоподбору.';
  if (count(manual) > line.qty) return 'Выбрано больше упаковок, чем в заказе. Измените распределение.';
  if (count(manual) > limit || manual.some(lot => lot.packs > (options.find(o => o.key === lot.key)?.packs || 0)))
    return 'Остатки изменились. Проверьте выбранные серии на эту дату.';
  return '';
}

type Row = { host: HTMLElement; entry: Entry; issue: string; due: number };
type Actions = { open(id: number): void; apply(line: Sale, lots: Lot[] | null): void; refresh(): void };
function LotSummary({ row, actions }: { row: Row; actions: Actions }) {
  const { entry: { line, item, manual, choice }, issue, due } = row;
  return <>
    {item && !item.stockUnknown && (!item.stockOnly || manual) && <>
      <div className="df-row">
        <b>{manual ? 'Серии · Вручную' : 'Серии · Автоматически'}</b>
        {available(item) && <button className="df-link df-lot-edit" type="button"
          aria-controls="df-lots" aria-haspopup="dialog" disabled={!Number.isInteger(line.qty) || line.qty < 1}
          onClick={() => actions.open(line.p.id)}>Изменить</button>}
      </div>
      {choice.map(lot => <div key={lot.key}>{lot.label} · {lot.packs} шт.</div>)}
      {item.noneAvailable && <small>На выбранную дату нет доступных серий.</small>}
    </>}
    {!issue && due > 0 && <>
      <b className="df-lot-supply">Под обеспечение · {due} шт.</b>
      {manual && <input type="hidden" name={'remainder_' + line.p.id} value={due} />}
    </>}
    {issue ? <small className="df-warning">{issue}</small> :
      (item?.stale || item?.unknown) && <small className="df-warning">Серии временно недоступны. Используем общий остаток склада.</small>}
    {issue && manual && <button type="button" onClick={() => actions.apply(line, null)}>Вернуться к автоподбору</button>}
    {item && (issue || item.stale || item.unknown) && <button type="button" onClick={actions.refresh}>Обновить остатки</button>}
  </>;
}

type Session = {
  entry: Entry; qty: number; warehouse: string; automatic: Lot[]; focus: HTMLElement | null;
  current(): boolean;
};
type Input = { value: string; invalid: boolean };
const amount = (value: number) => ({ value: value ? String(value) : '', invalid: false });

// The order quantity never changes when the manager exceeds the available
// balance. Only valid lots go in the assignment, the rest stays on supply.
function allocate(options: Lot[], inputs: Input[], qty: number, limit: number) {
  const lots: Lot[] = [];
  let remaining = Math.min(qty, limit);
  let total = 0;
  for (const [index, lot] of options.entries()) {
    const value = Number(inputs[index]!.value) || 0;
    total += value;
    const packs = Math.min(remaining, lot.packs, value);
    if (packs > 0) {
      lots.push({ key: lot.key, label: lot.label, packs });
      remaining -= packs;
    }
  }
  return { lots, invalid: total > qty || !lots.length || lots.length > 100 || inputs.some(row => row.invalid) };
}

type Shell = {
  dialog: HTMLDialogElement; title: HTMLElement; context: HTMLElement; body: HTMLElement;
  modes: HTMLElement; hint: HTMLElement; limit: HTMLElement; footer: HTMLElement;
  sizePicker(): void;
};
function LotEditor({ session, shell, apply, close }: {
  session: Session; shell: Shell; apply: Actions['apply']; close(): void;
}) {
  const { entry, qty, automatic } = session;
  const { line, options, choice, limit } = entry;
  const { dialog } = shell;
  const [manual, setManual] = useState(!!entry.manual);
  const [inputs, setInputs] = useState(() => options.map(lot => amount(choice.find(c => c.key === lot.key)?.packs || 0)));
  const [stale, setStale] = useState(false);
  const { lots, invalid } = allocate(options, inputs, qty, limit);
  const picked = count(manual ? lots : automatic);
  const blocked = stale || (manual && invalid);
  const summary = stale ? 'Данные заказа изменились. Откройте подбор серий заново.' :
    blocked ? (lots.length > 100 ? 'Можно выбрать до 100 серий.' : 'Выберите доступные серии в пределах ' + qty + ' шт.') :
      'Из серий · ' + picked + ' шт.' + (picked < qty ? '\nПод обеспечение · ' + (qty - picked) + ' шт.' : '');

  useLayoutEffect(() => {
    shell.limit.hidden = count(options) <= limit;
    dialog.addEventListener('close', close);
    dialog.showModal();
    shell.sizePicker();
    shell.body.scrollTop = 0;
    return () => {
      dialog.removeEventListener('close', close);
      dialog.close();
      if (session.focus?.isConnected) session.focus.focus({ preventScroll: true });
    };
  }, [session, shell, close, dialog, options, limit]);

  function commit() {
    if (!session.current()) return setStale(true);
    if (blocked) return;
    close();
    apply(line, manual ? lots : null);
  }
  return <>
    {createPortal([line.p.name, line.p.pack, line.p.sku].filter(Boolean).join(' · '), shell.title)}
    {createPortal(session.warehouse + ' · Необходимо ' + qty + ' шт.', shell.context)}
    {createPortal(<>
      <button type="button" id="df-lot-auto" aria-pressed={!manual} onClick={() => setManual(false)}>Автоматически</button>
      <button type="button" id="df-lot-manual" aria-pressed={manual} disabled={!options.length}
        onClick={() => setManual(true)}>Вручную</button>
    </>, shell.modes)}
    {createPortal(manual ? 'Укажите количество по сериям. Недостающее количество пойдёт под обеспечение.' :
      'Сначала серии с ближайшим сроком годности.', shell.hint)}
    {createPortal('Общий остаток по всем сериям · ' + limit + ' шт.', shell.limit)}
    {options.map((lot, index) => <div key={lot.key} className="df-lot-row">
      <div><b>{lot.label}</b><small>Доступно · {lot.packs} шт.</small></div>
      <input type="number" min="0" max={qty} inputMode="numeric" placeholder="0" hidden={!manual}
        aria-label={'Количество · ' + lot.label} aria-invalid={inputs[index]!.invalid}
        value={inputs[index]!.value} onChange={event => {
          const input = event.currentTarget;
          const value = { value: input.value, invalid: !input.validity.valid || (input.valueAsNumber > 0 && !lot.packs) };
          setInputs(rows => rows.map((old, i) => i === index ? value : old));
        }} />
      <strong hidden={manual}>{automatic.find(a => a.key === lot.key)?.packs || 0} шт.</strong>
      <button type="button" className="df-lot-all" aria-label={'Всё количество · ' + lot.label}
        disabled={!lot.packs} onClick={() => {
          setInputs(options.map((_, i) => amount(i === index ? qty : 0)));
          setManual(true);
        }}>Всё</button>
    </div>)}
    {createPortal(<>
      <div role="status" id="df-lot-count" className={blocked ? 'df-lot-error' : ''}>{summary}</div>
      <button type="button" className="btn ghost" id="df-lot-reset" disabled={!manual}
        onClick={() => setInputs(options.map(() => amount(0)))}>Сбросить</button>
      <button type="button" className="btn" id="df-lot-apply" disabled={blocked} onClick={commit}>Применить</button>
    </>, shell.footer)}
  </>;
}

function Rejection({ notice, enabled, actions }: { notice: Notice; enabled: boolean; actions: Actions }) {
  return <>
    <b>Проверьте выбранные серии</b>
    <div>{notice.message}</div>
    <small>Проверьте серии на выбранном складе.</small>
    <button type="button" className="df-link" id="df-lot-replace" aria-controls="df-lots"
      aria-haspopup="dialog" disabled={!enabled} onClick={() => actions.open(notice.productId)}>Подобрать замену</button>
    <button type="button" className="df-link" id="df-lot-refresh" onClick={actions.refresh}>Обновить остатки</button>
  </>;
}

type PickerChoice = { due: number; edit?: () => void };
const controls = new WeakMap<Line, PickerChoice>();

type Inventory = { date: string; revision: number; read: Args['stockSeries']; update(item: Stock): void };
const inventory = new WeakMap<HTMLFormElement, Inventory>();
const balances = new Map<number, Stock>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function createLots({ form, dialog, cart, stores, stockSeries, updateStock, totals, sizePicker }: Args) {
  const pricing = form.hasAttribute('data-price-edit');
  const stock = new Map<number, Stock>();
  const feed: Inventory = {
    date: '', revision: 0, read: stockSeries,
    update(item) {
      if (!item.id) return;
      updateStock?.(item);
      balances.set(item.id, item);
      for (const listener of listeners) listener();
    }
  };
  inventory.set(form, feed);
  const banner = form.querySelector<HTMLElement>('#df-series-notice')!;
  const element = (selector: string) => dialog.querySelector<HTMLElement>(selector)!;
  const root = createRoot(element('#df-lot-rows'));
  const shell: Shell = {
    dialog, title: element('#df-lot-product'), context: element('#df-lot-context'),
    body: element('.df-filter-body'), modes: element('.df-lot-modes'), hint: element('#df-lot-hint'),
    limit: element('#df-lot-limit'), footer: element('footer'), sizePicker
  };
  // Keep the one SSR dialog and its focus trap. Dynamic controls use portals
  // into the dialog and the existing order rows, not a second cart model.
  shell.modes.replaceChildren();
  shell.footer.replaceChildren();
  banner.replaceChildren();
  element('#df-lot-close').addEventListener('click', () => dialog.close());

  let notice: Notice | undefined;
  let key = '';
  let warehouse = '';
  let sequence = 0;
  let pending: number | undefined;
  let rows: Row[] = [];
  let canReplace = false;
  let session: Session | undefined;
  const actions: Actions = {
    open, refresh() { invalidate(); totals(); },
    apply(line, lots) {
      line.seriesChoice = lots;
      if (notice?.productId === line.p.id) notice = undefined;
      totals();
    }
  };

  function close() {
    session = undefined;
    render();
  }

  function render() {
    root.render(<>
      {session && <LotEditor session={session} shell={shell} apply={actions.apply} close={close} />}
      {notice && createPortal(<Rejection notice={notice} enabled={canReplace} actions={actions} />, banner)}
      {rows.map(row => createPortal(<LotSummary row={row} actions={actions} />, row.host, String(row.entry.line.p.id)))}
    </>);
  }

  function open(id: number) {
    const entry = planRows(cart, stock).get(id);
    if (!entry || !available(entry.item)) return;
    const { line } = entry;
    const { qty } = line;
    const context = key;
    session = {
      entry, warehouse, qty,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      automatic: entry.manual ? planRows(cart, stock, line).get(id)?.choice || [] : entry.choice,
      current: () => context === key && line === cart.get(id) && qty === line.qty && stock.get(id) === entry.item
    };
    render();
  }

  function invalidate() {
    feed.revision++;
    balances.clear();
    if (pending !== undefined) void query.cancelQueries({ queryKey: ['desk-lots', pending], exact: true });
    pending = undefined;
    stock.clear();
  }

  function load(store: string, date: string) {
    feed.date = date;
    const context = store + '/' + date;
    if (context !== key) {
      invalidate();
      key = context;
      warehouse = stores.find(([id]) => id === store)?.[1] || store;
    }
    if (!store || pending !== undefined) return;
    const products = [...cart.values()].flatMap(({ p }) => {
      if (!p) return [];
      const current = stock.get(p.id);
      if (current?.id && current.sku !== p.sku) stock.delete(p.id);
      // A previous /product-series response for this revision and SKU
      // contains the full lot keys. The short /products preview never does.
      const loaded = balances.get(p.id);
      if (!stock.has(p.id) && loaded && loaded.sku === p.sku && !loaded.stale &&
        !loaded.unknown && !loaded.stockUnknown) stock.set(p.id, loaded);
      return stock.has(p.id) ? [] : [p];
    });
    if (!products.length) return;
    const request = pending = ++sequence;
    void query.fetchQuery({
      queryKey: ['desk-lots', request],
      queryFn: async ({ signal }) => {
        // Collect quick quantity changes before starting the read. A change
        // of warehouse or delivery day cancels all remaining batches.
        await waitForInput(signal, 120);
        for (let i = 0; i < products.length; i += 25) {
          if (signal.aborted || !form.isConnected || request !== pending) break;
          const batch = products.slice(i, i + 25);
          let data;
          try { data = await stockSeries(batch.map(p => p.id).join(','), store, date, signal); }
          catch { /* A failed transport must not masquerade as a zero balance. */ }
          if (signal.aborted || !form.isConnected || request !== pending) break;
          for (const p of batch) {
            const item = data?.items?.find(row => row.id === p.id && (row.sku || '') === (p.sku || ''));
            stock.set(p.id, item || { unknown: true, stockUnknown: true });
            if (item) feed.update(item);
          }
        }
        return null;
      }
    }).then(() => {
      if (request !== pending || !form.isConnected) return;
      pending = undefined;
      totals();
    }, () => {
      if (request !== pending || !form.isConnected) return;
      pending = undefined;
      for (const p of products) if (!stock.has(p.id)) stock.set(p.id, { unknown: true, stockUnknown: true });
      totals();
    });
  }

  function sync(store: string, date: string) {
    load(store, date);
    const entries = planRows(cart, stock);
    const rejected = notice && entries.get(notice.productId);
    if (!rejected) notice = undefined;
    banner.hidden = !notice;
    canReplace = available(rejected?.item);
    rows = [];
    let error = '';
    for (const [id, line] of cart) {
      if (!line.p) continue;
      const box = document.getElementById('df-lot-' + id);
      if (!box) continue;
      const entry = entries.get(id);
      const item = entry?.item;
      const due = entry?.manual ? Math.max(0, line.qty - count(entry.choice)) : entry?.shortage || 0;
      const editable = available(item) && Number.isInteger(line.qty) && line.qty > 0;
      controls.set(line, { due, ...(editable && { edit: () => open(id) }) });
      box.dataset.sku = line.p.sku || '';
      box.dataset.manual = line.p.manualPrice || line.customPrice != null ? '1' : '0';
      box.dataset.supply = String(due);
      box.dataset.checked = item?.stockUnknown ? 'unknown' : stock.has(id) ? '1' : '0';
      box.hidden = !entry || !!(item?.stockOnly && !entry.manual && !due && !item.unknown && !item.stale);
      if (entry && !box.hidden) {
        const issue = warning(entry, warehouse, pricing);
        rows.push({ host: box, entry, issue, due });
        if (item?.stockUnknown) {
          if (!pricing || entry.manual) error = 'Обновите остатки в разделе «Товары».';
        } else if (issue) error = 'Проверьте выбранные серии в разделе «Товары».';
      }
      if (warehouse && !stock.has(id)) error = 'Проверяем остатки…';
    }
    // deskForm serializes remainder_* immediately after sync on submit.
    flushSync(render);
    return error;
  }

  return { sync, invalidate, reject(data: Notice) { notice = data; invalidate(); } };
}

const lots = Object.assign(createLots, {
  forLine: (line: Line) => controls.get(line),
  inventory: (form: HTMLFormElement) => inventory.get(form)!,
  subscribe,
  stock(p: Product) {
    const item = balances.get(p.id);
    return item && (item.sku || '') === (p.sku || '') ? item : undefined;
  }
});
declare global {
  interface Window { deskLots: typeof lots }
}
window.deskLots = lots;
