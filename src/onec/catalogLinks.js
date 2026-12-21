const { read } = require('./audit');
const { CatalogError } = require('../catalogImportGuard');
const { ref, owner, units, packFields, guid } = require('./identity');
const text = v => String(v ?? '').trim();
const xmlId = v => text(v) && text(v) !== '0' ? text(v) : null;

async function scan(query, set, fields, filter) {
  const seen = new Map();
  for (;;) {
    const page = await query(set, fields, filter, 1000, 'Ref_Key', seen.size);
    if (!page.length) break;
    for (const row of page) {
      const key = ref(row.Ref_Key);
      if (!key || seen.has(key) || seen.size >= 250000)
        throw new CatalogError('Неполная или повторная страница 1С · ' + set);
      seen.set(key, row);
    }
  }
  if (!seen.size) throw new CatalogError('Пустой справочник 1С · ' + set);
  return seen;
}

async function catalog(query = read) {
  const products = await scan(query, 'Catalog_Номенклатура',
    ['Ref_Key','Артикул','Description','ТипНоменклатуры','ИспользованиеХарактеристик','ЕдиницаИзмерения_Key'],
    'DeletionMark eq false and IsFolder eq false');
  const packs = await scan(query, 'Catalog_УпаковкиЕдиницыИзмерения',
    [...packFields,'Description'], 'DeletionMark eq false');
  return {products, packs};
}

function unique(rows, get) {
  const index = new Map();
  for (const row of rows) {
    const k = get(row);
    if (k) index.set(k, index.has(k) ? null : row);
  }
  return index;
}

// До первой привязки допустим только уникальный ID предложения на упаковке.
// Дальше старый product.id ищем по GUID упаковки и проверяем её владельца.
function reconcile({products, packs}, xml, existing) {
  const owners = new Set([...packs.values()].map(owner));
  const byOffer = unique(packs.values(), p => xmlId(p.ВА_ИдентификаторСайта));
  const content = unique(xml, p => p.external_id);
  const byPack = unique(existing, p => p.onec_pack);
  const byExt = unique(existing, p => p.external_id);
  const items = [], review = [], linked = new Set(), used = new Set();
  function flag(reason, ext, row, pack) {
    review.push({reason, external_id:ext, id:row?.id, sku:row?.sku || content.get(ext)?.sku,
      pack:ref(pack?.Ref_Key) || row?.onec_pack});
  }
  for (const [packId, pack] of packs) {
    const ext = xmlId(pack.ВА_ИдентификаторСайта);
    const previous = byPack.get(packId), legacy = byExt.get(ext);
    const productId = owner(pack), product = products.get(productId);
    const offer = content.get(ext);
    const sku = text(product?.Артикул) || null;
    const count = units(pack);
    const old = previous || legacy;
    let reason;
    if (ext && content.has(ext) && !offer) reason = 'ID XML повторяется в файле';
    else if (ext && byOffer.get(ext) !== pack) reason = 'ID XML повторяется у упаковок';
    else if (byPack.has(packId) && !previous) reason = 'Несколько привязок упаковки';
    else if (legacy && (previous && legacy !== previous || legacy.onec_pack && legacy.onec_pack !== packId))
      reason = 'ID XML занят другой упаковкой';
    else if (previous && previous.onec_ref !== productId) reason = 'Изменился владелец упаковки';
    else if (previous && previous.onec_units !== count) reason = 'Изменился коэффициент упаковки';
    else if (!product || product.ТипНоменклатуры !== 'Товар') reason = 'Нет действующего товара 1С';
    else if (!count) reason = 'Проверить коэффициент упаковки';
    else if (product.ИспользованиеХарактеристик !== 'НеИспользовать' && !guid(previous?.onec_variant))
      reason = 'Не указана характеристика 1С';
    else if (!previous && legacy?.sku && sku && text(legacy.sku).toUpperCase() !== sku.toUpperCase())
      reason = 'Артикул отличается при первой привязке';
    else if (!text(product.Description)) reason = 'Нет названия в 1С';
    if (reason) {
      if (offer || old || product?.ТипНоменклатуры === 'Товар') flag(reason,ext,old,pack);
      continue;
    }
    if (old) linked.add(old.id);
    if (offer) used.add(ext);
    // Нет XML — оставляем последнее наполнение. Новые карточки всегда скрыты.
    const item = {
      id: old?.id, external_id: ext, sku,
      onec_ref:productId, onec_pack:packId, onec_variant:previous?.onec_variant || null,
      onec_units:count, baseUnit:ref(product.ЕдиницаИзмерения_Key),
      name:offer?.name || text(product.Description), brand:offer?.brand || 'Без бренда',
      pack:offer?.pack || text(pack.Description) || null,
      content:offer || null, keepContent:!!old && !offer
    };
    items.push(item);
  }
  for (const [key, product] of products) {
    if (product.ТипНоменклатуры === 'Товар' && !owners.has(key))
      review.push({reason:'Нет индивидуальной упаковки 1С',ref:key,sku:text(product.Артикул)});
  }
  for (const o of xml) {
    if (!byOffer.has(o.external_id)) flag('Нет упаковки с этим ID XML',o.external_id,byExt.get(o.external_id));
  }
  const issues = new Map(review.filter(r => r.id).map(r => [r.id,r.reason]));
  const missing = existing.filter(p => (p.onec_ref || p.external_id) && !linked.has(p.id));
  for (const p of missing) {
    if (!issues.has(p.id)) {
      const reason = 'Упаковка отсутствует в 1С';
      flag(reason,p.external_id,p);
      issues.set(p.id,reason);
    }
  }
  return {items,review,issues,missing,matchedXML:used.size};
}
module.exports = {catalog, reconcile};
