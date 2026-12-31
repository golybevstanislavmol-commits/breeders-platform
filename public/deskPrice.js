// Пустое или незавершённое поле не должно превращаться в подарок.
function deskPrice(value) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:[.,]\d{1,2})?$/.test(value)) return null;
  return Number(value.replace(',', '.'));
}
if (typeof module !== 'undefined') module.exports = deskPrice;
