import { fields as deliveryFields, isCustomPayment, moscowDay, paymentOption, validDay, warehouseLabel } from './checkoutTerms.mts';
import { normalize } from './phoneRules.mts';
import { checkout, type AddressBook } from './shopAddresses.mts';
import { matchesPickup } from './shopCity.mts';
import type { Point, Settings } from './checkoutTypes.mts';
import type { DeliveryAddress } from './addressRules.mts';
import type { create } from './deskTerms.mts';

type Validator = Pick<ReturnType<typeof create>, 'validate'>;
type Desk = {
  options?(params: { form: true; customer: true }): Promise<{ pickup?: Point[] } & Partial<Validator>>;
  terms?: Validator;
};
type Quote = {
  points: Point[]; settings: Settings; addressVersion?: string; orderWarehouse?: string;
} & ({ configured: true; revision: string } | { configured: false });
type Cart = { rows: readonly { id: number; qty: number }[]; pending: number; total: number };
type Form = Parameters<typeof checkout>[1] & Record<string, string | undefined>;
const payments: Record<string, string> = {qr_cash: 'QR или наличные при получении', online: 'Онлайн'};
export const addressKeys = deliveryFields.map(([k]) => k as keyof DeliveryAddress);
const pickupFields = ['point', 'address', 'city', 'hours', 'note'] as const;
export const text = (s: unknown) => typeof s === 'string' ? s.trim() : '';

export function pointsOf(entries: readonly Partial<Point>[] = [], orderWarehouse?: string) {
  return entries.map(p => ({
    point: text(p.point), address: text(p.address), city: text(p.city), hours: text(p.hours), note: text(p.note)
  })).filter(p => p.point && p.city && matchesPickup(orderWarehouse, p));
}

// The session keeps only buyer-visible settings. Exclude 1C bindings and
// routing hints, as well as labels for disabled payment methods.
export function customerSettings(raw?: Settings | null): Settings {
  if (!raw) return {courier: true, courier_price: null, free_from: null, courier_note: '',
    slots: [], payments: Object.keys(payments), customPayments: []};
  const customPayments = (raw.customPayments || []).filter(p => raw.payments.includes(p.key) && isCustomPayment(p.key))
    .map(({key, label, hint}) => ({key, label, hint}));
  const enabled = raw.payments.filter(key => Object.hasOwn(payments, key) || customPayments.some(p => p.key === key));
  if (!enabled.length) throw Error('payment_unavailable');
  return {payments: enabled, customPayments, courier: raw.courier !== false,
    ...(raw.courier_price !== undefined && {courier_price: raw.courier_price}),
    ...(raw.free_from !== undefined && {free_from: raw.free_from}),
    ...(raw.courier_note !== undefined && {courier_note: raw.courier_note}),
    slots: raw.delivery?.enabled ? [] : raw.slots || [],
    ...(!raw.delivery?.enabled && raw.days !== undefined && Number.isInteger(raw.days) && {days: raw.days}),
    ...(raw.delivery?.enabled && {delivery: {enabled: true}})};
}

export async function prepare(b: Form, quote: Quote, cart: Cart, desk?: Desk, personal?: AddressBook) {
  const {settings} = quote;
  if (!b.payment || !settings.payments.includes(b.payment)) return {error: 'Выберите способ оплаты.'};
  if (b.who !== undefined && b.who !== 'me' && b.who !== 'other') return {error: 'Проверьте получателя.'};
  const fields: Record<string, string> = {
    method: b.method ?? '', payment: b.payment, recipient: b.who || 'me', contact: 'call', redeem: '0'
  };
  if (fields.recipient === 'other') {
    const recipientPhone = normalize(b.r_phone, true), recipientName = text(b.r_name);
    if (!recipientName || recipientName.length > 120 || !recipientPhone)
      return {error: 'Проверьте имя и телефон получателя, включая код страны.'};
    Object.assign(fields, {recipientName, recipientPhone});
  }
  for (const row of cart.rows) fields['qty_' + row.id] = String(row.qty);
  let point: Point | undefined, destination, receiving;
  if (b.method === 'pickup') {
    const selected = b.point && /^(0|[1-9]\d{0,3})$/.test(b.point) ? quote.points[Number(b.point)] : undefined;
    if (!selected) return {error: 'Выберите пункт самовывоза.'};
    point = selected;
    receiving = await desk?.options?.({form: true, customer: true});
    const points = pointsOf(receiving?.pickup, quote.orderWarehouse);
    if (!points.some(p => pickupFields.every(k => p[k] === selected[k])))
      return {error: 'Пункт самовывоза изменился. Выберите его заново.', refresh: true};
    fields.point = 'shadow-pickup';
  } else {
    if (b.method !== 'delivery' || !settings.courier) return {error: 'Выберите доступный способ получения.'};
    destination = checkout(personal, b, quote.addressVersion);
    if ('error' in destination) return destination;
    for (const name of addressKeys) fields[name] = destination.address[name] || '';
  }
  const date = point ? '' : b.date || '', slot = point ? '' : b.slot || '';
  if (date && (!validDay(date) || date < moscowDay()) || slot && !settings.slots.includes(slot))
    return {error: 'Проверьте дату и время доставки.'};
  let feeCents = point ? 0 : null;
  if (quote.configured) {
    const checks = receiving?.validate ? receiving : desk?.terms;
    if (!checks?.validate) throw Error('missing_checkout_settings');
    const terms = await checks.validate({
      method: point ? 'pickup' : 'courier', payment: b.payment, date, slot,
      ...(destination && {city: destination.address.city, street: destination.address.street}),
      ...(quote.orderWarehouse !== undefined && {orderWarehouse: quote.orderWarehouse}),
      ...(b.expected_delivery !== undefined && {expected_delivery: b.expected_delivery})
    }, cart.total / 100, {customer: true, pending: !!cart.pending, pickup: quote.points, settings: {revision: quote.revision}});
    if ('error' in terms) return {error: terms.error};
    fields.payment = terms.workerPayment;
    feeCents = terms.fee == null ? null : Math.round(terms.fee * 100);
  }
  const total = cart.total + (feeCents ?? 0);
  if (!Number.isSafeInteger(total) || total < cart.total || total >= 1e14) return {error: 'Проверьте стоимость доставки.'};
  return {fields, date, slot, feeCents, total, paymentLabel: quote.configured ? paymentOption(settings, b.payment)[0] : payments[b.payment],
    ...(point ? {point: point.point, receiving: 'Самовывоз · ' + warehouseLabel(point.point),
      pickup: {city: point.city, address: point.address, hours: point.hours}} : {destination, receiving: 'Курьером · ' + fields.city})};
}
