import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import warehouseLabel from '../src/warehouseLabel.js';
import { stores } from '../src/cities.js';
import { balanceFor } from './catalogView.mts';
import { canBuy, manual } from './catalogPrice.mts';
import { validQty } from './purchaseRules.mts';
import { eligible } from './orderActions.mts';
import type { ShopperRole } from './roles.mts';
import type { Line } from './savedCart.mts';

type Lines = Map<number, Line>;
type State = {
  lines: Lines;
  undo?: { order: number[]; removed: Map<number, {line: Line; key: string; until: number}> };
};
type Offer = Record<ShopperRole, number | null> & {
  id: number; sku: string; name: string; pack: string | null; brand: string;
  cover?: string | null; linked?: boolean; in_stock?: boolean | null; manualPrice?: boolean;
  discount?: {before: number; percent: number}; repeatOnly?: boolean;
};
type Product = Offer & { identity: string };
type Snapshot = { readOnly?: boolean; stale?: boolean; priceState?: string | null; products: readonly Offer[] };
type Pack = { id: number; item: string; variant?: string | null; unit: string; factor: number };
type RepeatRow = Partial<Line> & { qty: number; p?: Offer | null; cancelled?: boolean };
type Repeat = {mirrored: true; reorder: RepeatRow[]} | {mirrored?: false; items: Line[]};
type Stock = ReturnType<typeof balanceFor>;
type Prices = ReadonlyMap<number, Product>;
const require = createRequire(import.meta.url);
const { forCheckout }: import('./catalog.cts').Module = require('./catalog.cts');
export const limit = 100;
export function ready(s: Snapshot | null | undefined): s is Snapshot {
  return s?.readOnly === true && !s.stale && Array.isArray(s.products);
}

// Resolve only the requested identities. A linked pack outside the retail
// feed can be quoted only if it is also available in the manager picker.
export function productIndex(snapshot: Snapshot | null, lines: Lines, addId?: number | false | null, repeat?: Repeat) {
  const index = new Map<number, Product>();
  if (!ready(snapshot)) return index;
  const ids = new Set(lines.keys());
  if (addId) ids.add(addId);
  if (repeat?.mirrored) {
    for (const row of repeat.reorder) if (row.p && eligible(row)) ids.add(row.p.id);
  } else if (repeat) for (const row of repeat.items) ids.add(row.id);
  if (!ids.size) return index;
  const rows = new Map(snapshot.products.filter(p => ids.has(p.id)).map(p => [p.id, p]));
  if (rows.size < ids.size) {
    const additional: (Offer & {image: string | null})[] = require('./deskLookup.cts').catalog(snapshot);
    for (const p of additional) {
      if (ids.has(p.id) && !rows.has(p.id) && p.manualPrice) rows.set(p.id, {...p, cover: p.image, repeatOnly: true});
    }
  }
  const packs: readonly Pack[] = forCheckout(snapshot);
  for (const r of packs) {
    const p = rows.get(r.id);
    if (p) index.set(r.id, {...p, identity: [r.item, r.variant, r.unit, r.factor].join('/')});
  }
  return index;
}

export function rowOf(p: Product, kind: ShopperRole, qty: number): Line {
  return {id: p.id, sku: p.sku, name: p.name, brand: p.brand, pack: p.pack, identity: p.identity,
    ...(p.manualPrice ? {unit: null, manualPrice: true} : {unit: p[kind]}), qty, cover: p.cover};
}
const identityKeys = ['id', 'sku', 'pack', 'name', 'brand', 'identity'] as const;
export function samePack(p: Product | undefined, row: Partial<Line>) {
  return !!p && identityKeys.every(k => p[k] === row[k]);
}
export function awaitingPrice(snapshot: Snapshot | null, kind: ShopperRole, p: Product | undefined, row: Line) {
  return row.manualPrice === true && row.unit === null && manual(snapshot, p, kind, true) && samePack(p, row);
}
export function priceCart(lines: Lines, snapshot: Snapshot | null, kind: ShopperRole, products: Prices,
  stocks?: Parameters<typeof balanceFor>[0], orderWarehouse?: string) {
  const rows = [];
  let total = 0, missing = false, changed = false, pending = 0;
  for (const row of lines.values()) {
    const p = products.get(row.id);
    const priced = samePack(p, row) && canBuy(snapshot, p, kind);
    const unit = priced ? p![kind] : null;
    const unpriced = awaitingPrice(snapshot, kind, p, row);
    if (unpriced) pending++;
    missing ||= !priced && !unpriced;
    changed ||= priced && (unit !== row.unit || row.needsReview === true);
    const available = priced || unpriced ? p : undefined;
    const stock = available ? balanceFor(stocks, available, orderWarehouse) : null;
    rows.push({...row, cover: available ? available.cover : null, current: unit, stock, orderWarehouse, unpriced,
      ...(priced && p?.discount && {beforeDiscount: p.discount.before, discountPercent: p.discount.percent})});
    if (unit !== null) total += row.qty * unit;
  }
  const error = !rows.length ? 'Корзина пуста.' : !ready(snapshot) ? 'Не удалось обновить каталог. Попробуйте позже.' :
    missing ? 'Некоторые фасовки недоступны. Удалите их из корзины.' :
    !Number.isSafeInteger(total) || total >= 1e14 ? 'Слишком большая сумма. Уменьшите количество упаковок.' :
    changed ? 'Цена изменилась. Проверьте сумму перед оформлением.' : '';
  return {rows, total, error, missing, changed, pending};
}

// A delivery address or a pickup point must not change the warehouse.
type StockLine = {stock?: Stock | null; qty: number; orderWarehouse?: string | undefined};
type Status = {shortage?: boolean; text: string};
export function stockRows({stock, qty, orderWarehouse}: StockLine, point: string | null, details = false): Status[] {
  if (!stock) return [];
  const {counts, state} = stock;
  function at(store: string, n: number | null | undefined) {
    const label = warehouseLabel(store);
    if (n == null) return [{text: label + ' · Наличие уточняется'}];
    if (n < qty) return [{shortage: true, text: label + ' · ' + n + ' шт. · Под обеспечение · ' + (qty - n) + ' из ' + qty + ' шт.'}];
    return details || orderWarehouse ? [{text: label + ' · ' + n + ' шт.'}] : [];
  }
  if (orderWarehouse) return at(orderWarehouse, stock.count);
  const missing = (n: number) => [{shortage: true, text: 'Под обеспечение · ' + n + ' из ' + qty + ' шт.'}];
  const unknown = [{text: 'Наличие уточняется'}];
  const i = point == null ? -1 : stores.indexOf(point);
  if (i >= 0 && counts) {
    const n = counts[i];
    return n == null ? unknown : n < qty ? missing(qty - n) : [];
  }
  if (state === 'no') {
    const empty = details && counts ? [{text: stores.map(s => warehouseLabel(s) + ' · 0 шт.').join(' / ')}] : [];
    return [...empty, ...missing(qty)];
  }
  if (!counts) return state === 'unknown' ? unknown : [];
  if (counts.every(n => n == null)) return unknown;
  return stores.flatMap((store, j) => at(store, counts[j]));
}

// Confirm only the prices and quantities that the buyer has actually seen.
export function reviewOf(cart: ReturnType<typeof priceCart>) {
  return createHash('sha256').update(JSON.stringify(cart.rows.map(
    p => [p.id, p.identity, p.qty, p.unit, p.current, p.needsReview === true]))).digest('base64url');
}

export function pruneUndo(state: State) {
  const undo = state.undo;
  if (!undo) return;
  const now = Date.now();
  for (const [id, item] of undo.removed) if (!(item.until > now)) undo.removed.delete(id);
  if (!undo.removed.size) delete state.undo;
  else undo.order = undo.order.filter(id => state.lines.has(id) || undo.removed.has(id));
}

export function removeLine(state: State, line: Line, remember: boolean) {
  if (remember) {
    const undo = state.undo ??= {order: [...state.lines.keys()], removed: new Map()};
    undo.removed.set(line.id, {line, key: randomUUID(), until: Date.now() + 15 * 60 * 1000});
  } else delete state.undo;
  state.lines.delete(line.id);
}

export function repeatPlan(state: State, order: Repeat, snapshot: Snapshot, products: Prices, kind: ShopperRole) {
  const lines = new Map(state.lines), skipped: RepeatRow[] = [];
  let changed = false;
  const rows: RepeatRow[] = order.mirrored ? order.reorder : order.items;
  for (const row of rows) {
    const target = order.mirrored ? row.p : row;
    const p = target?.id == null ? undefined : products.get(target.id);
    const line = p && lines.get(p.id);
    // Recheck the pack identity, then apply today's price for this role.
    const matched = order.mirrored ? eligible(row) && target && p && target.sku === p.sku && target.pack === p.pack : samePack(p, row);
    const quote = manual(snapshot, p, kind, true) && (!order.mirrored || target?.manualPrice === true);
    if (!p || !validQty(row.qty) || !matched || !quote && (target?.manualPrice || !canBuy(snapshot, p, kind)) ||
        line && !samePack(p, line) || !line && lines.size >= limit) {
      skipped.push(row);
      continue;
    }
    changed ||= !order.mirrored && !quote && row.unit !== p[kind];
    lines.set(p.id, rowOf(p, kind, Math.max(line?.qty || 0, row.qty)));
  }
  return {lines, rows, skipped, changed};
}
