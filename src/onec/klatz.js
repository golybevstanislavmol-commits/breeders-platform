// Разовая выгрузка в закрытый раздел. Не пишем в 1С или в витрину products.
const { check } = require('./probe');
const { page, Failure, text, filled, keyCounts } = require('./products');
const catalog = 'Catalog_Номенклатура';
const indexFields = ['Ref_Key', 'Description', 'НаименованиеПолное', 'Артикул', 'IsFolder', 'Parent_Key', 'Марка_Key'];
const details = [...indexFields, 'Code', 'ТипНоменклатуры', 'ВидНоменклатуры_Key', 'Описание',
  'Производитель_Key', 'СтранаПроисхождения_Key', 'ЕдиницаИзмерения_Key', 'НаборУпаковок_Key',
  'ВесЧислитель', 'ВесЗнаменатель', 'ВесЕдиницаИзмерения_Key', 'СтавкаНДС_Key', 'ФайлКартинки_Key'];
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const isKlatz = v => /(?:^|[^\p{L}])(?:[kк][lл][aа][tт][zзцс]|клац)(?!\p{L})/iu.test(text(v).normalize('NFKC'));
const marketing = /листовк|буклет|плакат|баннер|постер|брошюр|стикер|ценник|реклам|каталог|воблер|шелфтокер|макет|стойка|пакет[- ]майка|футболк|мерч|POSM/iu;

async function scan(env, request, set, fields) {
  const rows = new Map();
  while (rows.size < 250000) {
    const batch = await page(env, request, fields, 'DeletionMark eq false', { set, top: 1000, skip: rows.size });
    if (!batch.length) return rows;
    for (const row of batch) {
      if (!uuid.test(row.Ref_Key) || rows.has(row.Ref_Key) || row.DeletionMark) throw new Failure('invalid-page');
      rows.set(row.Ref_Key, Object.fromEntries(fields.map(f => [f, row[f]])));
    }
  }
  throw new Failure('scan-limit');
}

function foldersOf(row, index) {
  const path = [], seen = new Set();
  for (let id = row.Parent_Key; filled(id); ) {
    const folder = index.get(id);
    if (!folder?.IsFolder || seen.has(id)) break;
    seen.add(id);
    path.unshift(text(folder.Description));
    id = folder.Parent_Key;
  }
  return path;
}

async function collect(db, { schema = check, request = fetch, env = process.env, progress = () => {} } = {}) {
  const meta = await schema();
  const source = meta.ok && meta.objects.find(o => o.name === catalog);
  if (!source || !details.every(f => source.fields.includes(f))) throw new Failure('schema');
  const { rows } = await db.query('SELECT sku, brand FROM products WHERE active');
  const skus = keyCounts(rows.filter(p => isKlatz(p.brand)).map(p => p.sku));
  progress('index');
  const index = await scan(env, request, catalog, indexFields);
  const brands = new Set();
  const marks = [...index.values()].filter(r => filled(r.Марка_Key)).length;
  const sets = meta.objects.filter(o => /^Catalog_(?:Марки|ТорговыеМарки|Бренды)(?:Номенклатуры|Товаров)?$/.test(o.name));
  progress('brands', { scanned: index.size, marks, sets: sets.length });
  if (marks) {
    for (const { name } of sets) {
      const brandRows = await scan(env, request, name, ['Description', 'Ref_Key']);
      for (const b of brandRows.values()) if (isKlatz(b.Description)) brands.add(b.Ref_Key);
    }
  }
  const matches = new Map();
  for (const r of index.values()) {
    if (r.IsFolder === true) continue;
    if (r.IsFolder !== false) throw new Failure('folder-flag');
    const path = foldersOf(r, index);
    const reasons = [];
    if (brands.has(r.Марка_Key)) reasons.push('марка');
    if (isKlatz(r.Description) || isKlatz(r.НаименованиеПолное)) reasons.push('название');
    if (skus.has(text(r.Артикул))) reasons.push('артикул сайта');
    if (path.some(isKlatz)) reasons.push('папка');
    if (reasons.length) matches.set(r.Ref_Key, { path: path.join(' / '), reasons });
  }
  if (!matches.size || matches.size > 20000) throw new Failure('match-count');
  progress('details', { matched: matches.size });
  const ids = [...matches.keys()], items = [];
  for (let i = 0; i < ids.length; i += 12) {
    const batch = new Set(ids.slice(i, i + 12));
    const filter = "DeletionMark eq false and IsFolder eq false and (" +
      [...batch].map(id => "Ref_Key eq guid'" + id + "'").join(' or ') + ')';
    const result = await page(env, request, details, filter);
    for (const r of result) {
      if (!batch.delete(r.Ref_Key) || r.IsFolder || r.DeletionMark ||
        indexFields.some(f => text(r[f]) !== text(index.get(r.Ref_Key)[f]))) throw new Failure('changed');
      const p = Object.fromEntries(details.filter(k => k !== 'IsFolder').map(k => [k, text(r[k])]));
      items.push({ ...p, ...matches.get(r.Ref_Key) });
    }
    if (batch.size) throw new Failure('incomplete');
  }
  const counts = keyCounts(items.map(p => p.Артикул));
  const stats = { scanned: index.size, matched: items.length, brandKeys: brands.size,
    brand: 0, name: 0, folderOnly: 0, review: 0, noSku: 0, repeated: 0, site: skus.size, onSite: 0,
    newItems: 0, siteItems: 0, marketing: 0, descriptions: 0, images: 0, goods: 0, missingBrandSet: !!marks && !sets.length };
  for (const p of items) {
    const flags = [];
    if (p.reasons.includes('марка')) stats.brand++;
    if (p.reasons.includes('название')) stats.name++;
    if (p.reasons.length === 1 && p.reasons[0] === 'папка') { stats.folderOnly++; flags.push('Только по папке'); }
    if (marketing.test([p.Description, p.НаименованиеПолное, p.path].join(' '))) {
      stats.marketing++;
      flags.push('Возможная реклама');
    }
    if (p.ТипНоменклатуры === 'Товар') stats.goods++;
    else flags.push('Проверить тип');
    if (!p.Артикул) { stats.noSku++; flags.push('Без артикула'); }
    if (counts.get(p.Артикул) > 1 || skus.get(p.Артикул) > 1) { stats.repeated++; flags.push('Повтор артикула'); }
    if (skus.get(p.Артикул) === 1 && counts.get(p.Артикул) === 1) stats.onSite++;
    if (p.Описание) stats.descriptions++;
    if (filled(p.ФайлКартинки_Key)) stats.images++;
    if (flags.length) stats.review++;
    else if (p.reasons.includes('артикул сайта')) stats.siteItems++;
    else stats.newItems++;
    p.review = flags.join(', ');
  }
  if ([...skus.keys()].some(sku => !counts.has(sku))) throw new Failure('missing-site-sku');
  items.sort((a, b) => a.Description.localeCompare(b.Description, 'ru', { numeric: true }));
  return { stats, items };
}

async function startup(db, env = process.env, options = {}) {
  const run = env.ONEC_KLATZ_IMPORT;
  if (!/^v\d{1,4}$/.test(run || '')) return;
  const claim = await db.query("INSERT INTO settings (key,value) VALUES ($1,'started') ON CONFLICT DO NOTHING", ['onec_klatz_' + run]);
  if (!claim.rowCount) return;
  let stage;
  function progress(step, stats = {}) {
    stage = step;
    console.log('onec-klatz', run, stage, JSON.stringify(stats));
  }
  try {
    progress('schema');
    const report = await collect(db, { env, progress, ...options });
    progress('saving');
    await db.query(`INSERT INTO settings (key,value) VALUES ('onec_klatz', $1)
      ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, [JSON.stringify(report)]);
    progress('saved', report.stats);
  } catch (e) {
    console.error('onec-klatz', run, stage, e instanceof Failure ? e.message : 'failed');
  }
}

async function snapshot(db) {
  const { rows: [row] } = await db.query("SELECT value, updated_at FROM settings WHERE key='onec_klatz'");
  return row && { ...JSON.parse(row.value), date: row.updated_at };
}

function csv(items) {
  const cell = v => {
    const value = String(v ?? '').replace(/[\x00-\x1f]/g, ' ');
    return '"' + (/^\s*[=+@-]/.test(value) ? "'" : '') + value.replaceAll('"', '""') + '"';
  };
  const columns = ['Description', 'Артикул', 'Code', 'path', 'reasons', 'review',
    ...details.filter(k => !['Description', 'Артикул', 'Code', 'IsFolder'].includes(k))];
  const labels = ['Название', 'Артикул', 'Код 1С', 'Папка', 'Совпадение', 'Проверить', ...columns.slice(6)];
  return '\uFEFF' + [labels, ...items.map(p => columns.map(k => p[k]))].map(row => row.map(cell).join(';')).join('\r\n');
}
module.exports = { startup, snapshot, csv, collect };
