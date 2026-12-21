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

// Связи установлены до запроса цен. Внутри транзакции проверяем именно эти строки.
function planImport(existing, items, baseline, coverage, limit) {
  const retained = new Map();
  for (const item of items) {
    if (!item.id) continue;
    if (retained.has(item.id)) throw new CatalogError('Повторная привязка карточки');
    retained.set(item.id, item);
  }
  const previous = baseline.ids || existing.filter(p => (p.onec_ref || p.external_id) && (p.price > 0 || p.in_stock)).map(p => p.id);
  checkLoss('1С, прежние товары', previous.length, previous.filter(id => retained.has(id)).length, limit);

  const pairs = existing.filter(p => retained.has(p.id)).map(old => {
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
  return items.map(p => p.id);
}

module.exports = { CatalogError, lossLimit, checkLoss, planImport };
