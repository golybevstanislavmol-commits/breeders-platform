// Домены сверены с официальным SDK https://integrationjs.t-static.ru/integration.js.
// У securepayments путь состоит из UUID без префикса /new (setup_js/setup_speedpay).
const checkout = /^\/new\/[a-zA-Z0-9_-]+\/?$/;
const authorize = /^\/rest\/Authorize\/[a-zA-Z0-9_-]+\/?$/;
const uuid = /^\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i;
const paths = new Map([
  ['pay.tbank.ru', checkout],
  ['pay.tinkoff.ru', checkout],
  ['pay.tbank-online.com', checkout],
  ['securepay.tinkoff.ru', authorize],
  ['securepay.tbank.ru', authorize],
  ['securepayments.tinkoff.ru', uuid],
  ['securepayments.tbank.ru', uuid],
]);

function paymentURL(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!paths.get(url.hostname)?.test(url.pathname)) return null;

  // https://developer.tbank.ru/eacq/scenarios/payments/nonPCI
  const params = url.searchParams;
  for (const [key, val] of params) {
    if (params.getAll(key).length !== 1) return null;
    if (key === 'language' && ['ru', 'en'].includes(val)) continue;
    if (key === 'theme' && ['dark', 'light'].includes(val)) continue;
    return null;
  }
  // Точное совпадение исключает userinfo, порт, фрагмент и нормализацию пути.
  const canonical = 'https://' + url.hostname + url.pathname + (params.size ? '?' + params : '');
  return value === canonical ? value : null;
}

module.exports = { paymentURL };
