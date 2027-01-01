import type { Product } from './ProductInfo';
import type { Line } from './OrderLines';

export type Lot = { key: string; label: string; packs: number };
export type Role = 'breeder' | 'owner';
export type DeskProduct = Product & { discountRates?: Record<Role, number> };
export type OrderLine = Line & {
  p: DeskProduct | null;
  seriesChoice?: Lot[] | null;
  agreedPrice?: number;
  discountPercent?: number;
  before?: number;
};
// A row without a current product has its own key and can only be removed.
export type Cart = Map<number | symbol, OrderLine>;
export type Buyer = {
  subject: string; phone?: string; name?: string; city?: string; kind?: string;
  stopped?: boolean; pending?: boolean; guest?: boolean; firstOrder?: boolean;
  kennel?: string; kennelNames?: string[]; hasAddresses?: boolean;
  addresses?: unknown[]; alternatePhone?: boolean;
};
export type ProductChange = Pick<DeskProduct, 'id' | 'discountRates'> & { price: number | null };
type Failure = {
  error?: string; productChange?: ProductChange; phoneConflict?: boolean;
  seriesNotice?: { productId: number; message: string }; lockLost?: boolean; invalidDraft?: boolean;
};
export type RequestDesk = <T>(url: string, options: RequestInit) => Promise<T>;
export type Desk = ReturnType<typeof controls> & {
  form: HTMLFormElement; request: RequestDesk; signal: AbortSignal;
};
export const money = (n: number) => n.toLocaleString('ru-RU', {
  minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2
}) + ' ₽';
export const searchError = (e: unknown) => e instanceof TypeError || !(e instanceof Error)
  ? 'Проверьте соединение и повторите поиск.' : e.message;

export function controls(form: HTMLFormElement) {
  const el = <T extends HTMLElement = HTMLElement>(id: string) => form.querySelector<T>('#df-' + id)!;
  // method may be a radio group. Only its value is read by the desk.
  function field(name: 'method'): HTMLInputElement | RadioNodeList;
  function field(name: 'orderWarehouse' | 'kind'): HTMLSelectElement;
  function field(name: string): HTMLInputElement;
  function field(name: string) {
    return form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | RadioNodeList;
  }
  function show(id: string, visible: boolean) {
    const node = el(id);
    if (!node) return;
    node.hidden = !visible;
    if (node instanceof HTMLFieldSetElement) node.disabled = !visible;
  }
  function error(message: string, target?: HTMLInputElement) {
    el('error').textContent = message;
    show('error', !!message);
    if (!target) return;
    target.setCustomValidity(message);
    target.reportValidity();
    target.setCustomValidity('');
  }
  return { el, field, show, error };
}

export class DeskError extends Error {
  status: number;
  productChange: Failure['productChange'];
  seriesNotice: Failure['seriesNotice'];
  phoneConflict: boolean;
  lockLost: boolean;
  invalidDraft: boolean;
  constructor(status: number, data: Failure) {
    super(data.error || 'Запрос не выполнен.');
    this.status = status;
    this.productChange = data.productChange;
    this.seriesNotice = data.seriesNotice;
    this.phoneConflict = !!data.phoneConflict;
    this.lockLost = !!data.lockLost;
    this.invalidDraft = !!data.invalidDraft;
  }
}

// Transport only. Queries and mutations own cancellation, caching and retries.
export function transport(base: string, accessLost: (status: number) => void): RequestDesk {
  return async <T>(path: string, options: RequestInit): Promise<T> => {
    const response = await fetch(base + path, { ...options, headers: { Accept: 'application/json' } });
    options.signal?.throwIfAborted();
    if (response.redirected || [401, 403, 404].includes(response.status)) {
      accessLost(response.redirected ? 401 : response.status);
      throw Error('Форма недоступна.');
    }
    const data: T & Failure = await response.json();
    options.signal?.throwIfAborted();
    if (data.error || !response.ok) throw new DeskError(response.status, data);
    return data;
  };
}
