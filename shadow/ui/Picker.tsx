import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { query } from './query';
import { enter } from './motion';
import type { Stock } from './deskSeries';
import { editorFor, type Line } from './OrderLines';
import { Icon, ProductInfo, titleOf, type Product, type ProductContext } from './ProductInfo';

type Suggestion = { type: string; label: string; filter?: unknown; hint?: string };
type Page = {
  items: Product[]; total?: number; next?: number | null;
  suggestions?: Suggestion[]; preview?: { store: string; date: string; items: Stock[] };
};
type Search = {
  fetchPage(offset: number | null): Promise<Page>;
  choose(s: Suggestion): void;
};
type Desk = {
  root: HTMLElement;
  context(): ProductContext;
  prepare(p: Product): void;
  add(p: Product): void;
  pending(): boolean;
  cart: ReadonlyMap<number, Line>;
  searchError(error: unknown): string;
};

function Item({ p, ctx, desk, series }: { p: Product; ctx: ProductContext; desk: Desk; series: Stock | undefined }) {
  const [editing, setEditing] = useState(false);
  const price = useRef<HTMLInputElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const current = desk.cart.get(p.id);
  const line = (current?.p?.sku || '') === (p.sku || '') ? current : undefined;
  const lots = line && window.deskLots.forLine(line);
  const row = editorFor(line);
  const qty = line?.qty || 0;
  const due = lots?.due || 0;
  const live = useSyncExternalStore(window.deskLots.subscribe, () => window.deskLots.stock(p));
  const quantities = live?.store_stock || p.store_stock;
  const chosen = quantities?.[ctx.warehouse] ?? (quantities && (live?.partial ?? p.partial) === false ? 0 : null);
  const labelStore = ctx.stores.find(([id]) => id === ctx.warehouse)?.[1] || ctx.warehouse;
  const entry = live || series;
  const manual = !!p.manualPrice || line?.customPrice != null;
  const name = titleOf(p);
  const unit = row ? row.unit : ctx.deskQuote(p).price;
  const label = !row && p.manualPrice ? 'Без цены' : unit ? ctx.money(unit) : '—';
  const liveId = 'df-in-order-' + p.id;
  const moveFocus = useRef(false);
  useLayoutEffect(() => {
    if (price.current && document.activeElement !== price.current) price.current.value = row?.price || '';
    if (!row && editing) setEditing(false);
    if (moveFocus.current) {
      moveFocus.current = false;
      (price.current?.getClientRects().length ? price.current : plus.current)?.focus({ preventScroll: true });
    }
  });

  function adjust(delta: number) {
    if (delta < 0 && qty <= 1) {
      const add = plus.current?.closest('.dd-actions')?.querySelector<HTMLButtonElement>('.df-add');
      row?.remove();
      queueMicrotask(() => add?.focus({ preventScroll: true }));
    }
    else row?.adjust(delta);
  }
  function start() {
    flushSync(() => setEditing(true));
    price.current?.focus();
    price.current?.select();
  }

  return <div className="df-row df-item">
    <input className="dd-select" type="checkbox" checked={!!row} aria-label={'Включить в заказ — ' + name}
      onChange={event => event.currentTarget.checked ? desk.add(p) : row?.remove()} />
    <Icon name="pack" />
    <ProductInfo product={p} ctx={ctx} hideDiscount={!!row && !!manual}>
      {entry && !entry.unknown && (entry.noneAvailable || !!entry.series?.length) &&
        <div className="dd-series">
          {entry.noneAvailable ? labelStore + ' · Нет доступных серий на выбранную дату' :
            entry.series?.map((lot, n) => <div key={n}>{labelStore} · {lot.label} · {lot.packs} шт.</div>)}
        </div>}
      <span className="dd-supply" hidden={!due && chosen !== 0}>
        {due ? 'Под обеспечение · ' + due + ' шт.' : 'Под обеспечение'}
      </span>
      <button type="button" className="dd-lots" hidden={!lots?.edit || desk.pending()} aria-controls="df-lots" aria-haspopup="dialog"
        aria-label={'Выбрать серии — ' + name} onClick={lots?.edit}>Выбрать серии</button>
    </ProductInfo>
    <div className={'dd-actions' + (editing ? ' dd-editing' : '')}>
      <div className="dd-step" hidden={!row}>
        <button type="button" className="dd-minus" aria-label={'Уменьшить количество — ' + name} onClick={() => adjust(-1)}>−</button>
        <b className="dd-qty">{qty || '—'}</b>
        <button type="button" className="dd-plus" ref={plus} aria-label={'Увеличить количество — ' + name}
          disabled={!!row && qty >= row.max} onClick={() => adjust(1)}>+</button>
      </div>
      <div className="dd-product-price" hidden={desk.pending()}>
        <b>{label}</b>
        <button type="button" className="dd-pencil" hidden={!row} aria-label={'Изменить цену — ' + name} onClick={start}>
          <Icon name="pen" />
        </button>
        <input ref={price} className="dd-input" hidden={!row} inputMode="decimal" autoComplete="off"
          placeholder="Цена, ₽" aria-label={'Цена за упаковку, ₽ — ' + name} aria-invalid={row ? !unit : undefined}
          onInput={event => row?.setPrice(event.currentTarget.value)}
          onBlur={() => { if (editorFor(line)?.unit) setEditing(false); }}
          onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); price.current?.blur(); } }} />
        <small hidden={!manual}>Цена вручную</small>
      </div>
      <button type="button" className="df-link df-add" hidden={!!row} aria-describedby={liveId}
        aria-label={'Добавить ' + [p.name, p.pack, p.sku].filter(Boolean).join(' · ')}
        onClick={event => {
          moveFocus.current = document.activeElement === event.currentTarget;
          desk.add(p);
        }}>+ Добавить<span className="df-in-order" id={liveId} aria-live="polite">
          {qty > 0 && Number.isInteger(qty) ? 'В заказе ' + qty + ' шт.' : ''}
        </span>
      </button>
    </div>
  </div>;
}

// Products stay editable while only the missing lot previews load. The
// preview returned with the page is valid for one warehouse and date.
function PageRows({ desk, page, ctx, generation, index }: {
  desk: Desk; page: Page; ctx: ProductContext; generation: number; index: number;
}) {
  const inventory = window.deskLots.inventory(desk.root.closest('form')!);
  const { date, revision } = inventory;
  const { warehouse } = ctx;
  const [initial] = useState(revision);
  const { preview } = page;
  const match = (rows: Stock[], p: Product) => rows.find(s => s.id === p.id && (s.sku || '') === (p.sku || ''));
  const cached = preview && initial === revision && preview.store === warehouse && preview.date === date ? preview.items : [];
  const missing = page.items.filter(p => !!p.store_stock && !p.unavailable && !match(cached, p));
  const { data, isFetching, error } = useQuery({
    queryKey: ['desk-preview', generation, index, warehouse, date, revision],
    enabled: !!warehouse && missing.length > 0,
    queryFn: async ({ signal }) => {
      const items: Stock[] = [];
      let stale = false;
      for (let start = 0; start < missing.length; start += 25) {
        const batch = missing.slice(start, start + 25);
        const result = await inventory.read(batch.map(p => p.id).join(','), warehouse, date, signal);
        if (signal.aborted || inventory.revision !== revision) break;
        if (!result?.items || result.unavailable) throw Error('series');
        stale ||= !!result.stale;
        for (const p of batch) {
          const item = match(result.items, p);
          if (item) {
            items.push(item);
            inventory.update(item);
          }
        }
      }
      return { items, stale };
    }
  }, query);
  const label = ctx.stores.find(([id]) => id === warehouse)?.[1] || warehouse;
  const items = [...cached, ...(data?.items || [])];
  const hint = isFetching ? 'Проверяем серии' : data?.stale ? 'Используем последний снимок остатков' :
    error || items.some(row => row.unknown) ? 'Не все данные о сериях доступны' : '';
  return <>
    {hint && <small role="status">{hint} · {label}</small>}
    {page.items.map(p => <Item key={p.id} p={p} desk={desk} ctx={ctx} series={match(items, p)} />)}
  </>;
}

type ResultsProps = {
  desk: Desk; search: Search; generation: number;
  subscribe: (notify: () => void) => () => void;
  version: () => number;
};
function Results({ desk, search, generation, subscribe, version }: ResultsProps) {
  useSyncExternalStore(subscribe, version);
  const focusFrom = useRef<number | null>(null);
  const { data, fetchNextPage, isFetchingNextPage, error, hasNextPage } = useInfiniteQuery({
    queryKey: ['desk-products', generation],
    initialPageParam: null as number | null,
    queryFn: async ({ pageParam }) => {
      const page = await search.fetchPage(pageParam);
      page.items.forEach(desk.prepare);
      return page;
    },
    getNextPageParam: page => page.items.length ? page.next : undefined
  }, query);
  const pages = data?.pages;
  const first = pages?.[0];
  useLayoutEffect(() => {
    if (!pages?.length) return;
    if (pages.length === 1) desk.root.scrollTop = 0;
    if (pages.length === 1) enter(desk.root);
    const index = focusFrom.current;
    if (index !== null) {
      const row = desk.root.querySelectorAll<HTMLElement>('.df-item')[index];
      Array.from(row?.querySelectorAll<HTMLButtonElement>('button:enabled') || [])
        .find(button => button.getClientRects().length)?.focus();
      focusFrom.current = null;
    }
  }, [pages, desk]);
  if (!first || !pages) return <span role="status">{error ? desk.searchError(error) : 'Ищем…'}</span>;
  const hints = first.suggestions || [];
  const smart = hints.find(s => s.type === 'smart');
  const items = pages.flatMap(page => page.items);
  const ctx = desk.context();
  return <>
    <div className="df-found" role="status">
      {smart && <span>{smart.label}</span>}
      <b>{items.length ? 'Найдено · ' + (first.total ?? items.length) : 'Товары не найдены'}</b>
      {items.length > 0 && !ctx.warehouse && <span>Чтобы увидеть доступные серии, выберите склад заказа.</span>}
    </div>
    <div className="df-hints">
      {hints.filter(s => s.filter || s.type === 'fix').map((s, i) =>
        <button type="button" className="df-hint" key={i} onClick={() => search.choose(s)}>
          {s.type === 'fix' ? 'Возможно, «' + s.label + '»' : s.label}
          {s.hint && <small>{s.hint}</small>}
        </button>)}
    </div>
    {pages.map((page, index) => <PageRows key={index} {...{ page, index, desk, ctx, generation }} />)}
    {error && <small className="df-warning" role="status">{desk.searchError(error)}</small>}
    {hasNextPage && <button type="button" className="df-link df-more" aria-disabled={isFetchingNextPage}
      onClick={event => {
        if (isFetchingNextPage) return;
        focusFrom.current = document.activeElement === event.currentTarget ? items.length : null;
        void fetchNextPage({ cancelRefetch: false });
      }}>{isFetchingNextPage ? 'Загружаем…' : 'Показать ещё'}</button>}
  </>;
}

export function createPicker(desk: Desk) {
  const root = createRoot(desk.root);
  let generation = 0;
  let revision = 0;
  const listeners = new Set<() => void>();
  function subscribe(notify: () => void) {
    listeners.add(notify);
    return () => { listeners.delete(notify); };
  }
  const version = () => revision;
  return {
    sync() {
      revision++;
      for (const notify of listeners) notify();
    },
    message(text: string) {
      flushSync(() => root.render(text || null));
    },
    load(search: Search) {
      generation++;
      flushSync(() => root.render(<Results key={generation} {...{ desk, search, generation, subscribe, version }} />));
    }
  };
}
