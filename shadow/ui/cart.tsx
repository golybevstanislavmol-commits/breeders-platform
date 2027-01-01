import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';

type Action = 'save' | 'remove' | 'undo' | 'accept';
type Status = { saving?: boolean; error?: string; blocked?: boolean };
type Step = {
  host: HTMLElement;
  form: HTMLFormElement;
  id: string;
  confirmed: string;
  min: string;
  max: string;
  step: string;
  label: string;
  less: string;
  more: string;
};

function field(form: HTMLFormElement, name: string) {
  const input = form.elements.namedItem(name);
  return input instanceof HTMLInputElement ? input : null;
}

// The native form is the fallback and the source of labels, limits and POST fields.
// Mount just the stepper into its existing slot. Leave price and review markup to the server.
function readSteps(cart: HTMLElement, fresh: boolean): Step[] {
  const steps = Array.from(cart.querySelectorAll<HTMLElement>('.shop-step'), host => {
    const input = host.querySelector('input')!;
    const form = input.form!;
    return {
      host, form, id: field(form, 'id')!.value, confirmed: field(form, 'expected')!.value,
      min: input.min, max: input.max, step: input.step, label: input.getAttribute('aria-label')!,
      less: host.querySelector('[value=less]')!.getAttribute('aria-label')!,
      more: host.querySelector('[value=more]')!.getAttribute('aria-label')!
    };
  });
  if (fresh) for (const { host } of steps) host.replaceChildren();
  return steps;
}

function applyResponse(cart: HTMLElement, next: HTMLElement) {
  const lines = Array.from(cart.querySelectorAll('.shop-lines li'));
  const incoming = next.querySelectorAll('.shop-lines li');
  const unchanged = cart.querySelector('.shop-buy') && next.querySelector('.shop-buy') &&
    lines.length === incoming.length && lines.every((line, i) => line.id === incoming[i]?.id);
  if (unchanged) {
    // Keep the active input, caret and pointer targets while reconciling server prices.
    for (const [i, line] of lines.entries()) {
      const row = incoming[i]!;
      if (line.matches('.shop-removed')) {
        line.replaceWith(row);
        continue;
      }
      const form = line.querySelector('form')!;
      form.inert = false;
      field(form, 'expected')!.value = field(row.querySelector('form')!, 'expected')!.value;
      const open = line.querySelector('details')?.open;
      for (const selector of ['.shop-stocks', 'form>div:first-of-type']) {
        line.querySelector(selector)!.replaceWith(row.querySelector(selector)!);
      }
      if (open) line.querySelector('details')?.setAttribute('open', '');
    }
    cart.querySelectorAll(':scope > .shop-note,:scope > .shop-notice,:scope > [role=alert]').forEach(el => el.remove());
    cart.prepend(...next.querySelectorAll(':scope > .shop-note'));
    cart.querySelector('.shop-bar>div')!.replaceWith(next.querySelector('.shop-bar>div')!);
  } else {
    cart.replaceChildren(...next.children);
  }
  cart.dataset.cartCount = next.dataset.cartCount!;
  cart.dataset.cartTotal = next.dataset.cartTotal!;
  const count = document.querySelector('.ll-cart-count');
  const total = document.querySelector('.ll-cart-total');
  if (count) count.textContent = Number(cart.dataset.cartCount) ? cart.dataset.cartCount : '';
  if (total) total.textContent = cart.dataset.cartTotal;
  return readSteps(cart, !unchanged);
}

// Serialize writes, coalescing only unsent edits of the same form. Never retry
// a write after a lost response: the server may already have accepted it.
function createQueue(cart: HTMLElement, commit: (steps: Step[]) => void, status: (value: Status) => void) {
  const pending = new Map<HTMLFormElement, Action>();
  let running: Promise<boolean> | undefined;
  let timer: number | undefined;
  let blocked = false;
  let leaving = false;

  async function drain() {
    status({ saving: true });
    try {
      while (pending.size) {
        const [form, action] = pending.entries().next().value!;
        const input = field(form, 'qty');
        if (input && action !== 'remove' && !input.reportValidity()) {
          status({});
          return false;
        }
        pending.delete(form);
        const data = new URLSearchParams();
        for (const [key, value] of new FormData(form)) if (typeof value === 'string') data.append(key, value);
        data.set('action', action);
        const removing = action === 'remove' || action === 'save' && data.get('qty') === '0';
        if (removing || action === 'undo') form.inert = true;
        const response = await fetch('/cart', {
          method: 'POST', body: data, headers: { 'X-LL-Cart': 'update' },
          redirect: 'error', credentials: 'same-origin', keepalive: true
        });
        const template = document.createElement('template');
        template.innerHTML = await response.text();
        const next = template.content.firstElementChild;
        if (!(next instanceof HTMLElement) || !next.matches('.shop-cart[data-cart-count][data-cart-total]') ||
            next.dataset.warehouse !== cart.dataset.warehouse) throw Error('Unexpected cart');
        if (!response.ok) {
          pending.clear();
          const alert = next.querySelector('[role=alert]');
          alert?.remove();
          commit(applyResponse(cart, next));
          status({ error: alert?.textContent || 'Изменение не сохранено. Проверьте корзину.' });
          return false;
        }
        // The next edit uses the acknowledged quantity, never the new draft.
        if (input && !removing) field(form, 'expected')!.value = data.get('qty')!;
        if (!pending.size) {
          commit(applyResponse(cart, next));
          if (removing || action === 'undo') {
            const row = document.getElementById((removing ? 'removed-' : 'line-') + data.get('id'));
            row?.scrollIntoView({ block: 'nearest' });
            if (removing) row?.querySelector('button')?.focus({ preventScroll: true });
          }
        }
      }
      status({});
      return true;
    } catch {
      pending.clear();
      blocked = true;
      status({ blocked, error: 'Не удалось подтвердить изменения. Сверьте состав перед оформлением.' });
      return false;
    }
  }

  async function flush() {
    clearTimeout(timer);
    while (!blocked && (running || pending.size)) {
      running ??= drain().finally(() => { running = undefined; });
      if (!await running) return false;
    }
    return !blocked;
  }
  function enqueue(form: HTMLFormElement, action: Action, delay = false) {
    if (blocked) return;
    pending.set(form, action);
    clearTimeout(timer);
    if (delay) timer = window.setTimeout(flush, 400);
    else void flush();
  }

  function connect() {
    const controller = new AbortController();
    const { signal } = controller;
    cart.addEventListener('submit', event => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      event.preventDefault();
      const action = event.submitter?.getAttribute('value');
      enqueue(form, action === 'undo' || action === 'remove' || action === 'accept' ? action : 'save');
    }, { signal });
    document.addEventListener('click', async event => {
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
      if (!link || link.origin !== location.origin || event.defaultPrevented || event.button ||
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      if (blocked && !link.matches('.shop-buy')) return;
      if (!pending.size && !running && !blocked) return;
      event.preventDefault();
      if (leaving) return;
      leaving = true;
      const href = link.href;
      if (await flush() && (!link.matches('.shop-buy') || cart.querySelector('.shop-buy'))) location.assign(href);
      else leaving = false;
    }, { signal });
    document.addEventListener('submit', async event => {
      const { target, submitter } = event;
      if (!(target instanceof HTMLFormElement) || event.defaultPrevented || !pending.size && !running) return;
      // An invalid quantity cannot prevent ending a session or returning to admin.
      if (target.matches('[action="/logout"],[action="/preview"]')) {
        clearTimeout(timer);
        pending.clear();
        return;
      }
      event.preventDefault();
      if (await flush() && target.isConnected) target.requestSubmit(submitter);
      else if (target.matches('.shop-city')) target.reset();
    }, { signal });
    window.addEventListener('pageshow', event => {
      if (event.persisted && location.pathname === '/cart') location.replace('/cart');
    }, { signal });
    return () => { controller.abort(); clearTimeout(timer); };
  }
  return { enqueue, connect, blur: (form: HTMLFormElement) => { if (pending.has(form)) void flush(); } };
}

function Quantity({ row, queue, blocked }: { row: Step; queue: ReturnType<typeof createQueue>; blocked: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(row.confirmed);
  useLayoutEffect(() => setDraft(row.confirmed), [row]);
  const raw = blocked ? row.confirmed : draft;
  const value = raw ? Number(raw) : NaN;
  function adjust(delta: number) {
    if (!input.current?.reportValidity()) return;
    if (delta < 0 && value === 1) return queue.enqueue(row.form, 'remove');
    flushSync(() => setDraft(String(value + delta)));
    queue.enqueue(row.form, 'save');
  }
  return <>
    <button type="button" name="action" value="less" aria-label={row.less}
      disabled={!(value > Number(row.min))} onClick={() => adjust(-1)}>−</button>
    <input ref={input} name="qty" type="number" min={row.min} max={row.max} step={row.step}
      inputMode="numeric" aria-label={row.label} value={raw} required
      onInput={event => {
        setDraft(event.currentTarget.value);
        queue.enqueue(row.form, 'save', true);
      }}
      onBlur={event => { if (!row.form.contains(event.relatedTarget)) queue.blur(row.form); }} />
    <button type="button" name="action" value="more" aria-label={row.more}
      disabled={!(value < Number(row.max))} onClick={() => adjust(1)}>+</button>
  </>;
}

function Cart({ cart, notice }: { cart: HTMLElement; notice: HTMLElement }) {
  const [status, setStatus] = useState<Status>({});
  const [steps, setSteps] = useState<Step[]>([]);
  const [queue] = useState(() => createQueue(cart, rows => flushSync(() => setSteps(rows)), setStatus));
  useLayoutEffect(() => {
    setSteps(readSteps(cart, true));
    cart.classList.add('shop-enhanced');
    return queue.connect();
  }, [cart, queue]);
  useLayoutEffect(() => {
    if (status.saving) cart.setAttribute('aria-busy', 'true');
    else cart.removeAttribute('aria-busy');
    if (status.blocked) {
      cart.querySelectorAll('form').forEach(form => { form.inert = true; });
      const checkout = cart.querySelector('.shop-buy');
      checkout?.removeAttribute('href');
      checkout?.setAttribute('aria-disabled', 'true');
    }
    notice.setAttribute('role', status.error ? 'alert' : 'status');
    if (status.error) notice.scrollIntoView({ block: 'nearest' });
  }, [cart, notice, status]);
  return <>
    {status.error}{status.blocked && <> <a href="/cart">Обновить корзину</a></>}
    {steps.map(row => createPortal(<Quantity row={row} queue={queue} blocked={!!status.blocked} />, row.host, row.id))}
  </>;
}

const cart = document.querySelector<HTMLElement>('.shop-cart');
if (cart?.querySelector('.shop-lines')) {
  const notice = document.createElement('div');
  notice.className = 'shop-cart-status';
  cart.before(notice);
  flushSync(() => createRoot(notice).render(<Cart cart={cart} notice={notice} />));
}
