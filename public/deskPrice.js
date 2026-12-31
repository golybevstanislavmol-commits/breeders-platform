// Пустое или незавершённое поле не должно превращаться в подарок.
function deskPrice(value,whole=false) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:[.,]\d{1,2})?$/.test(value)) return null;
  const amount=Number(value.replace(',', '.'));
  return whole ? Math.ceil(amount) : amount;
}
if (typeof module !== 'undefined') module.exports = deskPrice;
