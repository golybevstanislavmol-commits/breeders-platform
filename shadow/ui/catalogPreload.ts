// Use the browser's normal responsive image selection and HTTP cache. Retain
// a few decoded neighbours, never the entire stream of paginated products.
const prepared = new Map<string, HTMLImageElement>();
const cover = '.dc-photo img[data-original]';

export function preparePhoto(gallery: HTMLElement, index: number): HTMLImageElement | undefined {
  const main = gallery.querySelector<HTMLImageElement>(cover);
  const dot = gallery.querySelectorAll<HTMLElement>('[data-image]')[index];
  if (!main || !dot?.dataset.image || !main.clientWidth) return;
  // A detached Image cannot resolve the lazy cover's "auto" slot width.
  const sizes = main.sizes.startsWith('auto') ? main.clientWidth + 'px' : main.sizes;
  const key = dot.dataset.image + '|' + sizes;
  const known = prepared.get(key);
  if (known) return known;

  const image = new Image();
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  image.decoding = 'async';
  image.fetchPriority = 'low';
  image.sizes = sizes;
  if (dot.dataset.srcset) image.srcset = dot.dataset.srcset;
  image.src = dot.dataset.image;
  prepared.set(key, image);
  if (prepared.size > 20) prepared.delete(prepared.keys().next().value!);
  // A failed speculative request must not replace the current photo or
  // download the original. The active slide owns the normal error fallback.
  void image.decode().catch(() => {
    if (prepared.get(key) === image) prepared.delete(key);
  });
  return image;
}

export function observePhotos(root: HTMLElement): () => void {
  const network = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!window.IntersectionObserver) return () => prepared.clear();
  const visible = new Set<HTMLElement>();
  let timer: number;
  function warm() {
    if (network?.saveData || document.hidden) return;
    for (const gallery of visible) {
      const main = gallery.querySelector<HTMLImageElement>(cover);
      if (!main?.complete || !main.naturalWidth || !root.contains(gallery) || gallery.closest('[hidden]')) continue;
      const dots = [...gallery.querySelectorAll('[data-image]')];
      const current = dots.findIndex(dot => dot.getAttribute('aria-pressed') === 'true');
      if (current < 0 || dots.length < 2) continue;
      preparePhoto(gallery, (current + 1) % dots.length);
      if (dots.length > 2 && gallery.closest('.dc-detail'))
        preparePhoto(gallery, (current + dots.length - 1) % dots.length);
    }
  }
  function schedule() {
    clearTimeout(timer);
    if (visible.size) timer = window.setTimeout(warm, 160);
  }
  const viewport = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const gallery = entry.target as HTMLElement;
      if (entry.isIntersecting && entry.intersectionRatio > 0 && root.contains(gallery)) visible.add(gallery);
      else visible.delete(gallery);
    }
    schedule();
  }, { threshold: 0.01 });
  function track(node: Node, added: boolean) {
    if (!(node instanceof HTMLElement)) return;
    const galleries = node.matches('.dc-gallery') ? [node] : node.querySelectorAll<HTMLElement>('.dc-gallery');
    for (const gallery of galleries) {
      if (added) {
        if (gallery.querySelector('[data-image]')) viewport.observe(gallery);
      } else {
        viewport.unobserve(gallery);
        visible.delete(gallery);
      }
    }
  }
  // Page fragments, appended cards and the zoom dialog all move gallery
  // elements. Hidden packs enter the viewport only when selected.
  const changes = new MutationObserver(records => {
    for (const record of records) {
      for (const node of record.removedNodes) track(node, false);
      for (const node of record.addedNodes) track(node, true);
      if (record.type === 'attributes' && record.target instanceof Element &&
          record.target.matches('[data-image][aria-pressed=true], ' + cover)) schedule();
    }
  });
  track(root, true);
  changes.observe(root, { childList: true, subtree: true, attributeFilter: ['aria-pressed', 'sizes'] });
  const events = new AbortController();
  const { signal } = events;
  root.addEventListener('load', event => {
    if (event.target instanceof HTMLImageElement && event.target.matches(cover)) schedule();
  }, { capture: true, signal });
  window.addEventListener('scroll', schedule, { passive: true, signal });
  document.addEventListener('visibilitychange', schedule, { signal });
  return () => {
    events.abort();
    clearTimeout(timer);
    viewport.disconnect();
    changes.disconnect();
    visible.clear();
    prepared.clear();
  };
}
