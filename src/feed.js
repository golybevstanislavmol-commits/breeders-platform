// 1С задаёт ассортимент, цены и остатки. XML обогащает карточки по ID упаковки.
const links = require('./onec/catalogLinks');
const { XMLParser, XMLValidator } = require('fast-xml-parser');
const { CatalogError, checkLoss, lossLimit, planImport } = require('./catalogImportGuard');
const { pool } = require('./db');
const { categoryOf } = require('./catalog');

const INTERVAL_HOURS = Number(process.env.CATALOG_FEED_HOURS) || 3;
const MAX_BYTES = 30 * 1024 * 1024;

async function getSetting(key, db = pool) {
  const { rows } = await db.query('SELECT value FROM settings WHERE key=$1', [key]);
  return rows[0] ? rows[0].value : null;
}
async function setSetting(key, value, db = pool) {
  await db.query(`INSERT INTO settings (key, value, updated_at) VALUES ($1,$2,now())
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [key, value]);
}
async function feedUrl(db = pool) {
  const v = await getSetting('feed_url', db);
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
  // Сам парсер допускает обрыв после последнего закрытого offer.
  if (/<!ENTITY/i.test(xml) || XMLValidator.validate(xml) !== true)
    throw new CatalogError('Повреждён XML. Проверьте структуру и окончание файла.');
  const doc = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', textNodeName: '#text', parseTagValue: false, trimValues: true })
    .parse(xml);
  const shop = doc && doc.yml_catalog && doc.yml_catalog.shop;
  if (!shop || Array.isArray(shop)) throw new CatalogError('В XML нужен один раздел yml_catalog/shop');
  const cats = new Map(list(shop.categories && shop.categories.category).map(c => [String(c.id), { name: text(c), parent: c.parentId ? String(c.parentId) : null }]));
  const chain = (id) => { const out = []; for (let i = 0, c = cats.get(String(id)); c && i < 10; i++, c = cats.get(c.parent)) out.push(c.name); return out; };
  const items = list(shop.offers?.offer).map((o) => {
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
  });
  if (!items.length) throw new CatalogError('В XML нет предложений');
  if (items.some(p => !p.external_id || !p.name)) throw new CatalogError('В XML есть предложение без ID или названия');
  if (new Set(items.map(p => p.external_id)).size !== items.length) throw new CatalogError('Повторяются ID предложений XML');
  return items;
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
    if (r.status !== 200 || !r.body) {
      await r.body?.cancel();
      throw Object.assign(new CatalogError(`Сервер выгрузки ответил HTTP ${r.status}`), { retry: r.status >= 500 || r.status === 429 });
    }
    const parts = [];
    let bytes = 0;
    for await (const part of r.body) {
      bytes += part.length;
      if (bytes > MAX_BYTES) throw new CatalogError('XML превышает 30 МБ');
      parts.push(part);
    }
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts)); }
    catch { throw new CatalogError('Неверная кодировка XML. Нужен UTF-8.'); }
  } catch (e) {
    if (e instanceof CatalogError) throw e;
    throw Object.assign(new CatalogError(e.name === 'AbortError' ? 'Не дождались ответа за 60 секунд' : 'Нет связи с сервером выгрузки'), { retry: true });
  } finally { clearTimeout(timer); }
}

// Кто хочет знать, что каталог обновился (кэш магазина).
const changeListeners = [];
const onChange = (fn) => changeListeners.push(fn);

let running = false;
const busy = () => ({ ok: false, busy: true, error: 'Другая выгрузка уже выполняется. Дождитесь окончания и повторите.' });

async function importFeed({ url, save = false, query } = {}, database = pool) {
  if (running) return busy();
  running = true;
  let client, locked = false;
  const started = Date.now();
  let baseline = {}, stage = 'настройки каталога';
  try {
    client = await database.connect();
    // Блокировка сеанса покрывает и сетевое чтение, и запись. Второй процесс не
    // сможет записать устаревшие данные поверх новой выгрузки. Транзакция короче.
    locked = (await client.query('SELECT pg_try_advisory_lock(7340001) AS ok')).rows[0].ok;
    if (!locked) return busy();
    if (url === undefined) url = await feedUrl(client);
    if (url && !validUrl(url)) throw new CatalogError('Проверьте ссылку на выгрузку');
    if (save && url !== await feedUrl(client)) await setSetting('feed_url', url, client);
    if (!url && !process.env.ONEC_ODATA_URL && !query) return { ok: true, disabled: true };

    const previous = JSON.parse(await getSetting('feed_last', client));
    baseline = JSON.parse(await getSetting('feed_baseline', client)) || {
      at: previous?.ok ? previous.at : previous?.lastSuccessAt,
      total: previous?.ok ? previous.total : previous?.previousTotal,
    };

    const limit = lossLimit();
    stage = 'чтение XML';
    const xml = url ? parseFeed(await download(url)) : [];
    const oldXML = baseline.version === 2 ? baseline.xmlCount : baseline.ids?.length ?? baseline.total;
    if (url) checkLoss('XML, размер выгрузки', oldXML ?? 0, xml.length, limit);
    stage = 'сверка номенклатуры и упаковок 1С';
    const source = await links.catalog(query);
    const existing = (await client.query('SELECT ' + linkColumns + ' FROM products')).rows;
    const plan = links.reconcile(source, xml, existing);

    stage = 'чтение цен и остатков 1С';
    const coverage = new Map();
    const { started_at } = (await client.query('SELECT clock_timestamp() AS started_at')).rows[0];
    const stats = await require('./onec/wholesale').wholesale(plan.items, query, Date.now(), coverage);

    stage = 'запись каталога';
    const result = await applyItems(client, plan, { xmlCount:url ? xml.length : null, stats, baseline, coverage, limit, started, startedAt: started_at });
    console.log('wholesale sync', JSON.stringify(result));
    changeListeners.forEach(fn => { try { fn(); } catch { console.error('Ошибка обновления кэша каталога'); } });
    return result;
  } catch (e) {
    const reason = e instanceof CatalogError ? e.message : `Ошибка на этапе «${stage}»`;
    const result = {
      ok: false, at: new Date().toISOString(), lastSuccessAt: baseline.at,
      previousTotal: baseline.ids?.length ?? baseline.total,
      error: reason + ' Каталог не обновлён. Проверьте остатки в 1С перед подтверждением заказов.',
    };
    if (locked) await setSetting('feed_last', JSON.stringify(result), client).catch(() => {});
    console.error('catalog feed:', result.error);
    return result;
  } finally {
    if (locked) {
      try { await client.query('SELECT pg_advisory_unlock(7340001)'); }
      catch { client.release(true); client = null; }
    }
    client?.release();
    running = false;
  }
}

const linkColumns = 'id, external_id, sku, price, in_stock, store_stock, onec_ref, onec_pack, onec_variant, onec_units, onec_issue';
async function applyItems(client, plan, { stats, baseline, coverage, limit, started, startedAt, xmlCount }) {
  const {items, missing, review, issues, matchedXML} = plan;
  try {
    await client.query('BEGIN');
    const existing = (await client.query('SELECT ' + linkColumns + ' FROM products FOR UPDATE')).rows;
    planImport(existing, items, baseline, coverage, limit);
    const seen = [];
    // Записываем пачками. В транзакции нет запросов к 1С.
    for (let i=0; i<items.length; i+=300) {
      const rows = items.slice(i,i+300).map(p=>({
        ...p.content, id:p.id, sku:p.sku, external_id:p.external_id, onec_ref:p.onec_ref,
        onec_pack:p.onec_pack, onec_variant:p.onec_variant, onec_units:p.onec_units,
        price:p.price, stock:p.stock, in_stock:p.in_stock, store_stock:p.store_stock,
        name:p.name, pack:p.pack, brand:p.brand, keep:p.keepContent
      }));
      const result = await client.query(`
        WITH batch AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS b(
          id int, sku text, external_id text, onec_ref uuid, onec_pack uuid, onec_variant uuid, onec_units int,
          price numeric, stock int, in_stock boolean, store_stock jsonb, name text, brand text, pack text,
          url text, image text, description text, features jsonb, images jsonb, pet text, category text,
          weight numeric, barcode text, keep boolean)),
        updated AS (
          UPDATE products p SET external_id=b.external_id, sku=b.sku, onec_ref=b.onec_ref,
            onec_pack=b.onec_pack, onec_variant=b.onec_variant, onec_units=b.onec_units, onec_issue=NULL,
            price=b.price, stock=b.stock, in_stock=b.in_stock, store_stock=b.store_stock, stock_snapshot_at=$2,
            name=CASE WHEN b.keep THEN p.name ELSE b.name END, brand=CASE WHEN b.keep THEN p.brand ELSE b.brand END,
            pack=CASE WHEN b.keep THEN p.pack ELSE b.pack END, url=CASE WHEN b.keep THEN p.url ELSE b.url END,
            image=CASE WHEN b.keep THEN p.image ELSE b.image END, description=CASE WHEN b.keep THEN p.description ELSE b.description END,
            features=CASE WHEN b.keep THEN p.features ELSE b.features END, images=CASE WHEN b.keep THEN p.images ELSE b.images END,
            pet=CASE WHEN b.keep THEN p.pet ELSE b.pet END, category=CASE WHEN b.keep THEN p.category ELSE b.category END,
            weight=CASE WHEN b.keep THEN p.weight ELSE b.weight END, barcode=CASE WHEN b.keep THEN p.barcode ELSE b.barcode END
          FROM batch b WHERE p.id=b.id AND
            ((p.onec_ref IS NULL AND p.external_id=b.external_id) OR
             (p.onec_ref=b.onec_ref AND p.onec_pack=b.onec_pack AND p.onec_variant IS NOT DISTINCT FROM b.onec_variant AND p.onec_units=b.onec_units))
          RETURNING p.id),
        added AS (
          INSERT INTO products (external_id,sku,onec_ref,onec_pack,onec_variant,onec_units,price,stock,in_stock,store_stock,
            name,brand,pack,url,image,description,features,images,pet,category,weight,barcode,stock_snapshot_at,active)
          SELECT external_id,sku,onec_ref,onec_pack,onec_variant,onec_units,price,stock,in_stock,store_stock,
            name,brand,pack,url,image,description,coalesce(features,'[]'),coalesce(images,'[]'),pet,category,weight,barcode,$2,false
          FROM batch WHERE id IS NULL RETURNING id)
        SELECT id FROM added UNION ALL SELECT id FROM updated`,[JSON.stringify(rows),startedAt]);
      if(result.rowCount!==rows.length) throw new CatalogError('Связи изменились во время загрузки');
      seen.push(...result.rows.map(r=>r.id));
    }
    const lost = await client.query(`UPDATE products p SET onec_issue=m.reason, store_stock='{}', price=0,
      in_stock=false,stock=0,stock_snapshot_at=NULL FROM unnest($1::int[],$2::text[]) m(id,reason)
      WHERE p.id=m.id AND (p.onec_issue IS DISTINCT FROM m.reason OR p.price>0 OR p.in_stock OR p.stock_snapshot_at IS NOT NULL)`,
      [missing.map(p=>p.id),missing.map(p=>issues.get(p.id))]);
    const added = items.filter(p=>!p.id).length;
    const result = {ok:true, at:new Date().toISOString(), ms:Date.now()-started, total:items.length,
      ...stats, xmlCount, matchedXML, review:review.length, added, updated:items.length-added, hidden:lost.rowCount,
      inStock:items.filter(p=>p.in_stock).length};
    await setSetting('feed_review',JSON.stringify(review),client);
    await setSetting('feed_baseline', JSON.stringify({version:2,at:result.at,ids:seen,xmlCount}),client);
    await setSetting('feed_last',JSON.stringify(result),client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  }
}
async function feedStatus() {
  const last = await getSetting('feed_last');
  return { review: JSON.parse(await getSetting('feed_review') || '[]'), url: await feedUrl(), last: last ? JSON.parse(last) : null, hours: INTERVAL_HOURS, running: !!running };
}

// При старте и затем каждые INTERVAL_HOURS часов.
function startFeedSchedule() {
  let retry;
  const tick = () => {
    clearTimeout(retry);
    importFeed().then(result => {
      // Не пропускаем плановый импорт, если складской обмен занял общую блокировку.
      if (result.busy && !running) retry = setTimeout(tick, 30000).unref();
    }).catch(() => console.error('Ошибка запуска выгрузки каталога'));
  };
  setTimeout(tick, 5000);
  setInterval(tick, INTERVAL_HOURS * 3600 * 1000).unref();
}

module.exports = { onChange, getSetting, setSetting, parseFeed, htmlToText, importFeed, feedStatus, feedUrl, validUrl, startFeedSchedule, INTERVAL_HOURS };
