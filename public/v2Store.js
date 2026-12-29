(() => {
  const menus = [...document.querySelectorAll('.store-more, .tb-more')];
  document.addEventListener('click', event => {
    for (const menu of menus) if (!menu.contains(event.target)) menu.open = false;
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    for (const menu of menus) if (menu.open) {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });

  const shop = document.querySelector('.iam-shop');
  if (!shop) return;
  const stripIndex = strip => Math.round(strip.scrollLeft / Math.max(strip.clientWidth, 1));
  function prepare(strip, index) {
    for (const n of [index, index + 1, index - 1]) {
      const img = strip.children[n]?.querySelector('img[data-photo-src]');
      if (img) {
        img.src = img.dataset.photoSrc;
        delete img.dataset.photoSrc;
      }
    }
  }
  function onSwipe(event) {
    const strip = event.target.closest('.photo-strip');
    if (strip) prepare(strip, stripIndex(strip));
  }
  shop.addEventListener('pointerdown', onSwipe, {passive:true});
  shop.addEventListener('touchstart', onSwipe, {passive:true});
  shop.addEventListener('scroll', event => {
    const strip = event.target;
    if (!strip.matches('.photo-strip')) return;
    const index = stripIndex(strip);
    prepare(strip, index);
    strip.parentNode.querySelectorAll('.tile-dots button').forEach((dot,i) => {
      dot.setAttribute('aria-pressed', String(i === index));
    });
  }, true);
  shop.addEventListener('click', event => {
    const dot = event.target.closest('.tile-dots button');
    if (dot) {
      const strip = dot.closest('.tile-photos').querySelector('.photo-strip');
      const n = [...dot.parentNode.children].indexOf(dot);
      prepare(strip, n);
      strip.scrollTo({left:n * strip.clientWidth, behavior:'instant'});
    }
    const choice = event.target.closest('.g-thumbs button[data-src]');
    if (choice) {
      const gallery = choice.closest('.gallery');
      gallery.querySelector('.g-main a').href = choice.dataset.src;
      gallery.querySelector('.g-big').src = choice.dataset.src;
      for (const el of choice.parentNode.children) {
        el.classList.toggle('on', el === choice);
        el.setAttribute('aria-pressed', String(el === choice));
      }
    }
    const delta = event.target.closest('.qty-pick button[data-d]');
    if (delta) {
      const input = delta.parentNode.querySelector('input');
      input.value = Math.min(+input.max, Math.max(+input.min, (+input.value || 1) + Number(delta.dataset.d)));
    }
  });

  const results = shop.querySelector('.iam-results');
  if (!results) return;
  const grid = results.querySelector('.iam-tiles');
  const size = results.querySelector('.photo-size');
  let large = true;
  try { large = localStorage.getItem('largePhotos') !== '0'; } catch {}
  function adjust() {
    size.hidden = grid.classList.contains('rows');
    grid.classList.toggle('large-photos', large && !size.hidden);
    size.setAttribute('aria-pressed', String(large));
    size.textContent = large ? 'По два в ряд' : 'Крупные фото';
  }
  size.addEventListener('click', () => {
    large = !large;
    adjust();
    try { localStorage.setItem('largePhotos', large ? '1' : '0'); } catch {}
  });
  grid.addEventListener('catalog:layout', adjust);
  adjust();

  // Keep a regular next-page URL so navigation still works without JS.
  const observer = 'IntersectionObserver' in window && new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) loadNext(e.target);
  }, {rootMargin:'250px'});
  function watch() {
    if (!observer) return;
    observer.disconnect();
    const link = results.querySelector('a[data-more]');
    if (link) observer.observe(link);
  }
  async function loadNext(link) {
    if (!link.isConnected || link.hasAttribute('aria-busy') || shop.dataset.saving) return;
    const url = new URL(link.href);
    const start = location.href;
    url.searchParams.set('part','1');
    link.setAttribute('aria-busy','true');
    try {
      const response = await fetch(url, {cache:'no-store'});
      if (!response.ok || response.redirected) throw Error();
      const next = await response.json();
      if (!link.isConnected || start !== location.href || shop.dataset.saving) return;
      if (['kind','context','epoch','revision','status','cartVersion']
        .some(k => String(next[k]) !== shop.dataset[k])) return location.reload();
      const target = new URL(next.url, location.origin);
      for (const id of new URL(start).searchParams.getAll('variant')) target.searchParams.append('variant',id);
      grid.insertAdjacentHTML('beforeend', next.html);
      if (next.more) link.outerHTML = next.more;
      else link.parentElement.remove();
      history.replaceState(history.state, '', target);
      watch();
    } catch {
      // Leave the server-rendered link usable on a transient fetch failure.
      if (observer) observer.unobserve(link);
      link.removeAttribute('data-more');
    } finally { link.removeAttribute('aria-busy'); }
  }
  results.addEventListener('click', event => {
    const link = event.target.closest('a[data-more]');
    if (!link || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    loadNext(link);
  });
  document.addEventListener('catalog:updated', watch);
  watch();
})();
