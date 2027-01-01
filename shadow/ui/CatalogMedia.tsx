import { enter } from './motion';
import { observePhotos } from './catalogPreload';
import { finishDrag, moveDrag, startDrag } from './photoDrag';
import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

function title(root: HTMLElement) {
  const heading = root.querySelector('.dc-detail .dc-pane:not([hidden]) h1, .dc-saved h1');
  document.title = (heading?.textContent || 'Каталог') + ' · ЛигаЛап';
}

// Update only the badges of the pack acknowledged by the server. In
// particular, a box purchase is still counted in individual units here.
export function markPack(controls: HTMLElement) {
  const card = controls.closest('.dc-card');
  const id = controls.dataset.actions;
  if (!card || !id) return;
  const pack = card.querySelector<HTMLElement>('[data-pack="' + CSS.escape(id) + '"]');
  if (!pack) return;
  const qty = controls.querySelector<HTMLInputElement>('.dc-step [name=qty]')?.value;
  const liked = controls.querySelector<HTMLInputElement>('[name=favoriteState]')?.value === '0';
  if (!qty && !liked) {
    delete pack.dataset.saved;
    pack.removeAttribute('aria-label');
    return;
  }
  pack.dataset.saved = [qty && '×' + qty, liked && '♥'].filter(Boolean).join(' ');
  pack.setAttribute('aria-label', [pack.textContent.trim(), qty && 'В корзине · ' + qty, liked && 'В избранном']
    .filter(Boolean).join(', '));
}

function syncLink(root: HTMLElement, pane: HTMLElement) {
  const link = pane.querySelector<HTMLAnchorElement>('a.dc-photo');
  const dots = [...pane.querySelectorAll('[data-image]')];
  const index = dots.findIndex(dot => dot.getAttribute('aria-pressed') === 'true');
  const url = new URL(link?.href || location.href);
  url.searchParams.set('id', pane.dataset.item!);
  if (index > 0) url.searchParams.set('pic', String(index + 1));
  else url.searchParams.delete('pic');
  if (link) {
    link.href = url.href;
    const heading = pane.querySelector<HTMLAnchorElement>('h2 a');
    if (heading) heading.href = url.href;
    return;
  }
  history.replaceState(history.state, '', url);
  const field = root.querySelector<HTMLInputElement>('.shop-city [name=returnTo]');
  if (field) {
    url.searchParams.delete('page');
    field.value = url.pathname + url.search;
  }
  title(root);
}

type Pack = { card: HTMLElement; id: string };
function displayPack(root: HTMLElement, { card, id }: Pack, remember: boolean) {
  const panes = [...card.querySelectorAll<HTMLElement>('.dc-pane')];
  const target = panes.find(pane => pane.dataset.item === id);
  if (!target) return;
  for (const pane of panes) pane.hidden = pane !== target;
  for (const control of card.querySelectorAll<HTMLElement>('[data-pack]'))
    control.setAttribute('aria-pressed', String(control.dataset.pack === id));
  if (remember && card.dataset.product !== id) enter(card);
  card.dataset.product = id;
  if (card.classList.contains('dc-detail')) {
    for (const path of root.querySelectorAll<HTMLElement>('[data-crumbs-for]'))
      path.hidden = path.dataset.crumbsFor !== id;
    syncLink(root, target);
  } else if (remember && card.dataset.group) {
    const dcPacks = { ...history.state?.dcPacks, [card.dataset.group]: id };
    history.replaceState({ ...history.state, dcPacks }, '', location.href);
  }
}

// The SSR response contains one image per pane. Keep that image, its
// responsive candidates and the links in sync on every selection.
function showImage(event: Event) {
  if (event.target instanceof HTMLImageElement && !event.target.classList.contains('ll-glide')) enter(event.target);
}

type Slide = { gallery: HTMLElement; index: number; focus: boolean };
// Only the inline product photo has edge taps. The lightbox, single images
// and keyboard activation keep the regular zoom action.
function photoEdge(event: MouseEvent, photo: HTMLButtonElement) {
  if (!event.detail || (event.target instanceof Element && event.target.closest('.dc-enlarge'))) return 0;
  const { left, width } = photo.getBoundingClientRect();
  const edge = width / 6;
  const x = event.clientX - left;
  return x < edge ? -1 : x > width - edge ? 1 : 0;
}

function displaySlide(root: HTMLElement, { gallery, index, focus }: Slide) {
  const pane = gallery.closest<HTMLElement>('.dc-pane');
  const img = gallery.querySelector<HTMLImageElement>('.dc-photo img');
  const dots = [...gallery.querySelectorAll<HTMLElement>('[data-image]')];
  const dot = dots[index];
  if (!pane || !img || !dot?.dataset.image) return;
  if (dot.getAttribute('aria-pressed') !== 'true') {
    delete img.dataset.failed;
    img.dataset.original = dot.dataset.original || dot.dataset.image;
    img.addEventListener('load', showImage, { once: true });
    img.fetchPriority = 'high';
    if (dot.dataset.srcset) img.srcset = dot.dataset.srcset;
    else img.removeAttribute('srcset');
    img.src = dot.dataset.image;
    for (const d of dots) d.setAttribute('aria-pressed', String(d === dot));
    syncLink(root, pane);
  }
  if (focus) dot.focus({ preventScroll: true });
  const strip = dot.parentElement!;
  if (strip.scrollWidth > strip.clientWidth) {
    const offset = dot.getBoundingClientRect().left - strip.getBoundingClientRect().left;
    strip.scrollLeft += Math.min(0, offset) || Math.max(0, offset + dot.offsetWidth - strip.clientWidth);
  }
}

function fallback(img: HTMLImageElement) {
  const { original, failed } = img.dataset;
  if (!original || failed || img.src === original) return;
  img.dataset.failed = '1';
  img.removeAttribute('srcset');
  img.src = original;
}

type Gesture = { start: PointerEvent; target: HTMLElement; drag?: ReturnType<typeof startDrag> };

type Zoom = {
  pane: HTMLElement; gallery: HTMLElement; button: HTMLButtonElement;
  image: HTMLImageElement; height: number;
};

function Lightbox({ photo, close }: { photo: Zoom; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    const { pane, gallery, button, image } = photo;
    if (!dialog?.isConnected || gallery.parentElement !== pane) return;
    // Keep the original <Pictures> subtree, including the decoded image,
    // slide selection and swipe target. The portal owns only the modal.
    const sizes = image.sizes;
    dialog.append(gallery);
    image.sizes = '(max-width: 970px) 100vw, 970px';
    button.setAttribute('aria-label', 'Закрыть фото');
    dialog.showModal();
    return () => {
      dialog.close();
      pane.prepend(gallery);
      image.sizes = sizes;
      button.setAttribute('aria-label', 'Увеличить фото');
      if (button.isConnected) button.focus({ preventScroll: true });
    };
  }, [photo]);

  return <>
    {/* Keep the product row at its original height so scrollY cannot clamp. */}
    <div aria-hidden="true" style={{ gridArea: 'gallery', height: photo.height }} />
    <dialog ref={ref} className="dc-lightbox" aria-label="Фотографии товара"
      onClose={event => { if (!event.currentTarget.open) close(); }}
      onClick={event => { if (event.target === event.currentTarget) close(); }} />
  </>;
}

export function useCatalogMedia(root: HTMLElement) {
  const [pack, setPack] = useState<Pack | null>(null);
  const [slide, setSlide] = useState<Slide | null>(null);
  const [zoom, setZoom] = useState<Zoom | null>(null);

  const restorePacks = useCallback((container: HTMLElement) => {
    const packs = history.state?.dcPacks;
    for (const card of container.querySelectorAll<HTMLElement>('.dc-card[data-group]')) {
      const id = packs?.[card.dataset.group!];
      if (id && id !== card.dataset.product && !card.classList.contains('dc-detail'))
        displayPack(root, { card, id }, false);
      for (const controls of card.querySelectorAll<HTMLElement>('.dc-actions')) markPack(controls);
    }
  }, [root]);

  // Install synchronously so the back-navigation scroll anchor uses the
  // actual pack height, including when a previously scrolled page is restored.
  const setupMedia = useCallback(() => {
    setZoom(null);
    setSlide(null);
    setPack(null);
    title(root);
    restorePacks(root);
    for (const img of root.querySelectorAll<HTMLImageElement>('img[data-original]'))
      if (img.complete && !img.naturalWidth) fallback(img);
  }, [root, restorePacks]);

  useLayoutEffect(() => {
    if (pack && root.contains(pack.card)) displayPack(root, pack, true);
  }, [pack, root]);

  useLayoutEffect(() => {
    if (slide && root.contains(slide.gallery)) displaySlide(root, slide);
  }, [slide, root]);

  useLayoutEffect(() => observePhotos(root), [root]);

  // One delegated set of events also covers newly appended pages. The
  // browser owns vertical scrolling and pinch zoom via CSS touch-action.
  useLayoutEffect(() => {
    const events = new AbortController();
    const { signal } = events;
    let gesture: Gesture | undefined;
    let swiped: HTMLElement | undefined;
    function go(gallery: HTMLElement, delta: number, focus = false) {
      const dots = [...gallery.querySelectorAll('[data-image]')];
      if (dots.length < 2) return;
      const active = dots.findIndex(dot => dot.getAttribute('aria-pressed') === 'true');
      setSlide(previous => {
        const current = previous?.gallery === gallery ? previous.index : active;
        return { gallery, index: (current + delta + dots.length) % dots.length, focus };
      });
    }
    function choose(dot: HTMLElement) {
      const gallery = dot.closest<HTMLElement>('.dc-gallery');
      if (!gallery) return;
      const index = [...gallery.querySelectorAll('[data-image]')].indexOf(dot);
      if (index >= 0) setSlide({ gallery, index, focus: false });
    }
    root.addEventListener('error', event => {
      if (event.target instanceof HTMLImageElement) fallback(event.target);
    }, { capture: true, signal });

    function cancel() {
      finishDrag(gesture?.drag);
      gesture = undefined;
    }
    root.addEventListener('pointerdown', start => {
      cancel();
      swiped = undefined;
      if (!(start.target instanceof Element) || !start.isPrimary || start.button !== 0) return;
      // Pointer capture would retarget a click on the magnifier to the photo.
      if (start.target.closest('.dc-enlarge')) return;
      const target = start.target.closest<HTMLElement>('[data-image],.dc-photo');
      if (!target) return;
      if (start.pointerType !== 'touch') {
        if (target.matches('[data-image]') || !target.closest('.dc-gallery')?.querySelector('[data-image]')) return;
        if (start.pointerType === 'mouse') target.setPointerCapture(start.pointerId);
      }
      gesture = { start, target };
    }, { signal });
    root.addEventListener('pointermove', event => {
      if (!gesture || gesture.start.pointerId !== event.pointerId || !gesture.target.matches('.dc-photo')) return;
      const { start, target } = gesture;
      const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
      if (!gesture.drag && Math.abs(dx) < Math.max(9, Math.abs(dy) * 1.5)) return;
      gesture.drag ??= startDrag(target);
      if (gesture.drag) moveDrag(gesture.drag, dx);
    }, { passive: true, signal });
    root.addEventListener('pointercancel', cancel, { signal });
    root.addEventListener('lostpointercapture', cancel, { signal });
    root.addEventListener('pointerup', event => {
      if (!gesture || event.pointerId !== gesture.start.pointerId) return;
      const { start, target, drag } = gesture;
      gesture = undefined;
      const dx = event.clientX - start.clientX, dy = event.clientY - start.clientY;
      const tap = Math.hypot(dx, dy) < 9;
      if (target.matches('[data-image]')) {
        if (tap) choose(target);
        return;
      }
      // Leave taps to the native click. Closing on pointerup exposes the
      // controls underneath to the browser's subsequent touch-generated click.
      if (!drag && tap) return;
      const gallery = drag?.gallery ?? target.closest<HTMLElement>('.dc-gallery');
      if (!gallery) return;
      const threshold = Math.max(Math.min(40, (drag?.width ?? target.clientWidth) / 3), Math.abs(dy) * 1.5);
      const direction = Math.abs(dx) >= threshold ? (dx < 0 ? 1 : -1) : 0;
      if (drag || direction) swiped = target;
      finishDrag(drag, direction);
      if (direction) go(gallery, direction);
    }, { signal });
    root.addEventListener('keydown', event => {
      if (!(event.target instanceof Element) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const gallery = event.target.closest<HTMLElement>('.dc-gallery');
      if (!gallery) return;
      event.preventDefault();
      go(gallery, event.key === 'ArrowRight' ? 1 : -1, event.target.matches('[data-image]'));
    }, { signal });
    root.addEventListener('click', event => {
      const target = event.target;
      if (!(target instanceof Element) || event.defaultPrevented) return;
      if (swiped && event.detail && swiped.contains(target)) {
        swiped = undefined;
        event.preventDefault();
        return;
      }
      const control = target.closest<HTMLElement>('[data-pack],[data-image],[data-slide],button.dc-photo');
      if (!control) return;
      if (control instanceof HTMLAnchorElement && (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button)) return;
      event.preventDefault();
      if (control.dataset.pack) {
        const card = control.closest<HTMLElement>('.dc-card');
        if (card) setPack({ card, id: control.dataset.pack });
      } else if (control.dataset.image) choose(control);
      else if (control.dataset.slide) {
        const gallery = control.closest<HTMLElement>('.dc-gallery');
        if (gallery) go(gallery, Number(control.dataset.slide));
      } else if (control instanceof HTMLButtonElement) {
        const gallery = control.closest<HTMLElement>('.dc-pane > .dc-gallery');
        const direction = gallery?.querySelector('[data-slide]') ? photoEdge(event, control) : 0;
        if (direction && gallery) go(gallery, direction);
        else if (gallery?.parentElement) {
          const image = control.querySelector('img');
          if (image) setZoom({ pane: gallery.parentElement, gallery, image, button: control,
            height: gallery.getBoundingClientRect().height });
        } else setZoom(null);
      }
    }, { signal });
    return () => { cancel(); events.abort(); };
  }, [root]);

  const lightbox = zoom && createPortal(<Lightbox photo={zoom} close={() => setZoom(null)} />, zoom.pane);
  return { setupMedia, restorePacks, lightbox };
}
