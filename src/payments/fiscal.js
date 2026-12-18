// ФФД 1.2. Только тестовые штучные товары без маркировки и НДС.
const amountOk = n => Number.isSafeInteger(n) && n >= 0 && n <= 999999999999;
const textOk = value => typeof value === 'string' && value.trim().length > 0;
const invalid = () => new Error('Проверьте состав и сумму тестового чека.');

function bundle(snapshot, kind, bonus = 0) {
  const { items, points, delivery, amount, company } = snapshot || {};
  if (!['prepay', 'settle', 'refund'].includes(kind) || !Array.isArray(items) || !items.length ||
      !amountOk(points) || !amountOk(delivery) || !amountOk(amount) || !amount ||
      !amountOk(bonus) || bonus >= amount) throw invalid();

  let gross = 0;
  for (const item of items) {
    if (!textOk(item?.sku) || !textOk(item.name) || !amountOk(item.price) || !item.price ||
        !Number.isSafeInteger(item.qty) || item.qty <= 0) throw invalid();
    gross += item.price * item.qty;
    if (!Number.isSafeInteger(gross)) throw invalid();
  }
  // Баллы клуба списываются в рублях только с товаров. Все прочие суммы в копейках.
  const net = gross - points * 100;
  if (net <= 0 || net + delivery !== amount) throw invalid();

  const settle = kind === 'settle';
  const lines = [];
  const codes = new Set();
  function add(code, name, qty, price, paymentObject) {
    if (!amountOk(price) || !price) throw invalid();
    let itemCode = code;
    for (let i = 2; codes.has(itemCode); i++) itemCode = code + '-' + i;
    codes.add(itemCode);
    lines.push({
      positionId: String(lines.length + 1), itemCode, name, quantity: { value: qty, measure: '0' },
      itemPrice: price, itemAmount: price * qty, paymentObject,
      paymentMethod: settle ? 'full_payment' : 'full_prepayment', tax: { taxType: 0 },
    });
  }

  // Округление накопительной суммы распределяет клубную скидку без потери копеек.
  // Неделимый остаток даёт две строки с разницей в цене в одну копейку.
  let subtotal = 0, allocated = 0;
  const denominator = BigInt(gross);
  for (const { sku, name, price, qty } of items) {
    subtotal += price * qty;
    const through = Number((BigInt(subtotal) * BigInt(net) + denominator / 2n) / denominator);
    const line = through - allocated;
    allocated = through;
    const unit = Math.floor(line / qty), remainder = line % qty;
    add(sku, name, qty - remainder, unit, '1');
    if (remainder) add(sku, name, remainder, unit + 1, '1');
  }
  if (delivery) add('delivery', 'Доставка', 1, delivery, '4');

  // Шлюз сам вычитает СберСпасибо в register и autoRefund, но не в doReceipt.
  // Скидку по нескольким строкам знает только процессинг лояльности.
  const total = settle ? amount - bonus : amount;
  if (settle && bonus) {
    if (lines.length !== 1 || bonus % lines[0].quantity.value !== 0) {
      throw new Error('Для закрывающего чека нужна точная разбивка СберСпасибо по позициям.');
    }
    lines[0].itemAmount = total;
    lines[0].itemPrice = total / lines[0].quantity.value;
  }
  if (lines.reduce((sum, line) => sum + line.itemAmount, 0) !== total) throw invalid();

  const result = {
    ffdVersion: '1.2', receiptType: kind === 'refund' ? 'sell_refund' : 'sell',
    payments: [{ type: settle ? 2 : 1, sum: total }], total, cartItems: { items: lines },
  };
  if (company != null) {
    const { email, sno, inn, paymentAddress } = company;
    if (![email, sno, inn, paymentAddress].every(textOk)) throw invalid();
    result.company = { email, sno, inn, paymentAddress };
  }
  return result;
}

// В ответе getReceiptStatus есть реквизиты кассы, контакты и текст ошибки.
// Сохраняем только безопасные поля. Единственный успешный статус чека — 3.
function receiptStatus(response) {
  if (!Array.isArray(response?.receipts) || ![undefined, 0, '0'].includes(response.errorCode)) return [];
  const result = [];
  for (const entry of response.receipts) {
    const { receiptId: id, receiptStatus: status, receiptType } = entry || {};
    if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id) ||
        !Number.isInteger(status) || status < 0 || status > 6 ||
        typeof receiptType !== 'string' || !/^(?:sell|buy)(?:_refund)?(?:_correction)?$/i.test(receiptType)) return [];
    result.push({ id, status, type: receiptType.toLowerCase() });
  }
  return result;
}

module.exports = { bundle, receiptStatus };
