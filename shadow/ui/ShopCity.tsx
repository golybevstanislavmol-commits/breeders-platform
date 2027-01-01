import { isProfilePath } from '../profilePages.mts';
import { enter } from './motion';
import { formBody } from './formBody';
import { useLayoutEffect } from 'react';
import { useMutation } from '@tanstack/react-query';
import { query } from './query';

// On regular pages let the browser follow the redirect, after any pending
// cart operations. The catalog can replace the picker after each search.
export function useCitySelection(root: HTMLElement) {
  useLayoutEffect(() => {
    function change(event: Event) {
      const select = event.target;
      if (select instanceof HTMLSelectElement && select.matches('form.shop-city [name=orderWarehouse]') &&
          select.form && !select.form.inert) select.form.requestSubmit();
    }
    root.addEventListener('change', change);
    return () => root.removeEventListener('change', change);
  }, [root]);
}

const checkout = 'form.df[data-shop]';
type Checkout = (form: HTMLFormElement, old: HTMLFormElement) => void;

// While editing a profile, kennel or order keep the draft in this tab.
// Only the city form is submitted. Prices and pickup points come from V2.
async function updateCity(picker: HTMLFormElement, profile: boolean, kennel: boolean) {
  const body = formBody(picker);
  const old = document.querySelector<HTMLFormElement>(checkout);
  if (old) old.inert = true;
  try {
    const response = await fetch(picker.action, { method: 'POST', body, mode: 'same-origin' });
    if (!response.ok || new URL(response.url).pathname !== (kennel ? '/app/site' : location.pathname)) throw Error();
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    const selected = doc.querySelector<HTMLOptionElement>('.shop-city option[selected]');
    const next = doc.querySelector<HTMLFormElement>(checkout);
    if (!selected || selected.value !== body.get('orderWarehouse') ||
        doc.querySelector<HTMLInputElement>('.shop-city [name=token]')?.value !== body.get('token')) throw Error();
    if (old) {
      const mount = (window as Window & { shopCheckout?: Checkout }).shopCheckout;
      if (!next || !mount || !old.isConnected) throw Error();
      const composition = next.querySelector<HTMLDetailsElement>('.shop-composition');
      if (composition) composition.open = !!old.querySelector<HTMLDetailsElement>('.shop-composition')?.open;
      old.parentElement?.querySelector('[role=alert]')?.remove();
      enter(next);
      old.replaceWith(next);
      mount(next, old);
    }
    const row = picker.closest<HTMLElement>('.dc-buyer-row');
    if (row) row.dataset.warehouse = selected.value;
    picker.querySelector('select')!.replaceWith(selected.closest('select')!);
    return selected.textContent + (profile ? ' · Город изменён' : ' · Остатки обновлены');
  } finally {
    if (old) old.inert = false;
  }
}

export function useShopCity(root: HTMLElement) {
  useCitySelection(root);
  const kennel = document.body.classList.contains('ll-kennel');
  const profile = isProfilePath(location.pathname) || kennel;
  const picker = root.querySelector<HTMLFormElement>('form.shop-city');
  const { mutate, data, isPending, isError } = useMutation({
    mutationFn: () => updateCity(picker!, profile, kennel),
    onError: () => picker?.reset(),
    onSettled: () => { if (picker) picker.inert = false; }
  }, query);
  useLayoutEffect(() => {
    if (!picker || (!profile && !document.querySelector(checkout))) return;
    function submit(event: SubmitEvent) {
      event.preventDefault();
      if (!picker || picker.inert) return;
      picker.inert = true;
      mutate();
    }
    picker.addEventListener('submit', submit);
    return () => picker.removeEventListener('submit', submit);
  }, [picker, profile, mutate]);
  if (isPending) return profile ? 'Меняем город…' : 'Обновляем остатки…';
  if (isError) return 'Не удалось изменить город. Обновите страницу.';
  return data;
}
