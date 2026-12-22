// Одна формула для подбора суммы в форме и проверки заказа на сервере.
function deskRedemption(lines, info, requested) {
  const cents = lines.reduce((sum, l) => sum + Math.round(l.price * 100) * l.qty, 0);
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    return { limit: 0, earn: 0, allowed: requested === 0, alternative: 0 };
  }
  // УТ требует положительную сумму товаров, даже если доставка платная.
  const limit = Math.max(0, Math.min(info.balance, Math.floor((cents - 1) / 100),
    deskRedemption.percent(cents, Math.min(100, Math.max(0, info.maxPct)))));
  const valid = Number.isSafeInteger(requested) && requested >= 0;
  const allowed = valid && requested <= limit && deskRedemption.fits(lines, cents / 100, requested);
  const earn = allowed ? deskRedemption.percent(cents, info.earnPct, requested) : 0;
  const alternative = valid && !allowed
    ? deskRedemption.suggest(lines, cents / 100, Math.min(requested - 1, limit)) : 0;
  return { limit, earn, allowed, alternative };
}

// Ищем ближайшее допустимое списание. Ограничиваем перебор при больших балансах.
deskRedemption.suggest = function (lines, total, start) {
  for (let n = start; n > 0 && n > start - 2000; n--) {
    if (deskRedemption.fits(lines, total, n)) return n;
  }
  return 0;
};

deskRedemption.percent = typeof module !== 'undefined' ? require('./loyaltyPoints') : window.loyaltyPoints;

// Распределяем скидку по накопленной доле строк в том же порядке, что и в 1С.
// При проверке суммы нельзя превращать платную позицию в подарок.
deskRedemption.fits = function (lines, total, points, writeLine) {
  const goods = (Math.round(total * 100) - points * 100) / 100;
  let gross = 0, allocated = 0, fits = goods > 0;
  for (const line of lines) {
    gross += Math.round(line.price * 100) * line.qty / 100;
    const through = total ? Math.round(goods * 100 * (gross / total)) : 0;
    const cents = through - allocated;
    allocated = through;
    const unit = cents % line.qty === 0 ? cents / line.qty / 100 : null;
    if (unit === null || (line.price > 0 && !unit)) fits = false;
    if (writeLine) writeLine(line, cents / 100, unit);
    else if (!fits) return false;
  }
  return fits && allocated === Math.round(goods * 100);
};

if (typeof module !== 'undefined') module.exports = deskRedemption;
