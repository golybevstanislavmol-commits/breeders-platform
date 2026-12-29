(() => {
  'use strict';
  const shop = document.querySelector('.iam-shop');
  let basket = shop?.querySelector('.v2-basket');
  if (!basket) return;

  // Only the server has the active campaign, stock, profile and loyalty rules.
  // Keep normal navigation for confirmations and comparisons (including replacements).
  basket.dataset.live = '1';
  let busy = false;
  function error(message) {
    const box = basket.querySelector('[data-basket-error]');
    const link = document.createElement('a');
    link.href = '/app/cart';
    link.textContent = 'Обновить корзину';
    box.replaceChildren(message + ' ', link);
    box.hidden = false;
    box.scrollIntoView({block:'nearest'});
  }

  shop.addEventListener('input', event => {
    const field = event.target;
    if (!field.matches('.basket-qty input[name="qty"]')) return;
    field.form.classList.toggle('dirty', field.value !== field.defaultValue);
    field.form.querySelector('[value="inc"]').disabled = Number(field.value) >= 999;
  });
  shop.addEventListener('keydown', event => {
    if (!event.target.matches('.basket-qty input[name="qty"]') || event.key !== 'Enter') return;
    event.preventDefault();
    event.target.form.requestSubmit(event.target.form.querySelector('.basket-update'));
  });
  shop.addEventListener('click', event => {
    if (busy && event.target.closest('.v2-basket a')) event.preventDefault();
    if (!event.target.closest('.v2-basket a[href="/app/checkout"]')) return;
    const pending = basket.querySelector('.basket-qty.dirty input[name="qty"]');
    if (!pending) return;
    event.preventDefault();
    pending.scrollIntoView({block:'center'});
    pending.focus({preventScroll:true});
    pending.setCustomValidity('Нажмите «Обновить», чтобы сохранить количество.');
    pending.reportValidity();
    pending.setCustomValidity('');
  });
  shop.addEventListener('submit', async event => {
    const form = event.target;
    if (!basket.contains(form)) return;
    if (busy) { event.preventDefault(); return; }
    const path = form.getAttribute('action');
    if (!['/app/cart','/app/cart/select','/app/cart/action'].includes(path)) return;
    const body = new URLSearchParams(new FormData(form));
    if (event.submitter?.name) body.set(event.submitter.name, event.submitter.value);
    if (['deleteUnavailable','deleteSelected','replace'].includes(body.get('action'))) return;
    event.preventDefault();
    busy = true;
    basket.setAttribute('aria-busy', 'true');
    const row = form.closest('.iam-line');
    const top = row?.getBoundingClientRect().top;
    try {
      const response = await fetch(path, {
        method:'POST', cache:'no-store', body, credentials:'same-origin'
      });
      if ([401,403].includes(response.status)) return location.reload();
      if (response.status === 409) return error('Корзина изменилась в другой вкладке. Проверьте состав перед оформлением.');
      if (response.status === 422) return error('Не удалось применить изменение. Проверьте количество и доступность товара.');
      if (!response.ok) throw Error();
      const next = new DOMParser().parseFromString(await response.text(), 'text/html');
      const container = next.querySelector('.iam-shop');
      const updated = container?.querySelector('.v2-basket');
      if (!updated || ['context','kind','status','revision','epoch'].some(k=>container.dataset[k] !== shop.dataset[k])) {
        return location.reload();
      }
      const count = updated.dataset.basketCount;
      shop.dataset.cartVersion = container.dataset.cartVersion;
      document.querySelectorAll('[data-count]').forEach(c => {
        c.textContent = count;
        if (c.classList.contains('cnt')) c.classList.toggle('hide',count === '0');
      });
      updated.dataset.live = '1';
      basket.replaceWith(updated);
      basket = updated;
      const target = row && document.getElementById(row.id);
      if (target) {
        scrollBy(0,target.getBoundingClientRect().top-top);
        const control = event.submitter?.name === 'step'
          ? target.querySelector('[name="step"][value="'+event.submitter.value+'"]')
          : target.querySelector('[role="checkbox"]');
        control?.focus({preventScroll:true});
      }
    } catch {
      // A lost POST response might still have changed the basket. Never resubmit automatically.
      error('Не удалось проверить итог. Проверьте корзину перед следующим изменением.');
    } finally {
      busy = false;
      basket.removeAttribute('aria-busy');
    }
  });
})();
