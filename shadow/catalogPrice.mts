type Kind = 'owner' | 'breeder';
type Snapshot = { stale?: boolean; priceState?: string | null } | null | undefined;
type Product = {
  owner?: number | null;
  breeder?: number | null;
  linked?: boolean;
  manualPrice?: boolean;
  repeatOnly?: boolean;
} | null | undefined;

// Older owner snapshots can show a previous price during refresh. Only
// an explicitly unassigned price list hides the price entirely.
export function state(snapshot: Snapshot, kind: Kind) {
  return kind === 'owner' ? snapshot?.priceState || 'ready' : 'ready';
}

function positive(product: Product, kind: Kind) {
  const cents = product?.[kind];
  return typeof cents === 'number' && Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}

export function priceFor(kind: Kind, snapshot: Snapshot) {
  const assigned = state(snapshot, kind) !== 'unassigned';
  return (product: Product) => assigned ? positive(product, kind) : null;
}

export function canBuy(snapshot: Snapshot, product: Product, kind: Kind) {
  return !snapshot?.stale && state(snapshot, kind) === 'ready' &&
    product?.linked === true && product.manualPrice !== true && positive(product, kind) !== null;
}

// A manual quote requires a ready feed for both roles. A validated pack
// outside the storefront may be repeated, never added by submitting its id.
export function manual(snapshot: Snapshot, product: Product, kind: Kind, repeat = false) {
  return !snapshot?.stale && (!snapshot?.priceState || snapshot.priceState === 'ready') &&
    product?.manualPrice === true &&
    ((product.linked === true && product[kind] === null) || (repeat && product.repeatOnly === true));
}

export function orderable(snapshot: Snapshot, product: Product, kind: Kind) {
  return canBuy(snapshot, product, kind) || manual(snapshot, product, kind);
}
