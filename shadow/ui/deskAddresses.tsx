import { useId, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { query } from './query';
import { enter } from './motion';
import type { Desk, Buyer } from './deskTypes';

type Values = Record<string, string>;
type Address = Values & { city: string; street: string };
type Choice = { city: string; street: string; hasHouse: boolean };
type Props = {
  desk: Desk; subject: string; current: Values;
  receive(rows: Address[]): void;
  choose(address: Address): void;
};
const matches = (row: Address, values: Values) =>
  Object.entries(values).every(([key, value]) => value === (row[key] || ''));

function AddressList({ items, current, choose }: Pick<Props, 'current' | 'choose'> & { items: Address[] }) {
  // Show the saved address on repeat/edit. Do not reorder buttons while editing.
  const [rows] = useState(() => {
    const initial = items.slice();
    const index = initial.findIndex(row => matches(row, current));
    if (index > 1) initial.unshift(...initial.splice(index, 1));
    return initial;
  });
  const buttons = rows.map((row, index) => {
    const { city, street, flat, entrance, floor, label, day } = row;
    const selected = matches(row, current);
    const details = [label, entrance && 'подъезд ' + entrance, floor && 'этаж ' + floor,
      day && 'Заказ от ' + day].filter(Boolean).join(' · ');
    return <button type="button" className="df-address" key={index}
      aria-current={selected} onClick={() => choose(row)}>
      <span className="df-info">
        <b>{[city, street, flat && 'кв. ' + flat].filter(Boolean).join(', ')}</b>
        {details && <small>{details}</small>}
      </span>
      <span className="df-address-action">{selected ? 'Выбран' : 'Подставить'}</span>
    </button>;
  });
  return <>{buttons.slice(0, 2)}
    {buttons.length > 2 && <details>
      <summary>Другие адреса · {buttons.length - 2}</summary>{buttons.slice(2)}
    </details>}
  </>;
}

function SavedAddresses({ desk, subject, receive, current, choose }: Props) {
  const id = useId();
  const [items, setItems] = useState<Address[]>([]);
  const { isFetching, isError, refetch } = useQuery({
    queryKey: ['desk-addresses', id],
    queryFn: async ({ signal }) => {
      const body = new URLSearchParams({ token: desk.field('token').value, subject });
      const result = await desk.request<{ items: Address[] }>('/addresses', { signal, method: 'POST', body });
      // Keep private fields out of the shared query cache.
      if (!signal.aborted) setItems(result.items);
      return null;
    }
  }, query);
  useLayoutEffect(() => {
    receive(items);
    desk.show('addresses', isFetching || isError || !!items.length);
    if (items.length) enter(desk.el('address-list'));
    return () => { receive([]); desk.show('addresses', false); };
  }, [desk, isFetching, isError, items, receive]);
  if (isFetching) return <>Загружаем адреса…</>;
  if (isError) return <>
    <small className="df-warning">Не удалось загрузить адреса. Можно ввести адрес вручную.</small>
    <button type="button" className="df-link" onClick={() => void refetch()}>Повторить</button>
  </>;
  return items.length ? <AddressList {...{ items, current, choose }}/> : null;
}

export function deskAddresses(desk: Desk, totals: () => void) {
  const { form, field, el, error, request, signal } = desk;
  const inputs = [...form.querySelectorAll<HTMLInputElement>('.df-addr input')];
  const list = el('address-list');
  const root = list && createRoot(list);
  const fields = window.checkoutAddress?.(form);
  function refresh() { error(''); totals(); }
  const oneLine = window.deskAddress?.(form, fields, refresh);
  let rows: Address[] = [];
  const receive = (items: Address[]) => { rows = items; };
  let subject = '', revision = 0;
  const drafts = new Map<string, { phone: string; values: Values }>();
  let owner: { subject: string; phone: string } | undefined;
  const ownDelivery = () => field('method').value === 'courier' && !field('who')?.checked;
  const status = document.createElement('small');
  status.setAttribute('role', 'status');
  status.hidden = true;
  if (oneLine && window.deliveryAddress) {
    el('address-result').after(status);
    const { suggestions, toHouse } = window.deliveryAddress;
    const city = field('city'), street = field('street');
    const dispose = suggestions(city, street, refresh, fields, oneLine, {
      async search(input, signal) {
        const parts = input === oneLine.input ? { city: '', street: toHouse(input.value) }
          : { city: toHouse(fields?.read().city ?? city.value), street: input === city ? '' : toHouse(street.value) };
        const body = new URLSearchParams({ ...parts, token: field('token').value });
        const found = new Map<string, Choice & { label: string }>();
        function add(row: Choice) {
          const city = toHouse(row.city), street = toHouse(row.street);
          const label = [city, street].filter(Boolean).join(', ');
          if (city && !found.has(label)) found.set(label, { city, street, label, hasHouse: row.hasHouse });
        }
        const terms = [parts.city, parts.street].join(' ').toLowerCase().split(/[, .\s]+/).filter(Boolean);
        for (const row of rows) {
          const text = [row.city, row.street].join(' ').toLowerCase();
          if (terms.every(term => text.includes(term))) add({ city: row.city, street: row.street, hasHouse: !!row.hasHouse });
        }
        try {
          const data = await request<{ choices: Choice[]; offline?: boolean }>('/addresses/suggest', { method: 'POST', body, signal });
          if (!signal.aborted && data.offline != null) offline(data.offline);
          data.choices.forEach(add);
        } catch { if (!signal.aborted) offline(true); }
        return { suggestions: [...found.values()].slice(0, 8) };
      }
    });
    signal.addEventListener('abort', () => dispose.dispose(), { once: true });
  }
  function offline(value: boolean) {
    status.hidden = !value;
    status.textContent = value ? 'Яндекс временно недоступен. Можно выбрать адрес клиента или ввести его вручную.' : '';
  }
  function read(trim: boolean) {
    const full = fields?.read();
    return Object.fromEntries(inputs.map(input => {
      const name = input.name;
      const value = name === 'city' || name === 'street' ? full?.[name] : undefined;
      return [name, value ?? (trim ? input.value.trim() : input.value)];
    }));
  }
  function fill(values: Values) {
    for (const input of inputs) input.value = values[input.name] || '';
    if (field('addr_note')) field('addr_note').value = '';
    fields?.load();
  }
  function choose(address: Address) {
    oneLine?.clear();
    offline(false);
    if (matches(address, read(true))) return;
    fill(address);
    refresh();
  }
  function mark() {
    if (!root) return;
    root.render(subject ? <SavedAddresses key={revision} {...{ desk, subject, receive, choose }} current={read(true)}/> : null);
  }
  function select(buyer: Buyer | null) {
    subject = buyer && !buyer.stopped && !buyer.pending && buyer.subject !== 'new' ? buyer.subject : '';
    revision++;
    const draft = drafts.get(buyer?.subject || '');
    drafts.delete(buyer?.subject || '');
    const phone = window.deskPhone.normalize(buyer?.phone);
    owner = subject && phone && el('change') && inputs.length ? { subject, phone } : undefined;
    // A manager may already have entered an address before selecting the customer.
    if (owner && draft?.phone === phone && ownDelivery() && !oneLine?.input.value && !inputs.some(n => n.value)) {
      fill(draft.values);
    }
    if (field('city') && !field('city').value) {
      field('city').value = buyer?.city || '';
      fields?.load();
    }
    flushSync(mark);
  }
  function remember() {
    // Private to this form and this contact. Never restore someone else's recipient or notes.
    if (owner && ownDelivery()) drafts.set(owner.subject, { phone: owner.phone, values: read(false) });
    oneLine?.clear();
    offline(false);
  }
  signal.addEventListener('abort', () => { drafts.clear(); root?.unmount(); fields?.dispose(); oneLine?.dispose(); });
  return { fields, oneLine, select, remember, mark, inputs };
}
