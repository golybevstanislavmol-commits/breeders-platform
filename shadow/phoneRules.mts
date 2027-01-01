// The server and the phone fields use this same parser. Never truncate an
// overlong paste into another customer's valid number.
export type Phone = { display: string; number: string | null; error?: string };

export const digits = (s: string) => s.replace(/\D/g, '');
const compact = (s: string) => s.replace(/[\s().\p{Pd}\u2212\u00ad\u200b-\u200f\u2060]/gu, '');
const hasAreaCode = (s: string) => /^\s*\(\d{3,5}\)/.test(s);

// Search only. Preserve a literal fragment beginning with 8, and also
// try the domestic trunk prefix at the start of a Russian phone number.
export function phoneSearch(value: string) {
  const raw = compact(value);
  const fragment = /^\+?\d+$/.test(raw) ? digits(raw) : '';
  const prefix = /^8\d{3,9}$/.test(raw) && !hasAreaCode(value) ? '7' + raw.slice(1) : null;
  const searchable = fragment.length >= 4;
  const matches = (phone: string) => searchable && (phone.includes(fragment) ||
    (prefix !== null && (phone.startsWith('+' + prefix) || phone.startsWith(prefix))));
  return { fragment, prefix, searchable, matches };
}

export function parse(value: unknown, recipient = false): Phone | null {
  if (typeof value !== 'string' || value.length > 80) return null;
  const raw = compact(value);
  if (!raw || raw === '+') return {display:raw, number:null};
  if (!/^\+?\d+$/.test(raw)) return null;
  // The delivery form also supports international recipients. They must
  // use an explicit country code so an extra digit cannot change countries.
  if (raw.startsWith('+') && !raw.startsWith('+7')) {
    // Keep an unsupported prefix visible while typing. Dropping the 3
    // from +375… would turn the remaining keystrokes into a different +7.
    if (!recipient || raw.startsWith('+0')) {
      if (raw.length !== 2) return null;
      return {display:raw, number:null, error:recipient ? 'Проверьте код страны.' : 'Для покупателя укажите номер с кодом +7.'};
    }
    if (raw.length > 16) return null;
    return {display:raw, number:raw.length >= 12 ? raw : null};
  }
  // In a pasted (812) … the eight belongs to the area code. A bare
  // initial 8, on the other hand, is the domestic dialling prefix.
  const local = hasAreaCode(value) ? raw : raw.replace(/^(?:\+7|[78])/, '');
  if (local.length > 10) return null;
  let display = '+7';
  if (local) display += ' (' + local.slice(0,3);
  if (local.length > 3) display += ') ' + local.slice(3,6);
  if (local.length > 6) display += '-' + local.slice(6,8);
  if (local.length > 8) display += '-' + local.slice(8);
  return {display, number:local.length === 10 ? '+7'+local : null};
}
export const normalize = (value: unknown, recipient = false) => parse(value, recipient)?.number || null;

// A short number in a search box may be an order ID or part of a
// contact. Leave it alone until it's clearly a telephone number.
export function freeText(value: string, mode: string) {
  if (mode === 'login') return /^\s*\p{L}/u.test(value);
  if (mode !== 'search') return false;
  if (!/^[+\d\s().\p{Pd}\u2212\u00ad\u200b-\u200f\u2060]+$/u.test(value)) return true;
  if (/^\s*\+7/.test(value)) return false;
  if (/^\s*\+/.test(value)) return true;
  const d = digits(value);
  return d.length < 10 || (d.length === 10 && /^[78]/.test(d) && !/^\s*\(/.test(value));
}
