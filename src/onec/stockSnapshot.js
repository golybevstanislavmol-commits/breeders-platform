const { group } = require('./availability');
const { zero, stockKey, ref } = require('./identity');
const { free } = require('./seriesStock');
const { checkLoss, lossLimit } = require('../catalogImportGuard');

// Одна группа 1С может продаваться в нескольких упаковках. Не суммируем фасовки.
function snapshot(products, warehouses, registers) {
  const groups = new Map(), stock = [], directory = new Set();
  for (const product of products) {
    const key = [product.onec_ref, product.onec_variant || zero].join('/');
    if (!groups.has(key)) groups.set(key, { products: [], parts: [[], [], []] });
    groups.get(key).products.push(product);
    product.next = {};
  }
  registers.forEach((rows, index) => {
    for (const row of rows) groups.get(stockKey(row))?.parts[index].push(row);
  });
  if (![...groups.values()].some(g => g.parts[0].length)) throw Error('empty warehouse');
  const coverage = new Map([...warehouses.values()].map(name => [name, new Set()]));
  for (const [key, entry] of groups) {
    const [item, variant] = key.split('/');
    // Тот же расчёт по трём регистрам, что в полной загрузке каталога.
    const totals = new Map(group(...entry.parts).map(r => [ref(r.Склад_Key), r]));
    for (const [warehouse, name] of warehouses) {
      const total = totals.get(warehouse);
      const [physical, dispatch] = entry.parts.map(rows => rows.filter(r =>
        r.Склад_Key === warehouse && r.Назначение_Key === zero));
      const lots = new Map();
      let ambiguous = false;
      for (const r of physical) {
        const id = r.Серия_Key;
        const have = r.ВНаличииBalance, out = r.КОтгрузкеBalance;
        if (lots.has(id) || !Number.isSafeInteger(have) || !Number.isSafeInteger(out) || out < 0) ambiguous = true;
        lots.set(id, { id, have, out, assigned: 0, reserved: 0, own: 0, orders: new Map() });
        if (id !== zero) directory.add(id);
      }
      for (const r of dispatch) {
        const lot = lots.get(r.Серия_Key);
        if (!lot) continue;
        const out = r.КОтгрузкеBalance, reserved = r.ВРезервеBalance;
        if (!Number.isSafeInteger(out) || !Number.isSafeInteger(reserved) || out < 0 || reserved < 0) ambiguous = true;
        lot.assigned += out;
        lot.reserved += reserved;
        const doc = ref(r.ДокументОтгрузки);
        if (doc && out > 0) lot.orders.set(doc, (lot.orders.get(doc) || 0) + out);
      }
      const plain = lots.has(zero);
      // Смешанные строки нельзя принимать за отсутствие серийного учёта.
      const tracked = !lots.size || ambiguous || (plain && lots.size > 1) ? null : !plain;
      const amounts = tracked ? Object.fromEntries([...lots].map(([id, lot]) => [id, free(lot)])) : {};
      // Для правки возвращаем только долю этого документа из того же снимка.
      // Уже переданное в сборку количество остаётся недоступным.
      const allocated = {};
      const available = !total || total.mismatch ? null : total.values[3];
      if (tracked && available != null) for (const lot of lots.values()) {
        for (const [doc, own] of lot.orders) {
          const n = free({...lot, own}) - amounts[lot.id];
          if (n > 0) (allocated[doc] ??= {})[lot.id] = n;
        }
      }
      stock.push({ item, variant, warehouse, tracked, observed: lots.size > 0, lots: amounts, allocated, available });
      if (!total || total.mismatch) continue;
      for (const p of entry.products) {
        coverage.get(name).add(p.id);
        const packs = Math.floor(total.values[3] / p.onec_units);
        if (packs > 0) p.next[name] = packs;
      }
    }
  }
  // Не публикуем массовое исчезновение остатков при неполном чтении 1С.
  const limit = lossLimit();
  const itemIndex = new Map([...new Set(products.map(p => p.onec_ref))].map((id,i) => [id,Math.floor(i/24)]));
  for (const [name, seen] of coverage) {
    const old = products.filter(p => p.store_stock?.[name] > 0);
    if (old.length && !seen.size) throw Error('empty warehouse');
    checkLoss(name, old.length, old.filter(p => seen.has(p.id)).length, limit);
    // При резервном чтении один пустой пакет из сотен не виден в общей доле потерь.
    const batches = new Map();
    for (const p of old) {
      const index = itemIndex.get(p.onec_ref);
      if (!batches.has(index)) batches.set(index,[]);
      batches.get(index).push(p);
    }
    for (const batch of batches.values()) {
      if (batch.length >= 5 && !batch.some(p => seen.has(p.id))) checkLoss(name,batch.length,0,limit);
    }
  }
  return { stock, directory };
}

module.exports = { snapshot };
