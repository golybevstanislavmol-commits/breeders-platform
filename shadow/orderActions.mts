import { paymentOption } from '../src/paymentMethods.js';
import type { PaymentSettings } from './checkoutTypes.mts';

type Count = number | string | null;
type RepeatLine = {
  qty?: Count;
  pack?: Count;
  cancelled?: boolean;
  offerGiftQty?: Count;
  autoGift?: Count;
  offerGift?: boolean;
};
type Lines = readonly (RepeatLine | null)[] | null | undefined;
type MatchedRow = {
  qty: number;
  cancelled?: boolean;
  p?: { manualPrice?: boolean; id?: number; sku?: string } | null;
};
type Payments = PaymentSettings & { onecPaymentForms?: Record<string, string> };
type Alternative = { key: string; label: string; form: string };

// Only quantities survive a repeat. Keep the gift calculation identical to
// deskRepeat.matcher, which still verifies the current pack and price.
export function repeatQty(line: RepeatLine | null | undefined, grouped = false): number {
  if (!line || line.cancelled) return 0;
  if (grouped) {
    const packs = Number(line.pack);
    return packs > 0 ? packs : Number(line.qty);
  }
  return Number(line.qty) - Number(line.offerGiftQty ?? line.autoGift ?? (line.offerGift ? line.qty : 0));
}

export function canRepeat(lines: Lines, grouped = false): boolean {
  return Array.isArray(lines) && lines.some((line: RepeatLine | null) => {
    const n = repeatQty(line, grouped);
    return Number.isSafeInteger(n) && n > 0;
  });
}

// Customer rows have already been matched to the current storefront.
export function eligible(row: MatchedRow | null | undefined): boolean {
  const p = row?.p;
  return !!p && (!p.manualPrice || p.manualPrice === true && Number.isSafeInteger(p.id) && !!p.sku) &&
    !row.cancelled && Number.isSafeInteger(row.qty) && row.qty > 0 && row.qty <= 999;
}

export function alternatives(settings: Payments, payment: string, allowed: (key: string) => boolean = () => true): Alternative[] {
  return settings.payments.filter(key => key !== payment && allowed(key)).map(key => ({
    key, label: paymentOption(settings, key)?.[0], form: settings.onecPaymentForms?.[key] || ''
  })).filter(p => p.label);
}

const reasons: Readonly<Record<string, string> & { check: string }> = {
  profile: 'Заказ недоступен для изменения.',
  cancelled: 'Заказ отменён или ожидает решения об отмене.',
  delivered: 'Заказ выполнен.',
  closed: 'Заказ закрыт.',
  warehouse: 'Заказ передан на склад или в доставку. Изменения недоступны.',
  unknownWarehouse: 'Состояние склада не подтверждено.',
  status: 'Текущий статус заказа не допускает изменений.',
  bank: 'Банковская операция уже запускалась. Сначала сверьте оплату с банком.',
  check: 'Проверьте заказ, счёт и остаток к оплате в 1С.',
  lines: 'Сверьте состав и сумму заказа.',
  paid: 'Заказ полностью оплачен.',
  extra: 'Заказ оплачен с переплатой. Сверьте расчёты.'
};

type Evidence = {
  status?: string | null;
  warehouse?: string | null;
  bank?: boolean | null;
  lines?: Lines;
  grouped?: boolean;
  block?: string | null;
  reason?: string;
  editReason?: string;
  total?: number | null;
  paid?: number | null;
  due?: number | null;
  provisional?: boolean;
  historical?: boolean;
  options?: readonly Alternative[];
};

type Decision = {
  canRepeat: boolean;
  canEdit: boolean;
  canPay: boolean;
  paid: number | null;
  due: number | null;
  block?: string;
  reason: string;
};

const isCents = (value: unknown): value is number => Number.isSafeInteger(value);

// Caller verifies ownership and the evidence for the order in its own
// transaction. No status by itself proves that the warehouse or bank is idle.
// canPay means a change of method for the verified balance, never a charge.
export function decide({ status, warehouse, bank, lines, grouped = false, block, reason, editReason,
  total, paid, due, provisional, historical, options }: Evidence): Decision {
  const result = { canRepeat: canRepeat(lines, grouped), canEdit: false, canPay: false, paid: null, due: null };
  const deny = (code: string, detail?: string): Decision => ({
    ...result, block: code, reason: detail || reasons[code] || reasons.check
  });
  if (block === 'profile') return deny(block, reason);
  if (status === 'cancelled' || status === 'delivered' || status === 'closed') return deny(status);
  if (warehouse === 'locked' || status && ['warehouse', 'to_ship', 'prepared', 'partial', 'shipped'].includes(status))
    return deny('warehouse');
  if (status !== 'new' && status !== 'confirmed') return deny('status');
  if (bank === true) return deny('bank');
  if (block) return deny(block, reason);
  if (warehouse !== 'clear') return deny('unknownWarehouse');
  if (bank !== false) return deny('check');
  if (!result.canRepeat || !lines || !isCents(total) || total <= 0) return deny('lines');
  if (lines.length > 100) editReason ||= 'В заказе больше 100 позиций. Состав закреплён.';
  if (!isCents(paid) || !isCents(due) || paid < 0 || total - paid !== due) return deny('check');
  if (due <= 0) return deny(due < 0 ? 'extra' : 'paid');
  if (provisional || historical) {
    if (paid !== 0) return deny('check');
    return { ...result, canEdit: !editReason, reason: editReason || (provisional ?
      'Сначала уточните стоимость доставки.' : 'Для смены оплаты нужна свежая сверка.') };
  }
  return {
    ...result, canEdit: !paid && !editReason, canPay: options === undefined || options.length > 0, paid, due,
    reason: paid ? 'Часть суммы уже внесена. Изменить можно только способ оплаты остатка.' : editReason || ''
  };
}

type ArchiveEntry = {
  origin: string;
  duplicate?: string | boolean | null;
  uid?: number | null;
  statusLabel?: string;
  order?: { status?: string; posted?: boolean } | null;
  lines?: Lines;
};

// History carries a warehouse name, never the state of an allocation or a
// dispatch queue. A verified customer permits a repeat, not a document edit.
export function archive(entry: ArchiveEntry | null | undefined): Decision {
  const source = entry?.origin === 'archive' && !entry.duplicate ? entry : null;
  const order = source?.order;
  const status = entry?.statusLabel === 'Отменён' ? 'cancelled' : order?.status === 'Закрыт' ? 'closed' :
    order?.posted && order.status === 'КОбеспечению' ? 'confirmed' :
    order?.status === 'КОтгрузке' ? 'to_ship' : null;
  return decide({
    status, warehouse: 'unknown', lines: source?.lines, grouped: true,
    block: !source ? 'profile' : !source.uid ? 'unlinked' : null,
    reason: 'Покупатель не подтверждён. Для повтора выберите клиента.'
  });
}
