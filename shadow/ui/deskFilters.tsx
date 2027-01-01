import { Fragment, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { useQuery } from '@tanstack/react-query';
import { query } from './query';
import { waitForInput } from './catalogApi';
import { enter } from './motion';
import { Icon } from './ProductInfo';

type Choice = { value: string; label: string; count: number };
type Group = {
  key: string; label: string; values: Choice[]; view?: string; limit?: number; hideEmpty?: boolean;
};
type Facets = { groups: Group[]; total: number; stops: number[] };
type Suggestion = { label: string; filter?: { key: string; value: string } };
type Options = {
  el(key: string): HTMLElement;
  request(path: string, options: {signal: AbortSignal}): Promise<Facets>;
  change(): void;
  orderWarehouse: HTMLSelectElement;
  stores: [string, string][];
  priceKind?(): string;
};
type Labels = Map<string, string>;
type Params = URLSearchParams;
const weight = (n: string) => String(+n < 1000 ? +n : +n / 1000).replace('.', ',') + (+n < 1000 ? ' г' : ' кг');
const price = (n: string) => Number(n).toLocaleString('ru-RU') + ' ₽';

function Applied({ filters, labels, remove, count }: {
  filters: Params; labels: Labels; remove(key?: string, value?: string): void; count: HTMLElement;
}) {
  const chips: { title: string; key: string; value?: string }[] = [];
  for (const [key, value] of filters) {
    if (!/^[wp]m(in|ax)$/.test(key)) chips.push({ title: labels.get(key + ':' + value) || value, key, value });
  }
  for (const [key, fmt] of [['w', weight], ['p', price]] as const) {
    const min = filters.get(key + 'min'), max = filters.get(key + 'max');
    if (min || max) chips.push({ key, title: min && max
      ? (min === max ? fmt(min) : fmt(min) + ' — ' + fmt(max)) : min ? 'от ' + fmt(min) : 'до ' + fmt(max!) });
  }
  useLayoutEffect(() => { count.hidden = !chips.length; }, [chips.length, count]);
  return <>
    {createPortal(chips.length, count)}
    {chips.map(({ title, key, value }) => <button key={key + ':' + value} type="button" className="chip-x"
      aria-label={'Убрать фильтр ' + title} onClick={() => remove(key, value)}>{title} ×</button>)}
    {!!chips.length && <button type="button" className="df-clear" onClick={() => remove()}>Сбросить</button>}
  </>;
}

type Draft = { filters: Params; update(key: string, value: string, checked?: boolean): void };
function Facet({ group, counts, filters, update, highlight }: Draft & {
  group: Group; counts: Choice[]; highlight: boolean;
}) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const q = search.trim().toLowerCase();
  const { key, label, view, limit, hideEmpty } = group;
  const selected = filters.getAll(key);
  const totals = new Map(counts.map(item => [item.value, item.count]));
  let count = 0, extra = 0;
  const options = group.values.map(({ label, value }) => {
    const checked = selected.includes(value);
    const total = totals.get(value) || 0;
    const disabled = !total && !checked;
    let hidden = (!!hideEmpty && disabled) || !label.toLowerCase().includes(q);
    if (!hidden) count++;
    if (!hidden && limit && count > limit && !q && !checked) {
      hidden = !expanded;
      extra++;
    }
    const type = view === 'chips' ? 'fchip' : 'check';
    return <label key={value} hidden={hidden} className={type + (checked ? ' on' : disabled ? ' off' : '')}>
      <input type="checkbox" name={key} value={value} disabled={disabled} checked={checked}
        onChange={e => update(key, value, e.currentTarget.checked)} />
      <span>{label}</span><em>{total}</em>
    </label>;
  });
  return <fieldset className={'df-facet' + (highlight ? ' df-highlight' : '')} hidden={!count && !q}>
    <legend>{label}</legend>
    {key === 'brand' && <>
      {document.querySelector('.shadow-desk') && <Icon name="search" />}
      <input type="search" className="brand-search" placeholder="Поиск по брендам" aria-label="Поиск по брендам"
        value={search} onChange={e => setSearch(e.currentTarget.value)} onKeyDown={e => {
          if (e.key === 'Enter') e.preventDefault();
          if (e.key === 'Escape' && search) { e.preventDefault(); setSearch(''); }
        }}/>
    </>}
    <div className={view === 'chips' ? 'fchips' : 'df-options'}>{options}</div>
    {q && !count && <small className="muted">Бренд не найден</small>}
    {!!extra && <button type="button" className="df-expand" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Свернуть' : 'Ещё ' + extra}
    </button>}
  </fieldset>;
}

type Panel = {
  form: HTMLFormElement; groups: HTMLElement; body: HTMLElement; note: HTMLElement;
  apply: HTMLButtonElement; reset: HTMLButtonElement; highlights: Set<string>;
  labels: Labels; initial: Params; params(filters: Params): Params;
  request: Options['request']; save(filters: Params): void; session: number;
};

function validate(form: HTMLFormElement) {
  for (const key of ['w', 'p']) {
    const lo = form.elements.namedItem(key + 'min') as HTMLInputElement | null;
    const hi = form.elements.namedItem(key + 'max') as HTMLInputElement | null;
    if (lo && hi) hi.setCustomValidity(hi.value && +hi.value < +lo.value ? 'Верхняя граница меньше нижней.' : '');
  }
  return form.checkValidity();
}

// Keep the server's choice order stable while refreshing only the counts.
// Closing the dialog discards the draft and aborts its outstanding requests.
function Panel({ panel }: { panel: Panel }) {
  const { initial, request, session, form, groups, body, note, apply, reset, highlights } = panel;
  const [filters, setFilters] = useState(initial);
  const [valid, setValid] = useState(true);
  const [revision, setRevision] = useState(0);
  const limit = [...new Set(filters.keys())].some(key => filters.getAll(key).length > 30);
  function load(values: Params) {
    const params = panel.params(values);
    params.set('facets', '1');
    return '/products?' + params;
  }
  const first = useQuery({
    queryKey: ['desk-facets', session],
    queryFn: ({ signal }) => request(load(initial), { signal })
  }, query);
  const changed = filters.toString() !== initial.toString();
  const path = load(filters);
  const current = useQuery({
    queryKey: ['desk-facets', session, path],
    enabled: !!first.data && changed && valid && !limit,
    queryFn: async ({ signal }) => {
      await waitForInput(signal, 180);
      return request(path, { signal });
    },
    placeholderData: previous => previous
  }, query);
  const stops = first.data?.stops || [];
  const data = changed ? current.data : first.data;
  const counts = data || first.data;
  const loading = !first.data;
  const blocked = loading || limit;
  const total = valid && data && !(changed && current.isFetching) ? data.total : undefined;
  const message = first.isError ? 'Не удалось загрузить фильтры. Закройте и откройте их снова.' :
    limit ? 'В одном фильтре можно выбрать до 30 значений.' : changed && current.isError ? 'Не удалось обновить количество.' :
      total === 0 ? 'Нет совпадений. Снимите часть фильтров или измените поиск.' : '';

  function update(key: string, value: string, checked?: boolean) {
    setFilters(old => {
      const next = new URLSearchParams(old);
      if (checked === true) next.append(key, value);
      else if (checked === false) next.delete(key, value);
      else if (!value || (key.startsWith('p') && !+value)) next.delete(key);
      else next.set(key, value);
      return next;
    });
  }
  useLayoutEffect(() => {
    if (!first.data) return;
    for (const group of first.data.groups) {
      for (const option of group.values) panel.labels.set(group.key + ':' + option.value, option.label);
    }
    body.scrollTop = 0;
    enter(groups);
  }, [first.data, panel, body, groups]);

  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    for (const key of ['pmin', 'pmax']) {
      const input = form.elements.namedItem(key) as HTMLInputElement;
      input.value = initial.get(key) || '';
      input.addEventListener('input', () => update(key, input.value), { signal });
    }
    reset.addEventListener('click', () => {
      form.reset();
      setFilters(new URLSearchParams());
      setRevision(n => n + 1);
    }, { signal });
    return () => events.abort();
  }, [form, reset, initial]);

  useLayoutEffect(() => {
    setValid(validate(form));
    apply.disabled = blocked;
    body.inert = reset.disabled = loading;
    const submit = (event: SubmitEvent) => {
      event.preventDefault();
      if (!blocked && validate(form)) panel.save(filters);
    };
    form.addEventListener('submit', submit);
    return () => form.removeEventListener('submit', submit);
  }, [panel, filters, form, apply, body, reset, loading, blocked]);
  return <>
    {createPortal(message, note)}
    {createPortal(loading ? 'Загрузка…' : total != null ? 'Показать · ' + total : 'Показать', apply)}
    {first.data?.groups.map(group => {
      const { key } = group;
      const highlight = highlights.has(key);
      return <Fragment key={key + ':' + revision}>
        {key === 'pack' && group.view === 'slider' && stops.length > 1 &&
          <fieldset className={'df-filter-range' + (highlight ? ' df-highlight' : '')}>
            <legend>Вес</legend>
            {([['wmin', 'От'], ['wmax', 'До']] as const).map(([name, label]) =>
              <select key={name} name={name} aria-label={'Вес ' + label.toLowerCase()} value={filters.get(name) || ''}
                onChange={e => update(name, e.currentTarget.value)}>
                <option value="">{label}</option>
                {stops.map(n => <option key={n} value={n}>{label} {weight(String(n))}</option>)}
              </select>)}
          </fieldset>}
        {!!group.values.length && <Facet {...{ group, highlight, filters, update }}
          counts={counts?.groups.find(next => next.key === key)?.values || []} />}
      </Fragment>;
    })}
  </>;
}

function createFilters({ el, request, orderWarehouse, stores, priceKind, change }: Options) {
  const input = el('product') as HTMLInputElement;
  const available = el('available') as HTMLInputElement;
  const sort = el('sort') as HTMLSelectElement;
  const wrap = el('available-wrap');
  // The filter form is a sibling of the order/discount editor.
  const dialog = document.querySelector<HTMLDialogElement>('#df-filters')!;
  const form = dialog.querySelector('form')!;
  const groups = form.querySelector<HTMLElement>('.df-filter-groups')!;
  const apply = form.querySelector<HTMLButtonElement>('#df-filters-apply')!;
  const root = createRoot(el('chips'));
  const section = createRoot(groups);
  const labels: Labels = new Map();
  let applied = new URLSearchParams();
  let session = 0;
  let explicit = false;
  const events = new AbortController();
  const { signal } = events;

  function warehouse() {
    const store = stores.find(([id]) => id === orderWarehouse.value);
    wrap.hidden = !store;
    if (!store) available.checked = false;
    wrap.querySelector('span')!.textContent = 'В наличии · ' + (store?.[1] || '');
  }
  function sync() {
    const q = input.value.trim();
    warehouse();
    const relevance = sort.querySelector<HTMLOptionElement>('[value=relevance]');
    if (relevance) relevance.hidden = !q;
    if (!q && sort.value === 'relevance') explicit = false;
    if (!explicit) sort.value = q ? 'relevance' : 'popular';
  }
  function params(filters = applied) {
    const p = new URLSearchParams(filters);
    p.set('browse', '1');
    p.set('q', input.value.trim());
    p.set('sort', sort.value);
    const kind = priceKind?.();
    if (kind && (p.has('pmin') || p.has('pmax') || ['cheap', 'expensive'].includes(sort.value))) p.set('priceKind', kind);
    if (available.checked && orderWarehouse.value) p.set('available', orderWarehouse.value);
    return p;
  }
  function save(next: Params) {
    applied = next;
    root.render(<Applied filters={next} labels={labels} count={el('filters-count')} remove={(key, value) => {
      const copy = new URLSearchParams(key ? applied : '');
      if (key && value != null) copy.delete(key, value);
      else if (key) { copy.delete(key + 'min'); copy.delete(key + 'max'); }
      save(copy);
      (key ? input : el('filters-open')).focus({ preventScroll: true });
    }}/>);
    if (dialog.open) dialog.close();
    change();
  }
  function choose(s: Suggestion) {
    if (s.filter) {
      const { key, value } = s.filter;
      const next = new URLSearchParams(applied);
      if (!next.getAll(key).includes(value)) next.append(key, value);
      labels.set(key + ':' + value, s.label);
      input.value = '';
      save(next);
    } else { input.value = s.label; change(); }
    input.focus({ preventScroll: true });
  }

  apply.replaceChildren();
  orderWarehouse.addEventListener('change', () => {
    const refresh = available.checked;
    warehouse();
    if (refresh) change();
  }, { signal });
  available.addEventListener('change', change, { signal });
  sort.addEventListener('change', () => { explicit = true; change(); }, { signal });
  el('filters-open').addEventListener('click', () => {
    const search = input.value.trim();
    form.querySelector('.df-filter-context')!.textContent = [
      search && 'Поиск «' + search + '»', available.checked && wrap.textContent?.trim()
    ].filter(Boolean).join(' · ');
    const panel: Panel = {
      labels, form, groups, apply, params, request, save, initial: applied, session: ++session,
      body: form.querySelector('.df-filter-body')!, note: form.querySelector('.df-filter-note')!,
      reset: form.querySelector<HTMLButtonElement>('#df-filters-reset')!,
      highlights: new Set(document.querySelector<HTMLElement>('[data-filter-highlights]')?.dataset.filterHighlights?.split(' '))
    };
    section.render(<Panel key={session} panel={panel} />);
    dialog.showModal();
  }, { signal });
  dialog.querySelector('.df-close')!.addEventListener('click', () => dialog.close(), { signal });
  dialog.addEventListener('click', e => { if (e.target === dialog) dialog.close(); }, { signal });
  dialog.addEventListener('close', () => { if (!dialog.open) section.render(null); }, { signal });
  sync();
  return { choose, sync, params, warehouse, dispose() {
    events.abort();
    queueMicrotask(() => { section.unmount(); root.unmount(); });
  } };
}
declare global {
  interface Window { deskFilters: typeof createFilters }
}
window.deskFilters = createFilters;
