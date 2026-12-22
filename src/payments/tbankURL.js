// Домены сверены с официальным SDK https://integrationjs.t-static.ru/integration.js.
// У securepayments путь состоит из UUID без префикса /new (setup_js/setup_speedpay).
const checkout = /^\/new\/[a-zA-Z0-9_-]+\/?$/;
const authorize = /^\/rest\/Authorize\/[a-zA-Z0-9_-]+\/?$/;
const uuid = /^\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/?$/i;
// Init на DEMO также выдаёт ссылку с одним коротким кодом без /new/.
// Имена служебных страниц не считаем платёжными кодами.
const shortCode = /^\/(?!redirect$|checkout$|payments$)[a-z0-9]{8}$/i;
const paths = new Map([
  ['pay.tbank.ru', checkout],
  ['pay.tinkoff.ru', checkout],
  ['pay.tbank-online.com', checkout],
  ['securepay.tinkoff.ru', authorize],
  ['securepay.tbank.ru', authorize],
  ['securepayments.tinkoff.ru', uuid],
  ['securepayments.tbank.ru', uuid],
]);

const rejected = error => ({ url: null, error });

// Возвращаем только проверенную ссылку или категорию отказа без содержимого URL.
function inspectPaymentURL(value) {
  if (value == null || value === '') return rejected('missing');
  if (typeof value !== 'string' || value.length > 2048 || /[\s\\#\x00-\x1f\x7f]/.test(value)) {
    return rejected('unsafe_format');
  }
  let url;
  try { url = new URL(value); } catch { return rejected('unsafe_format'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return rejected('unsafe_format');
  const path = paths.get(url.hostname);
  if (!path) return rejected('unsafe_domain');
  const short = url.hostname === 'pay.tbank-online.com' && shortCode.test(url.pathname);
  if (!short && !path.test(url.pathname)) return rejected('unsafe_path');
  if (short && value.includes('?')) return rejected('unsafe_query');

  // https://developer.tbank.ru/eacq/scenarios/payments/nonPCI
  const params = url.searchParams;
  for (const [key, val] of params) {
    if (params.getAll(key).length !== 1) return rejected('unsafe_query');
    if (key === 'language' && ['ru', 'en'].includes(val)) continue;
    if (key === 'theme' && ['dark', 'light'].includes(val)) continue;
    return rejected('unsafe_query');
  }
  // Точное совпадение исключает userinfo, порт, фрагмент и нормализацию пути.
  const canonical = 'https://' + url.hostname + url.pathname + (params.size ? '?' + params : '');
  return value === canonical ? { url: value, error: null } : rejected('unsafe_format');
}

const paymentURL = value => inspectPaymentURL(value).url;
module.exports = { paymentURL, inspectPaymentURL };
