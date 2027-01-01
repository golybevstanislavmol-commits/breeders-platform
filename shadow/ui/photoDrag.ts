import { preparePhoto } from './catalogPreload';

// The product's sole img remains the source of truth for the slide and link.
// Only while dragging, paint its neighbour from the decoded browser image.
// A canvas avoids starting a second network request for a responsive URL.
type Drag = {
  frame: HTMLElement; img: HTMLImageElement; layer: HTMLCanvasElement;
  gallery: HTMLElement; width: number; current: number; count: number;
  side: number; dx: number; ready: boolean;
};

function paint(layer: HTMLCanvasElement, source: HTMLImageElement) {
  if (!source.complete || !source.naturalWidth) return false;
  const ctx = layer.getContext('2d');
  if (!ctx) return false;
  // With srcset, naturalWidth is density-corrected. Drawing at the raw
  // bitmap's size would crop the neighbour to its upper-left corner on phones.
  const scale = Math.min(window.devicePixelRatio || 1, 970 / Math.max(source.naturalWidth, source.naturalHeight));
  layer.width = Math.max(1, Math.round(source.naturalWidth * scale));
  layer.height = Math.max(1, Math.round(source.naturalHeight * scale));
  ctx.drawImage(source, 0, 0, layer.width, layer.height);
  return true;
}
const shift = (px: number) => 'translate3d(' + px + 'px,0,0)';

export function startDrag(target: HTMLElement): Drag | undefined {
  const gallery = target.closest<HTMLElement>('.dc-gallery');
  const frame = target.querySelector<HTMLElement>('.dc-frame');
  const img = frame?.querySelector('img');
  if (!gallery || !frame || !img || !frame.clientWidth) return;
  const dots = [...gallery.querySelectorAll('[data-image]')];
  const current = dots.findIndex(dot => dot.getAttribute('aria-pressed') === 'true');
  if (dots.length < 2 || current < 0) return;
  frame.querySelector('canvas')?.remove();
  img.classList.remove('ll-glide');
  const layer = document.createElement('canvas');
  layer.setAttribute('aria-hidden', 'true');
  frame.append(layer);
  return { frame, img, layer, gallery, width: frame.clientWidth, current, count: dots.length,
    side: 0, dx: 0, ready: false };
}

export function moveDrag(drag: Drag, distance: number) {
  const { width, layer, img, current, count } = drag;
  const side = distance < 0 ? 1 : -1;
  if (drag.side !== side) {
    drag.side = side;
    const index = (current + side + count) % count;
    const neighbour = preparePhoto(drag.gallery, index);
    layer.width = 1;
    drag.ready = !!neighbour && paint(layer, neighbour);
    if (neighbour && !drag.ready) {
      void neighbour.decode().then(() => {
        if (drag.side === side && layer.isConnected) drag.ready = paint(layer, neighbour);
      }).catch(() => {}); // The selected slide still uses the normal error fallback.
    }
  }
  drag.dx = Math.max(-width, Math.min(width, distance));
  img.style.transform = shift(drag.dx);
  layer.style.transform = shift(drag.dx + side * width);
}

export function finishDrag(drag: Drag | undefined, direction = 0) {
  if (!drag) return;
  const { img, layer, side, width, dx } = drag;
  drag.side = 0; // Invalidate any decode which completes after the gesture.
  img.style.removeProperty('transform');
  if (window.LigaRuntime.reducedMotion.matches || !img.isConnected) {
    layer.remove();
    return;
  }
  // A successful swipe commits the new src immediately. Swap the visual
  // positions so the old frame slides out while the new one settles in.
  const swap = direction === side && drag.ready && paint(layer, img);
  img.style.setProperty('--ll-from-x', (swap ? dx + side * width : dx) + 'px');
  layer.style.setProperty('--ll-from-x', (swap ? dx : dx + side * width) + 'px');
  layer.style.transform = shift((swap ? -side : side) * width);
  img.classList.add('ll-glide');
  layer.classList.add('ll-glide');
  const clear = () => {
    if (layer.parentNode === drag.frame) {
      layer.remove();
      img.classList.remove('ll-glide');
      img.style.removeProperty('--ll-from-x');
    }
  };
  const motion = layer.getAnimations()[0];
  if (motion) void motion.finished.then(clear, clear);
  else clear();
}
