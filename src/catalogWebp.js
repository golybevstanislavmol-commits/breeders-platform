// Готовые размеры живут в том же закрытом S3, отдельно от исходников.
// Список собирается один раз при старте. Дальше учитываем свои записи и
// сверяем версию оригинала при каждом обновлении каталога.
const { setTimeout: delay } = require('node:timers/promises');
const file = (id, size) => id + '/' + size + '.webp';

function createWebp(bucket, sizes, encode, foregroundBusy) {
  const ready = new Map(), writes = new Map();
  let current = new Map(), loaded = false, running = null, repeat = false;
  let stats = null;

  function done(id, size, version) {
    return ready.get(file(id,size)) === version;
  }

  async function get(id, size, version) {
    if (!done(id,size,version)) return null;
    try {
      const bytes = await bucket.getWebp(id,size,version);
      if (bytes && bytes.length >= 12 && bytes.toString('ascii',0,4) === 'RIFF' &&
          bytes.toString('ascii',8,12) === 'WEBP') return bytes;
    } catch (e) {
      // Сетевой сбой не означает, что производная исчезла. При следующем
      // запросе повторим чтение, сейчас обработаем оригинал.
      if (e.message !== 'S3 HTTP 404') return null;
    }
    if (done(id,size,version)) {
      ready.delete(file(id,size));
      if (stats?.saved) stats.saved--;
    }
    return null;
  }

  async function save(id, size, version, bytes) {
    const name = file(id,size);
    while (writes.has(name)) await writes.get(name);
    if (current.get(id) !== version || done(id,size,version)) return;
    const job = bucket.putWebp(id,size,version,bytes);
    writes.set(name,job);
    try {
      await job;
      if (current.get(id) === version) {
        ready.set(name,version);
        if (stats) stats.saved++;
      }
    } finally { writes.delete(name); }
  }

  // Если покупатель опередил фоновую подготовку, отдаём уже сжатый файл
  // немедленно. На медленном S3 не накапливаем буферы в ожидании записи.
  function remember(id, size, version, bytes) {
    if (writes.size >= 12 || writes.has(file(id,size)) || !loaded || done(id,size,version)) return;
    save(id,size,version,bytes).catch(() => { if (stats) stats.errors++; });
  }

  async function prepare() {
    if (!loaded) {
      const stored = await bucket.listWebp();
      for (const [id,version] of current) for (const size of sizes) {
        const name = file(id,size);
        if (stored.get(name) >= version) ready.set(name,version);
      }
      loaded = true;
    }
    const plan = current;
    const tasks = [];
    let saved = 0;
    for (const [id,version] of plan) {
      const missing = sizes.filter(size => !done(id,size,version));
      saved += sizes.length - missing.length;
      if (missing.length) tasks.push({id,version,missing});
    }
    stats = { total:plan.size*sizes.length, saved, errors:0, running:true };
    console.log('catalog-webp start',JSON.stringify(stats));
    const jobs = tasks.values();
    let failures = 0, progress = saved;
    async function worker() {
      for (const {id,version,missing} of jobs) {
        if (failures >= 10 || repeat) return;
        if (current.get(id) !== version || missing.every(s => done(id,s,version))) continue;
        try {
          // Покупатели имеют приоритет. На фото нужен один GET оригинала.
          while (foregroundBusy()) await delay(100);
          const input = await bucket.get(id);
          const uploads = [];
          for (const size of missing) {
            if (current.get(id) !== version || done(id,size,version)) continue;
            const output = await encode(input,size);
            uploads.push(save(id,size,version,output).then(() => true, () => false));
          }
          if ((await Promise.all(uploads)).includes(false)) throw Error('put');
          failures = 0;
          if (stats.saved - progress >= 500) {
            progress = stats.saved;
            console.log('catalog-webp saved',stats.saved,'/',stats.total);
          }
        } catch {
          failures++;
          if (++stats.errors <= 3) console.warn('catalog-webp preparation failed');
        }
      }
    }
    // Не больше трёх декодирований одновременно, даже при полном заполнении S3.
    await Promise.all([worker(),worker(),worker()]);
    stats.running = false;
    console.log('catalog-webp done',JSON.stringify(stats));
  }

  function update(sources, known) {
    const next = new Map();
    for (const id of sources.keys()) {
      const version = known.get(id);
      if (Number.isFinite(version)) next.set(id,version);
    }
    for (const [id,version] of current) if (next.get(id) !== version) {
      for (const size of sizes) ready.delete(file(id,size));
    }
    current = next;
    if (running) { repeat = true; return running; }
    running = (async () => {
      do {
        repeat = false;
        try { await prepare(); }
        catch {
          stats = {unavailable:true};
          console.warn('catalog-webp index unavailable');
        }
      } while (repeat);
    })().finally(() => { running = null; });
    return running;
  }
  return { update, get, remember, status:() => stats };
}

module.exports = { createWebp };
