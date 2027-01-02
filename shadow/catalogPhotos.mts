import { createHash } from 'node:crypto';

// Only these two public product directories are eligible for V2 resizing
// and browser fallback. Never forward a browser-supplied URL to a server.
const roots = ['trade', 'cdn'].map(host => 'https://' + host + '.kotmatros.ru/wa-data/public/shop/products/');
export const imgSrc = roots.join(' ');
const file = /^((?:\d+\/)+images\/(?:\d+\/)+\d+)\.(253|400|970)\.(?:jpe?g|png|webp)$/i;
type Source = { image?: unknown; images?: unknown } | null | undefined;
type Photo = { src: string; key: string; size: number };

function image(src: unknown): Photo | null {
  if (typeof src !== 'string' || src.length > 512) return null;
  const root = roots.find(base => src.startsWith(base));
  if (!root) return null;
  const match = file.exec(src.slice(root.length));
  return match?.[1] ? { src, key: match[1], size: Number(match[2]) } : null;
}

// Keep the feed order, replacing a duplicate thumbnail with its larger
// original without manufacturing a URL for a size absent in the feed.
export function photos(row: Source): string[] {
  const byId = new Map<string, Photo>();
  function add(src: unknown) {
    const item = image(src);
    if (item && item.size > (byId.get(item.key)?.size || 0)) byId.set(item.key, item);
  }
  add(row?.image);
  if (Array.isArray(row?.images)) row.images.forEach(add);
  return Array.from(byId.values(), item => item.src);
}

export function cover(row: Source): string | null {
  return image(row?.image)?.src || photos(row)[0] || null;
}

export const widths = [160, 360, 500, 800, 970];
export function key(src: unknown): string | null {
  const photo = image(src);
  return photo && createHash('sha256').update(photo.src).digest('hex').slice(0, 32);
}

// Match the same cover in both feeds even when the CDN host or size differs.
// The public payment page can only address these 160px covers.
export function paymentKey(src: unknown): string | null {
  const photo = image(src);
  return photo && createHash('sha256').update('cover:' + photo.key).digest('hex').slice(0, 32);
}

export function variant(src: unknown, detail = false) {
  if (typeof src !== 'string') return null;
  const id = key(src);
  if (!id) return null;
  const url = (width: number) => '/catalog-photo/' + id + '/' + width + '.webp';
  const sizes = detail ? [360, 500, 800, 970] : [160, 360, 500];
  return {
    src: url(detail ? 970 : 500), thumb: url(160), original: src,
    srcset: sizes.map(w => url(w) + ' ' + w + 'w').join(', ')
  };
}
