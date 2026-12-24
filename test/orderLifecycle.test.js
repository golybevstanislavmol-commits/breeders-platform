const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const { startLocal } = require('../scripts/local-test');
const { loyalty, orderPoints, maxRedeem, onOrderDelivered } = require('../src/points');

test('Начисление и списание используют копейки и сотые доли процента', () => {
  assert.equal(orderPoints(5000, 1.14), 57);
  assert.equal(orderPoints(4999.99, 1.14), 56);
  assert.equal(maxRedeem(5000, { max_redeem_pct: 1.14 }), 57);
  assert.equal(maxRedeem(999.99, { max_redeem_pct: 50 }), 499);
  const { config, cartPage, checkoutPage } = require('../src/checkout');
  const form = {
    items: [{ id: 1, brand: 'Тест', name: 'Товар', price: 5000, qty: 1, selected: true }],
    out: [], cfg: config(), saved: [], user: {}, balance: 500,
    earn: { pct: 1.14, tier: 'Старт' }, tier: { name: 'Старт', max_redeem_pct: 50 },
  };
  assert.match(String(cartPage(form)), /id="earnPts">57</);
  const checkout = v => String(checkoutPage({ ...form, v }));
  assert.match(checkout({ use_points: '1', points: '500' }), /<b id="coEarnPts">\+51 балл<\/b>/);
  assert.match(checkout({ points: '500' }), /<b id="coEarnPts">\+57 баллов<\/b>/);
});

test('Управление заказами и начисления на изолированной базе PostgreSQL', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const user = async phone => (await one(
    'INSERT INTO users(phone,name,password_hash,referral_code) VALUES($1,$2,$3,$4) RETURNING id',
    [phone, 'Покупатель', '!', phone])).id;
  const buyer = await user('+79000000018');
  const order = async (status, { userId = buyer, price = 5000, total = price, used = 0,
    details = { method: 'pickup', delivery_price: null } } = {}) => {
    const items = [{ name: 'Товар', price, qty: 1 }];
    return (await one(
      'INSERT INTO orders(user_id,items,total,address,status,points_used,details) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',
      [userId, JSON.stringify(items), total, '', status, used, details])).id;
  };
  const read = id => one('SELECT status, total, manager_note FROM orders WHERE id=$1', [id]);
  // Готовим факт доставки и начисляем баллы в одной транзакции тестовой базы.
  async function delivered(id, client = db) {
    await client.query('BEGIN');
    try {
      const { rows: [completed] } = await client.query(
        "UPDATE orders SET status='delivered' WHERE id=$1 RETURNING *", [id]);
      await onOrderDelivered(client, completed);
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  }
  const first = await order('new', { used: 50 });
  await db.query("INSERT INTO points(user_id,amount,reason,ref_type,ref_id) VALUES($1,-50,'redeem','order',$2)", [buyer, first]);
  let cookie = '';
  async function request(url, data) {
    const res = await fetch(base + url, {
      redirect: 'manual', headers: { cookie, origin: base },
      method: data ? 'POST' : 'GET', body: data && new URLSearchParams(data),
    });
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return { status: res.status, text: await res.text() };
  }
  await request('/login', { phone: adminPhone, password });
  const page = await request('/admin/orders');
  assert.equal(page.status, 200);
  const token = page.text.match(/name="token" value="([^"]+)"/)[1];
  const update = (id, from, status, extra) => request('/admin/orders/' + id, { token, from, status, ...extra });

  await t.test('Форма и сервер исключают подмену итога, переход через шаг и устаревшие правки', async () => {
    assert.doesNotMatch(page.text, /name="total"/);
    const options = page.text.match(/<select name="status"[^>]*>(.*?)<\/select>/s)[1];
    assert.match(options, /value="confirmed"/);
    assert.doesNotMatch(options, /shipped|delivered/);
    assert.equal((await update(first, 'new', 'confirmed', { token: '' })).status, 403);
    assert.equal((await update(first, 'new', 'confirmed', { total: 1 })).status, 400);
    assert.equal((await update(first, 'new', 'delivered')).status, 409);
    assert.equal((await update(first, 'new', 'cancelled', { note: ' ' })).status, 409);
    assert.equal((await update(first, 'new', 'confirmed', { manager_note: 'Согласован' })).status, 303);
    assert.equal((await update(first, 'new', 'cancelled', { note: 'Устаревший запрос' })).status, 409);
    assert.deepEqual(await read(first), { status: 'confirmed', total: 5000, manager_note: 'Согласован' });
  });

  await t.test('Два запроса на отмену возвращают баллы один раз, причина остаётся у сотрудников', async () => {
    assert.equal((await update(first, 'confirmed', 'cancelled', { note: 'Прямая отмена' })).status,409);
    const cancel = () => request('/admin/desk/'+first+'/status', { token, from:'confirmed',
      status:'cancelled', reviewed:'yes', note: 'Внутренняя причина' });
    const responses = await Promise.all([cancel(), cancel()]);
    assert.deepEqual(responses.map(r => r.status).sort(), [303, 409]);
    assert.deepEqual(await read(first), { status: 'cancelled', total: 5000, manager_note: 'Согласован' });
    assert.equal((await update(first, 'cancelled', 'confirmed')).status, 409);
    const events = await db.query("SELECT note FROM order_events WHERE order_id=$1 AND status='cancelled'", [first]);
    assert.deepEqual(events.rows, [{ note: 'Оплата проверена администратором\nВнутренняя причина' }]);
    const refunds = await db.query("SELECT amount FROM points WHERE ref_id=$1 AND reason='refund'", [first]);
    assert.deepEqual(refunds.rows, [{ amount: 50 }]);
  });

  await t.test('Сумма расходится со строками, курьеру не указана цена или обмен ещё в очереди', async () => {
    const mismatch = await order('confirmed', { total: 4999.99 });
    assert.equal((await update(mismatch, 'confirmed', 'shipped')).status, 409);
    assert.equal((await update(mismatch, 'confirmed', 'cancelled', { note: 'Расхождение' })).status, 303);
    const courier = await order('confirmed', { details: { method: 'courier', delivery_price: null } });
    assert.equal((await update(courier, 'confirmed', 'shipped')).status, 409);
    const linked = await order('confirmed');
    await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES($1,'queued','{}')", [linked]);
    assert.equal((await update(linked, 'confirmed', 'cancelled', { note: 'Проверка' })).status, 409);
    assert.equal((await update(linked, 'confirmed', 'shipped')).status, 409);
    assert.equal((await read(linked)).status, 'confirmed');
  });

  await t.test('Самовывоз с пустой ценой доставки можно отгрузить, вручную завершить нельзя', async () => {
    const id = await order('confirmed');
    assert.equal((await update(id, 'confirmed', 'shipped')).status, 303);
    const shipped = await request('/admin/orders?status=shipped');
    assert.equal(shipped.status, 200);
    assert.ok(shipped.text.includes('/admin/desk/' + id));
    assert.doesNotMatch(shipped.text, /<option value="delivered"/);
    assert.equal((await update(id, 'shipped', 'cancelled', { note: 'После отгрузки' })).status, 409);
    assert.equal((await update(id, 'shipped', 'delivered', { manager_note: 'Вручён' })).status, 409);
    assert.deepEqual(await read(id), { status: 'shipped', total: 5000, manager_note: null });
    assert.equal((await db.query("SELECT FROM order_events WHERE order_id=$1 AND status='delivered'", [id])).rowCount, 0);
    assert.equal((await db.query("SELECT FROM points WHERE ref_type='order' AND ref_id=$1", [id])).rowCount, 0);
  });

  await t.test('При одновременной доставке двух заказов приветственный процент применяется один раз', async () => {
    await db.query('UPDATE loyalty_tiers SET order_pct=1.14 WHERE sort=0');
    const a = await order('shipped'), b = await order('shipped');
    const target = new URL(process.env.TEST_DATABASE_URL);
    target.pathname = '/' + db.database;
    const second = new Client({ connectionString: target.href, types: require('../src/money').types });
    await second.connect();
    try {
      await Promise.all([delivered(a), delivered(b, second)]);
    } finally {
      await second.end();
    }
    assert.equal((await update(a, 'delivered', 'cancelled', { note: 'После доставки' })).status, 409);
    assert.equal((await update(a, 'delivered', 'new')).status, 409);
    const points = await db.query("SELECT amount FROM points WHERE user_id=$1 AND reason='order' ORDER BY amount", [buyer]);
    assert.deepEqual(points.rows, [{ amount: 57 }, { amount: 250 }]);
  });

  await t.test('Проценты покупателю и пригласившему начисляются один раз за товары за вычетом баллов', async () => {
    const referrer = await user('+79000000020'), userId = await user('+79000000021');
    await db.query('UPDATE users SET referred_by=$1 WHERE id=$2', [referrer, userId]);
    const details = { method: 'courier', delivery_price: 700 };
    const partial = await order('shipped', { userId, price: 10000, used: 2000, details });
    assert.equal((await update(partial, 'shipped', 'delivered')).status, 409);
    const bonuses = async () => (await db.query(`SELECT user_id, reason, amount, ref_type, ref_id
      FROM points WHERE user_id IN ($1,$2) AND reason IN ('order','referral_order','referral')
      ORDER BY reason`, [userId, referrer])).rows;
    assert.deepEqual(await bonuses(), []);
    assert.equal((await read(partial)).status, 'shipped');
    await delivered(partial);
    await delivered(partial);
    const expected = [
      { user_id: userId, reason: 'order', amount: 400, ref_type: 'order', ref_id: partial },
      { user_id: referrer, reason: 'referral', amount: 500, ref_type: 'user', ref_id: userId },
      { user_id: referrer, reason: 'referral_order', amount: 80, ref_type: 'order', ref_id: partial },
    ];
    assert.deepEqual(await bonuses(), expected);

    // Товары полностью оплачены баллами. За доставку 700 ₽ начислений тоже нет.
    const full = await order('shipped', { userId, price: 5000, used: 5000, details });
    await delivered(full);
    assert.equal((await read(full)).status, 'delivered');
    assert.deepEqual(await bonuses(), expected);
  });

  await t.test('Оборот 29 999,50 ₽ не достигает порога Серебра', async () => {
    const userId = await user('+79000000019');
    await db.query("UPDATE loyalty_tiers SET min_profile=0 WHERE name='Серебро'");
    await order('delivered', { userId, price: 29999.50 });
    const below = await loyalty(db, userId);
    assert.equal(below.stats.turnover, 29999.50);
    assert.equal(below.tier.name, 'Старт');
    await order('delivered', { userId, price: 0.50 });
    assert.equal((await loyalty(db, userId)).tier.name, 'Серебро');
  });
});
