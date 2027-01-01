import { enter } from './motion';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { hydrateRoot } from 'react-dom/client';
import { query } from './query';

type Args = { q: string; filters: string; scope?: string; sort: string; tab: string; page: string };
type Filters = Record<string, string | string[]>;
type Job = { args: Args; delay: number; y?: number };
type Preview = { label: string; disabled: boolean; job?: Job };
const root = document.querySelector<HTMLElement>('section.sl[data-key]')!;
const find = <T extends Element = HTMLElement>(selector: string, node: ParentNode = root) => node.querySelector<T>(selector)!;
const all = <T extends Element = HTMLElement>(selector: string) => root.querySelectorAll<T>(selector);
const form = () => find<HTMLFormElement>('form[role=search]');
const drawer = () => find<HTMLDialogElement>('dialog.sl-dialog');
const input = () => find<HTMLInputElement>('[name=q]');
const storageKey = 'll-list-' + root.dataset.kind;
const narrow = matchMedia('(max-width:720px)');
const prompt = input().getAttribute('aria-label') || '';
const shortPrompt = root.dataset.kind === 'clients' ? 'Имя, телефон, питомник, № заказа' : '№ заказа, клиент, адрес';

function fields(node: ParentNode): Args {
  const current = find<HTMLFormElement>('form[role=search]', node);
  const data = new FormData(current);
  return {
    q: String(data.get('q')), sort: String(data.get('sort')), tab: String(data.get('tab')),
    filters: String(data.get('filters')), page: current.dataset.page || '1',
    ...(data.has('scope') ? {scope: String(data.get('scope'))} : {})
  };
}
function criteria({q, scope, sort, tab, filters}: Args) {
  const normalized = Object.entries(JSON.parse(filters) as Filters).sort(([a],[b]) => a.localeCompare(b))
    .map(([k,v]) => [k, Array.isArray(v) ? v.sort() : v]);
  return JSON.stringify([q.trim(), scope, sort, tab, normalized]);
}
function save(args: Args) {
  try {
    sessionStorage.setItem(storageKey, JSON.stringify({ k: root.dataset.key, at: Date.now(), args, y: scrollY }));
  } catch { /* Storage can be unavailable in a private tab. */ }
}
function restore(initial: Args): Job | null {
  const clients = root.dataset.kind === 'clients';
  if (clients && location.search.startsWith('?employee=')) return null;
  try {
    const old = JSON.parse(sessionStorage.getItem(storageKey) || 'null');
    sessionStorage.removeItem(storageKey);
    if (!old || old.k !== root.dataset.key || !(Date.now() - old.at < 1800000)) return null;
    if (typeof old.lookup === 'string') {
      if (location.pathname === '/' && !location.search && Date.now() - old.at < 60000 && old.lookup.trim())
        return { args: {...initial, q: old.lookup}, delay: 0, y: 0 };
      return null;
    }
    const back = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'back_forward';
    const card = document.referrer.startsWith(location.origin + '/') && (clients ||
      /^\/(orders\/\d+|history\/[ad]\d+|v2\/orders\/[\da-f-]+|manager\/v2-orders\/[\da-f-]+)$/.test(new URL(document.referrer).pathname));
    if (!['/', '/clients', '/search'].includes(location.pathname) || !(back || card)) return null;
    const args: Args = old.args;
    if (!args || typeof args.q !== 'string' || typeof args.filters !== 'string' || !Number.isFinite(old.y)) return null;
    if (criteria(initial) === criteria(args) && args.page === initial.page) scrollTo(0, old.y);
    else return { args, delay: 0, y: old.y };
  } catch { /* Ignore invalid or unavailable saved state. */ }
  return null;
}

// Only metadata about a running read belongs to Query. Terms, tokens, client
// names and the authorized list remain outside its keys and cached data.
let serial = 0;
function useRead(job: Job | undefined, preview: boolean,
  onResponse: (response: Response, signal: AbortSignal) => Promise<void>, onFailure: () => void) {
  const receive = useEffectEvent(onResponse);
  const fail = useEffectEvent(onFailure);
  useEffect(() => {
    if (!job) return;
    const key = ['staff', ++serial];
    const timer = window.setTimeout(() => {
      void query.fetchQuery({
        queryKey: key,
        queryFn: async ({signal}) => {
          try {
            const body = new URLSearchParams({...job.args, token: find<HTMLInputElement>('[name=token]', form()).value});
            if (preview) body.set('preview', 'count');
            const response = await fetch(form().action, {method: 'POST', body, signal, credentials: 'same-origin', redirect: 'error'});
            if (!response.ok) throw Error('list');
            if (!signal.aborted) await receive(response, signal);
          } catch {
            if (!signal.aborted) fail();
          }
          return null;
        }
      }).catch(() => {}); // A cancelled query has no error to present.
    }, job.delay);
    return () => {
      clearTimeout(timer);
      void query.cancelQueries({queryKey: key, exact: true});
    };
  }, [job, preview]);
}

// The server renders every authorized row, count and paging control once.
// Swap only its named regions. Never detach the hydrated search field or
// rebuild a list from an untrusted saved state.
function install(next: HTMLElement) {
  if (next.dataset.key !== root.dataset.key || next.dataset.kind !== root.dataset.kind) throw Error('session');
  const args = fields(next);
  const active = document.activeElement;
  const focus = active?.matches('[name=sort]') ? '[name=sort]' : active?.matches('[name=scope]') ? '[name=scope]' :
    active?.matches('[name=pick]') ? '.sl-tabs [aria-pressed=true]' : active?.matches('.sl-filters') ? '.sl-filters' : '';
  const parts = ['[data-meta]', '.sl-tabs', '.sl-filters', '.sl-sort', '[data-results]', 'dialog.sl-dialog', '[data-extra]'];
  const replacements = parts.map(selector => ({old: find(selector), fresh: find(selector, next)}));
  if (replacements.some(p => !p.fresh || !p.old)) throw Error('list');
  for (const {old, fresh} of replacements) old.replaceWith(fresh);
  enter(find('[data-results]'));
  form().dataset.page = args.page;
  if (focus) find(focus)?.focus({preventScroll: true});
  return args;
}

function draft(): Filters {
  const values: Filters = {};
  for (const el of all<HTMLInputElement>('input[data-key]:checked')) {
    const key = el.dataset.key!;
    const selected = values[key];
    if (Array.isArray(selected)) selected.push(el.value);
    else values[key] = [el.value];
  }
  for (const el of all<HTMLInputElement>('[data-date]')) if (el.value) values[el.dataset.date!] = el.value;
  return values;
}
function countLabel(total: number): Preview {
  return {disabled: !total, label: total ? 'Показать · ' + total : 'Нет совпадений'};
}

function StaffList({initial}: {initial: Args}) {
  const [shown, setShown] = useState(initial);
  const [args, setArgs] = useState(initial);
  const [job, setJob] = useState<Job>();
  const [preview, setPreview] = useState<Preview>();
  const [failed, setFailed] = useState(false);
  const [short, setShort] = useState(false);
  const leaving = useRef(false);

  function load(patch: Partial<Args> = {}, delay = 0, y?: number) {
    const next = {...args, page: '1', ...patch};
    setArgs(next);
    setFailed(false);
    setJob({args: next, delay, ...(y == null ? {} : {y})});
  }
  useRead(job, false, async (response, signal) => {
    const html = await response.text();
    if (signal.aborted) return;
    const next = new DOMParser().parseFromString(html, 'text/html');
    const accepted = install(find('section.sl', next));
    setShown(accepted);
    const current = document.activeElement === input() ? {...accepted, q: args.q} : accepted;
    setArgs(current);
    if (job?.y != null) {
      await document.fonts?.ready;
      if (signal.aborted) return;
      scrollTo(0, job.y);
    }
    if (!leaving.current) save(current);
    setJob(undefined);
  }, () => {
    setFailed(true);
    setJob(undefined);
  });
  useRead(preview?.job, true, async (response, signal) => {
    const {total} = await response.json();
    if (!Number.isSafeInteger(total) || total < 0) throw Error('count');
    if (!signal.aborted) setPreview(countLabel(total));
  }, () => setPreview({label: 'Показать', disabled: false}));

  useLayoutEffect(() => {
    if (job) root.setAttribute('aria-busy', 'true');
    else root.removeAttribute('aria-busy');
  }, [job]);
  useLayoutEffect(() => {
    if (!preview) return;
    const apply = find<HTMLButtonElement>('[data-apply]');
    apply.disabled = preview.disabled;
    apply.textContent = preview.label;
  }, [preview]);
  function recount() {
    const f = draft();
    for (const date of all<HTMLInputElement>('[data-date]'))
      date.nextElementSibling!.textContent = date.value ? date.value.split('-').reverse().join('.') : 'дд.мм.гггг';
    for (const b of all('[data-day]')) b.setAttribute('aria-pressed', String(b.dataset.day === f.due));
    const next = {...args, page: '1', filters: JSON.stringify(f)};
    if (f.from && f.to && f.from > f.to) setPreview({label: 'Проверьте даты', disabled: true});
    else if (criteria(next) === criteria(shown)) setPreview(countLabel(Number(find('.sl-count').dataset.total)));
    else setPreview({label: 'Считаем…', disabled: true, job: {args: next, delay: 160}});
  }
  function resetDraft(clear: boolean) {
    for (const el of all<HTMLInputElement>('dialog input')) {
      if (el.type === 'checkbox') el.checked = !clear && el.defaultChecked;
      else el.value = clear ? '' : el.defaultValue;
    }
    for (const label of all('.sl-options label')) label.hidden = false;
    recount();
  }
  const events = useEffectEvent((event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const dialog = drawer();
    if (event.type === 'close' && target === dialog) {
      setPreview(undefined);
      if (!job && criteria(args) !== criteria(shown)) load();
    } else if (event.type === 'input' && target instanceof HTMLInputElement) {
      if (target.matches('.sl-find')) {
        const word = target.value.trim().toLocaleLowerCase('ru');
        for (const label of target.nextElementSibling!.querySelectorAll('label'))
          label.hidden = !label.textContent.toLocaleLowerCase('ru').includes(word);
      } else if (target.matches('[data-key],[data-date]')) recount();
    } else if (event.type === 'change' && target instanceof HTMLSelectElement) {
      load({[target.name]: target.value});
    } else if (event instanceof SubmitEvent && target === form()) {
      event.preventDefault();
      if (dialog.open) {
        find<HTMLButtonElement>('[data-apply]').click();
        return;
      }
      const b = event.submitter;
      if (b instanceof HTMLButtonElement && b.name === 'page') load({page: b.value}, 0, 0);
      else if (b instanceof HTMLButtonElement && b.name === 'pick') load({tab: b.value});
      else load();
    } else if (event instanceof KeyboardEvent && event.key === 'Enter' && !event.isComposing && target.matches('.sl-find')) {
      event.preventDefault();
    } else if (event instanceof MouseEvent && event.type === 'click') {
      if (target.closest('a')) { if (!leaving.current) save(args); return; }
      if (target === dialog) {
        const rect = dialog.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientY < rect.top) dialog.close();
      }
      const b = target.closest('button');
      if (!b) return;
      if (b.matches('.sl-filters')) {
        setJob(undefined);
        resetDraft(false);
        dialog.showModal();
        find('.sl-inside').scrollTop = 0;
      } else if (b.matches('[data-close]')) dialog.close();
      else if (b.matches('[data-day]')) {
        const due = find<HTMLInputElement>('[data-date=due]');
        due.value = due.value === b.dataset.day ? '' : b.dataset.day!;
        recount();
      } else if (b.matches('[data-clear]')) resetDraft(true);
      else if (b.matches('[data-apply]')) {
        const filters = JSON.stringify(draft());
        dialog.close();
        if (criteria({...args, filters}) !== criteria(shown)) load({filters});
      } else if (b.matches('[data-drop]')) {
        const f = JSON.parse(shown.filters) as Filters;
        const key = b.dataset.drop!;
        const v = f[key];
        if (Array.isArray(v)) v.splice(Number(b.dataset.index), 1);
        if (!Array.isArray(v) || !v.length) delete f[key];
        load({filters: JSON.stringify(f)});
      } else if (b.matches('[data-reset]')) load({filters: '{}'});
      else if (b.matches('[data-all]')) load({filters: '{}', q: '', tab: 'all'});
    }
  });
  const hide = useEffectEvent(() => {
    if (!leaving.current) save(args);
    setJob(undefined);
    setPreview(undefined);
  });
  useLayoutEffect(() => {
    const change = () => setShort(narrow.matches);
    const clear = (e: SubmitEvent) => {
      if (!(e.target instanceof HTMLFormElement && e.target.matches('[action="/logout"],[action="/preview"]'))) return;
      leaving.current = true;
      try { sessionStorage.removeItem('ll-list-orders'); sessionStorage.removeItem('ll-list-clients'); } catch {}
    };
    const controller = new AbortController();
    const {signal} = controller;
    for (const type of ['input', 'change', 'submit', 'click', 'keydown', 'close'])
      root.addEventListener(type, events, {signal, capture: type === 'close'});
    document.addEventListener('submit', clear, {signal});
    window.addEventListener('pagehide', hide, {signal});
    narrow.addEventListener('change', change, {signal});
    change();
    const old = restore(initial);
    if (old) { setArgs(old.args); setJob(old); }
    root.dataset.hydrated = 'true';
    return () => controller.abort();
  }, [initial]);

  return <>
    <input type="search" name="q" value={args.q} maxLength={120} placeholder={short ? shortPrompt : prompt} aria-label={prompt}
      onChange={e => {
        const q = e.currentTarget.value;
        if ((e.nativeEvent as InputEvent).isComposing) { setArgs({...args, q}); setJob(undefined); }
        else load({q}, 300);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); load(); }
      }} />
    <button type="button" aria-label="Очистить поиск" data-empty="" hidden={!args.q}
      onClick={() => { input().focus(); load({q: ''}); }}>×</button>
    {failed && createPortal(<p role="alert" data-error="">Не удалось обновить список. Проверьте условия и повторите поиск.</p>, find('[data-notice]'))}
  </>;
}

hydrateRoot(find('[data-entry]'), <StaffList initial={fields(root)} />);
