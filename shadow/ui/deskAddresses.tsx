import { useId, useLayoutEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { query } from './query';
import { enter } from './motion';
import { addressEntry } from './addressEntry';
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
    const { city, street, flat, entrance, floor, label, day, addr_label } = row;
    const selected = matches(row, current);
    const details = [addr_label, label, entrance && 'подъезд ' + entrance, floor && 'этаж ' + floor,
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
  const label = field('addr_label');
  const editorInputs = label ? [...inputs, label] : inputs;
  const entry = addressEntry(form);
  const list = el('address-list');
  const root = list && createRoot(list);
  const fields = window.checkoutAddress?.(form);
  function refresh() { error(''); totals(); }
  const oneLine = window.deskAddress?.(form, fields, refresh);
  let rows: Address[] = [];
  const receive = (items: Address[]) => {
    rows = items;
    if (items.length) entry?.('editor');
  };
  let subject = '', revision = 0;
  const drafts = new Map<string, { phone: string; values: Values }>();
  let owner: { subject: string; phone: string } | undefined;
  const ownDelivery = () => field('method').value === 'courier' && !field('who')?.checked;
  const close = oneLine && window.deliveryAddress?.suggestions(field('city'), field('street'), refresh, fields, oneLine, {
    saved: () => rows, offline: oneLine.offline,
    async search(_input, signal, parts) {
      const body = new URLSearchParams({ ...parts, token: field('token').value });
      const { choices, ...status } = await request<{ choices: Choice[]; offline?: boolean }>('/addresses/suggest', {
        method: 'POST', body, signal
      });
      return { suggestions: choices, ...status };
    }
  });
  function read(trim: boolean) {
    const full = fields?.read();
    return Object.fromEntries(editorInputs.map(input => {
      const name = input.name;
      const value = name === 'city' || name === 'street' ? full?.[name] : undefined;
      return [name, value ?? (trim ? input.value.trim() : input.value)];
    }));
  }
  function fill(values: Values) {
    for (const input of editorInputs) input.value = values[input.name] || '';
    if (field('addr_note')) field('addr_note').value = '';
    fields?.load();
  }
  function choose(address: Address) {
    oneLine?.clear();
    if (matches(address, read(true))) return;
    fill(address);
    refresh();
  }
  function mark() {
    if (!root) return;
    if (!el('add-address').hidden && hasAddress()) entry?.('editor');
    root.render(subject ? <SavedAddresses key={revision} {...{ desk, subject, receive, choose }} current={read(true)}/> : null);
  }
  function hasAddress() {
    return oneLine?.input.value.trim() || editorInputs.some(n => n.name !== 'city' && n.value.trim());
  }
  function select(buyer: Buyer | null) {
    close?.();
    oneLine?.offline(false);
    subject = buyer && !buyer.stopped && !buyer.pending && buyer.subject !== 'new' ? buyer.subject : '';
    revision++;
    const draft = drafts.get(buyer?.subject || '');
    drafts.delete(buyer?.subject || '');
    const phone = window.deskPhone.normalize(buyer?.phone);
    owner = subject && phone && el('change') && inputs.length ? { subject, phone } : undefined;
    // A manager may already have entered an address before selecting the customer.
    if (owner && draft?.phone === phone && ownDelivery() && !oneLine?.input.value && !editorInputs.some(n => n.value)) {
      fill(draft.values);
    }
    if (field('city') && !field('city').value) {
      field('city').value = buyer?.city || '';
      fields?.load();
    }
    entry?.(hasAddress() ? 'editor' : 'add');
    flushSync(mark);
  }
  function remember() {
    // Private to this form and this contact. Never restore someone else's recipient or notes.
    if (owner && ownDelivery()) drafts.set(owner.subject, { phone: owner.phone, values: read(false) });
    oneLine?.clear();
  }
  signal.addEventListener('abort', () => { drafts.clear(); close?.dispose(); root?.unmount(); fields?.dispose(); oneLine?.dispose(); });
  return { fields, oneLine, select, remember, mark, inputs };
}
