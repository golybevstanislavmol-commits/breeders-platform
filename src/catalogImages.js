const crypto = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const sharp = require('sharp');
const { storage, readImage } = require('./catalogStorage');
const { createWebp } = require('./catalogWebp');

const sourcePattern = /^https:\/\/trade\.kotmatros\.ru\/wa-data\/public\/shop\/products\/(?:\d+\/)+images\/(?:\d+\/)+\d+\.(400|970)\.(jpe?g|png|webp)$/i;
const sizes = [500, 360, 800, 970, 160];
const month = 30 * 86400000;
const renderLimit = 12, waitLimit = 24, waitMs = 1500;
const original = src => sourcePattern.test(src) ? src.replace(/\.400\./, '.970.') : null;
const key = src => crypto.createHash('sha256').update(src).digest('hex');
const decode = bytes => sharp(bytes, { limitInputPixels: 12000000, failOn:'warning' }).rotate();
const encode = (data,size) => decode(data).resize(size,size,{fit:'inside',withoutEnlargement:true})
  .webp({quality: size === 160 ? 78 : 86, effort:3}).toBuffer();

async function download(src) {
  const bytes = await readImage(await fetch(src, { signal:AbortSignal.timeout(12000), redirect:'error' }));
  const image = decode(bytes);
  const { format, width, height } = await image.metadata();
  if (!['jpeg','png','webp'].includes(format) || !width || !height) throw new Error('invalid image');
  // Проверяем весь файл, чтобы обрыв загрузки не испортил уже сохранённое фото.
  await image.resize(32,32,{fit:'inside'}).toBuffer();
  return { bytes, type:'image/' + format };
}

function createCatalogImages(bucket, load = download, pause = 250) {
  const cache = new Map(), pending = new Map(), waiting = new Map();
  let running = 0;
  let bytes = 0, sources = new Map(), idsBySource = new Map(), known = new Map();
  let busy = false, rerun = false, status = null;
  const webp = bucket?.listWebp && createWebp(bucket,sizes,encode,() => running >= 4);

  function url(src, size) {
    const full = original(src);
    if (!bucket || !full || !sizes.includes(size)) return src;
    const id = idsBySource.get(full);
    if (!id) return src;
    const version = known.get(id);
    return `/catalog-img/${id}/${size}.webp` + (Number.isFinite(version) ? '?v=' + version : '');
  }

  // Очередь хранит только задания. Оригинал читаем из S3, когда освободится место.
  async function schedule(work) {
    if (running < renderLimit) running++;
    else {
      const acquired = await new Promise(resolve => {
        const timer = setTimeout(() => {
          waiting.delete(resolve);
          resolve(false);
        }, waitMs);
        waiting.set(resolve, timer);
      });
      if (!acquired) return null;
    }
    try { return await work(); }
    finally {
      // Передаём место следующему заданию даже после ошибки чтения или конвертации.
      const next = waiting.keys().next().value;
      if (next) {
        clearTimeout(waiting.get(next));
        waiting.delete(next);
        next(true);
      } else running--;
    }
  }

  async function render(id, size) {
    const version = known.get(id);
    const cacheKey = `${id}/${version}/${size}`;
    const hit = cache.get(cacheKey);
    if (hit) {
      cache.delete(cacheKey);
      cache.set(cacheKey, hit);
      return {data:hit,source:'memory'};
    }
    if (pending.has(cacheKey)) return pending.get(cacheKey);
    if (waiting.size >= waitLimit) return null;
    const job = schedule(async () => {
      if (!sources.has(id) || !known.has(id) || known.get(id) !== version) return null;
      const prepared = await webp?.get(id,size,version);
      const output = prepared || await encode(await bucket.get(id),size);
      if (!prepared) webp?.remember(id,size,version,output);
      if (known.get(id) !== version) return null;
      cache.set(cacheKey, output);
      bytes += output.length;
      while (bytes > 32 * 1024 * 1024) {
        const first = cache.keys().next().value;
        bytes -= cache.get(first).length;
        cache.delete(first);
      }
      return {data:output,source:prepared ? 's3' : 'resize'};
    });
    pending.set(cacheKey, job);
    try { return await job; } finally { pending.delete(cacheKey); }
  }

  async function serve(req,res) {
    const { id } = req.params, size = Number(req.params.size);
    const src = sources.get(id);
    if (!src || !sizes.includes(size)) return res.sendStatus(404);
    if (known.has(id)) {
      try {
        const start = performance.now();
        const result = await render(id, size);
        if (result) {
          const current = req.query?.v === String(known.get(id));
          const duration = (performance.now() - start).toFixed(1);
          return res.type('image/webp').set('Server-Timing',`photo;desc="${result.source}";dur=${duration}`)
            .set('Cache-Control',current
            ? 'public, max-age=2592000, immutable, stale-if-error=604800'
            : 'public, max-age=86400, stale-if-error=604800').send(result.data);
        }
      } catch (e) {
        if (e.message === 'S3 HTTP 404') known.delete(id);
      }
    }
    return res.set('Cache-Control','no-store').redirect(302, size <= 500 ? src.replace('.970.', '.400.') : src);
  }

  async function sync(db) {
    if (!bucket) return;
    if (busy) { rerun = true; return; }
    busy = true;
    try {
      const {rows} = await db.query('SELECT image, images FROM products WHERE external_id IS NOT NULL ORDER BY active DESC, in_stock DESC, sort, id');
      const covers = new Set(), extra = new Set();
      let missing = 0;
      for (const p of rows) {
        const pictures = [p.image, ...(p.images || [])].map(original).filter(Boolean);
        if (!pictures.length) missing++;
        else covers.add(pictures[0]);
        for (const src of pictures.slice(1)) extra.add(src);
      }
      const next = new Map();
      for (const src of [...covers,...extra]) next.set(key(src), src);
      const saved = await bucket.list();
      sources = next;
      idsBySource = new Map(Array.from(next, ([id, src]) => [src, id]));
      known = saved;
      const queue = [], refresh = [];
      for (const id of next.keys()) {
        if (!known.has(id)) queue.push(id);
        else if (Date.now() - known.get(id) > month) refresh.push(id);
      }
      status = { total:next.size, missing, saved:next.size - queue.length, errors:0, running:true };
      console.log('catalog-photos start', JSON.stringify(status));
      const jobs = [...queue,...refresh].values();
      let failures = 0;
      async function worker() {
        for (const id of jobs) {
          if (failures >= 15) break;
          try {
            const { bytes, type } = await load(next.get(id));
            await bucket.put(id, bytes, type);
            if (!known.has(id)) status.saved++;
            known.set(id, Date.now());
            failures = 0;
            if (status.saved === 1 || status.saved % 500 === 0 && !refresh.length)
              console.log('catalog-photos saved', status.saved, '/', next.size);
          } catch (e) {
            failures++;
            if (++status.errors <= 3) console.warn('catalog-photos failed', e.message.slice(0,80));
          }
          await delay(pause);
        }
      }
      await Promise.all([worker(),worker(),worker()]);
      // Приводим версию только что записанных файлов к времени самого S3.
      if (webp && (queue.length || refresh.length)) known = await bucket.list();
      status.running = false;
      console.log('catalog-photos done', JSON.stringify(status));
      // Долгая первая подготовка не блокирует выдачу и следующую синхронизацию оригиналов.
      if (webp) void webp.update(sources,known);
    } catch (e) {
      status = { unavailable:true };
      console.warn('catalog-photos unavailable', e.message.slice(0,80));
    } finally {
      busy = false;
      if (rerun) { rerun = false; void sync(db); }
    }
  }

  function start(db, feed) {
    if (!bucket) return;
    const run = () => sync(db);
    feed.onChange(run);
    setInterval(run, 30 * 60000).unref();
    void run();
  }
  return { sync, start, url, serve, status:() => status && webp ? {...status,webp:webp.status()} : status };
}

let bucket;
try { bucket = storage(); } catch { console.warn('catalog-photos configuration unavailable'); }
module.exports = { ...createCatalogImages(bucket), createCatalogImages, download };
