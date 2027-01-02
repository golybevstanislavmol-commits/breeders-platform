import { createRef, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot, hydrateRoot } from 'react-dom/client';
import { AddressPaste } from './AddressPaste';
import { display, parse, selectedAddress, type Suggestion } from '../addressRules.mts';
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

type OneLine = {
  input: HTMLInputElement;
  choose(item: Suggestion): void;
  clear(): void;
  offline(value: boolean): void;
};
type Paste = {
  form: Form; ref: Ref<OneLine>;
  fields: Fields | undefined | null; refresh: Change;
};

function validatePaste(el: HTMLInputElement) {
  el.setCustomValidity(el.value.trim() ? 'Выберите адрес из подсказок или заполните поля ниже.' : '');
}

function AddressLine({ form, fields, refresh, ref }: Paste) {
  const input = useRef<HTMLInputElement>(null);
  const note = useRef<HTMLElement>(null);
  const [message, setMessage] = useState('');
  const [offline, setOffline] = useState(false);
  function clear() {
    const box = input.current!;
    box.value = '';
    box.setCustomValidity('');
    box.dispatchEvent(new Event('change'));
    setMessage('');
    setOffline(false);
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
    fields?.load(row.city, row.street);
    clear();
    setMessage('Проверьте адрес — ' + row.city + ', ' + row.street);
    field(form, 'street')!.dispatchEvent(new Event('change', { bubbles: true }));
    refresh();
  }
  useImperativeHandle(ref, () => ({
    input: input.current!, clear, offline: setOffline,
    choose(item) { apply(selectedAddress(input.current!.value, item)); }
  }), [form, fields, refresh]);
  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    const reset = () => setMessage('');
    const manual = (event: Event) => {
      if (input.current?.value) clear();
      else if (event.type === 'input') reset();
    };
    for (const key of ['city', 'street']) {
      field(form, key)?.addEventListener('input', manual, { signal });
      field(form, key)?.addEventListener('change', manual, { signal });
    }
    // The browser can autofill a new address without an input event. Do
    // not allow the previous street to be submitted until the user chooses
    // a suggestion, confirms with Enter or edits the separate fields.
    const box = input.current!;
    const validate = () => {
      validatePaste(box);
      reset();
    };
    box.addEventListener('input', validate, { signal });
    box.addEventListener('change', validate, { signal });
    box.addEventListener('focus', () => validatePaste(box), { signal });
    return () => events.abort();
  }, [form]);
  useLayoutEffect(() => { if (message) enter(note.current); }, [message]);
  return <AddressPaste {...{ message, note, offline }} input={{
    ref: input,
    onKeyDownCapture(event) {
      if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.currentTarget.hasAttribute('aria-activedescendant')) return;
      event.preventDefault();
      apply(parse(event.currentTarget.value));
    }
  }} />;
}

function deskAddress(form: Form, fields: Fields | undefined | null, refresh: Change) {
  const host = form.querySelector<HTMLElement>('[data-address-line]');
  if (!host) return;
  const ref = createRef<OneLine>();
  // Finish before the suggestions controller attaches ARIA attributes.
  const root = flushSync(() => hydrateRoot(host, <AddressLine {...{ form, fields, refresh, ref }} />));
  const line = ref.current!;
  validatePaste(line.input);
  return { ...line, parse, selectedAddress, dispose: () => root.unmount() };
}

declare global {
  interface Window {
    checkoutAddress: typeof checkoutAddress;
    deskAddress: typeof deskAddress;
  }
}
Object.assign(window, { checkoutAddress, deskAddress });
