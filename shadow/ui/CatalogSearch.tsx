import { type ComponentType, useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useQuery } from '@tanstack/react-query';
import { CityChanged, readCatalog, waitForInput } from './catalogApi';
import { query } from './query';
import { enter } from './motion';

type Request = { input: HTMLInputElement; list: HTMLElement; text: string; id: number };
type Report = (text: string) => void;

// One keyed instance per term, including a single character. Replacing it
// disposes the loading timer, TanStack observer and open list together.
function Suggestions({ root, request, report }: { root: HTMLElement; request: Request; report: Report }) {
  const { input, list, text, id } = request;
  const [waiting, setWaiting] = useState(false);
  const { data, error } = useQuery({
    queryKey: ['catalog-suggestions', id],
    enabled: text.length > 1,
    queryFn: async ({ signal }) => {
      const kind = input.form?.querySelector<HTMLInputElement>('[name=kind]')?.value ?? '';
      await waitForInput(signal, 150);
      // The same-origin reader checks the response type and warehouse.
      // Keep the server's escaped React links, images, packs and prices.
      const result = await readCatalog(root, '/catalog?' + new URLSearchParams({ q: text, kind }), 'suggest', signal);
      return { __html: result.innerHTML };
    }
  }, query);
  useLayoutEffect(() => {
    if (text.length < 2 || data || error) return;
    const timer = window.setTimeout(() => setWaiting(true), 420);
    return () => window.clearTimeout(timer);
  }, [text, data, error]);
  const message = text.length < 2 ? 'Введите ещё один символ, чтобы увидеть подсказки.' :
    error instanceof CityChanged ? '' :
    error ? 'Не удалось загрузить подсказки. Нажмите «Найти», чтобы открыть результаты.' :
    waiting ? 'Ищем товары…' : '';
  useLayoutEffect(() => {
    if (document.activeElement !== input || input.value.trim() !== text) return;
    if (error instanceof CityChanged) { report(error.message); return; }
    if (!data && !message) return;
    list.scrollTop = 0;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (data) enter(list);
    return () => {
      list.hidden = true;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };
  }, [input, list, text, data, error, report, message]);
  if (!data && !message) return null;
  return createPortal(data ? <div dangerouslySetInnerHTML={data} /> : <p role="status">{message}</p>, list);
}

// The form itself is a working native GET even before the scripts arrive.
// Keeping it in place preserves the IME session, caret and live results.
export function useCatalogSearch(root: HTMLElement, report: Report) {
  const [request, setRequest] = useState<Request>();
  const serial = useRef(0);
  const requested = useRef<Request | undefined>(undefined);
  const close = useCallback(() => {
    requested.current = undefined;
    setRequest(undefined);
  }, []);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function search(input: EventTarget | null) {
      if (!(input instanceof HTMLInputElement) || !input.matches('.dc-search [name=q]')) return;
      const text = input.value.trim();
      if (requested.current?.input === input && requested.current.text === text) return;
      const clear = input.form?.querySelector<HTMLButtonElement>('.dc-clear');
      if (clear) clear.hidden = !text;
      const list = input.form?.querySelector<HTMLElement>('#dc-suggestions');
      if (!text || !list || document.activeElement !== input) return close();
      // Android keyboards can keep composition open until a space or Enter.
      // Read the visible text after a pause without committing the IME edit.
      requested.current = { input, list, text, id: ++serial.current };
      setRequest(requested.current);
    }
    const suggest = (event: Event) => search(event.target);
    root.addEventListener('input', suggest, { signal });
    root.addEventListener('compositionend', suggest, { signal });
    root.addEventListener('focusin', suggest, { signal });
    // A user may already be typing into the server-rendered search box
    // while the deferred scripts are still on the wire.
    if (root.contains(document.activeElement)) search(document.activeElement);
    root.addEventListener('focusout', event => {
      if (!(event.target instanceof Element && event.target.closest('.dc-search'))) return;
      // A fragment transition may move the current form into the fresh
      // header and restore focus in the same frame. Keep its live results.
      queueMicrotask(() => {
        if (!root.querySelector('.dc-search')?.contains(document.activeElement)) close();
      });
    }, { signal });
    root.addEventListener('mousedown', event => {
      if (event.target instanceof Element && event.target.closest('#dc-suggestions')) event.preventDefault();
    }, { signal });
    document.addEventListener('pointerdown', event => {
      if (event.target instanceof Element && !event.target.closest('.dc-search')) close();
    }, { signal });
    root.addEventListener('keydown', event => {
      const input = event.target;
      if (event.isComposing || !(input instanceof HTMLInputElement) || !input.matches('.dc-search [name=q]')) return;
      if (requested.current?.input !== input) return;
      const { list } = requested.current;
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
      if (list.hidden) return;
      const options = [...list.querySelectorAll<HTMLElement>('[role=option]')];
      const active = options.findIndex(option => option.id === input.getAttribute('aria-activedescendant'));
      if (event.key === 'Enter' && active >= 0) { event.preventDefault(); options[active]!.click(); return; }
      if (!options.length || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const index = event.key === 'ArrowDown' ? (active + 1) % options.length : (active < 1 ? options.length : active) - 1;
      options.forEach((option, i) => option.setAttribute('aria-selected', String(i === index)));
      const selected = options[index]!;
      input.setAttribute('aria-activedescendant', selected.id);
      selected.scrollIntoView({ block: 'nearest' });
    }, { signal });
    root.addEventListener('click', event => {
      if (!(event.target instanceof Element && event.target.closest('.dc-clear'))) return;
      const input = root.querySelector<HTMLInputElement>('.dc-search [name=q]');
      if (!input) return;
      input.value = '';
      input.focus();
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }, { signal });
    return () => controller.abort();
  }, [root, close]);
  const suggestions = request && <Suggestions key={request.id} root={root} request={request} report={report} />;
  return { close, suggestions };
}

export function mountCatalog(root: HTMLElement | null, Screen: ComponentType<{ root: HTMLElement }>) {
  const status = document.getElementById('dc-status');
  if (root && status) flushSync(() => createRoot(status).render(<Screen root={root} />));
}
