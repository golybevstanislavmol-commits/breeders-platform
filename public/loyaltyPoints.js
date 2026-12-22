// Товары в копейках, списание в целых баллах (1 балл = 1 ₽), ставка в процентах.
// Доставку не включаем. Дробную часть начисления отбрасываем один раз за весь заказ.
function loyaltyPoints(goodsCents, percent, used = 0) {
  const paid = Math.max(0, goodsCents - Math.max(0, used) * 100);
  return Number(BigInt(paid) * BigInt(Math.round(percent * 100)) / 1_000_000n);
}

if (typeof module !== 'undefined') module.exports = loyaltyPoints;
