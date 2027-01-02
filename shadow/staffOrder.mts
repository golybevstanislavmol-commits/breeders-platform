// A presentation of a visible history entry. Never use the shortened pair
// as an identifier for a route, ownership decision or exchange operation.
import { createRequire } from 'node:module';
import { normalize, phoneSearch } from './phoneRules.mts';
import { order as assignedOrder, type AssignmentIndex, type Client } from './staffAssignment.mts';
import { orderStatus, ORDER_STATUS } from '../src/orderStatus.js';
import { paymentLabel } from '../src/paymentMethods.js';
import { amounts } from './amount.mts';
import { describePayment, type Reading } from './paymentDisplay.mts';
import { recent, readClosed, type LegacyOrder } from './legacyBank.mts';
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
  warehouse?: string; managerId?: number | null; managerRef?: string | null; payment?: { state?: string; paid?: number; due?: number; checkedAt?: string };
};
type StoredAmount = MoneyOrder['total'];
type Row = {
  id?: string | number; order?: Order; removed?: boolean; failed?: boolean; different?: boolean;
  ut?: { number?: string; deliveryDate?: string; deliveryAddress?: string } | null;
  related?: {
    buyer?: Client & { stopped?: boolean; unavailable?: boolean };
    ut?: { ref?: string; number?: string; state?: string; closed?: boolean; shipment?: { warning?: boolean; uncertain?: boolean } };
    payment?: { state?: string; edit_revision?: number | null; amount_kopecks?: StoredAmount };
    payments?: NonNullable<NonNullable<LegacyOrder['related']>['payments']>;
    ut_payment?: { total?: StoredAmount; paid?: StoredAmount; due?: StoredAmount; state?: string;
      ref?: string; checked_at?: string; stale?: boolean; verified?: boolean; reason?: string; bank?: string; closed?: boolean };
  };
};
export type PaymentSnapshot = { source?: 'bank' | 'onec'; total: number; paid: number; due: number; checkedAt: string };
export type Entry = {
  origin: 'site' | 'archive' | 'draft' | 'v2'; ref: string; number?: string; path?: string;
  pricing?: boolean; pendingPrice?: boolean; awaitingConfirmation?: boolean; channel?: string; date?: string; total?: number | null;
  uid?: number | null; contact?: Client | null; row?: Row; order?: Archive;
  manager?: string; managerRef?: string | null; managerPending?: boolean;
  statusLabel?: string; exchangeState?: string; paymentReason?: string; paymentSnapshot?: PaymentSnapshot | null; bankObservation?: Reading | null;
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
const reversals = { reversed: 'Платёж отменён', refunded: 'Оплата возвращена', partial: 'Частичный возврат' };
const linkedStates = { pending: 'Ожидается', expired: 'Срок оплаты истёк', ...reversals };
const bankStates = {
  bank_paid: 'Оплачен', settled_in_onec: 'Оплачен', bank_pending: 'Ожидается',
  bank_expired: 'Срок оплаты истёк', bank_review: 'На проверке', bank_checking: 'Проверяем платёж',
  bank_check: 'Проверяем платёж', awaiting_reconciliation: 'До согласования',
  bank_repricing: 'Уточняем остаток', overpaid_in_onec: 'Переплата'
};
const methods = { online: 'По ссылке', qr_cash: 'QR или наличные', card: 'Картой', cash: 'Наличными', qr: 'QR', invoice: 'По счёту' };
// All sources converge on one customer-safe display in kopecks. The bank
// and ledger can describe the same money; never sum their reported totals.
export type PaymentSummary = { paid: number; due: number; checkedAt?: string; previous?: boolean };
type Settlement = { pay: string; paymentSummary?: PaymentSummary };
const review = { pay: paidStates.review };
function amountsDue(total: number | null | undefined, paid: number, due: number, checkedAt?: string, previous = false) {
  if (!total || total <= 0 || !Number.isSafeInteger(total) || !Number.isSafeInteger(paid) ||
      !Number.isSafeInteger(due) || paid < 0 || total - paid !== due) return;
  const state: keyof typeof paidStates = paid === 0 ? 'unpaid' : due === 0 ? 'paid' : due < 0 ? 'extra' : 'partial';
  return { state, paymentSummary: { paid, due, previous, ...(checkedAt && Number.isFinite(Date.parse(checkedAt)) && { checkedAt }) } };
}
function paidInFull(total: number | null | undefined): Settlement {
  const amount = total && amountsDue(total, total, 0);
  return amount ? { pay: paidStates.paid, paymentSummary: amount.paymentSummary } : review;
}
export function v2Balance(total: number | null | undefined, snapshot: PaymentSnapshot) {
  const age = Date.now() - Date.parse(snapshot.checkedAt);
  if (snapshot.total !== total || !Number.isFinite(age) || age < -5000) return;
  return amountsDue(total, snapshot.paid, snapshot.due, snapshot.checkedAt, age > 300000);
}
const unknown = { pay: 'Нет данных' };
const closedPending = { pay: 'Банк не подтвердил оплату по ссылке' };

// Legacy payment checks are aggregate values which may include 1C entries.
// Only an acquiring response or the exact recorded bank attempt is evidence.
function linkedPayment(r: Row, total: Entry['total']): Settlement {
  const o = r.order!, related = r.related;
  const closed = readClosed(r,total);
  if (closed?.state === 'paid') return paidInFull(total);
  if (closed) return {pay: from(reversals,closed.state) || closedPending.pay};
  const p: NonNullable<Row['related']>['ut_payment'] = related?.ut_payment?.verified ? related.ut_payment : recent(r, total);
  if (p?.verified && p.stale === false && p.bank) {
    if (p.total !== total || p.reason || typeof p.paid !== 'number' || typeof p.due !== 'number') return review;
    const amount = amountsDue(total, p.paid, p.due, p.checked_at);
    if (!amount || p.state !== amount.state) return review;
    const reversal = from(reversals, p.bank);
    if (reversal) return { pay: reversal };
    if (p.bank === 'expired') return { pay: linkedStates.expired };
    if (p.bank === 'pending' && p.closed) return closedPending;
    if (p.bank === 'pending' && amount.state === 'unpaid' || p.bank === 'paid' && p.due <= 0)
      return { pay: paidStates[amount.state], paymentSummary: amount.paymentSummary };
    return review;
  }
  const rows = related?.payments;
  if (!rows?.length) return related?.payment ? review : unknown;
  const attempt = rows[0]!;
  if (rows.length !== 1 || !total || !guid(attempt.bank_id) || !attempt.bank_number ||
      String(attempt.order_id) !== String(r.id) || attempt.edit_revision == null || attempt.edit_revision !== o.edit_revision ||
      attempt.failed_at || attempt.refused || attempt.method_changed || attempt.invalidated_at ||
      Number(attempt.amount_kopecks) !== total || Number(attempt.total_kopecks ?? total) !== total ||
      Number(attempt.credit_kopecks ?? 0) !== 0) return review;
  if (attempt.bank_state === 'paid')
    return attempt.closed_at && attempt.paid_at && Number(attempt.refunded_kopecks) === 0 ? paidInFull(total) : review;
  if (attempt.bank_state === 'pending' && (attempt.closed_at || attempt.paid_at || orderStatus(o) === 'delivered' || related?.ut?.closed)) return closedPending;
  return { pay: from(linkedStates, attempt.bank_state) || paidStates.review };
}
export function archivedLink(e: Entry) {
  const d = e.order?.details;
  return e.origin === 'archive' && (d?.payment === 'online' || /^(?:оплата )?по ссылке$/u.test(norm(d?.paymentLabel)));
}
function settlement(e: Entry, provisional: boolean): Settlement {
  if (e.origin === 'draft') return { pay: 'Не запрошена' };
  if (e.origin === 'archive') {
    if (archivedLink(e)) return { pay: 'Нет данных банка' };
    const p = e.order?.payment;
    const pay = from(paidStates, p?.state);
    if (!p || !pay) return unknown;
    // The archive reader already checks posting, currencies and freshness.
    // Convert the archive's decimal rubles to kopecks for the shared card.
    if (p.paid == null || p.due == null) return { pay };
    const amount = amountsDue(e.total, Math.round(p.paid * 100), Math.round(p.due * 100), p.checkedAt);
    return amount && amount.state === p.state ? { pay, paymentSummary: amount.paymentSummary } : review;
  }
  if (e.origin === 'v2') {
    const reason = e.paymentReason, snapshot = e.paymentSnapshot;
    const pay = from(bankStates, reason);
    if (e.row?.order?.details?.payment === 'online') {
      if (snapshot?.source !== 'bank') {
        if (reason === 'bank_paid' || reason === 'settled_in_onec' || reason === 'overpaid_in_onec') return review;
        return pay ? { pay } : unknown;
      }
      const amount = !provisional && v2Balance(e.total, snapshot);
      if (!amount || reason === 'bank_review' || reason === 'bank_paid' && snapshot.due > 0 ||
          reason !== 'bank_paid' && snapshot.due <= 0 || !reason?.startsWith('bank_')) return review;
      const status = amount.state === 'unpaid' && pay ? pay : paidStates[amount.state];
      return { pay: status, paymentSummary: { ...amount.paymentSummary, previous: false } };
    }
    const amount = !provisional && snapshot && v2Balance(e.total, snapshot);
    if (amount && amount.state === 'extra') return { pay: paidStates.extra, paymentSummary: amount.paymentSummary };
    if (reason === 'bank_paid' || reason === 'settled_in_onec') return provisional ? review : paidInFull(e.total);
    if (snapshot && !amount) return review;
    if (!amount) return pay ? { pay } : unknown;
    const status = amount.state === 'unpaid' && pay ? pay : paidStates[amount.state];
    return { pay: reason === 'bank_review' ? paidStates.review : status, paymentSummary: amount.paymentSummary };
  }
  const r = e.row, related = r?.related || {}, o = r?.order || {}, bank = related.payment;
  if (o.details?.payment_review) return review;
  if (r && o.details?.payment === 'online') return provisional ? review : linkedPayment(r, e.total);
  const p = related.ut_payment;
  if (p) {
    if (provisional || !r || p.reason || !p.ref || !related.ut?.ref ||
        String(p.ref).toLowerCase() !== String(related.ut.ref).toLowerCase() ||
        ![p.total,p.paid,p.due].every(n=>typeof n==='number'||typeof n==='string'&&/^-?\d+$/.test(n)) ||
        Number(p.total) !== e.total) return review;
    // A read-only verification can be newer than the failed exchange. The
    // previous snapshot is display-only evidence, never permission to charge.
    const previous = p.stale !== false || !!r.failed && !p.verified;
    if (!p.verified && !previous && !currentBalance(r)) return review;
    const amount = amountsDue(e.total, Number(p.paid), Number(p.due), p.checked_at, previous);
    if (!amount || p.state !== amount.state) return review;
    if (amount.paymentSummary.due > 0 && (bank?.state === 'paid' || related.payments?.some(a => a.bank_state === 'paid'))) return review;
    return { pay: previous ? paidStates.review : paidStates[amount.state], paymentSummary: amount.paymentSummary };
  }
  return bank ? review : unknown;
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
  const payment = e.awaitingConfirmation ? { pay: d.payment === 'online' ? 'Ссылка после подтверждения' : 'Не запрошена' } : settlement(e, provisional);
  const linked = d.payment === 'online' && e.origin !== 'draft' || archivedLink(e);
  const p = {
    entry: e, number: number(e), path: path(e), subject: who.subject || '', name: who.name,
    phone: who.phone || '', kennel: who.kennel || '', ...stage(e), ...receiving(e, who.hidden),
    owner: assignee?.key, ownerOnly: !!assignee?.ownerOnly, manager: e.manager || assignee?.name || '', managerRef: e.managerRef || '',
    managerId: o?.onec_manager_id || d.onec_manager_id || e.order?.managerId || null,
    payMethod: from(methods, d.payment) || payLabel, payLabel, ...payment,
    ...(linked && !e.awaitingConfirmation && describePayment(e, payment, provisional)),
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
  const haystack = norm([p.name, p.kennel, p.address, p.status, p.payDisplay || p.pay, ...who?.names || [], ...phones].join(' '));
  return query.split(' ').every(word => haystack.includes(word));
}
