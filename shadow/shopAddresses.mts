import { profilePages } from './profilePages.mts';
import { randomUUID } from 'node:crypto';
import { ADDR_FIELDS } from '../src/checkoutFields.js';
import labels from '../src/services/clientLabels.js';
import type { DeliveryAddress } from './addressRules.mts';
import type { BookAddress } from './addressMerge.mts';

export type SavedAddress = BookAddress & { id: string };
export type AddressBook = { addresses?: SavedAddress[]; addressVersion?: string };
type Field = keyof Omit<BookAddress, 'id'>;
type Values = Partial<Record<Field, unknown>>;
type Form = Values & {
  id?: string | null | undefined; action?: string; addressVersion?: string; primary?: string;
};
type Checkout = Values & {
  addr?: string; addr_edit?: string; addr_label?: string; addr_note?: string;
  addressVersion?: string; who?: string;
};
type Destination =
  | { error: string; stale?: true }
  | { address: SavedAddress }
  | { address: BookAddress; save: true; id: string | null };
type Result = { to?: string; error?: string; form?: Form; remove?: SavedAddress };

const path = profilePages.addresses;
const deliveryFields = ADDR_FIELDS as [keyof DeliveryAddress, string, number][];
const fields: [Field, string, number][] = [
  ...deliveryFields, ['note', 'Комментарий к адресу', 300]
];
const limit = 100;
const required = (k: Field) => k === 'city' || k === 'street';
const clean = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const invalid = /[<>\x00-\x1f]/;

export function readAddressLabel(value: unknown): string | null {
  const label = clean(value);
  return label.length <= 40 && !invalid.test(label) ? label : null;
}

// The first (newest) delivery wins, including an intentionally empty door
// code. The SQL match and both books use the same five address fields.
export const addressParts = Object.freeze(deliveryFields.map(([key]) => key).filter(key => key !== 'intercom'));
type DestinationParts = Partial<Record<typeof addressParts[number], unknown>>;
export function addressKey(a: DestinationParts): string {
  return JSON.stringify(addressParts.map(k => labels.searchKey(String(a[k] ?? ''))));
}
export function uniqueAddresses<T extends DestinationParts>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  return items.filter(a => {
    const key = addressKey(a);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function read(values: Values, legacy = false): BookAddress | null {
  const label = readAddressLabel(values.label);
  if (label === null) return null;
  const result: BookAddress = { label, city: '', street: '', flat: '', entrance: '', floor: '', intercom: '', note: '' };
  for (const [k, , max] of fields) {
    const raw = clean(values[k]);
    // Native form submissions use CRLF for a single textarea line break.
    const value = k === 'note' ? raw.replace(/\r\n?/g, '\n') : raw;
    if (required(k) && !value && !(legacy && k === 'city') || value.length > max) return null;
    if (invalid.test(k === 'note' ? value.replaceAll('\n', '') : value)) return null;
    result[k] = value;
  }
  return result;
}

// The first item is the default. An empty book is authoritative too.
export function replace<T extends AddressBook>(personal: T, addresses: readonly SavedAddress[]): asserts personal is T & Required<AddressBook> {
  // V1 also stored single-line addresses without a city. Keep them editable,
  // never use them to calculate delivery before the customer fills in the city.
  personal.addresses = [...addresses.filter(a => a.city), ...addresses.filter(a => !a.city)];
  personal.addressVersion = randomUUID();
}
export function seed(personal: AddressBook & Values, imported: readonly Values[] = [], preview = false) {
  if (personal.addresses) return;
  const list = imported.map(a => read(a, true)).filter(a => a !== null);
  // The old two-field profile could be a truncated copy of a full address.
  // Never guess an apartment when there are several at the same street.
  const old = !preview && read(personal, true);
  if (old) {
    const atHouse = (a: BookAddress) => addressKey({ city: a.city, street: a.street });
    const house = atHouse(old);
    const matches = list.filter(a => atHouse(a) === house);
    if (matches.length === 0) list.unshift(old);
    else if (matches.length === 1) list.unshift(matches[0]!);
  }
  replace(personal, uniqueAddresses(list).map(a => ({ ...a, id: randomUUID() })));
  delete personal.street;
}

// Keep the address-book operation separate from the delivery calculator.
// An unedited selection always uses the buyer's stored fields.
export function checkout(personal: AddressBook | null | undefined, b: Checkout, version?: string): Destination {
  const list = personal?.addresses || [];
  const id = b.addr && b.addr !== 'new' ? b.addr : null;
  const current = id && list.find(a => a.id === id);
  if (id && (!current || !version || version !== personal?.addressVersion || version !== b.addressVersion))
    return { stale: true, error: 'Список адресов изменился. Проверьте адрес доставки перед оформлением.' };
  if (current && b.addr_edit !== '1') {
    if (!current.city) return { error: 'Уточните населённый пункт в адресе доставки.' };
    return { address: current };
  }
  const address = read({ ...b, label: b.addr_label, note: b.addr_note });
  if (!address) return { error: 'Проверьте поля адреса. Укажите населённый пункт, улицу и дом.' };
  const key = addressKey(address);
  const duplicate = list.find(a => a.id !== id && addressKey(a) === key);
  if (duplicate && id && b.who !== 'other')
    return { error: 'Такой адрес уже есть. Выберите его в списке или отмените изменения.' };
  // Explicit new-address entry at an existing destination must not create
  // another row or erase the existing label when the title was left blank.
  if (duplicate && b.addr === 'new' && version === b.addressVersion) {
    address.label = address.label || duplicate.label;
    return { address, save: true, id: duplicate.id };
  }
  return { address, save: true, id };
}

// Commit only after the order succeeds. The profile and checkout share the
// same duplicate, ownership and version checks, including after an await.
export function remember(personal: AddressBook | null | undefined, version: string | undefined, values: Values, id?: string | null) {
  if (!personal?.addresses || !version || personal.addressVersion !== version) return false;
  return !!update(personal, { ...values, id, addressVersion: version, action: id ? 'address-save' : 'address-create' }).to;
}

export function update(personal: AddressBook, b: Form): Result {
  if (b.action === 'address-cancel') return { to: path };
  const list = personal.addresses;
  const stale = { error: 'Список адресов изменился. Проверьте актуальные данные и повторите действие.' };
  if (!list || !b.addressVersion || b.addressVersion !== personal.addressVersion) return stale;
  const current = list.find(a => a.id === b.id);
  const creating = b.action === 'address-create';
  if (creating) {
    if (b.id) return stale;
    if (list.length >= limit) return { error: 'В книге уже 100 адресов. Удалите один из них, чтобы добавить новый.' };
  } else {
    if (!current) return stale;
    switch (b.action) {
      case 'address-edit': return { form: current };
      case 'address-confirm': return { remove: current };
      case 'address-delete':
        replace(personal, list.filter(a => a !== current));
        return { to: path };
      case 'address-primary':
        if (!current.city) return { form: current, error: 'Укажите населённый пункт.' };
        replace(personal, [current, ...list.filter(a => a !== current)]);
        return { to: path };
      case 'address-save': break;
      default: return stale;
    }
  }

  const parsed = read(b);
  if (!parsed) return { form: b, error: 'Проверьте длину полей. Укажите населённый пункт, улицу и дом.' };
  const key = addressKey(parsed);
  if (list.some(a => a !== current && addressKey(a) === key))
    return { form: b, error: 'Такой адрес уже есть. Выберите его в списке, чтобы изменить.' };
  const item: SavedAddress = { ...parsed, id: current?.id || randomUUID() };
  const next = creating ? [...list, item] : list.map(a => a === current ? item : a);
  replace(personal, b.primary === '1' ? [item, ...next.filter(a => a !== item)] : next);
  return { to: path };
}

export function sectionProps(profile: { personal: Required<AddressBook>; token: string }, { form, remove, error }: Result = {}) {
  const { addresses: list, addressVersion } = profile.personal;
  return {
    path, token: profile.token, addressVersion, list, form, remove, error,
    canAdd: list.length < limit, fields: deliveryFields
  };
}
