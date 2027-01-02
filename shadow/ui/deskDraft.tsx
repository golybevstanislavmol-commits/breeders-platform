import { createRef, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useMutation } from '@tanstack/react-query';
import type { Cart, Lot, OrderLine, RequestDesk } from './deskTypes';
import { query } from './query';

type Context = {
  form: HTMLFormElement;
  cart: Cart;
  itemsOnly: boolean;
  lineSeries(choice?: Lot[] | null): { key: string; packs: number }[] | null;
  calculator: { selectedDate(): string; restoreDate(value: string): void } | false | undefined;
  addressFields: ReturnType<Window['checkoutAddress']>;
  renderCart(): void;
  show(id: string, visible: boolean): void;
  request: RequestDesk;
  error(message: string): void;
  totals(): void;
};
type Handle = { changed(): void; flushLast(): void; close(): void };
type Draft = { fields: Record<string, string>; lines: OrderLine[]; savedAt: number; address?: string };
type Notice = { text: string; warning?: boolean; lost?: boolean };
type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
const fields = ['orderWarehouse', 'name', 'phone', 'contact', 'method', 'point', 'kennel_names',
  'city', 'street', 'flat', 'entrance', 'floor', 'intercom', 'addr_label', 'addr_note', 'date', 'slot', 'who',
  'r_name', 'r_phone', 'payment', 'comment', 'onec_comment', 'onec_delivery', 'order_manager'];
const time = (stamp: number) => new Date(stamp).toLocaleString('ru-RU', {
  day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow'
}) + ' МСК';
const field = (form: HTMLFormElement, key: string) => form.querySelector<Control>(
  '[name="' + (key === 'name' ? 'buyer_name' : key) + '"]');
const value = (form: HTMLFormElement, selector: string) => form.querySelector<HTMLInputElement>(selector)?.value;
const applicable = ({ form, calculator, itemsOnly }: Context, key: string) => !itemsOnly &&
  !(key === 'date' && calculator || key === 'kennel_names' && form.querySelector<HTMLFieldSetElement>('#df-kennels')?.disabled);

// Only editable fields go to this session's draft. The server supplies fresh products,
// prices, permissions and the fixed parts of the order when reopening it.
function snapshot(ctx: Context) {
  const { form, calculator, cart, lineSeries, addressFields } = ctx;
  const data: Record<string, string> = {};
  for (const key of fields) {
    const input = field(form, key);
    if (!input || !applicable(ctx, key)) continue;
    if (key === 'method' || key === 'point') data[key] = value(form, '[name="' + key + '"]:checked') || '';
    else if (key === 'who' && input instanceof HTMLInputElement) data.who = input.checked ? 'other' : 'me';
    else data[key] = input.value;
  }
  if (!ctx.itemsOnly) {
    Object.assign(data, addressFields?.read());
    if (calculator) data.date = calculator.selectedDate() || '';
    data.recalculate = form.querySelector('#df-recalculate:checked') ? '1' : '0';
  }
  data.query = value(form, '#df-product') || '';
  const lines = [...cart.values()].map(({ p, qty, name, price, previousPrice, customPrice, seriesChoice }) => p
    ? { id: p.id, sku: p.sku || '', price: Number(p.price), qty, previousPrice, customPrice, seriesChoice: lineSeries(seriesChoice) }
    : { name: (name || '').slice(0, 500), qty, price: Number(price) || 0 });
  const { order_manager: manager, ...saved } = data;
  return JSON.stringify({ fields: saved, lines, manager, address: ctx.itemsOnly ? undefined : value(form, '#df-full-address') });
}

function restore(ctx: Context, draft: Draft): Notice {
  const { form, calculator, addressFields, cart } = ctx;
  const data = draft.fields;
  const warnings: string[] = [];
  for (const key of fields) {
    const input = field(form, key), saved = data[key];
    if (!input || saved == null || !applicable(ctx, key)) continue;
    if (key === 'point' || key === 'method') {
      for (const radio of form.querySelectorAll<HTMLInputElement>('input[name="' + key + '"]')) {
        radio.checked = radio.value === saved;
      }
    } else if (key === 'who' && input instanceof HTMLInputElement) input.checked = saved === 'other';
    else {
      input.value = saved;
      if (!(input instanceof HTMLSelectElement)) continue;
      if (key === 'payment' && !input.value) {
        const placeholder = new Option('Выберите способ оплаты', '', false, true);
        placeholder.disabled = true;
        input.add(placeholder, 0);
        warnings.push('Выберите способ оплаты.');
      } else if (input.value !== saved) {
        input.add(new Option('Недоступно · выберите заново', saved, false, true));
        input.setCustomValidity('Выберите доступный вариант.');
        input.addEventListener('change', () => input.setCustomValidity(''), { once: true });
        warnings.push('Проверьте дату и условия доставки.');
      }
    }
  }
  ctx.show('other', !!form.querySelector('[name=who]:checked'));
  field(form, 'r_phone')?.dispatchEvent(new Event('input'));
  const full = form.querySelector<HTMLInputElement>('#df-full-address');
  if (!ctx.itemsOnly && draft.address && full) {
    full.value = draft.address;
    full.dispatchEvent(new Event('input', { bubbles: true }));
  }
  addressFields?.load();
  const recalculate = form.querySelector<HTMLInputElement>('#df-recalculate');
  if (recalculate) recalculate.checked = data.recalculate === '1';
  if (!ctx.itemsOnly && calculator) calculator.restoreDate(data.date || '');
  cart.clear();
  for (const line of draft.lines) cart.set(line.p?.id ?? Symbol(), line);
  ctx.renderCart();
  const search = form.querySelector<HTMLInputElement>('#df-product');
  if (search && data.query) {
    search.value = data.query;
    search.dispatchEvent(new Event('input', { bubbles: true }));
  }
  return { text: ['Черновик восстановлен', time(draft.savedAt), ...new Set(warnings)].join(' · '), warning: !!warnings.length };
}

type Props = {
  ctx: Context; panel: HTMLElement; initial: Notice | null; handle: RefObject<Handle | null>;
};
function DraftPanel({ ctx, panel, initial, handle }: Props) {
  const [notice, update] = useState(initial);
  const discard = useRef<() => void>(null);
  const { mutateAsync: post } = useMutation({
    mutationFn: async (body: URLSearchParams) => {
      const controller = new AbortController();
      const timeout = window.setTimeout(() => controller.abort(), 10000);
      try {
        return await ctx.request<{ savedAt: number } | { ok: true }>('/edit-draft', {
          method: 'POST', body, signal: controller.signal,
          keepalive: body.get('op') === 'draft' && body.toString().length < 30000
        });
      } finally {
        clearTimeout(timeout);
      }
    }
  }, query);
  useLayoutEffect(() => { panel.classList.toggle('is-warning', !!notice?.warning); }, [panel, notice]);
  useLayoutEffect(() => {
    const { form } = ctx;
    const events = new AbortController();
    const params = (op: string) => new URLSearchParams({
      token: field(form, 'token')!.value, key: field(form, 'key')!.value, op,
      version: panel.dataset.version!, revision: panel.dataset.revision!
    });
    let seq = 0, lastSent = 0, timer = 0, sending: string | undefined;
    let confirmed = snapshot(ctx), uncertain = false, discarding = false;
    // Validation rejects a specific payload. Keep the last confirmed draft and
    // resume only when the user edits it, even on reconnect or pagehide.
    let rejected: string | undefined;
    function close() {
      events.abort();
      clearTimeout(timer);
    }
    function lost(error: unknown) {
      if (!(error instanceof Error && 'lockLost' in error && error.lockLost)) return false;
      close();
      update({ text: error.message, warning: true, lost: true });
      return true;
    }
    function changed(delay = 600 - (Date.now() - lastSent)) {
      if (events.signal.aborted || discarding || timer || sending) return;
      timer = window.setTimeout(() => flush(false), Math.max(0, delay));
    }
    // A final save may overtake a pending request. A newer sequence wins both
    // on the server and here, including if the user changed a field back.
    async function flush(urgent: boolean) {
      clearTimeout(timer);
      timer = 0;
      if (events.signal.aborted || discarding || (sending && !urgent)) return;
      const data = snapshot(ctx);
      if (data === rejected || (sending ? sending === data : confirmed === data && !uncertain)) return;
      rejected = undefined;
      sending = data;
      lastSent = Date.now();
      const body = params('draft');
      const id = ++seq;
      body.set('seq', String(id));
      body.set('draft', data);
      if (urgent) body.set('final', '1');
      update({ text: 'Сохраняем черновик…' });
      const current = () => !events.signal.aborted && id === seq;
      try {
        const result = await post(body);
        if (!current()) return;
        if (!('savedAt' in result)) throw Error('Сохранение не подтверждено.');
        confirmed = data;
        uncertain = false;
        if (confirmed === snapshot(ctx)) update({ text: 'Черновик сохранён · ' + time(result.savedAt) });
      } catch (error) {
        if (!current() || lost(error)) return;
        uncertain = true;
        if (error instanceof Error && 'invalidDraft' in error && error.invalidDraft) {
          rejected = data;
          update({ text: 'Черновик не сохранён. ' + error.message, warning: true });
        } else update({ text: 'Черновик не сохранён. Оставьте вкладку открытой, повторяем попытку…', warning: true });
      } finally {
        if (current()) {
          sending = undefined;
          const next = snapshot(ctx);
          if (next !== rejected && (uncertain || confirmed !== next)) changed(uncertain && next === data ? 4000 : 500);
        }
      }
    }
    discard.current = async () => {
      if (events.signal.aborted || discarding || !confirm('Удалить несохранённые правки и открыть исходный заказ?')) return;
      form.inert = discarding = true;
      try {
        const result = await post(params('discard'));
        if (!('ok' in result && result.ok)) throw Error('Удаление не подтверждено.');
        close();
        location.reload();
      } catch (error) {
        form.inert = discarding = false;
        if (!lost(error)) {
          ctx.error('Не удалось подтвердить удаление черновика. Правки остались в форме.');
          changed();
        }
        ctx.totals();
      }
    };
    const options = { signal: events.signal };
    const flushLast = () => flush(true);
    handle.current = { changed, flushLast, close };
    for (const type of ['input', 'change']) form.addEventListener(type, () => changed(), options);
    window.addEventListener('online', flushLast, options);
    window.addEventListener('beforeunload', flushLast, options);
    document.addEventListener('visibilitychange', () => { if (document.hidden) flushLast(); }, options);
    window.addEventListener('pagehide', flushLast, options);
    return close;
  }, [ctx, handle, panel, post]);

  return <>
    <div>
      <b role="status"><span key={notice?.text} className="ll-enter">{notice?.text ?? 'Черновик сохранится автоматически'}</span></b>
      <small hidden={notice?.lost}>Только в этом сеансе. Заказ изменится после нажатия «Сохранить изменения».</small>
    </div>
    <button type="button" className="df-link" hidden={!notice || notice.lost}
      onClick={() => discard.current?.()}>Удалить черновик</button>
  </>;
}

function mount(ctx: Context) {
  const panel = ctx.form.querySelector<HTMLElement>('#df-draft')!;
  const saved: Draft | null = JSON.parse(panel.dataset.snapshot!);
  delete panel.dataset.snapshot;
  // Restore before observing the form. Its other React roots must first synchronously
  // apply the address, phone, lines and the delivery date to the form controls.
  const initial = saved && restore(ctx, saved);
  const handle = createRef<Handle>();
  const root = createRoot(panel);
  flushSync(() => root.render(<DraftPanel {...{ ctx, panel, initial, handle }}/>));
  // Also hide after a lock is lost. The shared runtime reloads a bfcache return.
  window.addEventListener('pagehide', () => { ctx.form.hidden = true; }, { once: true });
  return handle.current!;
}

declare global { interface Window { deskDraft: typeof mount } }
window.deskDraft = mount;
