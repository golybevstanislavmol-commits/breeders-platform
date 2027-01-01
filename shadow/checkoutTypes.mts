export type Address = Record<string, string | undefined>;
export type Point = { point: string; city: string; address: string; hours: string; note: string };
type Method = 'courier' | 'pickup';
export type PaymentSettings = {
  payments: string[];
  customPayments?: { key: string; label: string; hint: string }[];
};
export type Settings = PaymentSettings & {
  courier: boolean; courier_price?: number | null; free_from?: number | null; courier_note?: string;
  slots: string[]; days?: number; delivery?: { enabled: boolean };
};
export type Destinations = { addresses?: Address[]; addressVersion?: string; addressCity?: string };
export type Previous = {
  method?: string | undefined; payment?: string | undefined; paymentLabel?: string; payment_review?: boolean;
  date?: string | undefined; slot?: string | undefined; pointIndex?: string | undefined; point?: string;
  pickup_location?: Partial<Point>; addr?: Address; name?: string | undefined; phone?: string | undefined;
  for_other?: boolean; notes?: { order?: string; delivery?: string };
};
export type CheckoutConfig = Settings & {
  shadow: { working: boolean }; pickup: boolean; pickup_points: string[];
  pickup_locations: (Point & { enabled: boolean })[];
};
export type CheckoutRepeat = { details: Previous; editVersion?: number; change?: { linked?: boolean } | null };
export type CheckoutRules = {
  fields: [string, string, number][]; methods: [Method, string][]; stores: string[];
  locations(config: CheckoutConfig): Point[]; describe(previous: Previous): string;
  dayOptions(config: Settings): { value: string }[]; moscowDay(): string; validDay(day: string): boolean;
  deliveryPrice(config: Settings, method: Method, goods: number): number;
  warehouseLabel(id: string): string; rub(amount: number): string;
  editPaymentConfig(config: Settings, previous: Previous, fixed: boolean): PaymentSettings;
  paymentOption(config: PaymentSettings, key: string): [string, string];
  onReceipt(key: string): boolean; isCustomPayment(key: string): boolean; paymentNote(key: string, label?: string): string;
};
