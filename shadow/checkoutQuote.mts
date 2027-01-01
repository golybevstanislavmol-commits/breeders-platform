// The live order writers reauthorize the buyer and verify catalog prices,
// stock choices, discounts and shipping in PostgreSQL before issuing a KM.
// This step only calculates a quote from already selected server-side data.
// It cannot open an account, save a cart, register a payment or send a job.
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { selectable } from './catalog.js';
import { ref, variant } from '../src/onec/identity.js';
import { checkoutPayments, onReceipt, paymentOption } from '../src/paymentMethods.js';
import { shopper, type ShopperRole } from './roles.mts';
import type { Point } from './checkoutTypes.mts';
import type { Pack } from './discountRules.mts';
import { band } from '../src/services/v2/sku.js';
import manual from '../src/services/v2/ordManual.js';
import ship from '../src/services/v2/ship.js';
import calc from '../src/services/v2/calc.js';
import { unit } from '../src/services/v2/cart.js';
import level from '../src/services/v2/level.js';

type Buyer = {
  id: number | null; kind: ShopperRole; name: string; phone: string; city?: string;
  contactId?: number | null; fresh?: boolean;
};
type Product = Record<ShopperRole, number | null> & { id: number; discount?: { before: number } };
type Snapshot = { products: readonly Product[] };
type CheckoutPack = Pack & {
  name: string; cents: number; item: string; unit: string; variant?: string | null; factor: number;
};
type Projection = { byId: Map<number, CheckoutPack>; offers: Map<number, Product> };
type Rate = { id: number; from: number; to: number };
type Fields = Record<string, string>;
type Request = {
  snapshot: Snapshot; buyer: Buyer; fields: Fields; expectedCents: number;
  pickup?: Pick<Point, 'city' | 'address' | 'hours'> | null; overrides?: readonly Rate[];
  customer?: boolean; sessionID?: string; token?: string;
};
type Row = Pick<CheckoutPack, 'id' | 'sku' | 'name'> & {
  pack: CheckoutPack['pack']; qty: number; price: number | null; active: boolean; manualPrice?: boolean;
  selected: boolean; eligible?: boolean; stockLabel: string;
};
type Item = Pick<Row, 'id' | 'qty' | 'sku' | 'pack' | 'name' | 'manualPrice'> & {
  packKey: string; unit: number; cash: number; manual?: boolean; price: number;
  gift: number; redeemed: number; discount: number;
};
type Order = {
  id: string; items: Item[]; total: number; points_used: number; status: 'new'; buyer: string;
  details: { kind: ShopperRole; recipientPhone: string; recipientOther: boolean; discount: number };
};
type Result = { order: Order; status?: never; problem?: never } |
  { order?: never; status: number; problem: string };
type Preflight = {
  packs: number; matched: number; manual: boolean; calculated: number; checked: number;
  mismatches: number; manualChecked: boolean; priceChanged: boolean;
  batchMs?: number; batch?: number; batchOk?: number;
};

// The shared JS services expose untyped lists. Constrain them here so each
// quote uses the same private pack projection and selection rules as the desk.
const packsFor: (snapshot: Snapshot) => readonly CheckoutPack[] = selectable;
const require = createRequire(import.meta.url);
const stop: (status: number, message: string) => never = require('../src/services/v2/crmCalendar').stop;
const { customerText }: { customerText(row: Row): Row } = require('../src/services/v2/iamShop');
const ord: {
  selected(fields: Fields): { id: number; qty: number }[];
  finishQuote(input: ReturnType<typeof basket> & {
    ctx: Context; b: Fields; loyalty: ReturnType<typeof level.calculate>;
    d: ReturnType<typeof shipping>; q: ReturnType<typeof calc.quote>;
    declined: []; requested: '0'; state: { version: 0 };
  }): Pick<Order, 'items' | 'details' | 'total'> & { valid: boolean; errors: string[] };
} = require('../src/services/v2/ord');
const payments = checkoutPayments.map(key => ({
  key, label: paymentOption(null, key)[0], form: '', receipt: onReceipt(key), breeder: true, owner: true
}));
const indexed = new WeakMap<Snapshot, Projection>();
export const shopperId = (kind: ShopperRole) => kind === 'owner' ? 2147483645 : 2147483646;

function context(buyer: Buyer, customer: boolean) {
  const kind = buyer?.kind;
  if (!shopper(kind)) stop(403, 'Проверьте выбранные условия клуба.');
  if (customer) {
    if (buyer.id !== shopperId(kind)) stop(403, 'Проверьте профиль покупателя.');
  } else if (buyer.id === null) {
    const { fresh, contactId } = buyer;
    if (fresh === true ? contactId != null : contactId == null || !Number.isSafeInteger(contactId) || contactId < 1)
      stop(403, 'Проверьте данные клиента.');
  } else if (!Number.isSafeInteger(buyer.id) || buyer.id < 1 || buyer.id > 2147483647) {
    stop(403, 'Нет доступа к заказу.');
  }
  return { manager: !customer, user: buyer, iam: { kind } };
}
type Context = ReturnType<typeof context>;

function shipping(ctx: Context, fields: Fields, pickup: Request['pickup']) {
  // The real tariff and warehouse are checked by deskTerms/desk.validate.
  // This existing projection checks address, contact, recipient and payment
  // method only. It must never charge for a route twice.
  const points = pickup ? [{
    point: 'shadow-pickup', city: pickup.city, address: pickup.address || '',
    enabled: true, generation: 0, effective_warehouse: randomUUID()
  }] : [];
  return ship.resolve(ctx, fields, {
    profile: { prefs: {}, addresses: [], kennels: [], recipients: [] }, cities: {},
    cfg: { revision: 1, payments, points, calendar: [], config: { enabled: false, zones: [] } }
  });
}

function projection(snapshot: Snapshot) {
  // Even a previously indexed generation must still be available and current.
  const packs = packsFor(snapshot);
  let data = indexed.get(snapshot);
  if (!data) {
    if (!packs.some(p => p.cents > 0)) throw Error('catalog_unavailable');
    data = { byId: new Map(packs.map(p => [p.id, p])), offers: new Map() };
    for (const p of snapshot.products) if (p.discount) data.offers.set(p.id, p);
    indexed.set(snapshot, data);
  }
  return data;
}
const wrongItems = 'Проверьте доступность выбранных товаров.';
const changed = 'Условия заказа изменились. Проверьте состав и получение.';

function basket(snapshot: Snapshot, ctx: Context, fields: Fields, overrides: Request['overrides']) {
  const { byId, offers } = projection(snapshot);
  if (!ctx.manager && manual.hasInput(fields)) stop(422, 'Назначить цену может только менеджер.');
  const rates = new Map<number, Rate>();
  // Overrides come exclusively from the server's validated desk composition.
  if (ctx.manager) for (const rate of overrides || []) {
    if (!Object.hasOwn(fields, 'qty_' + rate.id) || rates.has(rate.id) || !Number.isSafeInteger(rate.to) || rate.to <= 0)
      stop(409, changed);
    rates.set(rate.id, rate);
  }
  if (Object.hasOwn(fields, 'addProduct')) stop(422, wrongItems);
  const packKeys = new Map<number, string>();
  const selection = ord.selected(fields);
  if (!ctx.manager) {
    // Customer cart rows were inserted in one transaction. iamShop.basket
    // orders tied timestamps by product_id, desk selections keep their rank.
    const keys = Object.keys(fields).filter(k => k.startsWith('qty_'));
    if (!selection.length || selection.length !== keys.length ||
        selection.some(({ id, qty }) => fields['qty_' + id] !== String(qty))) stop(422, wrongItems);
    selection.sort((a, b) => a.id - b.id);
  }
  const rows = selection.map(({ id, qty }): Row => {
    const pack = byId.get(id);
    if (!pack || !ref(pack.item) || !ref(pack.unit) || !variant(pack.variant) || packKeys.has(id)) stop(422, wrongItems);
    const { sku, name, cents } = pack;
    const offer = offers.get(id);
    const rate = ctx.manager ? rates.get(id) : offer?.discount && { from: offer.discount.before, to: offer[ctx.iam.kind] };
    if (rate && (!cents || cents !== rate.from || rate.to == null || !Number.isSafeInteger(rate.to) || rate.to <= 0))
      stop(409, changed);
    if (!ctx.manager && !cents) stop(422, wrongItems);
    packKeys.set(id, [pack.item, pack.variant, pack.unit, pack.factor].join('/'));
    return customerText({
      id, sku, name, pack: pack.pack, qty, price: (rate?.to ?? cents) / 100, active: !!cents,
      selected: true, eligible: cents === 0, stockLabel: band(null)
    });
  });
  if (ctx.manager) manual.apply(rows, manual.input(fields));
  const unpriced = rows.filter(r => r.manualPrice && !r.price);
  const selected = rows.filter(r => r.active && r.price != null && r.price > 0);
  if (selected.length + unpriced.length !== rows.length) stop(422, wrongItems);
  return { inv: { rows, selected }, unpriced, packKeys };
}

export async function place({ snapshot, buyer, fields, expectedCents, pickup, overrides, customer = false }: Request): Promise<Result> {
  try {
    const ctx = context(buyer, customer);
    if (fields.redeem != null && fields.redeem !== '0') stop(422, 'Обновите форму заказа.');
    // Keep the existing village/short house number normalization local.
    const b = fields.method === 'delivery' && /^\d{1,2}$/.test(fields.street ?? '') ?
      { ...fields, street: 'д. ' + fields.street } : fields;
    const { inv, unpriced, packKeys } = basket(snapshot, ctx, b, overrides);
    const d = shipping(ctx, b, pickup);
    // Discounted cents have already been resolved in the channel. There is
    // no second campaign pass or loyalty debit. Preserve ORD line metadata.
    const q = calc.quote(inv.selected.map(unit));
    const policy = level.model(ctx.iam.kind);
    const loyalty = level.calculate(policy, { goods: q.total, balance: policy.welcome, requested: 0 });
    const m = ord.finishQuote({ ctx, b, inv, loyalty, d, q, declined: [], requested: '0', unpriced, packKeys, state: { version: 0 } });
    if (!m.valid || m.total !== expectedCents) stop(409, m.errors[0] || changed);
    return { order: {
      id: randomUUID(), items: m.items, total: m.total / 100, details: m.details,
      points_used: loyalty.redeem, status: 'new', buyer: buyer.name
    } };
  } catch (e) {
    if (e instanceof Error) {
      const status = ('iamStatus' in e && e.iamStatus) || ('levelStatus' in e && e.levelStatus) || ('shipStatus' in e && e.shipStatus);
      if (typeof status === 'number' && status) return { status, problem: e.message };
    }
    throw e;
  }
}

// Run against one published generation, with no persistence handles. Return
// counters and booleans only. In particular do not expose article identities,
// prices, buyers, warehouse references, address strings or document numbers.
export async function preflight(snapshot: Snapshot): Promise<Preflight> {
  const packs = packsFor(snapshot);
  const first = packs.find(p => p.cents > 0 && p.cents < 1e12);
  const matches = packs.filter(p => p.sku === '34100028');
  const manualPack = matches.find(p => !p.cents) || packs.find(p => !p.cents);
  const result: Preflight = {
    packs: packs.length, matched: matches.length, manual: matches.some(p => !p.cents), calculated: 0,
    checked: 0, mismatches: 0, manualChecked: false, priceChanged: false
  };
  if (!first) return result;
  const buyer: Buyer = { id: shopperId('breeder'), phone: '+70000000001', name: 'Проверка', city: 'Москва', kind: 'breeder' };
  const delivery = { method: 'delivery', city: 'Москва', street: 'Тестовая, д. 1', payment: 'qr_cash', recipient: 'me' };
  const args = { snapshot, buyer, fields: { ...delivery, ['qty_' + first.id]: '2' }, expectedCents: first.cents * 2 };
  const jobs: Request[] = [args, { ...args, customer: true }, {
    ...args, customer: true, buyer: { ...buyer, kind: 'owner', id: shopperId('owner') }
  }];
  if (manualPack) jobs.push({
    ...args, fields: { ...delivery, ['qty_' + manualPack.id]: '1', ['manual_' + manualPack.id]: '8017,25' }, expectedCents: 801725
  });
  for (const [i, job] of jobs.entries()) {
    const { order } = await place(job);
    const line = order?.items[0];
    const ok = order?.items.length === 1 && order.details.kind === job.buyer.kind && Math.round(order.total * 100) === job.expectedCents &&
      line?.cash === job.expectedCents && line.id === (i === 3 ? manualPack : first)?.id &&
      (i === 3 ? line.manual && line.unit === 801725 && manualPack?.cents === 0 : !line.manual && line.unit === first.cents);
    result.checked++;
    if (ok) result.calculated++; else result.mismatches++;
    if (i === 3) result.manualChecked = !!ok;
  }
  result.priceChanged = (await place({ ...args, expectedCents: args.expectedCents + 1 })).status === 409;
  // Measure only in-process calculation on a published snapshot. This
  // deliberately excludes HTTP, writes, external calls and warmup.
  const start = performance.now();
  const completed = await Promise.all(Array.from({ length: 20 }, (_, i) => place(jobs[i % 3]!)));
  result.batchMs = Math.ceil(performance.now() - start);
  result.batch = completed.length;
  result.batchOk = completed.filter(r => r.order?.items[0]?.cash === args.expectedCents).length;
  return result;
}
