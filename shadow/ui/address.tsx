import { createRef, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { display } from '../../public/checkoutAddress.js';
import { parse, selectedAddress, type Suggestion } from '../../public/deskAddress.js';
import { enter } from './motion';

type Form = HTMLFormElement;
type Change = () => void;
const field = (form: Form, key: string) => form.elements.namedItem(key) as HTMLInputElement | null;
type Full = { city: string; street: string };
type Fields = {
  read(): Full; load(city?: string, street?: string): void;
  display: typeof display;
};
type Elements = { city: HTMLInputElement; street: HTMLInputElement; hint: HTMLElement; normal: string };

function describe(city: string, street: string) {
  const full = { city: city.trim(), street: street.trim() };
  return { full, shown: display(full.city, full.street) };
}

// Compact city and street labels are for display only. Quotes and both native
// POST and FormData submissions need the original spelling and district.
function Locality({ form, elements, ref }: { form: Form; elements: Elements; ref: Ref<Fields> }) {
  const { city, street, hint, normal } = elements;
  const [value, setValue] = useState(() => describe(city.value, street.value));
  const current = useRef(value);
  function read() {
    const { full, shown } = current.current;
    return {
      city: (city.value === shown.place ? full.city : city.value).trim(),
      street: (street.value === shown.line ? full.street : street.value).trim()
    };
  }
  function load(place = city.value, line = street.value) {
    const next = describe(place, line);
    city.value = next.shown.place;
    street.value = next.shown.line;
    setValue(current.current = next);
  }
  useImperativeHandle(ref, () => ({ load, read, display }), [elements]);
  useLayoutEffect(() => {
    const { shown } = current.current;
    city.value = shown.place;
    street.value = shown.line;
    city.after(hint);
    const described = city.getAttribute('aria-describedby');
    city.setAttribute('aria-describedby', [described, hint.id].filter(Boolean).join(' '));
    const events = new AbortController();
    const { signal } = events;
    function edit() {
      const { shown } = current.current;
      if (city.value === shown.place && street.value === shown.line) return;
      // A manual edit drops only the old context of the edited field.
      const next = {
        full: read(),
        shown: {
          place: city.value, line: street.value, context: city.value === shown.place ? shown.context : '',
          houseOnly: display('', street.value.trim()).houseOnly
        }
      };
      setValue(current.current = next);
    }
    for (const input of [city, street]) {
      input.addEventListener('input', edit, { signal });
      input.addEventListener('change', edit, { signal });
    }
    form.addEventListener('formdata', ({ formData }) => {
      const address = read();
      for (const k of ['city', 'street'] as const) if (formData.has(k)) formData.set(k, address[k]);
    }, { signal });
    return () => {
      events.abort();
      hint.remove();
      if (described) city.setAttribute('aria-describedby', described);
      else city.removeAttribute('aria-describedby');
    };
  }, [form, elements, city, street, hint]);
  const { houseOnly, context } = value.shown;
  useLayoutEffect(() => { hint.hidden = !context; }, [context, hint]);
  return <>
    {houseOnly ? (normal.endsWith('*') ? 'Дом*' : 'Дом') : normal}
    {createPortal(context, hint)}
  </>;
}

function checkoutAddress(form: Form) {
  const city = field(form, 'city'), street = field(form, 'street');
  const title = form.querySelector<HTMLElement>('[data-street-title]');
  if (!city || !street || !title) return;
  const hint = form.ownerDocument.createElement('small');
  hint.id = hint.className = 'dc-locality';
  const elements = { city, street, hint, normal: title.textContent };
  const ref = createRef<Fields>();
  const root = createRoot(title);
  flushSync(() => root.render(<Locality form={form} elements={elements} ref={ref}/>));
  return { ...ref.current!, dispose: () => root.unmount() };
}

type OneLine = { input: HTMLInputElement; choose(item: Suggestion): void; clear(): void };
type Paste = {
  form: Form; ref: Ref<OneLine>; maxLength: number; placeholder: string; style: string;
  fields: Fields | undefined | null; refresh: Change;
};

function validatePaste(el: HTMLInputElement) {
  el.setCustomValidity(el.value.trim() ? 'Нажмите «Разобрать» или очистите строку.' : '');
}

function AddressLine({ form, maxLength, placeholder, fields, refresh, style, ref }: Paste) {
  const input = useRef<HTMLInputElement>(null);
  const note = useRef<HTMLElement>(null);
  const [message, setMessage] = useState('');
  function clear() {
    const box = input.current!;
    box.value = '';
    box.setCustomValidity('');
    box.dispatchEvent(new Event('change'));
    setMessage('');
  }
  function apply(row: ReturnType<typeof selectedAddress>) {
    const box = input.current!;
    if (row && 'prefix' in row) {
      const text = 'Допишите адрес до номера дома.';
      box.value = row.prefix + row.tail;
      box.setCustomValidity(text);
      setMessage(text);
      box.focus();
      box.setSelectionRange(row.prefix.length, row.prefix.length);
      return;
    }
    if (!row || Object.entries(row).some(([key, value]) => {
      const el = field(form, key);
      return !el || (el.maxLength >= 0 && value.length > el.maxLength);
    })) {
      setMessage('Проверьте населённый пункт, улицу и дом. Разделите части адреса запятыми.');
      box.focus();
      return;
    }
    for (const [key, value] of Object.entries(row)) field(form, key)!.value = value;
    const extra = field(form, 'addr_note');
    if (extra) extra.value = '';
    fields?.load(row.city, row.street);
    clear();
    setMessage('Проверьте адрес — ' + row.city + ', ' + row.street);
    field(form, 'street')!.dispatchEvent(new Event('change', { bubbles: true }));
    refresh();
  }
  useImperativeHandle(ref, () => ({
    input: input.current!, clear,
    choose(item) { apply(selectedAddress(input.current!.value, item)); }
  }), [form, fields, refresh]);
  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    const reset = () => setMessage('');
    for (const key of ['city', 'street']) field(form, key)?.addEventListener('input', reset, { signal });
    input.current!.addEventListener('change', () => { if (!input.current?.value) reset(); }, { signal });
    return () => events.abort();
  }, [form]);
  useLayoutEffect(() => { if (message) enter(note.current); }, [message]);
  return <>
    <div className="df-address-paste">
      <label>Адрес одной строкой<input id="df-full-address" ref={input}
        maxLength={maxLength} autoComplete="off" placeholder={placeholder}
        aria-describedby="df-address-result" onInput={e => {
          validatePaste(e.currentTarget);
          setMessage('');
        }} onKeyDownCapture={e => {
          if (e.key !== 'Enter' || e.nativeEvent.isComposing || e.currentTarget.hasAttribute('aria-activedescendant')) return;
          e.preventDefault();
          apply(parse(e.currentTarget.value));
        }} /></label>
      <button type="button" id="df-parse-address" className={style} onClick={() => apply(parse(input.current!.value))}>
        Разобрать
      </button>
    </div>
    <small role="status" ref={note} id="df-address-result">{message}</small>
  </>;
}

function deskAddress(form: Form, fields: Fields | undefined | null, refresh: Change) {
  const previous = form.querySelector<HTMLInputElement>('#df-full-address');
  const paste = previous?.closest('.df-address-paste');
  const result = form.querySelector('#df-address-result');
  const button = form.querySelector<HTMLButtonElement>('#df-parse-address');
  if (!previous || !paste || !button || !result) return;
  const focused = form.ownerDocument.activeElement === previous;
  const host = form.ownerDocument.createElement('div');
  paste.replaceWith(host);
  result.remove();
  const root = createRoot(host);
  const ref = createRef<OneLine>();
  const { maxLength, placeholder } = previous;
  flushSync(() => root.render(<AddressLine {...{ form, fields, refresh, maxLength, placeholder, ref, style: button.className }}/>));
  const line = ref.current!;
  // A restored draft must not become the default address on form reset.
  line.input.value = previous.value;
  validatePaste(line.input);
  if (focused) {
    line.input.focus({ preventScroll: true });
    line.input.setSelectionRange(previous.selectionStart, previous.selectionEnd);
  }
  return { ...line, parse, selectedAddress, dispose: () => root.unmount() };
}

declare global {
  interface Window {
    checkoutAddress: typeof checkoutAddress;
    deskAddress: typeof deskAddress;
  }
}
Object.assign(window, { checkoutAddress, deskAddress });
