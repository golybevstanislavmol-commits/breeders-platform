// Диагностика, без импорта. Не принимаем имена таблиц и параметры выборки от браузера.
const { configuration } = require('./metadata');
const { check } = require('./probe');

const limit = 100;
const catalog = 'Catalog_Номенклатура';
const basic = ['Ref_Key', 'Description', 'Code', 'Артикул', 'ЕдиницаИзмерения_Key', 'СтавкаНДС_Key'];
const optional = ['IsFolder', 'Parent_Key', 'НаименованиеПолное', 'НаименованиеДляПечати',
  'ВидНоменклатуры_Key', 'ТипНоменклатуры', 'Производитель_Key', 'Бренд_Key', 'ТорговаяМарка_Key',
  'Марка_Key', 'СтранаПроисхождения_Key', 'ЕдиницаХраненияОстатков_Key', 'ЕдиницаДляОтчетов_Key',
  'ИспользованиеХарактеристик', 'НаборУпаковок_Key', 'Упаковка_Key', 'Штрихкод', 'Цена', 'Вес',
  'ВесЧислитель', 'ВесЗнаменатель', 'ВесЕдиницаИзмерения_Key', 'ВесНетто', 'ВесБрутто',
  'ОбъемЧислитель', 'ОбъемЗнаменатель', 'ФайлКартинки_Key', 'Картинка_Key', 'Описание'];
const related = ['Catalog_ХарактеристикиНоменклатуры', 'Catalog_УпаковкиЕдиницыИзмерения',
  'Catalog_ЕдиницыИзмерения', 'InformationRegister_ШтрихкодыНоменклатуры',
  'InformationRegister_ЦеныНоменклатуры', 'AccumulationRegister_ТоварыНаСкладах',
  'AccumulationRegister_ТоварыКОтгрузке'];
class Failure extends Error {}
const text = v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? String(v).trim() : '';
const filled = v => text(v) !== '' && v !== '00000000-0000-0000-0000-000000000000';
function keyCounts(values) {
  const keys = new Map();
  for (const v of values.map(text).filter(Boolean)) keys.set(v, (keys.get(v) || 0) + 1);
  return keys;
}
function compare(items, products) {
  const keys = ['Артикул', 'Code', 'Ref_Key'];
  return keys.map((field, i) => {
    const column = i === 2 ? 'external_id' : 'sku';
    const local = keyCounts(products.map(p => p[column]));
    const remote = keyCounts(items.map(p => p[field]));
    let unique = 0, ambiguous = 0;
    for (const [k, n] of remote) {
      if (!local.has(k)) continue;
      if (n === 1 && local.get(k) === 1) unique++;
      else ambiguous++;
    }
    return { field, column, unique, ambiguous, repeated: [...remote.values()].filter(n => n > 1).length };
  });
}
async function page(env, request, fields, filter, { set = catalog, skip, top = limit } = {}) {
  const { url, authorization } = configuration(env);
  const target = new URL(set, url);
  target.search = '?$format=json&$top=' + top + '&$select=' + fields.join(',') + '&$filter=' + encodeURIComponent(filter);
  if (skip != null) target.search += '&$orderby=Ref_Key&$skip=' + skip;
  const response = await request(target, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(20000),
    headers: { Authorization: authorization, Accept: 'application/json' } });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Failure('HTTP ' + response.status);
  }
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 4 * 1024 * 1024) throw new Failure('Ответ превышает 4 МБ');
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, ''));
  const rows = data?.value ?? data?.d?.results;
  if (!Array.isArray(rows) || rows.length > top || rows.some(row => !row || !row.Ref_Key)) {
    throw new Failure('Непредвиденный формат ответа');
  }
  return rows;
}
async function read(env, request, fields, filter) {
  const rows = await page(env, request, fields, filter);
  return rows.filter(r => !r.IsFolder && !r.DeletionMark).map(r =>
    Object.fromEntries(fields.map(f => [f, text(r[f]).slice(0, 500)])));
}
// Ограниченный отбор по артикулам сайта, без загрузки всей базы.
async function lookup(skus, env, request, fields, filter) {
  const found = new Map();
  for (let i = 0; i < skus.length; i += 8) {
    const group = skus.slice(i, i + 8);
    const conditions = group.map(sku => {
      const q = "'" + sku.replaceAll("'", "''") + "'";
      return 'Артикул eq ' + q + ' or Code eq ' + q;
    });
    const batch = await read(env, request, fields, filter + ' and (' + conditions.join(' or ') + ')');
    if (batch.length >= limit) throw new Failure('Слишком много совпадений, проверка неполная.');
    for (const row of batch) found.set(row.Ref_Key, row);
    if (found.size > limit) throw new Failure('Более 100 результатов, проверка неполная.');
  }
  return [...found.values()];
}
async function preview(db, schema = check, request = fetch, env = process.env, bySku = false) {
  try {
    const meta = await schema();
    if (!meta.ok) return { error: meta.error };
    const source = meta.objects.find(s => s.name === catalog);
    if (!source) return { error: 'Справочник номенклатуры не опубликован.' };
    let fields = [...basic, ...optional].filter(f => source.fields.includes(f) &&
      !/^Collection|Edm.Binary/.test(source.fieldTypes[f]));
    if (!fields.includes('Ref_Key')) return { error: 'Не найден ключ товара.' };
    const filter = 'DeletionMark eq false' + (fields.includes('IsFolder') ? ' and IsFolder eq false' : '');
    const { rows } = await db.query('SELECT sku, external_id FROM products WHERE active');
    const skus = [...keyCounts(rows.map(p => p.sku)).keys()].filter(s => s.length <= 64 && !/[\x00-\x1f]/.test(s)).sort().slice(0, 50);
    let items;
    if (bySku) {
      if (!fields.includes('Артикул') || !fields.includes('Code')) return { error: 'В схеме нет артикула или кода.' };
      items = await lookup(skus, env, request, fields, filter);
    } else {
      try {
        items = await read(env, request, fields, filter);
      } catch (e) {
        // Некоторые версии OData не поддерживают отбор по папкам или отдельные поля.
        if (!(e instanceof Failure) || e.message !== 'HTTP 400') throw e;
        fields = fields.filter(f => basic.includes(f) || f === 'IsFolder');
        items = await read(env, request, fields, 'DeletionMark eq false');
      }
    }
    const coverage = Object.fromEntries(fields.filter(f => f !== 'IsFolder').map(f =>
      [f, items.filter(row => filled(row[f])).length]));
    const positive = Object.fromEntries(['Вес', 'ВесЧислитель', 'ВесЗнаменатель', 'ВесНетто', 'ВесБрутто', 'Цена']
      .filter(f => fields.includes(f)).map(f => [f, items.filter(row => Number(row[f]) > 0).length]));
    return { items, coverage, positive, checked: bySku ? skus.length : null, active: rows.length, siteSku: rows.filter(p => filled(p.sku)).length, matches: compare(items, rows),
      related: related.filter(name => meta.objects.some(o => o.name === name)),
      units: new Set(items.map(p => p.ЕдиницаИзмерения_Key).filter(filled)).size,
      foldersFiltered: fields.includes('IsFolder') };
  } catch (e) {
    return { error: e instanceof Failure ? e.message : 'Не удалось прочитать номенклатуру.' };
  }
}

function diagnostics(report, examples) {
  if (report.error) return [{ error: report.error }];
  const { items, ...summary } = report;
  const result = [{ ...summary, count: items.length }];
  if (examples) {
    const clean = s => text(s).replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ' ').slice(0, 115);
    const sample = items.slice().sort((a, b) => Number(!!b.Артикул) - Number(!!a.Артикул)).slice(0, 5);
    for (const p of sample) result.push({ name: clean(p.Description), code: clean(p.Code), sku: clean(p.Артикул) });
  }
  return result;
}

// Однократная проверка в Railway. Ручные просмотры не журналируются.
async function startup(db) {
  const mode = process.env.ONEC_PRODUCT_PROBE;
  if (mode === 'sku-summary') {
    const claim = await db.query("INSERT INTO settings (key,value) VALUES ('onec_sku_probe_v1','started') ON CONFLICT DO NOTHING");
    if (claim.rowCount) {
      const report = await bySku(db);
      console.log('onec-sku-v1', JSON.stringify(diagnostics(report, false)[0]));
    }
    return;
  }
  if (!['summary', 'examples'].includes(mode)) return;
  const claim = await db.query("INSERT INTO settings (key,value) VALUES ('onec_product_probe_v1','started') ON CONFLICT DO NOTHING");
  if (!claim.rowCount) return;
  const report = await preview(db);
  for (const row of diagnostics(report, mode === 'examples')) console.log('onec-products-v1', JSON.stringify(row));
}

const bySku = db => preview(db, check, fetch, process.env, true);
module.exports = { page, Failure, text, filled, keyCounts, preview, bySku, diagnostics, startup };
