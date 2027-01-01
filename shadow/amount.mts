// PostgreSQL numeric values can arrive as decimal strings.
type StoredNumber = number | string | null;
type Order = {
  total?: StoredNumber;
  points_used?: StoredNumber;
  details?: {
    version?: StoredNumber;
    method?: string | null;
    feeCents?: StoredNumber;
    delivery_price?: StoredNumber;
  } | null;
};
type OrderAmounts = {
  base: number;
  goods: number;
  fee: number;
  total: number;
  v2: boolean;
  provisional: boolean;
};

function rublesToCents(value: StoredNumber | undefined): number {
  if (value == null || value === '') return NaN;
  const rubles = Number(value);
  return Number.isFinite(rubles) ? Math.round(rubles * 100) : NaN;
}

// Legacy: orders.total is the goods amount before points. V2 already stored
// the amount due, with shipping and redemption included. Compute in kopecks.
export function amounts(order: Order): OrderAmounts | null {
  const d = order.details || {};
  const v2 = Number(d.version) === 2;
  const base = rublesToCents(order.total);
  const fee = v2 ? Number(d.feeCents ?? 0) : d.method === 'pickup' ? 0 : rublesToCents(d.delivery_price ?? 0);
  const goods = v2 ? base - fee : base - rublesToCents(order.points_used ?? 0);
  const total = goods + fee;
  if (![base, fee, goods, total].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  const provisional = v2 ? d.feeCents === null : d.method === 'courier' && d.delivery_price == null;
  return {base, fee, goods, total, v2, provisional};
}
