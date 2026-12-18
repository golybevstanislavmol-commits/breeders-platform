// Проверяем покрытие прежних позиций. Новые товары не могут замаскировать пропажу старых.
const { stores } = require('./cities');
class CatalogError extends Error {}

function lossLimit(raw = process.env.CATALOG_MAX_LOSS_PERCENT) {
  if (raw == null || raw.trim() === '') return 20;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 100)
    throw new CatalogError('Задайте CATALOG_MAX_LOSS_PERCENT целым числом от 1 до 100');
  return n;
}

function checkLoss(label, before, after, limit) {
  // Две пропавшие позиции допустимы даже на небольшом складе.
  const lost = before - after;
  if (lost > 2 && lost * 100 > before * limit) {
    throw new CatalogError(`${label} — пропало ${lost} из ${before} позиций (порог ${limit}%). Проверьте полноту выгрузки.`);
  }
}

// Возвращаем именно те соответствия, по которым будет выполнена запись.
// При смене ID предложения сохраняем прежний product.id по однозначному артикулу.
function planImport(existing, items, baseline, coverage, limit) {
  const incoming = new Set(items.map(p => p.external_id));
  const byExt = new Map(), bySku = new Map();
  for (const p of existing) {
    if (p.external_id) byExt.set(p.external_id, p.id);
    if (p.sku && !incoming.has(p.external_id)) bySku.set(p.sku, bySku.has(p.sku) ? null : p.id);
  }
  const retained = new Map();
  const ids = items.map(p => {
    let id = byExt.get(p.external_id);
    if (!id && p.price > 0 && p.sku && !retained.has(bySku.get(p.sku))) id = bySku.get(p.sku);
    if (id) retained.set(id, p);
    return id;
  });

  // При первом запуске после обновления точных границ прошлой XML ещё нет.
  // Исторические позиции без цены и остатка могли давно покинуть выгрузку.
  const previous = baseline.ids || existing.filter(p => p.external_id && (p.price > 0 || p.in_stock)).map(p => p.id);
  checkLoss('XML, прежние товары', previous.length, previous.filter(id => retained.has(id)).length, limit);

  const pairs = existing.filter(p => p.external_id && retained.has(p.id)).map(old => {
    const next = retained.get(old.id);
    return { old, next, report: coverage.get(next) };
  });
  const priced = pairs.filter(p => p.old.price > 0);
  const available = pairs.filter(p => p.old.in_stock);
  const batches = new Map();
  for (const pair of pairs) {
    if (!pair.report) continue;
    const batch = pair.report.batch;
    if (!batches.has(batch)) batches.set(batch, []);
    batches.get(batch).push(pair);
  }

  function verify(label, rows, valid) {
    checkLoss(label, rows.length, rows.filter(valid).length, limit);
    // Пустой ответ на один запрос из 24 товаров может затеряться на фоне всего каталога.
    const expected = new Set(rows);
    for (const [batch, group] of batches) {
      const part = group.filter(r => expected.has(r));
      if (part.length >= 5 && !part.some(valid))
        checkLoss(`${label}, пакет ${batch}`, part.length, 0, limit);
    }
  }

  verify('1С, оптовые цены', priced, p => p.next.price > 0);
  // Согласованный ноль в регистрах означает окончание запасов, а не пропуск ответа.
  verify('1С, остатки', available, p => p.next.in_stock || p.report?.stores.size > 0);
  for (const store of stores) {
    const old = pairs.filter(p => p.old.store_stock?.[store] > 0);
    verify(`1С, остатки на складе «${store}»`, old, p => p.next.store_stock?.[store] > 0 || p.report?.stores.has(store));
  }
  return ids;
}

module.exports = { CatalogError, lossLimit, checkLoss, planImport };
