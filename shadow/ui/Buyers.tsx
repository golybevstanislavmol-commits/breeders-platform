import { useEffect, useId, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useQuery } from '@tanstack/react-query';
import { query } from './query';

type Buyer = { subject: string; stopped?: boolean; pending?: boolean };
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

function Info({ name, summary, warning, kennels }: Description) {
  return <>
    <b>{name}</b><small>{summary}</small>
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
      <Info {...desk.describe(buyer)} />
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

export function createBuyers(desk: Desk) {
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
        <Info {...desk.describe(buyer)} />
        {desk.canRepeat && buyer.subject !== 'new' && !buyer.stopped && !buyer.pending &&
          <PreviousOrders key={++serial} desk={desk} subject={buyer.subject} />}
      </>));
    }
  };
}
