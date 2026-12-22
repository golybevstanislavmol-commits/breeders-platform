const test = require('node:test');
const assert = require('node:assert/strict');
const redemption = require('../public/deskRedemption');
const { orderPoints, maxRedeem } = require('../src/points');

const info = { balance: 5000, maxPct: 50, earnPct: 5 };
test('Баллы в заказе менеджера учитывают уровень, остаток и цену без доставки', () => {
  const lines = [{ qty: 1, price: 5000 }, { qty: 4, price: 0 }];
  const result = redemption(lines, { ...info, earnPct: 1.14 }, 2500);
  assert.deepEqual(result, { limit: 2500, earn: 28, allowed: true, alternative: 0 });
  assert.equal(result.earn, orderPoints(5000, 1.14, 2500));
  assert.equal(redemption(lines, { ...info, earnPct: 1.14 }, 0).earn, 57);
  assert.equal(redemption([{qty: 2, price: 5000}], info, 2000).earn, 400);
  assert.equal(result.limit, maxRedeem(5000, { max_redeem_pct: 50 }));
  assert.equal(redemption(lines, { ...info, balance: 47 }, 48).alternative, 47);
  assert.equal(redemption(lines, { ...info, balance: -1 }, 1).limit, 0);
  assert.equal(redemption(lines, { ...info, maxPct: 0 }, 1).allowed, false);
  assert.equal(redemption(lines, { ...info, maxPct: 100 }, 5000).limit, 4999);
  assert.equal(redemption([{qty: 1, price: 100.01}], { ...info, maxPct: 100 }, 100).allowed, true);
});

test('Для УТ предлагаем явную замену списания, сохраняем стоимость платных строк и подарки', () => {
  const lines = [{ qty: 3, price: 100 }, { qty: 2, price: 0 }];
  assert.equal(redemption(lines, info, 1).allowed, false);
  assert.equal(redemption.suggest(lines, 300, 100), 99);
  assert.equal(redemption.suggest(lines, 300, 1), 0);
  assert.equal(redemption(lines, info, 100).alternative, 99);
  assert.equal(redemption(lines, info, 99).allowed, true);
  const net = [];
  redemption.fits(lines, 300, 99, (l, amount, price) => net.push([l.qty, amount, price]));
  assert.deepEqual(net, [[3,201,67],[2,0,0]]);
  assert.equal(redemption.fits([{ qty: 1, price: 0.01 }, { qty: 1, price: 99.99 }], 100, 99), false);
});

test('Для смешанного заказа допустимая скидка сохраняет итог до копейки при разном количестве упаковок', () => {
  const lines = [{ qty: 2, price: 2082.5 }, { qty: 1, price: 1854 }, { qty: 3, price: 23 }];
  for (let points = 1; points <= 150; points++) {
    const { allowed, alternative } = redemption(lines, info, points);
    const chosen = allowed ? points : alternative;
    assert.ok(chosen <= points);
    const amounts = [];
    assert.ok(redemption.fits(lines, 6088, chosen, (l, amount, unit) => {
      assert.equal(Math.round(amount * 100), Math.round(unit * 100) * l.qty);
      amounts.push(Math.round(amount * 100));
    }));
    assert.equal(amounts.reduce((a,b) => a + b), (6088 - chosen) * 100);
  }
});
