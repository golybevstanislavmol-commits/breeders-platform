import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CityChanged, readCatalog, waitForInput } from './catalogApi';
import { query } from './query';
import { enter } from './motion';

type Request = { input: HTMLInputElement; text: string; id: number };

function message(list: HTMLElement, input: HTMLInputElement, text: string) {
  const note = document.createElement('p');
  note.setAttribute('role', 'status');
  note.textContent = text;
  list.replaceChildren(note);
  list.hidden = false;
  input.setAttribute('aria-expanded', 'true');
}

// A single combobox for both the full storefront and the shopper header.
// Suggestions are supplied by the same server search as a normal GET.
export function useCatalogSearch(root: HTMLElement, report: (text: string) => void) {
  const [request, setRequest] = useState<Request>();
  const serial = useRef(0);
  const requested = useRef<Request | undefined>(undefined);
  const panel = () => root.querySelector<HTMLElement>('#dc-suggestions');
  const close = useCallback(() => {
    serial.current++;
    requested.current = undefined;
    setRequest(undefined);
    const list = root.querySelector<HTMLElement>('#dc-suggestions');
    if (list) list.hidden = true;
    const input = root.querySelector('.dc-search [name=q]');
    input?.setAttribute('aria-expanded', 'false');
    input?.removeAttribute('aria-activedescendant');
  }, [root]);
  const { data, error } = useQuery({
    queryKey: ['catalog-suggestions', request?.id],
    enabled: Boolean(request),
    queryFn: async ({ signal }) => {
      const { input, text } = request!;
      const kind = input.form?.querySelector<HTMLInputElement>('[name=kind]')?.value ?? '';
      await waitForInput(signal, 150);
      return readCatalog(root, '/catalog?' + new URLSearchParams({ q: text, kind }), 'suggest', signal);
    }
  }, query);
  useLayoutEffect(() => {
    if (!request || request.id !== serial.current || document.activeElement !== request.input ||
        request.input.value.trim() !== request.text) return;
    if (error instanceof CityChanged) report(error.message);
    const list = panel();
    if (!list || error instanceof CityChanged) return;
    if (error) {
      message(list, request.input, 'Не удалось загрузить подсказки. Нажмите «Найти», чтобы открыть результаты.');
      return;
    }
    if (!data) {
      const timer = setTimeout(() => {
        if (serial.current === request.id && document.activeElement === request.input)
          message(list, request.input, 'Ищем товары…');
      }, 420);
      return () => clearTimeout(timer);
    }
    list.replaceChildren(...data.children);
    list.scrollTop = 0;
    list.hidden = false;
    enter(list);
    request.input.setAttribute('aria-expanded', 'true');
  }, [request, data, error, report, root]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function search(input: EventTarget | null) {
      if (!(input instanceof HTMLInputElement) || !input.matches('.dc-search [name=q]')) return;
      const text = input.value.trim();
      if (requested.current?.input === input && requested.current.text === text) return;
      close();
      const clear = input.form?.querySelector<HTMLButtonElement>('.dc-clear');
      if (clear) clear.hidden = !text;
      if (!text || document.activeElement !== input) return;
      if (text.length === 1) {
        const list = panel();
        if (list) message(list, input, 'Введите ещё один символ, чтобы увидеть подсказки.');
        return;
      }
      // Android keyboards can keep composition open until a space or Enter.
      // Read the visible text after a pause without committing the IME edit.
      requested.current = { input, text, id: serial.current };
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
      const list = panel();
      if (!list) return;
      if (event.key === 'Escape' && (!list.hidden || requested.current)) { event.preventDefault(); close(); return; }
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
  return close;
}

export function statusRegion(root: HTMLElement) {
  const status = document.createElement('p');
  status.className = 'dc-status';
  status.hidden = true;
  status.setAttribute('role', 'status');
  root.before(status);
  return status;
}
