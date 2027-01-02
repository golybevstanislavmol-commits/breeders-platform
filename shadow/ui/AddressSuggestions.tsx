import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useQuery } from '@tanstack/react-query';
import { toHouse } from '../../src/delivery/geo.js';
import { foldAddress, roadOnly, type Suggestion } from '../addressRules.mts';
import { query } from './query';

type Input = HTMLInputElement;
type Fields = NonNullable<ReturnType<Window['checkoutAddress']>>;
type OneLine = NonNullable<ReturnType<Window['deskAddress']>>;
type Item = Suggestion & { label: string };
type Parts = { city: string; street: string };
type Adapter = {
  search(input: Input, signal: AbortSignal, parts: Parts): Promise<{ suggestions: Suggestion[]; offline?: boolean }>;
  saved?(): (Parts & { hasHouse?: unknown })[];
  offline?(value: boolean): void;
  choose?(input: Input, item: Item): void;
};
type Props = {
  input: Input; city: Input; street: Input; list: HTMLElement;
  fields: Fields | undefined; adapter: Adapter; parts: Parts;
  current(): boolean; choose(item: Item): void;
};

// Only the city and street up to the house are sent to the provider. Saved
// matches stay in this form, including when the provider is unavailable.
function options({ city, street, input, adapter, parts }: Props, suggestions: Suggestion[]) {
  const found = new Map<string, Item>();
  function add(row: Suggestion) {
    const place = toHouse(row.city), line = toHouse(row.street || '');
    const label = [place, line].filter(Boolean).join(', ');
    if (!place || (input === street && !line)) return;
    const previous = found.get(label);
    if (previous && (previous.hasHouse != null || row.hasHouse == null)) return;
    if (city.maxLength >= 0 && place.length > city.maxLength) return;
    if (street.maxLength >= 0 && line.length > street.maxLength) return;
    found.set(label, { ...row, city: place, street: line, label });
  }
  if (adapter.saved) {
    const terms = [parts.city, parts.street].join(' ').toLowerCase().split(/[, .\s]+/).filter(Boolean);
    for (const row of adapter.saved()) {
      const text = [row.city, row.street].join(' ').toLowerCase();
      // Saved rows predate hasHouse. Missing metadata must not override a
      // provider match or make an already numbered address a street prefix.
      if (terms.every(term => text.includes(term))) add({ city: row.city, street: row.street,
        ...(typeof row.hasHouse === 'boolean' && { hasHouse: row.hasHouse }) });
    }
  }
  suggestions.forEach(add);
  const rows = [...found.values()];
  return adapter.saved ? rows.slice(0, 8) : rows;
}

function AddressSuggestions(props: Props) {
  const { input, list, fields, adapter, parts, current, choose } = props;
  const id = useId();
  const [rows, setRows] = useState<Item[]>([]);
  const [empty, setEmpty] = useState(false);
  const [active, setActive] = useState(-1);
  // Use an opaque key. Neither the address nor suggestions go into the
  // shared cache. Unmounting a search cancels its in-flight request.
  const { refetch } = useQuery({
    queryKey: ['address-suggestions', id], enabled: false,
    queryFn: async ({ signal }) => {
      const result = await adapter.search(input, signal, parts).catch(() => ({ suggestions: [], offline: true }));
      if (signal.aborted || !current()) return null;
      if (result.offline != null) adapter.offline?.(result.offline);
      const choices = options(props, result.suggestions);
      setEmpty(!choices.length && !result.offline);
      setRows(choices);
      return null;
    }
  }, query);
  useEffect(() => {
    const timer = window.setTimeout(() => { if (current()) void refetch(); }, 250);
    return () => window.clearTimeout(timer);
  }, [current, refetch]);

  useLayoutEffect(() => {
    if (!current()) return;
    if (empty) {
      list.hidden = false;
      list.setAttribute('role', 'status');
      return;
    }
    if (!rows.length) return;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    function navigate(event: KeyboardEvent) {
      if (event.isComposing || !current()) return;
      if (event.key === 'Enter' && active >= 0) {
        event.preventDefault();
        choose(rows[active]!);
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        setActive(event.key === 'ArrowDown' ? (active + 1) % rows.length : active <= 0 ? rows.length - 1 : active - 1);
      }
    }
    input.addEventListener('keydown', navigate);
    return () => input.removeEventListener('keydown', navigate);
  }, [active, choose, current, empty, input, list, rows]);
  useLayoutEffect(() => {
    if (active < 0 || !current()) return;
    const option = list.children[active]!;
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }, [active, current, input, list]);

  if (empty) return <small className="dc-locality">Нет подходящих адресов. Уточните город или улицу.</small>;
  return rows.map((item, index) => {
    const view = fields?.display(item.city, item.street || '');
    return <div key={item.label} role="option" id={list.id + '-' + index} aria-selected={active === index}
      onMouseDown={event => event.preventDefault()} onClick={() => { if (current()) choose(item); }}>
      {view ? [view.place, view.houseOnly ? 'дом ' + view.line : view.line].filter(Boolean).join(', ') : item.label}
      {view?.context && <small>{view.context}</small>}
    </div>;
  });
}

// Keep the original form controls for the address book, autofill and
// full-line parser. V2 always supplies a same-origin, role-specific adapter.
export function suggestions(city: Input, street: Input, refresh: () => void, fields: Fields | undefined,
  oneLine: OneLine | undefined, adapter: Adapter) {
  const list = document.createElement('div');
  list.className = 'dc-suggestions ll-enter';
  list.id = 'dc-address-suggestions';
  list.hidden = true;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Варианты адреса');
  const root = createRoot(list);
  const events = new AbortController();
  const inputs = oneLine ? [city, street, oneLine.input] : [city, street];
  let beforeEdit: Parts | undefined;
  let serial = 0;
  let open: { input: Input; initial: string } | undefined;
  function close() {
    if (!open) return;
    open = undefined;
    serial++;
    list.hidden = true;
    list.setAttribute('role', 'listbox');
    root.render(null);
    for (const input of inputs) {
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    }
  }
  function text(input: Input) {
    const value = toHouse(input.value);
    if (input !== street) return value;
    return value.length >= 2 || /^\d$/.test(value)
      ? [toHouse(fields?.read().city || city.value), value].filter(Boolean).join(', ') : '';
  }
  function choose(input: Input, item: Item) {
    close();
    if (adapter.choose) return adapter.choose(input, item);
    if (input === oneLine?.input) return oneLine.choose(item);
    const prior = beforeEdit;
    // Choosing a city for the first time can complete an existing street.
    // Moving to a different locality must not carry over the previous house.
    const moved = prior?.city && foldAddress(prior.city) !== foldAddress(item.city);
    const line = item.street || (input === city && !moved ? prior?.street ?? street.value : '');
    if (oneLine && prior?.street && (moved || foldAddress(prior.street) !== foldAddress(line))) {
      for (const name of ['flat', 'entrance', 'floor', 'intercom']) {
        const detail = input.form?.elements.namedItem(name);
        if (detail instanceof HTMLInputElement) detail.value = '';
      }
    }
    if (fields) fields.load(item.city, line);
    else { city.value = item.city; street.value = line; }
    beforeEdit = fields?.read();
    for (const field of [city, street]) if (field.value) field.classList.remove('invalid');
    refresh();
  }
  function search(input: Input) {
    if (document.activeElement !== input) return;
    const initial = text(input);
    // Autofill can commit with just change, or with input and change in
    // succession. Keep the first request and its keyboard selection alive.
    if (open?.input === input && open.initial === initial) return;
    close();
    if (initial.length < 2) return;
    input.closest('label')?.after(list);
    const full = input === oneLine?.input;
    const parts = {
      city: full && !roadOnly(initial, true) ? '' : toHouse(fields?.read().city ?? city.value),
      street: full ? initial : input === city ? '' : toHouse(street.value)
    };
    const revision = ++serial;
    open = { input, initial };
    const current = () => revision === serial && input.isConnected && document.activeElement === input && text(input) === initial;
    root.render(<AddressSuggestions key={revision} {...{ city, street, input, list, fields, adapter, current, parts }}
      choose={item => choose(input, item)} />);
  }
  const { signal } = events;
  for (const input of inputs) {
    if (input !== oneLine?.input) input.addEventListener('focus', () => {
      beforeEdit = fields?.read() ?? { city: city.value.trim(), street: street.value.trim() };
    }, { signal });
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-expanded', 'false');
    input.autocomplete = 'off';
    input.addEventListener('blur', close, { signal });
    input.addEventListener('keydown', e => { if (!e.isComposing && e.key === 'Escape') close(); }, { signal });
    // Android may keep the word in composition while waiting for a choice.
    // Debounce the lookup as usual, without committing the text or handling Enter.
    input.addEventListener('input', () => search(input), { signal });
    input.addEventListener('change', () => search(input), { signal });
    input.addEventListener('compositionend', () => search(input), { signal });
  }
  // A non-empty paste field always represents an unconfirmed address.
  // Reopen it after blur or hydration, without looking up saved addresses.
  if (oneLine) {
    oneLine.input.addEventListener('focus', () => search(oneLine.input), { signal });
    search(oneLine.input);
  }
  return Object.assign(close, { dispose() {
    events.abort();
    close();
    root.unmount();
    list.remove();
  } });
}
