// Data actually consumed by replay. Values from PostgreSQL numeric/bigint
// columns may be strings. Never put names, free text or references in totals.
import type { amounts } from '../amount.mts';
import type { Archive } from './archive.cts';
import type { Fields } from './fieldReads.cts';

export type Schema = ReadonlyMap<string,ReadonlySet<string>>;
export type Read = (entity: string, fields: string, filter: string, limit: number) => Promise<Record<string,unknown>[]>;
export type StoredNumber = string | number | null;
export type CatalogProduct = { onec_ref: string; onec_pack: string; onec_variant: string | null; sku: string; onec_units: number };
export type Catalog = ReadonlyMap<number,CatalogProduct>;
export type Line = {
  product_id?: number; qty: number; unit?: number; price?: StoredNumber; gross?: number; cash?: number; offerTotal?: StoredNumber;
  name?: string; sku?: string; ref?: string; packRef?: string; variantRef?: string | null; units?: number;
  seriesChoice?: { id: string; packs: number }[]; catalogMapping?: boolean;
};
type MoneyOrder = Parameters<typeof amounts>[0];
type Order = MoneyOrder & {
  id?: number | string; user_id: number; status: string; items: Line[]; edit_revision: number;
  created_at: string; onec_manager_id?: number; delivery_status?: string; warehouse_status?: string;
  comment?: string; manager_note?: string;
  details?: {
    kind?: string; payment?: string; payment_review?: boolean; date?: string; comment?: string;
    buyer_phone?: string; buyer?: {phone?: string}; for_other?: boolean; recipientOther?: boolean;
    recipientPhone?: string; phone?: string; onecNotes?: {order?: string; delivery?: string};
  } & NonNullable<MoneyOrder['details']> | null;
};
export type Change = {
  label: string; from: string; to: string; personal?: boolean;
  item?: { fromQty: number; toQty: number; sku?: string | null | undefined };
};
export type Event = {
  id: number | string; order_id?: number; kind?: string; note?: string; source?: string; actor?: number;
  status?: string; from_status?: string; created?: string; changes?: Change[];
};
type Header = { ref: string; version: string; date: string; number: string; totalCents: number; posted: boolean; deleted: boolean; annulled?: boolean };
export type PostedLine = { product: string; pack: string | null; variant: string | null; quantity: number; packs: number; amountCents: number; cancelled: boolean; line: number };
export type Document = Header & { status: string; items: PostedLine[]; invoices: Header[] };
export type Shipment = {
  stage: string; uncertain?: boolean; paymentConflict?: boolean;
  warning?: { kind: string; order?: string; invoice?: string; collect?: string };
  orders: { deleted: boolean; posted: boolean; status: string }[];
};
type Link = {
  ref: string; version?: string; observed_version?: string; state?: string; number?: string; posted?: boolean;
  invoice_posted?: boolean; invoice_annulled?: boolean; invoice_ref?: string; shipment?: Shipment; closed?: boolean;
};
export type Settlement = {
  total: StoredNumber; paid: StoredNumber; due: StoredNumber; ref: string; state: string;
  stale: boolean; reason?: string; source_version?: string;
};
export type Payment = {
  id?: number; order_id?: number; edit_revision?: number | null; managed?: boolean; actor?: number;
  total_kopecks?: StoredNumber; credit_kopecks?: StoredNumber; amount_kopecks?: StoredNumber; refunded_kopecks?: StoredNumber;
  created_at: string; expires_at: string; until_at?: string; paid_at?: string; closed_at?: string; invalidated_at?: string;
  failed_at?: string; refused?: boolean; method_changed?: boolean; renewed?: boolean;
  ut_ref?: string; bank_number?: string; bank_id?: string; bank_state: string; state: string;
};
export type Sms = {at?: number; attempts: number; accepted: number; uncertain: number; other?: boolean};
export type Row = {
  id: string; revision: number; changedAt?: string; failed?: boolean; pending?: boolean; removed?: boolean;
  order: Order; ut?: Document | null; events: Event[];
  related: {
    ut?: Link; ut_payment?: Settlement; payments?: Payment[]; payment?: Payment; buyer?: {email?: string};
    points?: { id: number; reason: string; ref_id: string | number; user_id: number; amount: StoredNumber }[];
    page?: unknown; sms?: Sms | undefined;
  };
};
export type Context = {
  order: {
    id: number; status: string; total: number; edit_revision: number;
    items: {id: number; lineId: string; sku: string; qty: number; cash: number; name: string; pack: string}[];
    details: {method: string | null | undefined; feeCents: number; warehouse: string; date: string | null};
  };
  goods: number; fee: number; total: number; revision: number; history: Row[];
};
export type Result = { checks: number; observed: boolean; conflict: boolean };
export type Results = Record<string,Result>;
export type Suite = (row: Row, ctx: Context) => Promise<Results>;
export type Extra = {
  contacts?: {stopped: boolean; personal: boolean; telegram: boolean; unlinked: boolean; digest_off: boolean; email_present: boolean}[];
  staff?: {reclaimed: boolean}[];
  methodChanged?: {changed: boolean}[];
  lateChecks?: {unresolved: boolean}[];
  snapshots?: (Line & {kind: string; distinct_recipient: boolean})[];
  messages?: {channel: string; recipient: string; kind: string; status: string; sent: boolean; attempts: number; accepted: boolean; verified: boolean}[];
  returns?: {
    kind: string; status: string; cash: StoredNumber; issue: string | null; paid: StoredNumber; processed?: boolean;
    approved: boolean; accepted: boolean; closed: boolean; corrected: boolean; manual: boolean; warehouse: boolean;
    later: boolean; disputed: boolean; resolved: boolean; identified: boolean;
  }[];
  sms?: Sms | undefined;
};
export type Inspection = {state: string; matches: string[]};
export type Input = {
  catalog?: Catalog; sms?: ReadonlyMap<string,Sms>; fields?: Fields; extra?: ReadonlyMap<string,Extra>;
  control?: {orders: number; open: number; gross: number; live?: number; unassigned?: number; at?: number};
  inspection?: (row: Row)=>Inspection | null; archive?: Archive | null;
};
