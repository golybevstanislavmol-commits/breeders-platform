import { useEffect, useId, useLayoutEffect, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useQuery } from '@tanstack/react-query';
import { query } from './query';

type Buyer = { subject: string; city?: string; stopped?: boolean; pending?: boolean };
type Description = { name: string; summary: string; warning: string; kennels: string };
type Order = { ref: string; label: string; day: string };
type Desk = {
  form: HTMLFormElement;
  base: string;
  describe(buyer: Buyer): Description;
  selectClient(buyer: Buyer): void;
  findClients(value: string, signal: AbortSignal): Promise<{ items: Buyer[]; empty: string }>;
  history(subject: string, signal: AbortSignal): Promise<{ items: Order[] }>;
  searchError(error: unknown): string;
  canRepeat: boolean;
  hasLines(): boolean;
};

// Use Query for cancellation only. Neither the lookup terms nor the response
// belong in shared cache entries. A lookup must never rerun on window focus.
function useLookup<T>(desk: Desk, load: (signal: AbortSignal) => Promise<T>) {
  const id = useId();
  const [result, setResult] = useState<{ data: T } | { error: string }>();
  const { refetch, isFetching } = useQuery({
    queryKey: ['desk-buyer', id],
    enabled: false,
    queryFn: async ({ signal }) => {
      try {
        const data = await load(signal);
        if (!signal.aborted && desk.form.isConnected) setResult({ data });
      } catch (error) {
        if (!signal.aborted && desk.form.isConnected) setResult({ error: desk.searchError(error) });
      }
      return null;
    }
  }, query);
  return { result, refetch, isFetching };
}

function Info({ name, summary, warning, kennels, city }: Description & { city?: string }) {
  return <>
    <b>{name}</b><small data-buyer-city={city}>{summary}</small>
    {warning && <small className="df-warning">{warning}</small>}
    {kennels && <small>{kennels}</small>}
  </>;
}

function Matches({ desk, value }: { desk: Desk; value: string }) {
  const { result, refetch, isFetching } = useLookup(desk, signal => desk.findClients(value, signal));
  useEffect(() => {
    if (value.length < 2) return;
    const timer = window.setTimeout(() => {
      if (desk.form.isConnected) void refetch();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [desk, value, refetch]);
  if (value.length === 1) return 'Введите хотя бы два символа';
  if (!result) return isFetching ? 'Ищем…' : null;
  if ('error' in result) return result.error;
  if (!result.data.items.length) return result.data.empty;
  return result.data.items.map(buyer =>
    <button key={buyer.subject} type="button" className="df-match"
      onClick={() => { if (!desk.form.inert) desk.selectClient(buyer); }}>
      <Info {...desk.describe(buyer)} city={buyer.city ?? ''} />
    </button>
  );
}

const pageSize = 20;
function PreviousOrders({ desk, subject }: { desk: Desk; subject: string }) {
  const { result, refetch, isFetching } = useLookup(desk, signal => desk.history(subject, signal));
  const [day, setDay] = useState('');
  const [limit, setLimit] = useState(pageSize);
  if (!result || 'error' in result) return (
    <button type="button" className="df-link" disabled={isFetching} onClick={() => void refetch()}>
      {result ? 'Загрузить заказы ещё раз' : 'Выбрать прошлый заказ'}
    </button>
  );
  const { items } = result.data;
  const dates = [...new Set(items.map(row => row.day).filter(Boolean))];
  const rows = day ? items.filter(row => row.day === day) : items;
  return <>
    {dates.length > 1 && <select aria-label="Дата прошлого заказа" value={day}
      onChange={event => { setDay(event.currentTarget.value); setLimit(pageSize); }}>
      <option value="">Все даты · {items.length}</option>
      {dates.map(date => <option key={date} value={date}>{date}</option>)}
    </select>}
    <div className="df-results" key={day}>
      {!rows.length && 'Нет заказов для повтора.'}
      {rows.slice(0, limit).map(row =>
        <a className="df-match" key={row.ref}
          href={desk.base + '/new?' + new URLSearchParams({ repeat: row.ref, subject })}
          onClick={event => {
            if (desk.hasLines() && !confirm('Заменить текущий состав товарами из прошлого заказа?')) event.preventDefault();
          }}>
          {[row.label, row.day, 'Повторить заказ'].filter(Boolean).join(' · ')}
        </a>
      )}
      {rows.length > limit && <button type="button" className="df-link" onClick={() => setLimit(n => n + pageSize)}>
        Показать ещё · {rows.length - limit}
      </button>}
    </div>
  </>;
}

type PhoneResult = { conflict: boolean; items: Buyer[] };
type ContactLookup = {
  form: HTMLFormElement;
  field(name: 'subject' | 'phone' | 'token'): HTMLInputElement;
  el(id: 'buyer-lookup'): HTMLElement;
  request(url: string, options: { method: 'POST'; body: URLSearchParams; signal: AbortSignal }): Promise<PhoneResult>;
  selectClient(buyer: Buyer, matched: true): void;
  totals(): void;
};
const desks = new WeakMap<HTMLFormElement, Desk>();
const unavailable = 'Номер уже есть в базе, но доступной карточки для заказа нет. Проверьте номер или обратитесь к администратору.';
const isPhone = (value: string) => !!window.deskPhone.normalize(value);

function PhoneConflict({ desk, load, finish, select }: {
  desk: Desk;
  load(signal: AbortSignal): Promise<PhoneResult>;
  finish(blocked: boolean, visible: boolean): void;
  select(buyer: Buyer): void;
}) {
  const { result, refetch } = useLookup(desk, load);
  useEffect(() => { void refetch(); }, [refetch]);
  useLayoutEffect(() => {
    if (result) {
      const duplicate = 'data' in result && result.data.conflict;
      finish(duplicate, duplicate || 'error' in result);
    }
  }, [result, finish]);
  if (!result) return null;
  // A failed lookup must not manufacture a conflict. Submission verifies
  // the number again inside the same transaction as the new customer.
  if ('error' in result) return 'Не удалось проверить телефон. Проверим ещё раз при создании заказа.';
  if (!result.data.conflict) return null;
  if (!result.data.items.length) return unavailable;
  return <>
    Этот номер уже есть в базе. Выберите покупателя, чтобы продолжить с теми же товарами и доставкой.
    {result.data.items.map(buyer => <button key={buyer.subject} type="button" className="df-match"
      onClick={() => select(buyer)}>
      <Info {...desk.describe(buyer)} />
      <span>Выбрать для заказа</span>
    </button>)}
  </>;
}

function newBuyerLookup({ form, field, el, request, selectClient, totals }: ContactLookup) {
  const desk = desks.get(form)!;
  const panel = el('buyer-lookup');
  const root = createRoot(panel);
  const phone = field('phone');
  let timer = 0;
  let serial = 0;
  let conflict = '';
  let settle: (() => void) | undefined;
  const active = (value: string) => form.isConnected && field('subject').value === 'new' && phone.value.trim() === value;
  function reset() {
    window.clearTimeout(timer);
    // Unmounting cancels Query. Guard the callbacks too, including late
    // responses to the same number after the buyer changed twice.
    serial++;
    conflict = '';
    panel.hidden = true;
    if (settle) {
      settle();
      settle = undefined;
      flushSync(() => root.render(null));
    }
  }
  async function check() {
    reset();
    const value = phone.value.trim();
    if (!active(value) || !isPhone(value)) return;
    const revision = serial;
    const current = () => revision === serial && active(value);
    await new Promise<void>(resolve => {
      settle = resolve;
      async function load(signal: AbortSignal) {
        try {
          return await request('/clients?info=phone', {
            method: 'POST', body: new URLSearchParams({ phone: value, token: field('token').value }), signal
          });
        } finally {
          // Access loss can remove the form before Query delivers a result.
          if (!current() || signal.aborted) resolve();
        }
      }
      root.render(<PhoneConflict key={revision} desk={desk} load={load}
        select={buyer => { if (current() && !form.inert) selectClient(buyer, true); }}
        finish={(blocked, visible) => {
          if (current()) {
            conflict = blocked ? value : '';
            panel.hidden = !visible;
            totals();
          }
          resolve();
        }} />);
    });
  }
  phone.addEventListener('input', () => {
    reset();
    if (field('subject').value === 'new' && isPhone(phone.value)) timer = window.setTimeout(check, 300);
  });
  return { reset, check, blocked: () => !!conflict && active(conflict) };
}
export const deskBuyerLookup = Object.assign(newBuyerLookup, { isPhone, unavailable });

export function createBuyers(desk: Desk) {
  desks.set(desk.form, desk);
  let serial = 0;
  const root = createRoot(desk.form.querySelector('#df-selected .df-info')!);
  const input = desk.form.querySelector<HTMLInputElement>('#df-client');
  const results = desk.form.querySelector('#df-clients');
  // Leave the form's own input in place to preserve focus, validity and IME.
  if (input && results) {
    input.addEventListener('input', () => {
      const value = input.value.trim();
      flushSync(() => root.render(value ? createPortal(<Matches key={++serial} desk={desk} value={value} />, results) : null));
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.isComposing) flushSync(() => root.render(null));
    });
  }
  return {
    select(buyer: Buyer | null) {
      if (input) input.value = '';
      // The existing totals and delivery code reads the selected buyer synchronously.
      flushSync(() => root.render(buyer && <>
        <Info {...desk.describe(buyer)} city={buyer.city ?? ''} />
        {desk.canRepeat && buyer.subject !== 'new' && !buyer.stopped && !buyer.pending &&
          <PreviousOrders key={++serial} desk={desk} subject={buyer.subject} />}
      </>));
    }
  };
}
