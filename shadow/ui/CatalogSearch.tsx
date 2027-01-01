import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CityChanged, readCatalog, waitForInput } from './catalogApi';
import { query } from './query';

type Request = { input: HTMLInputElement; text: string; id: number };

// A single combobox for both the full storefront and the shopper header.
// Suggestions are supplied by the same server search as a normal GET.
export function useCatalogSearch(root: HTMLElement, report: (text: string) => void) {
  const [request, setRequest] = useState<Request>();
  const serial = useRef(0);
  const panel = () => root.querySelector<HTMLElement>('#dc-suggestions');
  const close = useCallback(() => {
    serial.current++;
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
    if (!data || !list) return; // Search is usable even without suggestions.
    list.replaceChildren(...data.children);
    list.hidden = false;
    request.input.setAttribute('aria-expanded', 'true');
  }, [request, data, error, report, root]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function suggest(event: Event) {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.matches('.dc-search [name=q]')) return;
      close();
      const text = input.value.trim();
      const clear = input.form?.querySelector<HTMLButtonElement>('.dc-clear');
      if (clear) clear.hidden = !text;
      if (text.length >= 2 && !(event instanceof InputEvent && event.isComposing))
        setRequest({ input, text, id: serial.current });
    }
    root.addEventListener('input', suggest, { signal });
    root.addEventListener('compositionend', suggest, { signal });
    root.addEventListener('focusin', suggest, { signal });
    root.addEventListener('focusout', event => {
      if (event.target instanceof Element && event.target.closest('.dc-search') &&
          !(event.relatedTarget instanceof Element && event.relatedTarget.closest('.dc-search'))) close();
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
      if (!list || list.hidden) return;
      if (event.key === 'Escape') { event.preventDefault(); close(); return; }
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
