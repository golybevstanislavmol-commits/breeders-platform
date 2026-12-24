const { createHmac, randomBytes, randomUUID } = require('node:crypto');
const CO = require('../checkout');
const FEED = require('../feed');
const { cents, lineCents } = require('../money');
const delivery = require('../delivery/config');
const { pool } = require('../db');

async function checkoutConfig(db) {
  const stored = db ? (await db.query("SELECT value FROM settings WHERE key='checkout' FOR SHARE")).rows[0]?.value
    : await FEED.getSetting('checkout');
  const cfg = CO.config(stored);
  const { config, revision } = await delivery.load(db || pool, !!db);
  if (config.enabled && cfg.courier) {
    cfg.delivery = { enabled: true, revision };
    // В подпись условий достаточно включить ревизию. Контуры нужны только на сервере.
    Object.defineProperty(cfg.delivery, 'zones', { value: config.zones });
  }
  return cfg;
}

// Условия храним в подписи формы, без состояния в сессии. Несколько вкладок
// не затирают ключи друг друга. В orders.checkout_key по-прежнему пишем UUID.
const secret = process.env.SESSION_SECRET || randomBytes(32);
const sign = data => createHmac('sha256', secret).update(JSON.stringify(data)).digest('base64url');
function checkoutRevision(cfg, key, saved = []) {
  const addresses = saved.map(r => [r.id, ...CO.ADDR_FIELDS.map(([k]) => r[k]), r.label, r.note]);
  return sign(['delivery', key, cfg, addresses]);
}

function cartRevision(cart, key, userId, pricing) {
  const sorted = items => [...items].sort((a,b) => a.id-b.id);
  const fields = p => [p.id, p.sku, p.brand, p.name, p.pack, p.qty, cents(p.price)];
  const snapshot = ['cart', key, userId, sorted(cart).map(fields)];
  // Даже при равном итоге могут измениться акция, подарок или распределение скидки.
  if (pricing?.offer) {
    snapshot.push(pricing.offer, sorted(pricing.items).map(p => [
      ...fields(p), p.offerGiftQty || 0, cents(p.offerPrice ?? p.price), lineCents(p)
    ]));
  }
  return sign(snapshot);
}

function checkoutKey(cfg, saved, items, userId, pricing) {
  const key = randomUUID();
  return [key, checkoutRevision(cfg, key, saved), cartRevision(items, key, userId, pricing)].join('.');
}

function readCheckoutKey(value) {
  if (value == null) return {};
  const match = typeof value === 'string' &&
    /^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})(?:\.([\w-]{43})\.([\w-]{43}))?$/i.exec(value);
  if (!match) return null;
  return { key: match[1], revision: match[2], expectedCart: match[3] };
}

module.exports = { checkoutConfig, checkoutRevision, cartRevision, checkoutKey, readCheckoutKey };
