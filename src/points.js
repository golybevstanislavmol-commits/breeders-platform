// Правила начисления баллов (1 балл = 1 ₽). Значения из ТЗ v1.
const RULES = {
  registration: 300,      // заполненный профиль
  firstOrderPercent: 5,   // % от суммы первого доставленного заказа
  nextOrderPercent: 3,    // % от суммы следующих заказов
  reviewVideo: 500,
  reviewText: 150,
  referrer: 1000,         // пригласившему, когда приглашённый получил первый заказ
  referralWelcome: 500,   // приглашённому, сразу при регистрации
};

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
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM orders WHERE user_id=$1 AND status='delivered' AND id<>$2`,
    [order.user_id, order.id]);
  const isFirst = rows[0].n === 0;
  const pct = isFirst ? RULES.firstOrderPercent : RULES.nextOrderPercent;
  await award(db, {
    userId: order.user_id, amount: Math.floor(order.total * pct / 100),
    reason: 'order', refType: 'order', refId: order.id,
    comment: `${pct}% от заказа №${order.id}`,
  });
  if (isFirst) {
    const u = await db.query('SELECT referred_by FROM users WHERE id=$1', [order.user_id]);
    const referrer = u.rows[0] && u.rows[0].referred_by;
    if (referrer) {
      await award(db, {
        userId: referrer, amount: RULES.referrer, reason: 'referral',
        refType: 'user', refId: order.user_id, comment: 'Приглашённый сделал первый заказ',
      });
    }
  }
}

const REASON_LABELS = {
  registration: 'Заполненный профиль',
  order: 'Начисление за заказ',
  review: 'Отзыв принят',
  referral: 'Приглашённый друг',
  referral_welcome: 'Бонус по приглашению',
  redeem: 'Оплата заказа баллами',
  refund: 'Возврат баллов (заказ отменён)',
  manual: 'Ручная корректировка',
};

module.exports = { RULES, balance, award, onOrderDelivered, REASON_LABELS };
