import { flushSync } from 'react-dom';
import { hydrateRoot, type Root } from 'react-dom/client';
import { ActionContent, type ControlProps } from './CatalogControls';
import { formBody } from './formBody';
import { useCallback, useLayoutEffect, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import { query } from './query';
import { counts, fragmentOf } from './catalogApi';
import { markPack } from './CatalogMedia';

type Write = {
  id: string;
  path: string;
  data: URLSearchParams;
  detail: boolean;
  like: '1' | '0' | null;
  cancelled?: boolean;
};

type Choices = Map<HTMLElement, Root>;

function choiceContent(controls: HTMLElement) {
  const json = controls.dataset.choices;
  const token = controls.querySelector<HTMLInputElement>('input[name=token]')?.value;
  if (!json || !token) return;
  const props: ControlProps = JSON.parse(json);
  if (!props.purchase?.options || String(props.id) !== controls.dataset.actions) return;
  return <ActionContent {...props} purchase={{ ...props.purchase, token }} />;
}

function mountChoices(choices: Choices, controls: HTMLElement) {
  const content = choiceContent(controls);
  if (content) {
    choices.set(controls, hydrateRoot(controls, content));
    // Consume once. All later display values come from the next server reply.
    delete controls.dataset.choices;
    delete controls.dataset.unitPrice;
  }
}

function controlsFor(root: HTMLElement, id: string) {
  return root.querySelector<HTMLElement>('.dc-actions[data-actions="' + CSS.escape(id) + '"]');
}

function progress(root: HTMLElement, id: string, pending: Map<number, Write>) {
  const controls = controlsFor(root, id);
  if (!controls) return;
  const queue = Array.from(pending.values()).filter(job => job.id === id && !job.cancelled);
  const heart = controls.querySelector<HTMLButtonElement>('.dc-favorite button');
  const saved = heart?.form?.querySelector<HTMLInputElement>('[name=favoriteState]')?.value === '0';
  const favorites = controls.closest('.dc-saved');
  if (!queue.length && favorites && heart && !saved) {
    controls.closest('.dc-card')?.remove();
    const empty = favorites.querySelector<HTMLElement>('.dc-empty');
    if (empty) empty.hidden = !!favorites.querySelector('.dc-card,.dc-unavailable');
    return;
  }
  if (heart) {
    const like = queue.reverse().find(job => job.like)?.like;
    heart.toggleAttribute('data-pending', !!like);
    heart.setAttribute('aria-pressed', String(like ? like === '1' : saved));
  }
  controls.querySelector('.dc-add,.dc-step')?.setAttribute('aria-busy', String(queue.some(job => !job.like)));
}

function refreshControls(root: HTMLElement, id: string, fragment: HTMLElement, choices: Choices) {
  const updated = fragment.querySelector<HTMLElement>('.dc-actions');
  if (!updated || updated.dataset.actions !== id) throw Error('Товар недоступен. Обновите страницу.');
  counts(root, fragment);
  const controls = controlsFor(root, id);
  if (!controls) return;
  const active = document.activeElement;
  const refocus = active instanceof HTMLButtonElement && controls.contains(active);
  const pane = controls.closest('.dc-detail .dc-pane');
  if (pane) {
    const sku = pane.querySelector('.dc-sku');
    sku?.querySelectorAll('.dc-promotion').forEach(old => old.remove());
    sku?.append(...fragment.querySelectorAll('.dc-promotion'));
    const pack = pane.closest('.dc-detail')?.querySelector('[data-pack="' + CSS.escape(id) + '"] small');
    const price = updated.querySelector('.dc-cost strong');
    if (pack && price) pack.textContent = updated.dataset.unitPrice || price.textContent;
  }
  const mounted = choices.get(controls);
  const content = mounted && choiceContent(updated);
  let current = updated;
  if (mounted && content) {
    // Keep the chosen unit and button focus. The next queued POST must
    // already see the quantity acknowledged in this response.
    flushSync(() => mounted.render(content));
    current = controls;
  } else {
    mounted?.unmount();
    choices.delete(controls);
    controls.replaceWith(updated);
    if (updated.dataset.choices) mountChoices(choices, updated);
  }
  markPack(current);
  if (refocus && !active.isConnected) {
    const focus = Array.from(current.querySelectorAll('button')).find(b =>
      b.name === active.name && b.value === active.value && b.dataset.unit === active.dataset.unit)
      ?? current.querySelector<HTMLButtonElement>('.dc-step button:last-child,.dc-add button');
    focus?.focus({ preventScroll: true });
  }
}

async function apply(root: HTMLElement, job: Write) {
  const { data, id } = job;
  let path = job.path;
  // Rapid taps share the original form, but each step must use the last
  // quantity acknowledged by the server. A previous decrement may reach zero.
  if (path === '/cart') {
    const controls = controlsFor(root, id);
    const qty = controls?.querySelector<HTMLInputElement>('.dc-step [name=qty]')?.value;
    if (qty) data.set('qty', qty);
    else if (controls?.querySelector('.dc-add')) {
      if (data.get('action') === 'less') return;
      path = '/cart/add';
      data.delete('action');
      data.delete('qty');
    } else throw Error('Фасовка недоступна. Обновите страницу.');
  }
  const response = await fetch(path, {
    method: 'POST', body: data, credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
    headers: { 'X-LL-Catalog': 'action', ...(job.detail && { 'X-LL-Detail': '1' }) }, keepalive: true
  });
  const fragment = fragmentOf(root, await response.text(), 'action');
  if (!response.ok) throw Error('Не удалось сохранить изменение. Обновите страницу.');
  return fragment;
}

export function useCatalogActions(root: HTMLElement, message: (text?: string) => void) {
  const state = useRef({
    choices: new Map<HTMLElement, Root>(), pending: new Map<number, Write>(),
    serial: 0, failed: false, leaving: false, tail: Promise.resolve()
  }).current;
  const settled = useCallback(async () => {
    while (state.pending.size) await state.tail;
  }, [state]);
  const revision = useCallback(() => state.serial, [state]);
  const setupActions = useCallback(() => {
    for (const [host, mounted] of state.choices) {
      if (root.contains(host)) continue;
      state.choices.delete(host);
      mounted.unmount();
    }
    for (const host of root.querySelectorAll<HTMLElement>('.dc-detail [data-choices]')) {
      if (!state.choices.has(host)) mountChoices(state.choices, host);
    }
  }, [root, state]);

  // Only the sequence number enters the mutation cache. Keep CSRF fields in
  // the live form queue and serialize writes across both header counters.
  const { mutateAsync } = useMutation({
    scope: { id: 'catalog-actions' },
    retry: false,
    mutationFn: async (sequence: number) => {
      const job = state.pending.get(sequence);
      if (!job || job.cancelled || state.leaving) return;
      const fragment = await apply(root, job);
      if (fragment && !state.leaving) refreshControls(root, job.id, fragment, state.choices);
    },
    onError(error, sequence) {
      const job = state.pending.get(sequence);
      if (!job || state.leaving) return;
      // A lost response may already have changed the cart. Drop dependent
      // taps, retaining independent edits to favorites and other products.
      for (const next of state.pending.values()) {
        if (next.id === job.id && !!next.like === !!job.like) next.cancelled = true;
      }
      state.failed = true;
      message(error instanceof Error && !(error instanceof TypeError) ? error.message :
        'Нет подтверждения. Проверьте корзину и избранное, обновив страницу.');
    },
    onSettled(_result, _error, sequence) {
      const job = state.pending.get(sequence);
      state.pending.delete(sequence);
      if (job && !state.leaving) progress(root, job.id, state.pending);
    }
  }, query);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    root.addEventListener('submit', event => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || event.defaultPrevented) return;
      const controls = form.closest<HTMLElement>('.dc-actions');
      if (!controls) return;
      event.preventDefault();
      const id = controls.dataset.actions;
      const button = event.submitter;
      const path = form.getAttribute('action');
      if (!id || !(button instanceof HTMLButtonElement) || !path || state.leaving) return;
      const data = formBody(form);
      data.set(button.name, button.value);
      const like = form.matches('.dc-favorite') ? (button.getAttribute('aria-pressed') === 'true' ? '0' : '1') : null;
      if (like) data.set('favoriteState', like);
      if (!state.pending.size) {
        message();
        state.failed = false;
      }
      const sequence = ++state.serial;
      state.pending.set(sequence, { id, path, data, like, detail: !!form.closest('.dc-detail') });
      progress(root, id, state.pending);
      state.tail = mutateAsync(sequence).catch(() => {}); // onError reports once, including for queued work.
    }, { signal });

    document.addEventListener('click', async event => {
      if (!state.pending.size || event.defaultPrevented || event.button || event.ctrlKey ||
          event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element && event.target.closest<HTMLAnchorElement>('a[href]');
      if (!link || link.target || link.origin !== location.origin || link.hasAttribute('download')) return;
      if (link.pathname === '/preview' || link.pathname === '/logout') {
        state.leaving = true;
        return;
      }
      event.preventDefault();
      const href = link.href;
      await settled();
      if (!signal.aborted && !state.failed && !state.leaving) location.assign(href);
    }, { signal });
    document.addEventListener('submit', async event => {
      const { target, submitter } = event;
      if (!state.pending.size || event.defaultPrevented || !(target instanceof HTMLFormElement)) return;
      if (['/preview', '/logout'].includes(new URL(target.action).pathname)) {
        state.leaving = true;
        return;
      }
      event.preventDefault();
      await settled();
      if (!signal.aborted && !state.failed && !state.leaving && target.isConnected && (!submitter || submitter.isConnected))
        target.requestSubmit(submitter);
      else if (target.matches('.shop-city')) target.reset();
    }, { signal });
    return () => controller.abort();
  }, [root, message, state, mutateAsync, settled]);
  return { setupActions, settled, revision };
}
