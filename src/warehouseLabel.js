// Меняем только подпись склада. Идентификаторы и названия в обмене с УТ остаются прежними.
module.exports = function warehouseLabel(value) {
  if (typeof value !== 'string') return value;
  return value.replace(/^(Варшавка|СПБ)(?=$|\s*[(·,:–—-])/iu,
    name => name.toUpperCase() === 'СПБ' ? 'Санкт-Петербург' : 'Москва');
};
