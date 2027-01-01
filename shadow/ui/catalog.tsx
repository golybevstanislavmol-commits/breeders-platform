import { enter } from './motion';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { query } from './query';

import { counts, formPath, readCatalog } from './catalogApi';
import { useCatalogActions } from './CatalogActions';
import { useCatalogMedia } from './CatalogMedia';
import { useCatalogFilters } from './CatalogFilters';
import { statusRegion, useCatalogSearch } from './CatalogSearch';
import { useCitySelection } from './ShopCity';

type Mode = 'navigate' | 'more' | 'back';
type Job = { url: URL; mode: Mode; origin?: HTMLElement; serial: number };
function displayList(root: HTMLElement, list: boolean) {
  root.querySelector('.dc-grid')?.classList.toggle('is-list', list);
  for (const button of root.querySelectorAll<HTMLElement>('.dc-view-toggle'))
    button.setAttribute('aria-pressed', String((button.dataset.view === 'list') === list));
}

// Retain the server's authorised HTML, including forms, prices and the single
// adaptive grid. Replace it only after a successful read of the current city.
function install(root: HTMLElement, doc: HTMLElement, { url, mode, origin }: Job, list: boolean,
  setup: () => void, restorePacks: (grid: HTMLElement) => void, editing?: HTMLInputElement) {
  if (mode === 'more') {
    const grid = root.querySelector<HTMLElement>('.dc-grid');
    const extra = doc.querySelector<HTMLElement>('.dc-grid');
    const next = doc.querySelector('.dc-more');
    const more = root.querySelector('.dc-more');
    if (!more || !grid || !extra || Number(extra.dataset.page) !== Number(grid.dataset.page) + 1)
      throw Error('Каталог изменился. Обновите страницу.');
    counts(root, doc);
    grid.dataset.page = extra.dataset.page!;
    restorePacks(extra);
    grid.append(...extra.children);
    if (next) more.replaceWith(next);
    else more.remove();
    return;
  }
  if (mode === 'navigate') {
    const from = new URL(location.href);
    const dcAnchor = origin && { id: origin.dataset.product, top: origin.getBoundingClientRect().top };
    if (dcAnchor && url.searchParams.has('page')) from.searchParams.set('page', url.searchParams.get('page')!);
    // The browser otherwise restores the tall grid's offset on the shorter
    // product page just after popstate, before the fresh grid has arrived.
    // Set this on the entry we are leaving, before pushState copies its mode.
    history.scrollRestoration = 'manual';
    history.replaceState({ ...history.state, dcScroll: scrollY, dcAnchor }, '', from);
    history.pushState({ dcFromCard: dcAnchor ? from.pathname : null }, '', url);
  }
  const replacement = editing && editing === document.activeElement ?
    doc.querySelector<HTMLFormElement>('form.dc-search') : null;
  const kind = (form: HTMLFormElement) => form.querySelector<HTMLInputElement>('[name=kind]')?.value;
  const draft = replacement && editing?.form && kind(replacement) === kind(editing.form) ? {
    form: editing.form, input: editing, start: editing.selectionStart, end: editing.selectionEnd,
    direction: editing.selectionDirection, menu: editing.form.querySelector<HTMLElement>('[role=listbox]')
  } : null;
  const top = draft?.menu?.scrollTop ?? 0;
  root.replaceChildren(...doc.children);
  // Keep only the search form, including the live request and selected
  // option. Other parts of the header still come from the fresh response.
  if (draft && replacement) replacement.replaceWith(draft.form);
  setup();
  displayList(root, list);
  if (draft) {
    draft.input.focus({ preventScroll: true });
    draft.input.setSelectionRange(draft.start, draft.end, draft.direction ?? 'none');
    if (draft.menu) draft.menu.scrollTop = top;
    return;
  }
  if (mode === 'navigate') {
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    root.querySelector<HTMLElement>('.dc-detail .dc-pane:not([hidden]) h1')?.focus({ preventScroll: true });
  } else {
    const anchor = history.state?.dcAnchor;
    const card = anchor && Array.from(root.querySelectorAll<HTMLElement>('.dc-grid .dc-card'))
      .find(el => el.dataset.product === anchor.id);
    const top = card ? scrollY + card.getBoundingClientRect().top - anchor.top : history.state?.dcScroll || 0;
    window.scrollTo({ left: 0, top, behavior: 'instant' });
    if (card) card.querySelector('.dc-pane:not([hidden]) h2 a')?.focus({ preventScroll: true });
  }
}

function savedView() {
  try { return localStorage.getItem('ll:catalog:view') === 'list'; }
  catch { return false; }
}

function Catalog({ root, status }: { root: HTMLElement; status: HTMLElement }) {
  const [list, setList] = useState(savedView);
  const [job, setJob] = useState<Job>();
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const serial = useRef(0);
  const report = useCallback((text = '') => setMessage(text), []);
  const { setupActions, settled, revision } = useCatalogActions(root, report);
  const { setupMedia, restorePacks } = useCatalogMedia(root);
  const closeSearch = useCatalogSearch(root, report);
  useCitySelection(root);

  const load = useCallback((path: string, mode: Mode = 'navigate', origin?: HTMLElement) => {
    const url = new URL(path, location.href);
    if (url.origin !== location.origin || !['/catalog', '/favorites'].includes(url.pathname)) return;
    if (url.pathname === '/catalog' && root.dataset.flag === 'yellow') url.searchParams.set('flag', 'yellow');
    if (url.pathname.length + url.search.length > 3500) return report('Слишком много условий. Снимите часть фильтров.');
    report();
    setFailed(false);
    setJob({ url, mode, serial: ++serial.current, ...(origin ? { origin } : {}) });
  }, [report]);

  const { setupFilters, closeFilters } = useCatalogFilters(root, load);
  const setup = useCallback(() => {
    setupMedia();
    setupActions();
    setupFilters();
  }, [setupMedia, setupActions, setupFilters]);
  useLayoutEffect(() => {
    setup();
    root.classList.add('dc-ready');
    document.documentElement.classList.remove('dc-init');
    const controller = new AbortController();
    const { signal } = controller;
    // Full-document visits, including cart and checkout, retain native restoration.
    window.addEventListener('pagehide', () => { history.scrollRestoration = 'auto'; }, { signal });
    window.addEventListener('popstate', () => load(location.href, 'back'), { signal });
    root.addEventListener('submit', event => {
      if (event.target instanceof HTMLFormElement && event.target.matches('.dc-search') && !event.defaultPrevented) {
        event.preventDefault();
        load(formPath(event.target));
      }
    }, { signal });
    root.addEventListener('click', event => {
      if (!(event.target instanceof Element) || event.defaultPrevented) return;
      const button = event.target.closest<HTMLElement>('.dc-view-toggle');
      if (button) {
        if (button.getAttribute('aria-pressed') !== 'true') enter(root.querySelector('.dc-grid'));
        setList(button.dataset.view === 'list');
        try { localStorage.setItem('ll:catalog:view', button.dataset.view!); } catch { /* private browsing */ }
        return;
      }
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
      const link = event.target.closest<HTMLAnchorElement>('a');
      if (!link?.matches('[data-dc-link],.dc-more,.ll-nav [data-section=favorites]')) return;
      event.preventDefault();
      const from = history.state?.dcFromCard;
      if (from && link.pathname === from && (from === '/favorites' || link.matches('.dc-back:not([rel])'))) {
        history.back();
        return;
      }
      load(link.href, link.classList.contains('dc-more') ? 'more' : 'navigate',
        link.closest<HTMLElement>('.dc-grid .dc-card') ?? undefined);
    }, { signal });
    return () => controller.abort();
  }, [root, setup, load]);
  useLayoutEffect(() => displayList(root, list), [root, list]);
  useLayoutEffect(() => { status.hidden = !message; }, [status, message]);
  useLayoutEffect(() => {
    if (!job) {
      root.removeAttribute('aria-busy');
      const more = root.querySelector<HTMLAnchorElement>('.dc-more');
      if (failed || !more || !window.IntersectionObserver) return;
      const current = serial.current;
      const observer = new IntersectionObserver(entries => {
        if (serial.current === current && more.isConnected && entries.some(entry => entry.isIntersecting))
          load(more.href, 'more');
      }, { rootMargin: '280px' });
      observer.observe(more);
      return () => observer.disconnect();
    }
    if (job.mode !== 'more') { closeFilters(); closeSearch(); }
    // A pending result must not erase a newer query. Typing after the
    // navigation began is distinct from the previous submitted search.
    let editing: HTMLInputElement | undefined;
    const remember = (event: Event) => {
      if (event.target instanceof HTMLInputElement && event.target.matches('.dc-search [name=q]'))
        editing = event.target;
    };
    if (job.mode !== 'more') {
      root.addEventListener('input', remember);
      root.addEventListener('focusin', remember);
    }
    root.setAttribute('aria-busy', 'true');
    const queryKey = ['catalog', job.serial];
    void query.fetchQuery({
      queryKey,
      queryFn: async ({ signal }) => {
        try {
          // A tap during the read invalidates it. Wait for writes to finish
          // before requesting another view, never replay a cart mutation.
          while (!signal.aborted) {
            await settled();
            if (signal.aborted) break;
            const before = revision();
            const doc = await readCatalog(root, job.url.href, job.mode === 'more' ? 'more' : 'list', signal);
            if (signal.aborted || job.serial !== serial.current) break;
            if (before !== revision()) continue;
            install(root, doc, job, root.querySelector('.dc-grid')?.classList.contains('is-list') ?? list, setup, restorePacks, editing);
            break;
          }
        } catch (error) {
          if (!signal.aborted && job.serial === serial.current) {
            setFailed(true);
            report(error instanceof Error && !(error instanceof TypeError) ? error.message :
              'Не удалось загрузить товары. Проверьте подключение.');
          }
        } finally {
          if (!signal.aborted && serial.current === job.serial) setJob(undefined);
        }
        return null;
      }
    }).catch(() => {}); // Cancellation on subsequent navigation.
    return () => {
      root.removeEventListener('input', remember);
      root.removeEventListener('focusin', remember);
      void query.cancelQueries({ queryKey, exact: true });
    };
  }, [job, failed, load, root, closeFilters, closeSearch, setup, restorePacks, revision, settled, report]);
  return <>{message}</>;
}

const root = document.getElementById('ll-catalog');
if (root) {
  const status = statusRegion(root);
  flushSync(() => createRoot(status).render(<Catalog root={root} status={status} />));
}
