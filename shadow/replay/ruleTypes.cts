// The rule bundle has no runtime imports from the shop. These contracts describe
// the local replay fixtures and the read-only register data used by the bundle.
export type PriceLine = { offerTotal?: unknown; price?: unknown; qty: number };
export type Item = {
  id?: number; lineId?: string; sku?: string | undefined; qty: number; cash: number;
  service?: string | false | null; unit?: number; gift?: number;
};
export type Snapshot = {
  total: number; items: Item[]; method?: string | null | undefined; date?: string | null;
  paymentLabel?: string; interval?: string;
};
export type Order = {
  items: (Item & { id: number })[]; edit_revision: number; total: number; id: number;
  details: {
    warehouse: string; feeCents: number; date?: string | null; method?: string | null | undefined;
    paymentForm?: string; paymentRevision?: number; payment?: string; paymentLabel?: string; collectMoney?: boolean;
  };
};
export type Document = Record<string, unknown> & {
  ref?: string; number?: string; posted?: boolean; Posted?: boolean; orderRef?: string;
};
export type Shipment = Document & { id: number; series: string; warehouse: string; revision: number; qty: number; stage: string };
export type PaymentOrder = { code: string; number: string; ref: string; bill: string };
export type Charge = { ref: string; method: string; paid: number; bankId?: string | null | undefined };
export type Movement = Charge & Document & { code?: string; purpose?: string; bill?: string };
export type Balance = { total: number; paid: number };
export type Terms = Balance & {
  goodsCovered: boolean; posted: boolean; invoice: number | undefined; revision: number;
  invoiceRevision: number | null | undefined; cancelled?: boolean; manual?: boolean;
};
export type Entry = { bankId?: string | null | undefined; paid?: number; amount?: number };
export type Claim = { status?: string; kind: string; method?: string; parent?: number };
export type Unit = { voided?: boolean; kept?: boolean; paid?: number; corrected_at?: boolean; manual?: boolean; external?: boolean; accepted_at?: boolean; issue?: string };
export type Checkpoint = [string,string][];
export type Contact = Record<string, unknown> & {
  telegram?: boolean; email?: string; errors?: {email?: boolean; telegram?: boolean};
};
export type Notification = {
  id: string; total: number; address?: string; points_used: number;
  items: {name: string; pack: string; qty: number; unit: number; gross: number; gift?: number}[];
  details: {
    method?: string | null | undefined; date?: string | null; desiredDate?: string; interval?: string; payment: string;
    address: string; paymentLabel?: string; feeCents: number; gross: number; discount: number; redeliveryCents?: number;
  };
};
export type Point = { hours?: string; city?: string; address?: string };
export type NoticeOptions = {
  info?: { paid?: number; amount?: number }; s?: { paid?: number }; point?: Point;
  bank?: {state?: string; canPay?: boolean; due?: number; review?: boolean; paid?: number; overpaid?: number; expires?: string};
  change?: {items?: boolean; fee?: boolean; deliveryDate?: boolean; before?: number | undefined};
};
export type Product = {
  id: number; onec_ref: string; onec_variant?: string | null; onec_pack: string; onec_units: number;
  baseUnit?: string | null; next?: Record<string,number>; store_stock?: Record<string,number> | null;
};
export type Quote = Record<string, unknown> & {
  Номенклатура_Key: string; ВидЦены_Key: string; Цена: number | string; Period: string;
  ХарактеристикаЦО_Key: string; УпаковкаЦО_Key: string; Упаковка_Key: string;
};
export type PreviousPrice = { price_type: string; product_id: number };
export type Lot = { have: number; out: number; assigned: number; own: number; reserved: number };
export type RegisterRow = Record<string, unknown> & {
  Номенклатура_Key: string; Склад_Key: string; Назначение_Key: string; Серия_Key: string;
  ВНаличииBalance: number; КОтгрузкеBalance: number; ВРезервеBalance: number; РезервироватьНаСкладеBalance: number;
  ЗаблокированоВНаличииBalance: number;
};
export type Parts = [RegisterRow[],RegisterRow[],RegisterRow[]];
export type RawRow = Record<string,unknown>;
export type Query = (path: string, fields: string[], filter: string, limit: number, suffix: string, offset: number, full: boolean) => Promise<RawRow[]>;
export type Packet = {registers: RawRow[][]; warehouses: string[]; series: {id: string; expiry: string}[]};
export type Stock = { item: string; variant: string; warehouse: string; available: number; lots: {expiry: string; units: number}[] };
export type Diff = {
  showDiff: boolean; delta?: number;
  lines?: {before: Item | null; after: Item | null}[];
  total?: {before: number; after: number} | null;
  method?: {before: string | null | undefined; after: string | null | undefined} | null;
  day?: {before: string; after: string} | null;
  fee?: {before: number; after: number} | null;
};
export type Payment = {number: number; method: string; origin: string; bankId: string | null; aliases: (string | null)[]; paid:number; available:number};
