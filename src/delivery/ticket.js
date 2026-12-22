const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto');
const { cents } = require('../money');
const { deliveryPrice } = require('../checkout');
const { quoteZone } = require('./engine');

const secret = process.env.SESSION_SECRET || randomBytes(32);
const lifetime = 30 * 60 * 1000;
const refresh = 'Расчёт доставки устарел. Проверьте адрес и выберите дату заново.';

// Снаружи только идентификатор маршрута, срок и подпись. Ни координаты,
// ни ответ геокодера не сохраняются в заказе и не нужны при повторной проверке.
function sign(actor, revision, address, goods, zoneId, until) {
  return createHmac('sha256', secret).update(JSON.stringify([
    'delivery-v1', actor, revision, address.city.trim(), address.street.trim(), cents(goods), zoneId, until,
  ])).digest('base64url');
}

function issueTicket(actor, revision, address, goods, zoneId, now = new Date()) {
  const until = now.getTime() + lifetime;
  return [zoneId, until, sign(actor, revision, address, goods, zoneId, until)].join('.');
}

function applyDelivery(cfg, details, body, goods, actor, now = new Date(), {staffDates=false} = {}) {
  if (!cfg.delivery?.enabled || details.method !== 'courier') {
    details.delivery_price = deliveryPrice(cfg, details.method, goods);
    return;
  }
  const ticket = body.delivery_ticket;
  if (!details.addr || typeof ticket !== 'string' || ticket.length > 200 || body.slot) return refresh;
  const [zoneId, expiry, hash, extra] = ticket.split('.');
  const until = Number(expiry);
  if (extra != null || !/^\d{13}$/.test(expiry) || until <= now.getTime() || !/^[\w-]{43}$/.test(hash)) return refresh;
  const expected = sign(actor, cfg.delivery.revision, details.addr, goods, zoneId, until);
  if (!timingSafeEqual(Buffer.from(expected), Buffer.from(hash))) return refresh;

  // Идентификатор подтверждён сервером. Даты и тариф считаем ещё раз
  // после блокировки настроек и чтения реальных цен в транзакции.
  const zone = cfg.delivery.zones.find(z => z.id === zoneId);
  const q = quoteZone(zone, goods, now);
  if (zoneId && !q.matched) return refresh;
  if (q.belowMinimum) return 'Сумма заказа ниже минимальной для этого маршрута. Добавьте товары или выберите другой способ получения.';
  // Рабочее место проверило дату в parseCheckout. Подпись, тариф и минимум обязательны для всех.
  if (staffDates ? q.dates.length && !details.date :
      q.dates.length ? !q.dates.includes(details.date) : details.date !== '') {
    return 'Этот рейс недоступен. Выберите одну из ближайших дат доставки.';
  }
  const { warehouse, route, price, matched } = q;
  details.delivery = { zoneId, warehouse, route, price, matched };
  details.delivery_price = price;
}

module.exports = { issueTicket, applyDelivery };
