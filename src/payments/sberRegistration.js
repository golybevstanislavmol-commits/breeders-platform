const { createHmac, timingSafeEqual } = require('node:crypto');
const { EMAIL_RE } = require('../input');
const { check, origin, numberLink } = require('./orderBill');

const moscowOffset = 3 * 60 * 60 * 1000;
const validNumber = value => typeof value === 'string' && /^[ -~А-Яа-яЁё№]{1,36}$/.test(value) && !!value.trim();

function expiry(now = new Date()) {
  const local = new Date(now.getTime() + moscowOffset);
  local.setUTCDate(local.getUTCDate() + 7);
  local.setUTCHours(23, 59, 59, 0);
  return new Date(local.getTime() - moscowOffset);
}

function signature(encoded, secret) {
  return createHmac('sha256', secret).update('sber-order:v1:' + encoded).digest('base64url');
}

// Подпись привязана к одной попытке. Факт оплаты проверяется отдельным запросом в банк.
function verifyCallback(token, env = process.env) {
  if (typeof token !== 'string' || !env.SESSION_SECRET?.trim()) return null;
  const match = /^([a-zA-Z0-9_-]{2,144})\.([a-zA-Z0-9_-]{43})$/.exec(token);
  if (!match) return null;
  const [, encoded, supplied] = match;
  const expected = signature(encoded, env.SESSION_SECRET);
  if (!timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return null;
  const number = Buffer.from(encoded, 'base64url').toString('utf8');
  return validNumber(number) ? number : null;
}

function registration(link, env = process.env) {
  const base = origin(env);
  check(base && env.SESSION_SECRET?.trim(), 'Проверьте настройки оплаты Сбера.');
  const { bank_number: orderNumber, amount_kopecks: amount, code, expires_at: expires } = link;
  check(validNumber(orderNumber) && typeof code === 'string' && /^[a-zA-Z0-9_-]{22}$/.test(code));
  // PostgreSQL возвращает bigint как строку.
  check((typeof amount === 'number' || typeof amount === 'string') && /^[1-9]\d{0,11}$/.test(amount));
  check(expires instanceof Date && Number.isFinite(expires.getTime()));
  const byNumber = link.by_number === true;
  if (byNumber) check(Number.isSafeInteger(link.order_id) && link.order_id > 0 && link.order_id <= 2147483647);
  const encoded = Buffer.from(orderNumber).toString('base64url');
  const dynamicCallbackUrl = base + '/api/sber/orders/' + encoded + '.' + signature(encoded, env.SESSION_SECRET);
  check(dynamicCallbackUrl.length <= 512);
  // Сбер ожидает местное время yyyy-MM-ddTHH:mm:ss без часового пояса.
  const expirationDate = new Date(expires.getTime() + moscowOffset).toISOString().slice(0, 19);
  const data = {
    orderNumber, amount: Number(amount), currency: '643', expirationDate,
    returnUrl: byNumber ? numberLink(env, link.order_id) : base + '/pay/result#' + code,
    dynamicCallbackUrl,
  };
  const email = typeof link.buyer_email === 'string' && link.buyer_email.trim();
  if (email && /^[!-~]{3,128}$/.test(email) && EMAIL_RE.test(email)) data.email = email;
  return data;
}

module.exports = { expiry, registration, verifyCallback };
