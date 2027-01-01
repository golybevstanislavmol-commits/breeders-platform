import { useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { query } from './query';

type Mode = 'navigate' | 'more' | 'back';
type Job = { url: URL; mode: Mode; origin?: HTMLElement; serial: number };
type Store = {
  root: HTMLElement; status: HTMLElement;
  read(path: string, mode: 'more' | 'list', signal: AbortSignal): Promise<HTMLElement>;
  setup(): void; close(): void; closeFilters(): void; counts(fragment: HTMLElement): void;
  restorePacks(grid: HTMLElement): void; settled(): Promise<void>; revision(): number;
};

function displayList(root: HTMLElement, list: boolean) {
  root.querySelector('.dc-grid')?.classList.toggle('is-list', list);
  for (const button of root.querySelectorAll<HTMLElement>('.dc-view-toggle'))
    button.setAttribute('aria-pressed', String((button.dataset.view === 'list') === list));
}

// Retain the server's authorised HTML, including forms, prices and the single
// adaptive grid. Replace it only after a successful read of the current city.
function install(store: Store, doc: HTMLElement, { url, mode, origin }: Job, list: boolean) {
  const { root } = store;
  if (mode === 'more') {
    const grid = root.querySelector<HTMLElement>('.dc-grid');
    const extra = doc.querySelector<HTMLElement>('.dc-grid');
    const next = doc.querySelector('.dc-more');
    const more = root.querySelector('.dc-more');
    if (!more || !grid || !extra || Number(extra.dataset.page) !== Number(grid.dataset.page) + 1)
      throw Error('Каталог изменился. Обновите страницу.');
    store.counts(doc);
    grid.dataset.page = extra.dataset.page!;
    store.restorePacks(extra);
    grid.append(...extra.children);
    if (next) more.replaceWith(next);
    else more.remove();
    return;
  }
  if (mode === 'navigate') {
    const from = new URL(location.href);
    const dcAnchor = origin && { id: origin.dataset.product, top: origin.getBoundingClientRect().top };
    if (dcAnchor && url.searchParams.has('page')) from.searchParams.set('page', url.searchParams.get('page')!);
    history.replaceState({ ...history.state, dcScroll: scrollY, dcAnchor }, '', from);
    history.pushState({ dcFromCard: dcAnchor ? from.pathname : null }, '', url);
  }
  root.replaceChildren(...doc.children);
  store.setup();
  displayList(root, list);
  if (mode === 'navigate') {
    window.scrollTo(0, 0);
    root.querySelector<HTMLElement>('.dc-detail .dc-pane:not([hidden]) h1')?.focus({ preventScroll: true });
  } else {
    const anchor = history.state?.dcAnchor;
    const card = anchor && Array.from(root.querySelectorAll<HTMLElement>('.dc-grid .dc-card'))
      .find(el => el.dataset.product === anchor.id);
    window.scrollTo(0, card ? scrollY + card.getBoundingClientRect().top - anchor.top : history.state?.dcScroll || 0);
    if (card) card.querySelector('.dc-pane:not([hidden]) h2 a')?.focus({ preventScroll: true });
  }
}

function savedView() {
  try { return localStorage.getItem('ll:catalog:view') === 'list'; }
  catch { return false; }
}

function createCatalog(store: Store) {
  let serial = 0;
  let navigate: (job: Job) => void;
  let report: (text: string) => void;
  const { root, status } = store;
  function load(path: string, mode: Mode = 'navigate', origin?: HTMLElement) {
    const url = new URL(path, location.href);
    if (url.origin !== location.origin || !['/catalog', '/favorites'].includes(url.pathname)) return;
    if (url.pathname.length + url.search.length > 3500) return report('Слишком много условий. Снимите часть фильтров.');
    if (mode !== 'more') store.closeFilters();
    store.close();
    flushSync(() => navigate({ url, mode, serial: ++serial, ...(origin ? { origin } : {}) }));
  }

  function Catalog() {
    const [list, setList] = useState(savedView);
    const [job, setJob] = useState<Job>();
    const [message, setMessage] = useState('');
    const [failed, setFailed] = useState(false);
    useLayoutEffect(() => {
      navigate = job => { setMessage(''); setFailed(false); setJob(job); };
      report = setMessage;
      const back = () => load(location.href, 'back');
      const change = (event: MouseEvent) => {
        const button = event.target instanceof Element && event.target.closest<HTMLElement>('.dc-view-toggle');
        if (!button) return;
        setList(button.dataset.view === 'list');
        try { localStorage.setItem('ll:catalog:view', button.dataset.view!); } catch { /* private browsing */ }
      };
      root.addEventListener('click', change);
      window.addEventListener('popstate', back);
      return () => {
        root.removeEventListener('click', change);
        window.removeEventListener('popstate', back);
      };
    }, []);
    useLayoutEffect(() => displayList(root, list), [list]);
    useLayoutEffect(() => { status.hidden = !message; }, [message]);
    useLayoutEffect(() => {
      if (!job) {
        root.removeAttribute('aria-busy');
        const more = root.querySelector<HTMLAnchorElement>('.dc-more');
        if (failed || !more || !window.IntersectionObserver) return;
        const observer = new IntersectionObserver(entries => {
          if (more.isConnected && entries.some(entry => entry.isIntersecting)) load(more.href, 'more');
        }, { rootMargin: '280px' });
        observer.observe(more);
        return () => observer.disconnect();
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
              await store.settled();
              if (signal.aborted) break;
              const revision = store.revision();
              const doc = await store.read(job.url.href, job.mode === 'more' ? 'more' : 'list', signal);
              if (signal.aborted || job.serial !== serial) break;
              if (revision !== store.revision()) continue;
              install(store, doc, job, root.querySelector('.dc-grid')?.classList.contains('is-list') ?? list);
              break;
            }
          } catch (error) {
            if (!signal.aborted) {
              setFailed(true);
              setMessage(error instanceof Error && !(error instanceof TypeError) ? error.message :
                'Не удалось загрузить товары. Проверьте подключение.');
            }
          } finally {
            if (!signal.aborted && serial === job.serial) setJob(undefined);
          }
          return null;
        }
      }).catch(() => {}); // Cancellation on subsequent navigation.
      return () => { void query.cancelQueries({ queryKey, exact: true }); };
    }, [job, failed]);
    return <>{message}</>;
  }
  const ui = createRoot(status);
  flushSync(() => ui.render(<Catalog />));
  return { load, message(text: string) { flushSync(() => report(text)); } };
}
Object.assign(window, { LigaCatalog: createCatalog });
