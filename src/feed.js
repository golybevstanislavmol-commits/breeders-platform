// Каталог магазина из YML-выгрузки (формат Яндекс.Маркета) интернет-магазина.
// Ссылка настраивается в админке («Каталог») или переменной CATALOG_FEED_URL.
// Выгрузка — источник правды по названию, фото, описанию и характеристикам;
// видимость в клубе (active) и порядок (sort) остаются за админкой.
// Товар ищется по id предложения, затем по артикулу (vendorCode) — так прежние товары
// сохраняют свою историю заказов. Товары из выгрузки, которых в ней больше нет, снимаются с наличия.
const { XMLParser } = require('fast-xml-parser');
const { pool } = require('./db');
const { categoryOf } = require('./catalog');

const INTERVAL_HOURS = Number(process.env.CATALOG_FEED_HOURS) || 3;
const MAX_BYTES = 30 * 1024 * 1024;

async function getSetting(key) {
  const { rows } = await pool.query('SELECT value FROM settings WHERE key=$1', [key]);
  return rows[0] ? rows[0].value : null;
}
async function setSetting(key, value) {
  await pool.query(`INSERT INTO settings (key, value, updated_at) VALUES ($1,$2,now())
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [key, value]);
}
async function feedUrl() {
  const v = await getSetting('feed_url');
  return v !== null ? v : (process.env.CATALOG_FEED_URL || '');
}
const validUrl = (s) => { try { return ['http:', 'https:'].includes(new URL(s).protocol); } catch { return false; } };

// --- разбор ---------------------------------------------------------------
const ENT = { nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»', bdquo: '„', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  hellip: '…', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", deg: '°', times: '×', middot: '·', bull: '•', minus: '−', plusmn: '±', laquo2: '«' };
const decode = (s) => String(s)
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&([a-z]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m);
// HTML описания → обычный текст с переносами строк.
function htmlToText(s) {
  if (!s) return null;
  const t = decode(String(s)
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n• ')
    .replace(/<\/\s*(p|div|li|h[1-6]|ul|ol|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t ]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return t || null;
}
const text = (v) => (v == null ? '' : typeof v === 'object' ? String(v['#text'] ?? '') : String(v)).trim();
const list = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);
const cap = (s) => s ? s[0].toUpperCase() + s.slice(1) : s;

const LEAF_CATEGORY = [
  [/сух/i, 'dry'], [/консерв|паштет|пауч|влажн/i, 'wet'], [/лакомств/i, 'treats'],
  [/наполнител/i, 'litter'], [/витамин|добавк/i, 'supplements'],
];
const PET_BY_TEXT = (s) => /соб|щен/i.test(s) && !/кош|кот/i.test(s) ? 'dog' : /кош|кот/i.test(s) && !/соб|щен/i.test(s) ? 'cat' : null;

function parseFeed(xml) {
  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', textNodeName: '#text', parseTagValue: false, trimValues: true })
    .parse(xml);
  const shop = doc && doc.yml_catalog && doc.yml_catalog.shop;
  if (!shop) throw new Error('Это не YML-выгрузка: нет yml_catalog/shop');
  const cats = new Map(list(shop.categories && shop.categories.category).map(c => [String(c.id), { name: text(c), parent: c.parentId ? String(c.parentId) : null }]));
  const chain = (id) => { const out = []; for (let i = 0, c = cats.get(String(id)); c && i < 10; i++, c = cats.get(c.parent)) out.push(c.name); return out; };
  return list(shop.offers && shop.offers.offer).map((o) => {
    const brand = text(o.vendor) || 'Без бренда';
    let full = text(o.name) || text(o.model);
    let pack = null;
    const dash = full.lastIndexOf(' - ');
    if (dash > 0) { pack = full.slice(dash + 3).trim() || null; full = full.slice(0, dash).trim(); }
    if (!pack) {
      // В части предложений фасовка отделена запятой. Не разрезаем десятичную дробь.
      const suffix = full.match(/,\s*(\d+(?:[.,]\d+)?\s*(?:кг|г|мл|л|шт\.?))$/i);
      if (suffix && suffix.index > 0 && !/\d,\d/.test(full.slice(suffix.index-1,suffix.index+2))) {
        pack = suffix[1];
        full = full.slice(0, suffix.index).trim();
      }
    }
    let name = full;
    if (name.toLowerCase().startsWith(brand.toLowerCase() + ' ')) name = name.slice(brand.length + 1);
    // характеристики: одинаковые имена (например, «Размер») склеиваем
    const feats = new Map();
    for (const p of list(o.param)) {
      const n = (p.name || '').trim(), v = htmlToText(text(p));
      if (!n || !v) continue;
      feats.set(n, feats.has(n) ? `${feats.get(n)}, ${v}` : v);
    }
    const features = [...feats.entries()];
    const path = chain(o.categoryId); // от листа к корню
    const leaf = path[0] || '';
    const pictures = list(o.picture).map(text).filter(validUrl);

    const item = {
      external_id: text(o.id), sku: text(o.vendorCode) || null, brand, name: cap(name), pack,
      price: 0, url: validUrl(text(o.url)) ? text(o.url) : null,
      // в карточках — уменьшенное фото, в галерее — крупные
      image: pictures[0] ? pictures[0].replace(/\.970\.(jpe?g|png|webp)$/i, '.400.$1') : null,
      images: pictures, description: htmlToText(text(o.description)), features,
      in_stock: false,
      stock: 0,
      weight: Number(text(o.weight)) > 0 ? Number(text(o.weight)) : null,
      barcode: list(o.barcode).map(text).filter(Boolean).join(', ') || null,
    };
    item.pet = PET_BY_TEXT(path[path.length - 1] || '') || PET_BY_TEXT(feats.get('Животное') || '') || PET_BY_TEXT(item.name);
    item.category = (LEAF_CATEGORY.find(([re]) => re.test(leaf)) || [])[1] || categoryOf(item);
    return item;
  }).filter(p => p.external_id && p.name);
}

// --- загрузка -------------------------------------------------------------
// Магазин иногда отвечает 503 — повторяем до 3 раз с паузой.
async function download(url) {
  for (let attempt = 1; ; attempt++) {
    try { return await downloadOnce(url); } catch (e) {
      if (attempt >= 3 || !e.retry) throw e;
      await new Promise(r => setTimeout(r, attempt * 3000));
    }
  }
}
async function downloadOnce(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  try {
    const r = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'breeders-club-catalog/1.0' } });
    if (!r.ok) throw Object.assign(new Error(`Сервер ответил ${r.status}`), { retry: r.status >= 500 || r.status === 429 });
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('Файл слишком большой');
    return buf.toString('utf8');
  } catch (e) {
    if (e.retry !== undefined) throw e;
    throw Object.assign(new Error(e.name === 'AbortError' ? 'Не дождались ответа за 60 секунд' : `Нет связи с сервером выгрузки (${e.cause?.code || e.message})`), { retry: true });
  } finally { clearTimeout(timer); }
}

// Кто хочет знать, что каталог обновился (кэш магазина).
const changeListeners = [];
const onChange = (fn) => changeListeners.push(fn);

let running = null;
async function importFeed({ url } = {}) {
  if (running) return running; // два импорта одновременно не запускаем
  running = (async () => {
    url = url || await feedUrl();
    const started = Date.now();
    try {
      if (!validUrl(url)) throw new Error('Ссылка на выгрузку не задана');
      const items = parseFeed(await download(url));
      if (!items.length) throw new Error('В выгрузке нет ни одного товара — каталог не изменён');
      if(new Set(items.map(p=>p.external_id)).size!==items.length)throw Error('Повторяются ID предложений XML');
      const stats=await require('./onec/wholesale').wholesale(items);
      const res = await applyItems(items);
      console.log('wholesale sync',JSON.stringify({...stats,...res,total:items.length}));
      changeListeners.forEach(fn => { try { fn(); } catch (e) { console.error(e); } });
      const result = { ok: true, at: new Date().toISOString(), ms: Date.now() - started, total: items.length, ...stats, ...res };
      await setSetting('feed_last', JSON.stringify(result));
      return result;
    } catch (e) {
      const result = { ok: false, at: new Date().toISOString(), error: e.message };
      await setSetting('feed_last', JSON.stringify(result)).catch(() => {});
      console.error('catalog feed:', e.message);
      return result;
    }
  })();
  try { return await running; } finally { running = null; }
}

async function applyItems(items) {
  const client = await pool.connect();
  let added = 0, updated = 0, hidden = 0;
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(7340001)');
    const existing = (await client.query('SELECT id, external_id, sku FROM products')).rows;
    const byExt = new Map(existing.filter(p => p.external_id).map(p => [p.external_id, p.id]));
    const bySku=new Map(), incoming=new Set(items.map(p=>p.external_id));
    for(const r of existing)if(r.sku&&!incoming.has(r.external_id))bySku.set(r.sku,bySku.has(r.sku)?null:r.id);
    const seen = new Set();
    let sort = 10;
    for (const p of items) {
      let id = byExt.get(p.external_id);
      if (!id && p.price>0 && p.sku && bySku.get(p.sku) && !seen.has(bySku.get(p.sku))) id = bySku.get(p.sku);
      const vals = [p.external_id, p.sku, p.brand, p.name, p.pack, p.price, p.url, p.image, p.description,
        JSON.stringify(p.features), JSON.stringify(p.images), p.pet, p.category, p.in_stock, p.stock, p.weight, p.barcode, JSON.stringify(p.store_stock)];
      if (id) {
        await client.query(`UPDATE products SET external_id=$2, sku=$3, brand=$4, name=$5, pack=$6, price=$7, url=$8, image=$9,
          description=$10, features=$11, images=$12, pet=$13, category=$14, in_stock=$15, stock=$16, weight=$17, barcode=$18, store_stock=$19 WHERE id=$1`, [id, ...vals]);
        updated++;
      } else {
        id = (await client.query(`INSERT INTO products (external_id, sku, brand, name, pack, price, url, image, description, features, images, pet, category, in_stock, stock, weight, barcode, store_stock, sort)
          VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING id`, [...vals, sort])).rows[0].id;
        added++;
      }
      seen.add(id); sort++;
    }
    // Пропавшие из выгрузки — нет в наличии (не удаляем: на них ссылаются заказы).
    const r = await client.query(`UPDATE products SET store_stock='{}', price=0, in_stock=false, stock=0 WHERE external_id IS NOT NULL AND (price>0 OR in_stock) AND NOT (id = ANY($1::int[]))`, [[...seen]]);
    hidden = r.rowCount;
    await client.query('COMMIT');
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally { client.release(); }
  return { added, updated, hidden, inStock: items.filter(p => p.in_stock).length };
}

async function feedStatus() {
  const last = await getSetting('feed_last');
  return { url: await feedUrl(), last: last ? JSON.parse(last) : null, hours: INTERVAL_HOURS, running: !!running };
}

// При старте и затем каждые INTERVAL_HOURS часов.
function startFeedSchedule() {
  const tick = () => feedUrl().then(u => u && importFeed()).catch(e => console.error('catalog feed:', e.message));
  setTimeout(tick, 5000);
  setInterval(tick, INTERVAL_HOURS * 3600 * 1000).unref();
}

module.exports = { onChange, getSetting, setSetting, parseFeed, htmlToText, importFeed, feedStatus, feedUrl, setFeedUrl: (u) => setSetting('feed_url', u), validUrl, startFeedSchedule, INTERVAL_HOURS };
