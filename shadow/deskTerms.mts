import { createHash } from 'node:crypto';
import { configure } from '../src/paymentSettings.js';
import { load } from '../src/delivery/config.js';
import { createRequire } from 'node:module';
import {
  dayOptions, deliveryPrice, editPaymentConfig, moscowDay, onReceipt, paymentOption, validDay, warehouseLabel
} from './checkoutTerms.mts';
import type { Point, Previous, Settings } from './checkoutTypes.mts';
import type { DeliveryAddress } from './addressRules.mts';

type Database = { query<T>(sql: string): Promise<{ rows: T[] }> };
type Raw = Record<string, unknown>;
type Zones = { enabled: boolean; zones: readonly Record<string, unknown>[] };
type ShippingSettings = Settings & {
  delivery?: { enabled: boolean; revision: string | undefined };
  revision: string;
  onecPaymentForms: Record<string, string>;
};
type Data = { settings: ShippingSettings; zones?: Zones; checkout?: Raw; zoneRevision?: string };
type Source = (work: typeof read) => Promise<Data>;
type Address = Pick<DeliveryAddress, 'city' | 'street'>;
type Destination = Partial<Address> & { method?: string };
type Form = Destination & {
  payment: string; orderWarehouse?: string; date?: string; slot?: string; expected_delivery?: string;
};
type Entry = {
  settings?: Pick<ShippingSettings, 'revision'>; customer?: boolean; pending?: boolean; priceEdit?: boolean;
  pickup?: readonly Pick<Point, 'point'>[]; change?: { source: string; linked?: boolean };
  fixed?: Previous & { onecPaymentForm?: string; delivery?: { feeCents: number; date: string; slot: string } };
};
type Quote = {
  price: number | null; dates: string[]; matched: boolean;
  warehouse?: string; route?: string; belowMinimum?: boolean;
};
type Terms = { error: string } | {
  fee: number | null; slot: string; date: string; route: string | undefined;
  payment: string; paymentLabel: string; workerPayment: 'online' | 'qr_cash';
  onecPaymentForm: string | undefined; routingNotice?: string; division?: string | undefined;
};

// This service only reads the warehouse directory. Do not expose order or
// exchange operations to the checkout validator.
type Directory = { divisions: { id: string; name: string }[]; defaults: Record<string, string> };
type WarehouseSettings = { ONEC_PICKUP_WAREHOUSES: string | undefined };
type Routing = { method: string | undefined; division?: { name: string } };
const require = createRequire(import.meta.url);
const logisticsGeo: import('./logisticsGeo.cts').Module = require('./logisticsGeo.cts');
const { createOnec }: {
  createOnec(options: { url: string; user: string | undefined; password: string | undefined }): {
    directory(config: WarehouseSettings): Promise<Directory>;
  };
} = require('./onec.cts');
const routing: {
  apply(details: Routing, body: { orderWarehouse: string | undefined }, order: object,
    get: () => Promise<Directory>, settings: WarehouseSettings): Promise<string | undefined>;
} = require('../src/onec/orderRouting');

const amount = (v: unknown) => /^\d{1,10}$/.test(String(v).trim()) ? Number(v) : null;
function addressValid(b: Destination): b is Address {
  return typeof b.city === 'string' && !!b.city.trim() && b.city.length <= 80 &&
    typeof b.street === 'string' && !!b.street.trim() && b.street.length <= 200;
}

export function config(raw: Raw = {}, zones: { config?: Pick<Zones, 'enabled'>; revision?: string } = {}): ShippingSettings {
  const days = amount(raw.days);
  const slots: unknown[] = Array.isArray(raw.slots) ? raw.slots : ['9:00–14:00', '14:00–18:00', '18:00–22:00'];
  const settings: Omit<ShippingSettings, 'revision'> = {
    courier: raw.courier !== false, courier_price: amount(raw.courier_price), free_from: amount(raw.free_from),
    slots: slots.filter(s => typeof s === 'string').map(s => s.trim()).filter(s => s && s.length <= 40).slice(0, 30),
    courier_note: typeof raw.courier_note === 'string' ? raw.courier_note.slice(0, 300) : '', ...configure(raw)
  };
  if (zones.config?.enabled) settings.delivery = { enabled: true, revision: zones.revision };
  else if (days !== null) settings.days = Math.min(14, days);
  return { ...settings, revision: createHash('sha256').update(JSON.stringify(settings)).digest('hex') };
}

export async function readCheckout(db: Database): Promise<Raw | null> {
  const { rows: [r] } = await db.query<{ present: boolean }>("SELECT to_regclass('public.settings') IS NOT NULL AS present");
  if (!r!.present) return null;
  const { rows: [row] } = await db.query<{ value: string }>("SELECT value::text FROM public.settings WHERE key='checkout'");
  return JSON.parse(row?.value || '{}') || {};
}
export async function read(db: Database): Promise<Data> {
  const raw = await readCheckout(db);
  if (raw === null) return { settings: config() };
  // V1's read-only loader uses an unqualified name. The mirror deliberately
  // excludes public from its search path. Provide just the fixed settings row.
  const zones: { config: Zones; revision: string } = await load({ query: () => db.query(
    "SELECT value::text, extract(epoch FROM updated_at)::text AS version FROM public.settings WHERE key='delivery_zones'") });
  return { settings: config(raw, zones), zones: zones.config, checkout: raw, zoneRevision: zones.revision };
}

function compute({ settings, zones }: Data, b: Destination, goods: number, address?: Address | null): Quote {
  if (b.method === 'pickup') return { price: 0, dates: [], matched: false };
  if (!settings.delivery?.enabled) return { price: deliveryPrice(settings, 'courier', goods), dates: [], matched: true };
  // Both quote and final validation check the courier address before calculating.
  return logisticsGeo.assess(zones, address || { city: b.city!.trim(), street: b.street!.trim() }, goods);
}
export function allowedDate(settings: Settings, date?: string, customer?: boolean) {
  if (!date) return true;
  if (!validDay(date) || date < moscowDay()) return false;
  // Only the customer's flat-rate calendar is bounded by the admin setting.
  if (!customer || settings.delivery?.enabled || settings.days === undefined) return true;
  return dayOptions(settings).some(day => day.value === date);
}
function postedDelivery(entry: Entry) {
  return !entry.customer && entry.change?.source === 'ledger' && entry.change.linked === true &&
    entry.fixed?.method === 'courier' ? entry.fixed.delivery : undefined;
}

export function terms(data: Data, b: Form, goods: number, entry: Entry, address?: Address | null): Terms {
  const { settings } = data;
  if (entry.settings?.revision !== settings.revision) return { error: 'Условия доставки или оплаты изменились. Откройте форму заново.' };
  // Only an unpriced customer submission may defer the minimum and fee.
  // The final manager quote has to pass the normal amount and route checks.
  const pending = entry.customer === true && entry.pending === true;
  if (!Number.isFinite(goods) || goods < 0 || !pending && !goods || goods >= 1e12) return { error: 'Проверьте сумму товаров.' };
  // An old method can remain on this specific local order without becoming
  // selectable for other customers, new orders or the V2 dispatch queue.
  const previous = !entry.customer && ['site', 'trial'].includes(entry.change?.source ?? '') && entry.fixed;
  const paymentCfg = previous ? editPaymentConfig(settings, previous, true) : settings;
  if (!paymentCfg.payments.includes(b.payment)) return { error: entry.change ?
    'Сначала измените способ оплаты в карточке заказа.' : 'Проверьте способ оплаты.' };
  if (b.method === 'courier') {
    if (!settings.courier && (entry.customer || entry.pickup?.length)) return { error: 'Доставка курьером недоступна.' };
    if (!addressValid(b)) return { error: 'Проверьте адрес доставки.' };
  } else if (b.method !== 'pickup' || !entry.pickup?.length) return { error: 'Проверьте способ получения.' };
  const date = b.method === 'courier' ? b.date || '' : '', slot = b.method === 'courier' ? b.slot || '' : '';
  // Repricing items cannot choose a different date, time or delivery fee.
  // The ledger verifies all original terms again under the order lock.
  const fixed = postedDelivery(entry);
  if (fixed && (b.method !== 'courier' || date !== fixed.date || slot !== fixed.slot ||
      date && !validDay(date) || !Number.isSafeInteger(fixed.feeCents) || fixed.feeCents < 0))
    return { error: 'Проверьте условия доставки в исходном заказе.' };
  const q: Quote = fixed ? { price: fixed.feeCents / 100, dates: [], matched: true } : compute(data, b, goods, address);
  if (q.warehouse && b.orderWarehouse && warehouseLabel(b.orderWarehouse) !== q.warehouse)
    return { error: (entry.customer ? 'Для этого адреса выберите город ' : 'Для этого адреса выберите склад ') + q.warehouse + '.' };
  if (!pending && q.belowMinimum) return { error: 'Сумма ниже минимальной для маршрута доставки.' };
  // A preferred date outside the runs needs review when the order is saved.
  if (!fixed && ((q.dates.length && !date) || !allowedDate(settings, date, entry.customer) ||
      (slot && (settings.delivery?.enabled || !settings.slots.includes(slot))))) return { error: 'Проверьте дату и время доставки.' };
  const fee = pending && b.method === 'courier' ? null : q.price;
  if (!pending && String(fee ?? '') !== b.expected_delivery) return { error: 'Стоимость доставки изменилась. Проверьте сумму.' };
  return {
    fee, slot, date, route: q.route, payment: b.payment, paymentLabel: paymentOption(paymentCfg, b.payment)[0],
    workerPayment: onReceipt(b.payment) ? 'qr_cash' : 'online',
    onecPaymentForm: previous ? previous.onecPaymentForm : settings.onecPaymentForms?.[b.payment]
  };
}

export function create(source: Source, env: NodeJS.ProcessEnv) {
  const geo: { locate(input: Address, zones: Zones | undefined): Promise<Address> } = logisticsGeo.service(env);
  const onec = env.SHADOW_ONEC_URL && createOnec({
    url: env.SHADOW_ONEC_URL, user: env.SHADOW_ONEC_USER, password: env.SHADOW_ONEC_PASSWORD
  });
  const config = { ONEC_PICKUP_WAREHOUSES: env.SHADOW_PICKUP_WAREHOUSES };
  let expires = 0, pending: Promise<Directory> | undefined;
  const directory = onec && (() => {
    if (!pending || expires < Date.now()) {
      expires = Date.now() + 300000;
      pending = onec.directory(config).catch(() => {
        expires = Date.now() + 30000;
        return { divisions: [], defaults: {} };
      });
    }
    return pending;
  });
  async function validate(data: Data, b: Form, goods: number, entry: Entry) {
    const address = !postedDelivery(entry) && b.method === 'courier' && addressValid(b) && data.settings.delivery?.enabled
      ? await geo.locate(b, data.zones) : null;
    const t = terms(data, b, goods, entry, address);
    if ('error' in t || entry.customer || entry.priceEdit || !directory) return t;
    const details: Routing = { method: b.method };
    const error = await routing.apply(details, { orderWarehouse: b.orderWarehouse }, {}, directory, config);
    if (error) t.routingNotice = error;
    else t.division = details.division?.name;
    return t;
  }
  return {
    async settings() { return (await source(read)).settings; },
    async quote(b: Partial<Address> & { goods: string }, { pending = false } = {}) {
      if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(b.goods) || !pending && Number(b.goods) <= 0 || !addressValid(b))
        return { error: 'Проверьте адрес и сумму.' };
      const data = await source(read);
      const address = data.settings.delivery?.enabled ? await geo.locate(b, data.zones) : null;
      const q = compute(data, { method: 'courier', city: b.city, street: b.street }, Number(b.goods), address);
      // The browser never authorizes a route. The server recomputes it on submit.
      return { quote: q, ticket: 'preview' };
    },
    async validate(b: Form, goods: number, entry: Entry) { return validate(await source(read), b, goods, entry); },
    // Bound only to the current validation request. Never store this
    // function or the private checkout settings in a session or a form.
    async receiving<T>(db: Database, pickupOf: (raw: Raw | undefined) => T) {
      const data = await read(db);
      return {
        settings: data.settings, pickup: pickupOf(data.checkout),
        validate: (b: Form, goods: number, entry: Entry) => validate(data, b, goods, entry)
      };
    }
  };
}
