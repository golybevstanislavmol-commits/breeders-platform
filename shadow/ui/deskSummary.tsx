import { useLayoutEffect } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useMutation } from '@tanstack/react-query';
import { query } from './query';
import { money, type Desk, type RequestDesk } from './deskTypes';

type State = {
  count: number; goods: number; amount: number; caption: string; buyer: string;
  pending: boolean; empty: boolean; blocked: string; invalid: boolean;
  pickup: boolean; warehouse: string; routing: string; fee: string;
};
type Save = (body: URLSearchParams) => Promise<string>;
type Handlers = {
  submit(save: Save): Promise<void>;
  input(event: Event): void;
  change(event: Event): void;
};
async function send(request: RequestDesk, body: URLSearchParams) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 30_000);
  try {
    const { url } = await request<{ url: string }>('/new', {
      method: 'POST', body, signal: controller.signal
    });
    if (!url || new URL(url, location.href).origin !== location.origin) {
      throw Error('Не удалось открыть заказ. Проверьте список заказов.');
    }
    return url;
  } finally { clearTimeout(timeout); }
}

function OrderSummary({ state, desk, handlers }: { state: State; desk: Desk; handlers: Handlers }) {
  const { form, el, show, request } = desk;
  const { empty, caption, buyer, goods, fee, count, amount, blocked, invalid, pending, pickup, routing, warehouse } = state;
  const { mutateAsync } = useMutation({ mutationFn: (body: URLSearchParams) => send(request, body) }, query);
  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    form.addEventListener('input', handlers.input, { signal });
    form.addEventListener('change', handlers.change, { signal });
    form.addEventListener('keydown', event => {
      if (!event.isComposing && event.key === 'Enter' && event.target instanceof HTMLInputElement) event.preventDefault();
    }, { signal });
    form.addEventListener('submit', event => {
      event.preventDefault();
      void handlers.submit(mutateAsync);
    }, { signal });
    return () => events.abort();
  }, [form, handlers, mutateAsync]);
  useLayoutEffect(() => {
    show('picker-cost', !pending);
    show('routing', !!routing);
    show('blocked', !!blocked);
    // Review and the mobile footer must also update for quantity, manual
    // prices and stock changes that leave the final amount unchanged.
    form.dispatchEvent(new Event('desk:summary'));
  }, [form, show, state, pending, routing, blocked]);
  return <>
    <div className="df-row"><span id="df-count">Товары · {count} шт.</span><b id="df-cost" hidden={pending}>{money(goods)}</b></div>
    <div className="df-row" id="df-delivery-cost" hidden={empty || pending}>
      <span id="df-method">{pickup ? 'Самовывоз' : 'Доставка'}</span><b id="df-fee">{fee}</b>
    </div>
    <small id="df-warehouse" hidden={!pickup}>{warehouse}</small>
    <div className="df-row df-sum"><span id="df-caption">{caption}</span><strong id="df-amount" hidden={pending}>{money(amount)}</strong></div>
    {empty && <small className="desk-empty">Подберите товары в разделе «Товары»</small>}
    {createPortal(buyer, el('buyer'))}
    {createPortal(routing, el('routing'))}
    {createPortal(blocked, el('blocked'))}
    {createPortal('В заказе · ' + count + ' шт.', el('picker-count'))}
    {createPortal(invalid ? 'Проверьте состав' : money(goods), el('picker-cost'))}
  </>;
}

export function deskSummary(desk: Desk, handlers: Handlers) {
  const root = createRoot(desk.el('summary'));
  desk.signal.addEventListener('abort', () => root.unmount(), { once: true });
  return (state: State) => flushSync(() => root.render(<OrderSummary {...{ desk, handlers, state }}/>));
}
