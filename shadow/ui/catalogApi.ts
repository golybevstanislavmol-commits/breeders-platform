type Fragment = 'list' | 'more' | 'suggest' | 'filters' | 'action';

export function formBody(form: HTMLFormElement) {
  const body = new URLSearchParams();
  for (const [key, value] of new FormData(form)) if (typeof value === 'string') body.append(key, value);
  return body;
}

export function formPath(form: HTMLFormElement) {
  const params = new URLSearchParams();
  for (const [key, value] of formBody(form)) {
    if (value.trim()) params.append(key, value.trim());
  }
  return '/catalog?' + params;
}

export class CityChanged extends Error {
  constructor() { super('Город заказа изменился. Обновите каталог.'); }
}

// Only install the expected same-origin fragment for the current warehouse.
// Never insert a login page, an error response or a different city's prices.
export function fragmentOf(root: HTMLElement, body: string, mode: Fragment): HTMLElement {
  const template = document.createElement('template');
  template.innerHTML = body;
  const result = template.content.firstElementChild;
  if (!(result instanceof HTMLElement) || result.dataset.dcFragment !== mode) {
    if (mode === 'action') throw Error(template.content.querySelector('[role=alert]')?.textContent ||
      'Проверьте корзину и избранное. Обновите страницу.');
    throw Error('Обновите страницу и проверьте вход в кабинет.');
  }
  const active = root.querySelector<HTMLElement>('.dc-buyer-row')?.dataset.warehouse;
  if (active && active !== result.dataset.warehouse) throw new CityChanged();
  return result;
}

export async function readCatalog(root: HTMLElement, path: string, mode: Exclude<Fragment, 'action'>, signal: AbortSignal) {
  const response = await fetch(path, {
    headers: { 'X-LL-Catalog': mode }, signal, credentials: 'same-origin', mode: 'same-origin'
  });
  if (response.status === 503) throw Error('Каталог временно недоступен. Попробуйте ещё раз.');
  if (!response.ok || response.redirected) throw Error('Обновите страницу и проверьте вход в кабинет.');
  return fragmentOf(root, await response.text(), mode);
}

export function counts(root: HTMLElement, fragment: HTMLElement) {
  for (const [key, selector] of [
    ['cartCount', '.ll-cart-count'], ['favoritesCount', '.ll-favorites-count'], ['cartTotal', '.ll-cart-total']
  ] as const) {
    const badge = root.querySelector(selector);
    const value = fragment.dataset[key] ?? fragment.querySelector(selector)?.textContent;
    if (badge && value != null) badge.textContent = value === '0' ? '' : value;
  }
}

export function waitForInput(signal: AbortSignal, delay: number) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(resolve, delay);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}
