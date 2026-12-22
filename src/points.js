const { cents } = require('./money');
const loyaltyPoints = require('../public/loyaltyPoints');

// Ставка хранится с двумя десятичными знаками. Целое деление отбрасывает
// только дробную часть результата, даже для 5 000 ₽ × 1,14% = 57 баллов.
function orderPoints(total, pct, used = 0) {
  return loyaltyPoints(cents(total), pct, used);
}

// Правила начисления баллов (1 балл = 1 ₽). Значения из ТЗ v1.
const RULES = {
  firstOrderPercent: 5,   // % от суммы первого доставленного заказа
  nextOrderPercent: 3,    // % от суммы следующих заказов
  reviewVideo: 200,
  reviewText: 150,
  referrer: 500,          // пригласившему, когда приглашённый получил первый заказ
  referralWelcome: 500,   // приглашённому, сразу при регистрации
  referralOrderPercent: 1, // пригласившему: % от каждого заказа приглашённого
  referralOrderMonths: 3,  // ...в течение стольких месяцев с его регистрации
};

const earningRate = (tier, first) => first ? Math.max(RULES.firstOrderPercent, tier.order_pct) : tier.order_pct;

async function balance(db, userId) {
  const { rows } = await db.query(
    'SELECT COALESCE(SUM(amount),0)::int AS b FROM points WHERE user_id=$1', [userId]);
  return rows[0].b;
}

// Начисление, защищённое от повторов (уникальный индекс points_once_idx).
async function award(db, { userId, amount, reason, refType = null, refId = null, comment = null, createdBy = null }) {
  if (!amount) return false;
  const res = await db.query(
    `INSERT INTO points (user_id, amount, reason, ref_type, ref_id, comment, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
    [userId, amount, reason, refType, refId, comment, createdBy]);
  return res.rowCount > 0;
}

// Вызывается, когда заказ переходит в статус «Доставлен».
async function onOrderDelivered(db, order) {
  // Две доставки одного клиента могут идти из разных очередей одновременно.
  // Блокировка до конца транзакции даёт приветственную ставку одной из них.
  await db.query('SELECT pg_advisory_xact_lock(915342, $1)', [order.user_id]);
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM orders WHERE user_id=$1 AND status='delivered' AND id<>$2`,
    [order.user_id, order.id]);
  const isFirst = rows[0].n === 0;
  // Уровень на момент доставки без учёта самого заказа.
  const { tier } = await loyalty(db, order.user_id, { exceptOrder: order.id });
  const pct = earningRate(tier, isFirst);
  await award(db, {
    userId: order.user_id, amount: orderPoints(order.total, pct, order.points_used),
    reason: 'order', refType: 'order', refId: order.id,
    comment: `${fmtPct(pct)}% за оплаченные товары в заказе №${order.id} · уровень «${tier.name}»`,
  });
  const u = await db.query(
    `SELECT u.referred_by,
            o.created_at <= u.created_at + make_interval(months => $3) AS in_window
       FROM users u JOIN orders o ON o.id=$2 WHERE u.id=$1`,
    [order.user_id, order.id, RULES.referralOrderMonths]);
  const referrer = u.rows[0] && u.rows[0].referred_by;
  if (referrer && u.rows[0].in_window) {
    await award(db, {
      userId: referrer, amount: orderPoints(order.total, RULES.referralOrderPercent, order.points_used),
      reason: 'referral_order', refType: 'order', refId: order.id,
      comment: `${RULES.referralOrderPercent}% за оплаченные товары в заказе приглашённого №${order.id}`,
    });
  }
  if (isFirst) {
    if (referrer) {
      await award(db, {
        userId: referrer, amount: RULES.referrer, reason: 'referral',
        refType: 'user', refId: order.user_id, comment: 'Приглашённый сделал первый заказ',
      });
    }
  }
}

// --- Уровни программы лояльности -------------------------------------------
// Критерии: доставленные заказы, оборот за TURNOVER_MONTHS, активные приглашённые
// (у кого есть доставленный заказ), заполненность профиля. Уровень даёт: % начисления
// с заказа, максимальную долю заказа, которую можно оплатить баллами, и доступ к акциям.
const TURNOVER_MONTHS = 12;
const DEFAULT_TIER = { id: null, name: 'Участник', sort: 0, min_orders: 0, min_turnover: 0, min_referrals: 0, min_profile: 0,
  order_pct: RULES.nextOrderPercent, max_redeem_pct: 100, perks: null };
const fmtPct = (n) => String(Number(n)).replace('.', ',');

const PROFILE_FIELDS = [
  ['name', 'имя'], ['email', 'почта'], ['city', 'город'], ['kennel', 'название питомника'], ['breeds', 'породы'],
  ['address', 'адрес доставки'],
  ['social', 'ссылка на соцсеть', (u) => u.social_tg || u.social_vk || u.social_inst || u.social_other],
  ['followers', 'число подписчиков', (u) => u.followers != null],
];
function profileFill(u) {
  const missing = PROFILE_FIELDS.filter(([k, , f]) => !(f ? f(u) : u[k])).map(([, l]) => l);
  return { pct: Math.round(100 * (PROFILE_FIELDS.length - missing.length) / PROFILE_FIELDS.length), missing };
}

const CRITERIA = [
  ['min_orders', 'orders', 'Доставленных заказов'],
  ['min_turnover', 'turnover', `Оборот за ${TURNOVER_MONTHS} мес., ₽`],
  ['min_referrals', 'referrals', 'Приглашённых с заказом'],
  ['min_profile', 'profile', 'Заполненность профиля, %'],
];

async function listTiers(db) {
  const { rows } = await db.query('SELECT * FROM loyalty_tiers ORDER BY sort, id');
  return rows.map(t => ({ ...t, order_pct: Number(t.order_pct) }));
}

async function userStats(db, user, exceptOrder = 0) {
  const { rows } = await db.query(`SELECT
    (SELECT count(*) FROM orders WHERE user_id=$1 AND status='delivered' AND id<>$2)::int AS orders,
    (SELECT COALESCE(sum(total),0) FROM orders WHERE user_id=$1 AND status='delivered' AND id<>$2
       AND created_at > now() - make_interval(months => $3)) AS turnover,
    (SELECT count(*) FROM users r WHERE r.referred_by=$1
       AND EXISTS (SELECT 1 FROM orders o WHERE o.user_id=r.id AND o.status='delivered'))::int AS referrals`,
  [user.id, exceptOrder, TURNOVER_MONTHS]);
  return { ...rows[0], turnover: Number(rows[0].turnover), profile: profileFill(user).pct };
}

const meets = (t, s) => CRITERIA.every(([k, sk]) => s[sk] >= (t[k] || 0));

// Уровень участника: закреплённый вручную или наивысший, все условия которого выполнены.
// user — строка users или id. Возвращает { tier, next, tiers, stats, manual, progress }.
async function loyalty(db, user, { exceptOrder = 0 } = {}) {
  if (typeof user !== 'object') user = (await db.query('SELECT * FROM users WHERE id=$1', [user])).rows[0];
  const tiers = await listTiers(db);
  // При оформлении на нового покупателя карточка появится только при сохранении.
  const stats = user.id === null
    ? { orders: 0, turnover: 0, referrals: 0, profile: profileFill(user).pct }
    : await userStats(db, user, exceptOrder);
  const manual = user.tier_id ? tiers.find(t => t.id === user.tier_id) : null;
  let tier = manual || [...tiers].reverse().find(t => meets(t, stats)) || tiers[0] || DEFAULT_TIER;
  const next = tiers.find(t => t.sort > tier.sort && !meets(t, stats)) || null;
  const progress = next ? CRITERIA.filter(([k]) => next[k] > 0).map(([k, sk, label]) => ({
    label, have: stats[sk], need: next[k], done: stats[sk] >= next[k],
  })) : [];
  return { tier, next, tiers, stats, manual: !!manual, progress, profile: profileFill(user) };
}

// Сколько баллов можно списать на заказ при данном уровне.
const maxRedeem = (total, tier) => orderPoints(total, Math.min(Math.max(tier.max_redeem_pct, 0), 100));

// Действующие акции участника: общие, для его уровня и персональные.
async function promotionsFor(db, userId, tierId) {
  const { rows } = await db.query(
    `SELECT * FROM promotions WHERE active
       AND (starts_on IS NULL OR starts_on <= current_date) AND (ends_on IS NULL OR ends_on >= current_date)
       AND (user_id=$1 OR (user_id IS NULL AND (cardinality(tier_ids)=0 OR $2=ANY(tier_ids))))
     ORDER BY user_id IS NULL, ends_on NULLS LAST, id DESC`, [userId, tierId || 0]);
  return rows;
}

const REASON_LABELS = {
  registration: 'Заполненный профиль',
  order: 'Начисление за заказ',
  review: 'Отзыв принят',
  referral: 'Приглашённый друг',
  referral_welcome: 'Бонус по приглашению',
  referral_order: 'Заказ приглашённого',
  redeem: 'Оплата заказа баллами',
  refund: 'Возврат баллов (заказ отменён)',
  manual: 'Ручная корректировка',
};

module.exports = {
  RULES, balance, award, orderPoints, earningRate, onOrderDelivered, REASON_LABELS,
  TURNOVER_MONTHS, CRITERIA, PROFILE_FIELDS, profileFill, listTiers, loyalty, maxRedeem, promotionsFor, fmtPct,
};
