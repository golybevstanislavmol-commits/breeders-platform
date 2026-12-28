(() => {
  const shop = document.querySelector('.iam-shop');
  if (!shop) return;
  const input = shop.querySelector('input[name=q]');
  const options = document.getElementById('iam-suggest');
  let timer;
  input?.addEventListener('input', () => {
    clearTimeout(timer);
    options.replaceChildren();
    const q = input.value.trim();
    if (q.length < 2) return;
    timer = setTimeout(async () => {
      try {
        const response = await fetch('/app/shop/suggest?' + new URLSearchParams({q}), {cache: 'no-store'});
        if (!response.ok || response.redirected) return;
        const {products} = await response.json();
        if (q !== input.value.trim()) return;
        for (const p of products) {
          const option = document.createElement('option');
          option.value = p.sku || p.label;
          option.label = [p.label,p.pack].filter(Boolean).join(' · ');
          options.append(option);
        }
      } catch { /* Обычный поиск доступен и без подсказок. */ }
    }, 220);
  });

  shop.addEventListener('submit', async event => {
    const form = event.target;
    if (!form.matches('.iam-add')) return;
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    const status = form.querySelector('a');
    status.hidden = false;
    try {
      const response = await fetch(form.action, {
        method:'POST', headers:{Accept:'application/json'}, body:new URLSearchParams(new FormData(form)),
      });
      if (response.status === 409 || response.status === 403 || response.redirected) return location.reload();
      if (!response.ok) throw Error();
      const {qty,count} = await response.json();
      shop.querySelector('[data-count]').textContent = count;
      status.textContent = 'В корзине · ' + qty;
    } catch {
      // Не повторять без проверки корзины, если ответ на POST потерялся.
      status.textContent = 'Проверьте количество в корзине';
    } finally { button.disabled = false; }
  });

  // Меняется высота фильтров и карточек, поэтому возвращаемся к тому же товару.
  const position = history.state?.iamPosition;
  if (position) {
    history.replaceState({...history.state,iamPosition:null}, '');
    const anchor = document.getElementById(position.id);
    const top = anchor ? anchor.getBoundingClientRect().top + scrollY - position.offset : position.y;
    scrollTo(0,top);
    history.scrollRestoration = 'auto';
  }
  let checking = false;
  async function checkAccess() {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const response = await fetch('/app/shop/status', {cache:'no-store'});
      if (response.redirected || [401,403].includes(response.status)) return location.reload();
      if (!response.ok) return;
      const current = await response.json();
      if (['context','kind','status','revision','epoch'].every(k => String(current[k]) === shop.dataset[k])) return;
      const item = [...shop.querySelectorAll('[id^=item-]')].find(el => el.getBoundingClientRect().bottom > 0);
      const position = {id:item?.id,offset:item?.getBoundingClientRect().top,y:scrollY};
      history.scrollRestoration = 'manual';
      history.replaceState({...history.state,iamPosition:position}, '');
      location.reload();
    } catch { /* Повтор при следующем открытии вкладки или по таймеру. */ }
    finally { checking = false; }
  }
  addEventListener('pageshow', e => { if (e.persisted) location.reload(); });
  document.addEventListener('visibilitychange',checkAccess);
  setInterval(checkAccess, 8000);
})();
