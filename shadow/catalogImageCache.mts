// Independent cache for the V2 public product photos. Only source addresses
// registered by the current catalogue can be read. Browser input is a hash
// and a fixed output width, never a URL or a file name.
import { DatabaseSync } from 'node:sqlite';
import { statfsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import sharp from 'sharp';
import { key, paymentKey, widths } from './catalogPhotos.mts';
import { gallery, cover } from './catalogView.mts';

const require = createRequire(import.meta.url);
const day = 86400000, maxBytes = 8 * 1024 * 1024;
type Product = { sku?: string | null; cover?: string | null; photos?: readonly string[] | null };
type Snapshot = { readOnly: boolean; products: readonly Product[] };
type Source = { full: string; small: string };
type Encoded = { bytes: Uint8Array; original: number };
type Saved = Encoded & { at: number };
type Reply = (Encoded & { hit: boolean }) | { redirect: string };
type Options = { file?: string; request?: typeof fetch; clock?: () => number };

async function download(src: string, request: typeof fetch) {
  const response = await request(src, { redirect: 'error', signal: AbortSignal.timeout(4500) });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw Error('photo unavailable');
  }
  let bytes = 0;
  const blocks: Uint8Array[] = [];
  for await (const chunk of response.body) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw Error('photo too large');
    blocks.push(chunk);
  }
  const input = Buffer.concat(blocks);
  // Reject non-raster formats before sending any data to the decoder.
  if (!(input[0] === 255 && input[1] === 216 && input[2] === 255) &&
      input.toString('hex', 0, 8) !== '89504e470d0a1a0a' &&
      !(input.toString('ascii', 0, 4) === 'RIFF' && input.toString('ascii', 8, 12) === 'WEBP')) throw Error('format');
  return input;
}

function disk(file: string) {
  const db = new DatabaseSync(file);
  // This separate, disposable file never contains orders or credentials.
  db.exec(`PRAGMA page_size=4096; PRAGMA max_page_count=32768;
    PRAGMA cache_size=-8192; PRAGMA journal_mode=MEMORY;
    CREATE TABLE IF NOT EXISTS images (name TEXT PRIMARY KEY, at INTEGER, bytes BLOB, original INTEGER);
    CREATE INDEX IF NOT EXISTS created ON images(at)`);
  const read = db.prepare('SELECT at,bytes,original FROM images WHERE name=?');
  const write = db.prepare('INSERT OR REPLACE INTO images VALUES (?,?,?,?)');
  const prune = db.prepare('DELETE FROM images WHERE name IN (SELECT name FROM images ORDER BY at LIMIT 100)');
  const pages = db.prepare('PRAGMA page_count'), free = db.prepare('PRAGMA freelist_count');
  return {
    get(name: string) {
      return read.get(name) as Saved | undefined;
    },
    save(name: string, at: number, { bytes, original }: Encoded) {
      if (file !== ':memory:') {
        const { bavail, bsize } = statfsSync(dirname(file));
        if (bavail * bsize < 64 * 1024 * 1024) return;
      }
      if (Number(pages.get()?.page_count) - Number(free.get()?.freelist_count) > 31000) prune.run();
      write.run(name, at, bytes, original);
    },
    close: () => db.close()
  };
}

export function create({ file = ':memory:', request = fetch, clock = Date.now }: Options = {}) {
  let cache: ReturnType<typeof disk> | undefined;
  try { cache = disk(file); } catch { console.warn('Photo cache unavailable, using public originals'); }
  const pending = new Map<string, Promise<Reply>>();
  const failures = new Map<string, number>();
  let closed = false, queued = 0;
  // Warming priced goods and serving the orderable list can overlap.
  // Cache each allow-list until its product snapshot is discarded.
  const indexes = new WeakMap<Snapshot['products'], Map<string, Source>>();
  function index(snapshot: Snapshot) {
    const existing = indexes.get(snapshot.products);
    if (existing) return existing;
    const sources = new Map<string, Source>();
    function register(full: string, small: string) {
      const id = key(full);
      if (id) sources.set(id, { full, small });
    }
    for (const product of snapshot.products) {
      const small = cover(product), photos = gallery(product);
      if (small) register(small, small);
      for (const [i, full] of photos.entries()) register(full, i === 0 && small || full);
    }
    indexes.set(snapshot.products, sources);
    return sources;
  }

  const paymentCovers = new WeakMap<Snapshot['products'], Map<string, string>>();
  async function thumbnail(snapshot: Snapshot | null | undefined, id: string) {
    if (closed || !snapshot?.readOnly) return null;
    let covers = paymentCovers.get(snapshot.products);
    if (!covers) {
      covers = new Map();
      for (const product of snapshot.products) {
        const small = cover(product);
        const token = paymentKey(small);
        if (!token || !small) continue;
        // A confirmed alternative size is used only if the small feed photo fails.
        const full = gallery(product)[0];
        covers.set(token, full && paymentKey(full) === token ? full : small);
      }
      paymentCovers.set(snapshot.products, covers);
    }
    const src = covers.get(id);
    if (!src) return null;
    // The same disk entry and pending request are used by authenticated carts.
    const result = await get(snapshot, key(src), 160);
    return result && 'bytes' in result ? result : null;
  }

  const downloads = new Map<string, Promise<Buffer>>();
  async function encode(source: string, width: number): Promise<Encoded> {
    let job = downloads.get(source);
    if (!job) {
      job = download(source, request).finally(() => downloads.delete(source));
      downloads.set(source, job);
    }
    const input = await job;
    const bytes = await sharp(input, { limitInputPixels: 12000000, failOn: 'warning' }).rotate()
      .resize(width, width, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: width === 160 ? 78 : 86, effort: 3 }).toBuffer();
    return { bytes, original: input.length };
  }

  async function get(snapshot: Snapshot | null | undefined, id: string | null, width: number): Promise<Reply | null> {
    if (closed || !snapshot?.readOnly || !widths.includes(width) || !id) return null;
    const entry = index(snapshot).get(id);
    if (!entry) return null;
    // The cart cover and a gallery can refer to the same thumbnail
    // through different entries. Reuse just that size's actual source.
    const source = width <= 360 ? entry.small : entry.full;
    const name = (width <= 360 ? key(source) : id) + '/' + width;
    const fallback = { redirect: width <= 500 ? entry.small : entry.full };
    if (!cache && width !== 160) return fallback;
    let saved: Saved | undefined;
    try { saved = cache?.get(name); } catch { if (width !== 160) return fallback; }
    if (saved && clock() - saved.at < 7 * day) return { ...saved, hit: true };
    // A known image stays usable while one background job refreshes it.
    // Never fall back to an image absent from this catalog's allow-list.
    const usable = saved && clock() - saved.at < 14 * day;
    const stale = saved ? { ...saved, hit: true } : fallback;
    const running = pending.get(name);
    if (running) return usable ? stale : running;
    if ((failures.get(name) ?? -Infinity) > clock()) return stale;
    if (pending.size >= 8) {
      // A busy catalogue can redirect to the original. Guest payment pages
      // only display local thumbnails, so let a bounded batch wait its turn.
      if (width !== 160 || saved || queued >= 24) return stale;
      queued++;
      try { await Promise.race(pending.values()); } finally { queued--; }
      return get(snapshot, id, width);
    }
    const job = (async () => {
      try {
        const result = await encode(source, width).catch(error => {
          if (width !== 160 || source === entry.full || paymentKey(entry.full) !== paymentKey(source)) throw error;
          return encode(entry.full, width);
        });
        failures.delete(name);
        if (!closed) try { cache?.save(name, clock(), result); } catch { /* disk is optional */ }
        return { ...result, hit: false };
      } catch {
        if (failures.size >= 512) {
          const oldest = failures.keys().next().value;
          if (oldest !== undefined) failures.delete(oldest);
        }
        failures.set(name, clock() + 60000);
        return stale;
      } finally { pending.delete(name); }
    })();
    pending.set(name, job);
    return usable ? stale : job;
  }

  // Warm just the first screen and common phone sizes. An open catalogue
  // takes precedence over warming. Other packs are prepared on first use.
  // Once per process, verify only the public catalogue covers used by the payment smoke test.
  let sampled = false;
  async function warm(snapshot: Snapshot) {
    if (!sampled && snapshot.readOnly && snapshot.products.length) {
      sampled = true;
      const rows = snapshot.products.filter(p => p.sku === '230360' || p.sku === '230339');
      const samples = await Promise.all(rows.slice(0, 4).map(async p => {
        const id = paymentKey(cover(p));
        const photo = id && await thumbnail(snapshot, id);
        return { sku: p.sku, id, bytes: photo ? photo.bytes.length : 0, cached: !!photo && photo.hit };
      }));
      console.log('Payment photo check ' + JSON.stringify({products:snapshot.products.length,
        covers:snapshot.products.filter(p => !!cover(p)).length, samples}));
    }
    const { list }: { list: Product[] } = require('./catalogSearch.cts').search(snapshot, 'breeder', {});
    for (const product of list.slice(0, 12)) {
      if (closed || pending.size >= 6) return;
      const src = gallery(product)[0];
      if (src) await Promise.all([160, 360, 500].map(width => get(snapshot, key(src), width)));
    }
  }

  // Private smoke check, returning only aggregate byte counts and hits.
  async function probe(snapshot: Snapshot, skus?: readonly string[]) {
    const stats = { samples: 0, originalBytes: 0, webpBytes: 0, hits: 0, smallBytes: 0 };
    const list = snapshot.products;
    const sample = skus ? skus.map(sku => list.find(p => p.sku === sku)) :
      [list[0], list[Math.floor(list.length / 2)], list.at(-1)];
    const frames = new Set(sample.flatMap(p => p ? gallery(p).slice(0, 2) : []));
    for (const frame of frames) {
      const id = key(frame);
      const image = await get(snapshot, id, 500);
      if (!image || !('bytes' in image)) continue;
      const again = await get(snapshot, id, 500);
      const small = await get(snapshot, id, 360);
      stats.samples++;
      stats.originalBytes += image.original;
      stats.webpBytes += image.bytes.length;
      if (small && 'bytes' in small) stats.smallBytes += small.bytes.length;
      if (again && 'hit' in again && again.hit && Buffer.from(again.bytes).equals(image.bytes)) stats.hits++;
    }
    return stats;
  }
  return { get, thumbnail, warm, probe, close() { closed = true; cache?.close(); } };
}
