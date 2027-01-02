// A presentation of a visible history entry. Never use the shortened pair
// as an identifier for a route, ownership decision or exchange operation.
import { createRequire } from 'node:module';
import { normalize, phoneSearch } from './phoneRules.mts';
import { order as assignedOrder, type AssignmentIndex, type Client } from './staffAssignment.mts';
import { orderStatus, ORDER_STATUS } from '../src/orderStatus.js';
import { paymentLabel } from '../src/paymentMethods.js';
import { amounts } from './amount.mts';
import { confirmedCapture } from './legacyBank.mts';
import { validDay } from '../src/delivery/runs.js';
import { toHouse } from '../src/delivery/geo.js';
import warehouseLabel from '../src/warehouseLabel.js';
import { stores } from '../src/cities.js';
import { guid } from '../src/onec/identity.js';
import type { Point } from './checkoutTypes.mts';

const require = createRequire(import.meta.url);
type MoneyOrder = Parameters<typeof amounts>[0];
type Address = { city?: string; street?: string };
type Details = NonNullable<MoneyOrder['details']> & Address & {
  managerRef?: string | null; onec_manager_id?: number | null; buyerName?: string; kennel?: string;
  orderWarehouse?: string; warehouse?: string; delivery?: { warehouse?: string };
  pickup_location?: Partial<Point> & { warehouse?: string; label?: string }; point?: string;
  addr?: Address | null; address?: string; date?: string; requestedDate?: boolean;
  payment?: string; paymentLabel?: string; payment_review?: boolean;
};
type Order = MoneyOrder & Address & {
  details?: Details | null; status?: string; edit_revision?: number; address?: string;
  deliveryDate?: string; delivery_status?: string; cancel_request_id?: number | null; series_alert?: boolean;
  onec_manager_id?: number | null; onec_manager_ref?: string | null;
};
type Archive = Order & {
  num?: string; shipDate?: string; primary?: string; phones?: readonly string[]; name?: string; kennel?: string;
  warehouse?: string; managerId?: number | null; managerRef?: string | null; payment?: { state?: string };
};
type StoredAmount = MoneyOrder['total'];
type Row = {
  id?: string | number; order?: Order; removed?: boolean; failed?: boolean; different?: boolean;
  ut?: { number?: string; deliveryDate?: string; deliveryAddress?: string } | null;
  related?: {
    buyer?: Client & { stopped?: boolean; unavailable?: boolean };
    ut?: { ref?: string; number?: string; state?: string; shipment?: { warning?: boolean; uncertain?: boolean } };
    payment?: { state?: string; edit_revision?: number | null; amount_kopecks?: StoredAmount };
    payments?: readonly { bank_state?: string }[];
    ut_payment?: { total?: StoredAmount; paid?: StoredAmount; due?: StoredAmount; state?: string };
  };
};
export type Entry = {
  origin: 'site' | 'archive' | 'draft' | 'v2'; ref: string; number?: string; path?: string;
  pricing?: boolean; pendingPrice?: boolean; channel?: string; date?: string; total?: number | null;
  uid?: number | null; contact?: Client | null; row?: Row; order?: Archive;
  manager?: string; managerRef?: string | null; managerPending?: boolean;
  statusLabel?: string; exchangeState?: string; paymentReason?: string;
  duplicate?: boolean; needsReview?: boolean; decided?: boolean; archiveDestination?: boolean;
};
const { currentBalance, invoiceReason }: {
  currentBalance(row: Row): boolean;
  invoiceReason(row: Row): keyof import('./replay/evidence.cts').Evidence['reasons'] | null;
} = require('./replay/evidence.cts');
type Index = AssignmentIndex & { contacts?: { size: number } };
type Contact = Client & { subject: string; orders: readonly Entry[] };
type NumberQuery = { pair?: boolean; site?: string | undefined; doc?: string; pricing?: string | undefined };
type Person = {
  name: string; hidden?: boolean; subject?: string; phone?: string; kennel?: string;
  phones?: (string | null | undefined)[]; names?: (string | undefined)[];
};
type Review = {
  pay: string; active: boolean; method: string; due: string; requested: boolean;
  provisional: boolean; manager: string; managerRef: string; managerId: number | null;
};

const from = (map: Readonly<Record<string, string>>, key: string | undefined) => key !== undefined && Object.hasOwn(map, key) ? map[key] : undefined;
const trim = (v: unknown) => typeof v === 'string' ? v.trim() : '';
const norm = (v: unknown) => String(v ?? '').toLowerCase().replaceAll('ё', 'е').replace(/\s+/g, ' ').trim();
const zeroes = (s: string) => s.replace(/^0+(?=\d)/, '');
const siteNo = (s: unknown) => zeroes(String(s ?? '').trim().replace(/^(?:KM|КМ)-(?=\d+$)/iu, ''));
const docNo = (s: unknown) => zeroes(String(s ?? '').trim().replace(/^(?:00)?УТ-(?=\d+$)/iu, ''));
const site = (e: Entry) => e.origin === 'archive' ? '' : e.pricing ? e.number : siteNo(e.number ?? e.row?.id);
const documentNo = (e: Entry) => docNo(e.origin === 'archive' ? e.number || e.order?.num : e.row?.ut?.number || e.row?.related?.ut?.number);
export const number = (e: Entry) => [site(e), documentNo(e)].filter(Boolean).join(' — ');
export const path = (e: Entry) => e.origin === 'v2' || e.origin === 'draft' ? e.path : e.origin === 'archive' ? '/history/' + e.ref : '/orders/' + e.ref;

export function numberQuery(q: string): NumberQuery {
  const key = norm(q).replace(/^(?:заказ\s*)?[№#]?\s*/u, '');
  if (!key) return {};
  const pair = /^((?:км-|km-)?\d+)\s*[-–—]\s*(?:№\s*)?((?:(?:00)?ут-)?\d+)$/u.exec(key);
  if (pair) return { site: siteNo(pair[1]), doc: docNo(pair[2]), pair: true };
  // Explicit prefixes constrain matching to one namespace. A plain number
  // searches both, which can legitimately return two different buyers.
  if (/^(?:км|km)-\d+$/.test(key)) return { site: siteNo(key) };
  return { site: /^\d+$/.test(key) ? siteNo(key) : undefined, doc: docNo(key), pricing: /^[0-9a-f]{8}$/.test(key) ? key : undefined };
}
export function byNumber(e: Entry, q: string | NumberQuery) {
  const parsed = typeof q === 'string' ? numberQuery(q) : q;
  if (e.pricing) return !!parsed?.pricing && norm(site(e)) === parsed.pricing;
  const left = !!parsed?.site && norm(site(e)) === parsed.site;
  const right = !!parsed?.doc && norm(documentNo(e)) === parsed.doc;
  return parsed?.pair ? left && right : left || right;
}

// Resolve standalone contact subjects only through the staff directory. It
// excludes reassigned numbers, duplicate profiles and ambiguous archive data.
const contactIndex = new WeakMap<Index, Map<string, Contact>>();
export function contactFor(index: Index | undefined, e: Entry | undefined) {
  if (!index?.contacts?.size || e?.origin !== 'archive' || !e.order?.primary || e.uid || e.duplicate || e.needsReview || e.decided) return;
  let contacts = contactIndex.get(index);
  if (!contacts) {
    contacts = new Map<string, Contact>();
    // Resolve the directory lazily, as it uses the history module itself.
    const { directory }: { directory(index: Index): readonly Contact[] } = require('./clients.cts');
    for (const u of directory(index)) {
      if (u.subject.startsWith('c')) for (const order of u.orders) contacts.set(order.ref, u);
    }
    contactIndex.set(index, contacts);
  }
  return contacts.get(e.ref);
}

function person(e: Entry, index?: Index): Person {
  const r = e.row, legacy = e.order, b = r?.related?.buyer;
  if (b?.stopped || b?.unavailable || r?.removed) return { name: 'Контакт недоступен', hidden: true };
  const u = (e.uid == null ? undefined : index?.cards?.get(e.uid)) || (e.origin === 'archive' && contactFor(index, e)) ||
    (e.origin === 'draft' || e.origin === 'v2' ? e.contact : undefined);
  const subject = u ? (u.subject || 'u' + e.uid) : '';
  const buyer: Pick<Client, 'name' | 'phone'> | undefined = r?.order && require('./view.cts').helpers.buyerOf(r);
  return {
    subject, name: u?.name || legacy?.name || buyer?.name || r?.order?.details?.buyerName || '',
    kennel: u?.kennel || legacy?.kennel || b?.kennel || r?.order?.details?.kennel || '',
    phone: u?.phone || legacy?.primary || buyer?.phone || '',
    phones: [...u?.verified || [], ...legacy?.phones || [], b?.phone, buyer?.phone],
    names: [u?.city, legacy?.name, legacy?.kennel, b?.name, b?.kennel, b?.city, buyer?.name]
  };
}

// Only show the recorded destination. A profile address or a shipping date
// is not evidence of where or when the customer was to receive this order.
function receiving(e: Entry, hidden?: boolean) {
  const o = e.row?.order || e.order || {}, d = o.details || {}, ut = e.row?.ut;
  const pickup = d.method === 'pickup', point = d.pickup_location || {};
  const method = pickup ? 'Самовывоз' : (d.method === 'courier' || d.method === 'delivery') ? 'Курьер' : '';
  const raw = [d.orderWarehouse, d.warehouse, d.delivery?.warehouse, point.warehouse, e.order?.warehouse,
  pickup && d.point && stores.includes(d.point) && d.point].map(trim).find(v => v && !guid(v));
  const warehouse: string = warehouseLabel(raw || '');
  const due = [d.date, o.deliveryDate, ut?.deliveryDate].find(validDay) || '';
  const ship = e.origin === 'archive' && e.order?.shipDate;
  const shipDate = !due && ship && validDay(ship) && ship > '0001-01-01' ? ship : '';
  const requested = !!due && d.requestedDate === true;
  const addr = d.addr || d;
  const join = (city: unknown, line: unknown) => [toHouse(city), toHouse(line)].filter(Boolean).join(', ');
  let address: string = '';
  if (pickup) {
    const place = toHouse(point.label || point.point || d.point);
    const where = join(point.city, point.address);
    address = [place && !norm(where).includes(norm(place)) ? place : '', where].filter(Boolean).join(' · ');
  } else if (!hidden) {
    address = e.origin === 'archive' ?
      (e.archiveDestination && !e.needsReview && !e.duplicate && o.street ? join(o.city, o.street) : '') :
      (addr.street && join(addr.city, addr.street)) || toHouse(o.address) || toHouse(d.address) || toHouse(ut?.deliveryAddress);
  }
  return { method, warehouse, due, shipDate, requested, address };
}

const paidStates = { paid: 'Оплачен', unpaid: 'Не оплачен', partial: 'Частично оплачен', extra: 'Переплата', review: 'На проверке' };
const bankStates = {
  bank_paid: 'Оплачен', settled_in_onec: 'Оплачен', bank_pending: 'Ожидается',
  bank_expired: 'Срок оплаты истёк', bank_review: 'На проверке', bank_checking: 'Проверяем платёж',
  bank_check: 'Проверяем платёж', awaiting_reconciliation: 'До согласования'
};
const methods = { online: 'По ссылке', qr_cash: 'QR или наличные', card: 'Картой', cash: 'Наличными', qr: 'QR', invoice: 'По счёту' };
function settlement(e: Entry, provisional: boolean) {
  if (e.origin === 'draft') return 'Не запрошена';
  if (e.origin === 'archive') return from(paidStates, e.order?.payment?.state);
  if (e.origin === 'v2') return from(bankStates, e.paymentReason);
  const r = e.row, related = r?.related || {}, o = r?.order || {}, p = related.ut_payment, bank = related.payment;
  if (o.details?.payment_review) return paidStates.review;
  // A link, a posted invoice and a delivered order alone never prove payment.
  if (!provisional && r && confirmedCapture(r,e.total)) return paidStates.paid;
  if (p) {
    const total = Number(p.total), paid = Number(p.paid), due = Number(p.due);
    const state = paid === 0 ? 'unpaid' : due === 0 ? 'paid' : due < 0 ? 'extra' : 'partial';
    if (provisional || !r || !currentBalance(r) || total !== e.total || total <= 0 || paid < 0 || total - paid !== due || p.state !== state ||
      due > 0 && (bank?.state === 'paid' || related.payments?.some(a => a.bank_state === 'paid'))) return paidStates.review;
    return paidStates[state];
  }
  if (!bank) return;
  if (provisional || o.details?.payment !== 'online' || bank.edit_revision == null || bank.edit_revision !== o.edit_revision ||
    bank.amount_kopecks == null || Number(bank.amount_kopecks) !== e.total) return paidStates.review;
  return from({
    paid: 'Оплачен', pending: 'Ожидается', expired: 'Срок оплаты истёк', reversed: 'Платёж отменён',
    refunded: 'Оплата возвращена', partial: 'Частичный возврат'
  }, bank.state) || paidStates.review;
}
function stage(e: Entry) {
  if (e.pricing) return { status: e.statusLabel, tone: e.pendingPrice ? 'new' : 'confirmed', active: true };
  if (e.origin === 'draft') return { status: e.statusLabel, tone: 'draft', active: false };
  const archive = e.origin === 'archive', o = e.row?.order || e.order || {};
  const key: string | undefined = archive ? o.status : orderStatus(o);
  const label = e.statusLabel || from(ORDER_STATUS, key) || 'Нет данных';
  const tone = archive ? label === 'Отменён' ? 'cancelled' :
    from({
      Закрыт: 'delivered', КВыполнению: 'confirmed', НаСогласовании: 'new', КОбеспечению: 'confirmed',
      КОтгрузке: 'confirmed', Отгружен: 'shipped', Доставлен: 'delivered'
    }, key) || 'unknown' :
    from({ warehouse: 'confirmed', to_ship: 'confirmed', prepared: 'confirmed', partial: 'shipped' }, key) ||
    (key !== undefined && Object.hasOwn(ORDER_STATUS, key) ? key : 'unknown');
  return { status: label, tone, active: ['new', 'confirmed', 'shipped'].includes(tone) };
}
function attention(e: Entry, p: Review, admin: boolean) {
  if (e.origin === 'draft') return '';
  const order = e.row?.order, ut = e.row?.related?.ut;
  if (order?.cancel_request_id) return 'Проверить отмену';
  if (admin && (p.pay === paidStates.review || p.pay === 'Переплата')) return 'Сверить оплату';
  if (admin && (e.row?.failed || e.exchangeState === 'review' || ut?.state === 'error')) return 'Проверить обмен с 1С';
  if (admin && (e.row?.different || ut?.shipment?.warning || e.row && invoiceReason(e.row) === 'amount')) return 'Сверить сумму';
  if (!p.active) return '';
  if (admin && ut?.shipment?.uncertain) return 'Сверить отгрузку';
  if (order?.series_alert && (order.status === 'new' || order.status === 'confirmed') && (!ut?.state || ut.state === 'synced')) return 'Проверить серию';
  if (order?.delivery_status === 'failed') return 'Проверить доставку';
  if (e.origin !== 'archive' && p.method === 'Курьер' && !p.due) return 'Назначить дату';
  if (p.requested) return 'Согласовать дату';
  if (p.provisional) return 'Уточнить доставку';
  if (e.exchangeState === 'held') return 'Проверить заказ';
  if (e.origin !== 'archive' && !e.managerPending && !p.manager && !p.managerRef && !p.managerId) return 'Назначить менеджера';
  return '';
}

const searchInfo = new WeakMap<object, Person>();
export function project(e: Entry, index?: Index) {
  const who = person(e, index), o = e.row?.order, d = o?.details || e.order?.details || {}, assignee = assignedOrder(index, e);
  const provisional = e.pricing ? d.feeCents == null : e.origin === 'v2' ? d.feeCents === null : !!o && !!amounts(o)?.provisional;
  const payLabel = trim(d.paymentLabel) || trim(paymentLabel(d)) || 'Не указан';
  const p = {
    entry: e, number: number(e), path: path(e), subject: who.subject || '', name: who.name,
    phone: who.phone || '', kennel: who.kennel || '', ...stage(e), ...receiving(e, who.hidden),
    owner: assignee?.key, ownerOnly: !!assignee?.ownerOnly, manager: e.manager || assignee?.name || '', managerRef: e.managerRef || '',
    managerId: o?.onec_manager_id || d.onec_manager_id || e.order?.managerId || null,
    payMethod: from(methods, d.payment) || payLabel, payLabel, pay: settlement(e, provisional) || 'Нет данных',
    date: e.date, total: e.total ?? null, ...(e.pendingPrice && { pendingPrice: true }), provisional, action: '', operational: ''
  };
  p.action = attention(e, p, true);
  p.operational = attention(e, p, false);
  // The same entry can also be projected for a customer without its staff directory.
  searchInfo.set(p, who);
  return p;
}

type Projection = ReturnType<typeof project>;
export function operationalView(p: Projection) {
  if (p.action === p.operational) return p;
  const result = { ...p, action: p.operational };
  // Keep alternate search terms in the private map, never in the response.
  const info = searchInfo.get(p);
  if (info) searchInfo.set(result, info);
  return result;
}
export function matches(p: Projection, q: string) {
  const query = norm(q);
  if (!query) return true;
  const who = searchInfo.get(p), phone = normalize(query);
  const phones = [p.phone, ...who?.phones || []].filter((n): n is string => !!n);
  if (phone) return phones.some(n => normalize(n) === phone);
  if (phones.some(phoneSearch(query).matches)) return true;
  const haystack = norm([p.name, p.kennel, p.address, p.status, ...who?.names || [], ...phones].join(' '));
  return query.split(' ').every(word => haystack.includes(word));
}
