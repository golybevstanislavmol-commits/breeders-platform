import { createRequire } from 'node:module';
import { quote, reduce, staffPrice, type Campaign, type Pack } from './discountRules.mts';
import { staff, type ShopperRole, type StaffRole } from './roles.mts';

export { quote, reduce };

type AcceptedLine = {
  unit: number;
  manual?: boolean;
  manualPrice?: boolean;
  priceSource?: string;
  base_price?: number | string | null;
  discountPercent?: number;
  campaignId?: string;
};
type OrderLine = AcceptedLine & { qty: number; cash?: number | null; sum?: number };
type Rate = { before: number; percent: number; campaignId?: string };

// The accepted line is the only authority on edits. An expired campaign
// need not be active, and a new campaign must not replace its identity.
export function agreed(line: AcceptedLine | null | undefined): (Rate & { cents: number }) | undefined {
  if (!line || line.manual || line.manualPrice || !Number.isSafeInteger(line.unit) || line.unit <= 0) return;
  const percent = line.discountPercent || 0;
  // Older imported prices without any source retain the legacy editor's
  // behaviour. Never infer a campaign from a difference in two amounts.
  if (!percent && line.priceSource !== 'catalog' && line.manual !== false) return;
  const before = percent ? Math.round(Number(line.base_price) * 100) : line.unit;
  if (percent && (!Number.isInteger(percent) || percent < 1 || percent > 99 ||
    !Number.isSafeInteger(before) || before <= line.unit || reduce(before, percent) !== line.unit)) return;
  return { before, cents: line.unit, percent, ...(percent && line.campaignId && { campaignId: line.campaignId }) };
}

export function record(line: OrderLine, rate?: Rate | null): void {
  if (line.cash == null) line.sum = line.unit * line.qty;
  if (line.manual) {
    line.priceSource = 'manual';
  } else if (rate?.percent) {
    line.priceSource = 'campaign';
    line.base_price = rate.before / 100;
    line.discountPercent = rate.percent;
    if (rate.campaignId) line.campaignId = rate.campaignId;
  } else {
    line.priceSource = 'catalog';
  }
}

type SavedCampaign = Campaign & { stoppedAt?: number | null };
type Store = { profiles?: { get(key: string): unknown } } | null | undefined;
type Product = Pack & Record<ShopperRole, number | null>;
type Snapshot = { products: readonly Product[] };
type Catalog = {
  ready(snapshot: Snapshot): boolean;
  withPrices(source: Snapshot, products: Product[]): Snapshot;
};

// Only load the admin and catalog modules when required. They depend on the
// view and search modules, which use this pricing adapter in turn.
const require = createRequire(import.meta.url);

export function active(store: Store, now = Date.now()): SavedCampaign[] {
  const admin: { read(store: Store): { campaigns: SavedCampaign[] } } = require('./discountAdmin.cts');
  const { campaigns } = admin.read(store);
  return campaigns.filter(c => c.stoppedAt == null && c.start <= now && now < c.end);
}

type Scope = ShopperRole | 'staff';
const snapshots = new WeakMap<Snapshot, Map<Scope, { stamp: string; value: Snapshot }>>();

export function project(snapshot: Snapshot, campaigns: readonly Campaign[] | null | undefined, role: ShopperRole | StaffRole): Snapshot {
  if (!campaigns?.length) return snapshot;
  const catalog: Catalog = require('./catalog.cts');
  if (!catalog.ready(snapshot)) return snapshot;
  const forStaff = staff(role);
  const scope = forStaff ? 'staff' : role;
  const relevant = forStaff ? campaigns : campaigns.filter(c => c.roles.includes(role) && c.channels.includes('shop'));
  if (!relevant.length) return snapshot;
  const stamp = JSON.stringify(relevant.map(c => [c.id, c.start, c.end, c.name, c.percent, c.flag, c.roles, c.channels, c.items]));
  let cache = snapshots.get(snapshot);
  if (!cache) {
    cache = new Map();
    snapshots.set(snapshot, cache);
  }
  const cached = cache.get(scope);
  if (cached?.stamp === stamp) return cached.value;
  const ids = new Set(relevant.flatMap(c => c.items.map(item => item.id)));
  const products = snapshot.products.map(p => {
    if (!ids.has(p.id)) return p;
    if (forStaff) return staffPrice(relevant, p);
    const before = p[role];
    const rate = quote(relevant, { ...p, cents: before }, role, 'shop', true);
    if (!rate.percent) return p;
    return { ...p, [role]: rate.cents, discount: { ...rate, before } };
  });
  const value = catalog.withPrices(snapshot, products);
  cache.set(scope, { stamp, value });
  return value;
}
