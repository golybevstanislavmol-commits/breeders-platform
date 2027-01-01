import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { readCatalog, formPath, waitForInput } from './catalogApi';
import { query } from './query';

const get = <T extends HTMLElement = HTMLElement,>(node: ParentNode, selector: string) =>
  node.querySelector<T>(selector)!;
const normalize = (value: string) => value.toLowerCase().replaceAll('ё', 'е').trim();
const weightLabel = (n: number) => String(n < 1000 ? n : n / 1000).replace('.', ',') + (n < 1000 ? ' г' : ' кг');

function draw(weight: HTMLElement, moved?: HTMLInputElement) {
  const stops = weight.dataset.stops!.split(',').map(Number);
  const sliders = weight.querySelectorAll<HTMLInputElement>('[type=range]');
  const lower = sliders[0]!, upper = sliders[1]!;
  if (lower.valueAsNumber > upper.valueAsNumber) {
    if (moved === upper) lower.value = upper.value;
    else upper.value = lower.value;
  }
  const a = stops[lower.valueAsNumber]!, b = stops[upper.valueAsNumber]!;
  get(weight, 'output').textContent = weightLabel(a) + ' — ' + weightLabel(b);
  lower.setAttribute('aria-valuetext', weightLabel(a));
  upper.setAttribute('aria-valuetext', weightLabel(b));
  weight.classList.toggle('dc-at-end', lower.valueAsNumber === stops.length - 1);
  if (moved) {
    const interval = lower.value !== upper.value;
    get<HTMLInputElement>(weight, '[name=wmin]').value = interval && lower.value === '0' ? '' : String(a);
    get<HTMLInputElement>(weight, '[name=wmax]').value = interval && upper.valueAsNumber === stops.length - 1 ? '' : String(b);
  }
}

function drawWeights(parent: HTMLElement) {
  for (const weight of parent.querySelectorAll<HTMLElement>('.dc-weight')) draw(weight);
}

function findValues(input: HTMLInputElement) {
  const group = input.closest<HTMLElement>('.dc-facet')!;
  const term = normalize(input.value);
  // Preserve the server's spelling and keyboard-layout matches.
  if (group.hasAttribute('data-part') || group.dataset.brand === term) return;
  let any = false;
  for (const label of group.querySelectorAll<HTMLElement>('.dc-check')) {
    label.hidden = !normalize(get(label, 'span').textContent).includes(term);
    if (!label.hidden) any = true;
  }
  get(group, '.dc-brand-empty').hidden = any || group.hasAttribute('data-brand');
  if (group.hasAttribute('data-brand')) get(group, '.dc-options').scrollTop = 0;
  const more = group.querySelector('details');
  if (!more) return;
  if (term) {
    more.dataset.restore ??= more.open ? '1' : '0';
    more.open = true;
  } else if (more.dataset.restore !== undefined) {
    more.open = more.dataset.restore === '1';
    delete more.dataset.restore;
  }
  get(more, 'summary').hidden = Boolean(term);
}

function findGroups(input: HTMLInputElement) {
  const groups = input.form!.querySelectorAll<HTMLElement>('.dc-filter-body>details');
  const term = normalize(input.value);
  for (const group of groups) group.hidden = !normalize(get(group, 'summary>span').textContent).includes(term);
  get(input.form!, '.dc-find-empty').hidden = Array.from(groups).some(group => !group.hidden);
}

function refreshGroups(form: HTMLFormElement, doc: HTMLElement) {
  const body = get(form, '.dc-filter-body'), next = get(doc, '.dc-filter-body');
  if (body.dataset.department !== next.dataset.department) {
    body.replaceWith(next);
    drawWeights(next);
    next.querySelector<HTMLElement>('[data-level]>summary')?.focus({ preventScroll: true });
    next.scrollTop = 0;
    return;
  }
  const focus = document.activeElement;
  const key = focus?.closest<HTMLElement>('[data-key]')?.dataset.key;
  const top = focus?.getBoundingClientRect().top ?? 0;
  let target: HTMLElement | undefined;
  const offsets = new Map<HTMLElement, number>();
  const freshGroups = new Map(Array.from(next.querySelectorAll<HTMLDetailsElement>(':scope > details'), group => [group.dataset.key, group]));
  for (const group of body.querySelectorAll<HTMLDetailsElement>(':scope > details')) {
    const fresh = freshGroups.get(group.dataset.key);
    if (!fresh) continue;
    fresh.open = group.open;
    if (group.hasAttribute('data-list')) offsets.set(get(fresh, '.dc-options'), get(group, '.dc-options').scrollTop);
    const more = group.querySelector('details'), tail = fresh.querySelector('details');
    if (more && tail) tail.open = more.dataset.restore === undefined ? more.open : more.dataset.restore === '1';
    const search = group.querySelector<HTMLInputElement>('[type=search]');
    const replacement = fresh.querySelector<HTMLInputElement>('[type=search]');
    if (search && replacement) {
      replacement.value = search.value;
      findValues(replacement);
    }
    if (focus && group.dataset.key === key) {
      target = Array.from(fresh.querySelectorAll<HTMLElement>('summary,input,select')).find(el =>
        el.tagName === focus.tagName && ['type', 'name', 'aria-label'].every(attr =>
          el.getAttribute(attr) === focus.getAttribute(attr)) &&
        (!el.matches('[type=checkbox]') || el.getAttribute('value') === focus.getAttribute('value')))
        ?? get(fresh, 'summary');
    }
  }
  const search = body.querySelector<HTMLInputElement>('.dc-find-facet');
  const replacement = next.querySelector<HTMLInputElement>('.dc-find-facet');
  if (search && replacement) {
    replacement.value = search.value;
    if (focus === search) target = replacement;
  }
  body.replaceChildren(...next.children);
  for (const [list, offset] of offsets) list.scrollTop = offset;
  if (replacement) findGroups(replacement);
  drawWeights(body);
  if (target?.getClientRects().length) {
    target.focus({ preventScroll: true });
    if (focus instanceof HTMLInputElement && target instanceof HTMLInputElement && target.type === 'search')
      target.setSelectionRange(focus.selectionStart, focus.selectionEnd);
    body.scrollTop += target.getBoundingClientRect().top - top;
  }
}

function resetFilters(form: HTMLFormElement) {
  // A SKU search can also leave no facets. In that case preserving the
  // query would immediately return the same empty sheet after a reset.
  const keepQuery = !form.querySelector('.dc-filter-empty');
  for (const field of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select')) {
    if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = false;
    else if (field instanceof HTMLInputElement && field.type === 'range')
      field.value = field === field.parentElement!.firstElementChild ? field.min : field.max;
    else if (field.name !== 'kind' && !(keepQuery && field.name === 'q')) field.value = '';
  }
  const q = form.querySelector<HTMLInputElement>('[name=q]');
  const qs = form.querySelector<HTMLInputElement>('[name=qs]');
  if (q && qs) qs.value = q.value;
  drawWeights(form);
  for (const section of form.querySelectorAll<HTMLElement>('[data-part]')) section.dataset.part = '0';
  form.querySelectorAll<HTMLInputElement>('.dc-facet [type=search]').forEach(findValues);
  const search = form.querySelector<HTMLInputElement>('.dc-find-facet');
  if (search) findGroups(search);
  get(form, '.dc-filter-body').scrollTop = 0;
}

function updateSelection(form: HTMLFormElement, field: HTMLInputElement | HTMLSelectElement) {
  const group = field.closest<HTMLElement>('.dc-facet');
  if (group?.hasAttribute('data-brand') && field instanceof HTMLInputElement && !field.checked) {
    const qs = form.querySelector<HTMLInputElement>('[name=qs]');
    const fix = form.querySelector<HTMLInputElement>('[name=fix]');
    if (qs) qs.value = form.querySelector<HTMLInputElement>('[name=q]')?.value ?? '';
    if (fix) fix.value = '';
  }
  if (!group?.hasAttribute('data-level')) return;
  // A new category replaces its subtree. XML determines the fields in the new branch.
  const level = Number(group.dataset.level);
  for (const other of group.querySelectorAll<HTMLInputElement>('input:checked'))
    if (other !== field) other.checked = false;
  for (const other of form.querySelectorAll<HTMLElement>('.dc-facet')) {
    if (Number(other.dataset.level) <= level) continue;
    for (const input of other.querySelectorAll<HTMLInputElement>('input:checked')) input.checked = false;
    for (const input of other.querySelectorAll<HTMLInputElement>('[type=search]')) input.value = '';
    if (other.hasAttribute('data-part')) other.dataset.part = '0';
  }
}

type Draft = { form: HTMLFormElement; original: HTMLFormElement; shown: string };
type Preview = { draft: Draft; selection: string; path: string; invalid: string; brand?: HTMLElement; id: number };

function previewFilters(draft: Draft, id: number, brand?: HTMLElement): Preview {
  const { form } = draft;
  const selection = formPath(form);
  let path = selection;
  for (const group of form.querySelectorAll<HTMLElement>('[data-part],[data-brand]')) {
    const term = group.querySelector<HTMLInputElement>('[type=search]')?.value.trim();
    const { part, key } = group.dataset;
    if (term) path += '&find_' + key + '=' + encodeURIComponent(term);
    if (Number(part)) path += '&part_' + key + '=' + part;
  }
  const min = form.querySelector<HTMLInputElement>('[name=pmin]')?.value;
  const max = form.querySelector<HTMLInputElement>('[name=pmax]')?.value;
  const invalid = min && max && Number(min) > Number(max) ? 'Цена «От» должна быть не больше цены «До».'
    : path.length > 3500 ? 'Слишком много условий. Снимите часть фильтров.' : '';
  return { draft, selection, path, invalid, id, ...(brand && { brand }) };
}

function showResult({ draft, brand, selection }: Preview, doc: HTMLElement) {
  const fresh = brand && draft.shown === selection && doc.querySelector<HTMLElement>('[data-brand]');
  if (brand && fresh && fresh.dataset.key === brand.dataset.key) {
    // Keep the live search field and mobile keyboard while options change.
    brand.dataset.brand = fresh.dataset.brand!;
    get(brand, '.dc-options').replaceWith(get(fresh, '.dc-options'));
    get(brand, '.dc-brand-empty').hidden = get(fresh, '.dc-brand-empty').hidden;
  } else refreshGroups(draft.form, doc);
  draft.shown = formPath(draft.form);
}

export function useCatalogFilters(root: HTMLElement, load: (url: string) => void) {
  const draft = useRef<Draft | null>(null);
  const serial = useRef(0);
  const [preview, setPreview] = useState<Preview>();
  const { data, error } = useQuery({
    queryKey: ['catalog-filters', preview?.id],
    enabled: Boolean(preview && !preview.invalid),
    queryFn: async ({ signal }) => {
      await waitForInput(signal, 180);
      const doc = await readCatalog(root, preview!.path, 'filters', signal);
      if (!doc.querySelector('.dc-filter-body') || !doc.querySelector('.dc-apply[data-total] span'))
        throw Error('Не удалось обновить фильтры. Попробуйте показать товары.');
      return doc;
    }
  }, query);

  useLayoutEffect(() => {
    if (!preview || preview.id !== serial.current || preview.draft !== draft.current) return;
    const { form } = preview.draft;
    const apply = get<HTMLButtonElement>(form, '.dc-apply');
    const note = get(form, '.dc-filter-bottom small');
    const label = get(apply, 'span');
    const busy = !preview.invalid && !data && !error;
    apply.disabled = Boolean(preview.invalid);
    if (busy) apply.setAttribute('aria-busy', 'true');
    else apply.removeAttribute('aria-busy');
    delete apply.dataset.total;
    label.textContent = busy ? 'Считаем…' : 'Показать товары';
    note.textContent = preview.invalid || (error instanceof TypeError
      ? 'Не удалось обновить фильтры. Попробуйте показать товары.' : error?.message ?? '');
    if (data) {
      showResult(preview, data);
      const result = get(data, '.dc-apply');
      label.textContent = get(result, 'span').textContent;
      apply.dataset.total = result.dataset.total!;
      if (result.dataset.total === '0') note.textContent = 'Совпадений нет. Попробуйте снять одно из условий.';
    }
    note.hidden = !note.textContent;
  }, [preview, data, error]);

  const closeFilters = useCallback(() => {
    if (!draft.current) return;
    const { form, original } = draft.current;
    draft.current = null;
    setPreview(undefined);
    form.closest('dialog')?.close();
    form.replaceWith(original);
    const button = get(root, '.dc-filter-toggle');
    button.setAttribute('aria-expanded', 'false');
    button.focus({ preventScroll: true });
  }, [root]);

  const setupFilters = useCallback(() => {
    // A buyer can reopen the previous panel while the next page is loading.
    if (draft.current && !root.contains(draft.current.form)) {
      draft.current = null;
      setPreview(undefined);
    }
    drawWeights(root);
    const panel = root.querySelector<HTMLDialogElement>('.dc-filters');
    if (panel && typeof panel.showModal === 'function') {
      panel.removeAttribute('open');
      panel.classList.add('dc-sheet');
    }
  }, [root]);

  useLayoutEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    function recalculate(brand?: HTMLElement) {
      if (draft.current) setPreview(previewFilters(draft.current, ++serial.current, brand));
    }
    function openFilters(button: HTMLElement) {
      const panel = root.querySelector<HTMLDialogElement>('.dc-sheet');
      if (!panel || panel.open) return;
      const form = get<HTMLFormElement>(panel, '#dc-filters');
      draft.current = { form, original: form.cloneNode(true) as HTMLFormElement, shown: formPath(form) };
      button.setAttribute('aria-expanded', 'true');
      panel.showModal();
      get(panel, '.dc-close').focus({ preventScroll: true });
      get(panel, '.dc-filter-body').scrollTop = 0;
    }
    root.addEventListener('cancel', event => {
      if (event.target instanceof Element && event.target.matches('.dc-sheet')) {
        event.preventDefault();
        closeFilters();
      }
    }, { signal, capture: true });
    root.addEventListener('submit', event => {
      if (event.target instanceof HTMLFormElement && event.target.id === 'dc-filters') {
        event.preventDefault();
        load(formPath(event.target));
      }
    }, { signal });
    root.addEventListener('keydown', event => {
      if (event.key === 'Enter' && event.target instanceof Element && event.target.matches('#dc-filters [type=search]'))
        event.preventDefault();
    }, { signal });
    root.addEventListener('click', event => {
      const el = event.target;
      if (!(el instanceof Element)) return;
      const toggle = el.closest<HTMLElement>('.dc-filter-toggle');
      if (toggle) return openFilters(toggle);
      if (!draft.current) return;
      if (el.matches('.dc-sheet')) {
        const box = el.getBoundingClientRect();
        if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom)
          closeFilters();
      }
      if (el.closest('.dc-close')) return closeFilters();
      if (el.closest('.dc-reset') && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey && event.button === 0) {
        event.preventDefault();
        resetFilters(draft.current.form);
        recalculate();
      }
      const button = el.closest<HTMLElement>('[data-part-step]');
      const section = button?.closest<HTMLElement>('[data-part]');
      if (button && section) {
        section.dataset.part = String(Number(section.dataset.part) + Number(button.dataset.partStep));
        get(section, '[type=search]').focus({ preventScroll: true });
        get(section, 'summary').scrollIntoView({ block: 'start' });
        recalculate();
      }
    }, { signal });
    root.addEventListener('change', event => {
      const el = event.target;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement) || el.form?.id !== 'dc-filters' || el.type === 'search') return;
      if (el.closest('.dc-sheet')) {
        updateSelection(el.form, el);
        if (el.type !== 'number') recalculate();
      } else if (el.name === 'sort') load(formPath(el.form));
    }, { signal });
    root.addEventListener('input', event => {
      const el = event.target;
      if (!(el instanceof HTMLInputElement) || el.form?.id !== 'dc-filters') return;
      if (el.matches('.dc-facet [type=search]')) {
        const group = el.closest<HTMLElement>('[data-part],[data-brand]');
        if (group?.hasAttribute('data-part')) group.dataset.part = '0';
        else findValues(el);
        if (group) recalculate(group.hasAttribute('data-brand') ? group : undefined);
      }
      if (el.matches('.dc-find-facet')) findGroups(el);
      if (el.matches('.dc-sheet [type=number]')) recalculate();
      if (el.matches('.dc-range input')) {
        ++serial.current;
        setPreview(undefined);
        draw(el.closest<HTMLElement>('.dc-weight')!, el);
      }
    }, { signal });
    return () => controller.abort();
  }, [root, load, closeFilters]);

  return { closeFilters, setupFilters };
}
