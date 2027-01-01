// The desk preview and order verification share one pure allocation. Lots
// and rows consume the same balance in stock units, including other packs.
export type Lot = { key: string; label: string; packs: number; freeUnits?: number };
export type Stock = {
  id?: number; sku?: string; group?: string; series?: Lot[];
  availableUnits?: number; units?: number; limit?: number;
  tracked?: boolean; supply?: boolean; stockOnly?: boolean; unknown?: boolean; stockUnknown?: boolean;
  stale?: boolean; disabled?: boolean; noneAvailable?: boolean;
  store_stock?: Record<string, number>; partial?: boolean;
};
type Line = { p: unknown; qty: number; offerQty?: number; seriesChoice?: Lot[] | null };
type Usage = { total: number; lots: Map<string, number> };
type Balance = { item: Stock | undefined; units: number; used: Usage };
export type Allocation<T extends Line> = Balance & {
  line: T & { p: NonNullable<T['p']> }; manual: Lot[] | null | undefined;
  options: Lot[]; limit: number; choice: Lot[];
  shortage?: number; unassigned?: number;
};

function consume({ used, units }: Balance, choice: readonly Lot[], sign = 1) {
  for (const { key, packs } of choice) {
    const quantity = sign * packs * units;
    used.total += quantity;
    used.lots.set(key, (used.lots.get(key) ?? 0) + quantity);
  }
}

function availability({ item, used, units }: Balance) {
  const free = (total: number, taken: number) => Math.max(0, Math.floor((total - taken) / units));
  const limit = free(item?.availableUnits ?? (item?.limit ?? Infinity) * units, used.total);
  const options = (item?.series ?? []).map(lot => ({
    ...lot, packs: Math.min(limit, free(lot.freeUnits ?? lot.packs * units, used.lots.get(lot.key) ?? 0))
  }));
  return { limit, options };
}

function withProduct<T extends Line>(line: T): line is T & { p: NonNullable<T['p']> } {
  return !!line.p;
}

export function planRows<T extends Line>(cart: ReadonlyMap<number | symbol, T>, stock: ReadonlyMap<number, Stock>, resetLine?: T | null) {
  const result = new Map<number, Allocation<T>>();
  const groups = new Map<string | number, Usage>();
  // Reserve manual choices before determining the automatic distribution.
  // A removed product can still have a symbol key in an unsaved draft.
  for (const [id, line] of cart) {
    if (typeof id !== 'number' || !withProduct(line)) continue;
    const item = stock.get(id);
    const manual = line === resetLine ? null : line.seriesChoice;
    if (!manual && (item?.disabled || !(item?.stockOnly || item?.stockUnknown ||
      item?.tracked || item?.noneAvailable || item?.series?.length))) continue;
    const group = item?.group || id;
    const used = groups.get(group) ?? { total: 0, lots: new Map<string, number>() };
    groups.set(group, used);
    const entry = { line, item, manual, units: item?.units || 1, used, options: [], limit: 0, choice: [] };
    if (manual) consume(entry, manual);
    result.set(id, entry);
  }

  // Each editor sees its own allocations as available, never those already
  // assigned to a different line. Retain disappeared lots for correction.
  for (const entry of result.values()) {
    const { manual } = entry;
    if (manual) consume(entry, manual, -1);
    Object.assign(entry, availability(entry));
    if (manual) {
      entry.choice = manual.map(row => {
        const lot = entry.options.find(l => l.key === row.key);
        const label = lot?.label || row.label || 'Недоступная серия';
        if (!lot) entry.options.push({ ...row, label, packs: 0 });
        return { ...row, label };
      });
      consume(entry, manual);
    }
  }

  for (const entry of result.values()) {
    if (entry.manual || !entry.item) continue;
    const { options, limit } = availability(entry);
    const requested = entry.line.offerQty ?? entry.line.qty;
    const qty = Number.isInteger(requested) && requested > 0 ? requested : 0;
    let left = Math.min(limit, qty);
    entry.shortage = qty - left;
    if (entry.item.stockOnly) {
      entry.used.total += left * entry.units;
      continue;
    }
    for (const lot of options) {
      if (left <= 0) break;
      const packs = Math.min(left, lot.packs);
      if (packs > 0) entry.choice.push({ ...lot, packs });
      left -= packs;
    }
    entry.unassigned = left;
    if (entry.item.supply) entry.shortage += left;
    consume(entry, entry.choice);
  }
  return result;
}
