import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useInfiniteQuery } from '@tanstack/react-query';
import { query } from './query';
import { editorFor, type Line } from './OrderLines';
import { Icon, ProductInfo, titleOf, type Product, type ProductContext } from './ProductInfo';

type Suggestion = { type: string; label: string; filter?: unknown; hint?: string };
type Page = {
  items: Product[]; total?: number; next?: number | null;
  suggestions?: Suggestion[]; preview?: unknown;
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
  refreshSeries(preview: unknown): void;
  searchError(error: unknown): string;
};

function Item({ p, ctx, desk }: { p: Product; ctx: ProductContext; desk: Desk }) {
  const [editing, setEditing] = useState(false);
  const price = useRef<HTMLInputElement>(null);
  const plus = useRef<HTMLButtonElement>(null);
  const current = desk.cart.get(p.id);
  const line = (current?.p?.sku || '') === (p.sku || '') ? current : undefined;
  const box = line && document.getElementById('df-lot-' + p.id);
  const row = editorFor(line);
  const lots = box?.querySelector<HTMLButtonElement>('.df-lot-edit:enabled');
  const qty = line?.qty || 0;
  const due = Number(box?.dataset.supply || 0);
  const chosen = p.store_stock?.[ctx.warehouse] ?? (p.store_stock && p.partial === false ? 0 : null);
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
      <span className="dd-supply" hidden={!due && chosen !== 0}>
        {due ? 'Под обеспечение · ' + due + ' шт.' : 'Под обеспечение'}
      </span>
      <button type="button" className="dd-lots" hidden={!lots || box?.hidden} aria-haspopup="dialog"
        aria-label={'Выбрать серии — ' + name} onClick={() => lots?.click()}>Выбрать серии</button>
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
    desk.refreshSeries(pages.at(-1)?.preview);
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
      {items.length > 0 && <span className="df-series-hint" />}
    </div>
    <div className="df-hints">
      {hints.filter(s => s.filter || s.type === 'fix').map((s, i) =>
        <button type="button" className="df-hint" key={i} onClick={() => search.choose(s)}>
          {s.type === 'fix' ? 'Возможно, «' + s.label + '»' : s.label}
          {s.hint && <small>{s.hint}</small>}
        </button>)}
    </div>
    {items.map(p => <Item key={p.id} p={p} desk={desk} ctx={ctx} />)}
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
