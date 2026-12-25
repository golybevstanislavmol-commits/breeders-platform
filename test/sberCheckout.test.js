const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { configFromForm } = require('../src/checkout');

for (const enabled of [false, true]) {
  test('Новые заказы с сайта и от менеджера при SBER_ORDER_LINKS=' + Number(enabled), async t => {
    const { base, db, password, close } = await startLocal({ sberOrderLinks: enabled });
    t.after(close);
    const one = async (sql, values) => (await db.query(sql, values)).rows[0];
    const user = (role, phone) => one(`INSERT INTO users(name,phone,role,password_hash,referral_code)
      SELECT 'Тест',$1,$2,password_hash,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,
      [phone, role, randomUUID()]);
    const buyer = await user('breeder', '+79000000001');
    const manager = await user('manager', '+79000000002');
    const subject = 'u' + buyer.id;
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned','')",
      [subject, manager.id]);
    const product = await one("INSERT INTO products(brand,name,price,stock) VALUES ('Тест','Корм',350,10) RETURNING id,price");
    const prepaid = 'custom_p_0123456789abcdef';
    const payments = ['online', 'qr_cash', prepaid];
    const cfg = { ...configFromForm({ courier:'1', payments:'qr_cash' }), payments,
      customPayments:[{ key:prepaid, label:'Банковский перевод', hint:'' }] };
    await db.query("INSERT INTO settings(key,value) VALUES ('checkout',$1) ON CONFLICT (key) DO UPDATE SET value=excluded.value",
      [JSON.stringify(cfg)]);

    async function login({ phone }) {
      let cookie = '';
      const request = async (path, body) => {
        const res = await fetch(base + path, { redirect:'manual', headers:{ cookie, origin:base },
          method:body ? 'POST' : 'GET', body:body && new URLSearchParams(body) });
        cookie = res.headers.get('set-cookie')?.split(';')[0] || cookie;
        return { status:res.status, location:res.headers.get('location'), text:await res.text() };
      };
      assert.equal((await request('/login', { phone, password })).status, 302);
      return request;
    }
    const shop = await login(buyer), desk = await login(manager);
    function hidden(page, name) {
      const value = page.text.match(new RegExp('name="' + name + '" value="([^"]+)"'))?.[1];
      assert.ok(value, name);
      return value;
    }
    for (const payment of payments) {
      const marked = enabled && payment === 'online';
      const body = { method:'courier', city:'Москва', street:'Первая 1', payment,
        ...(!marked && { sberLink:'1', sberNumberLink:'1', 'details[sberNumberLink]':'true',
          'details[sberLink]':'true', SBER_ORDER_LINKS:'1' }) };
      await shop('/app/cart', { product_id:product.id, qty:1 });
      const checkout = await shop('/app/checkout');
      assert.ok(checkout.text.includes('name="payment" value="' + payment + '"'));
      const placed = await shop('/app/order', { ...body, checkout_key:hidden(checkout, 'checkout_key') });
      assert.match(placed.location, /^\/app\/orders\/\d+\?new=1$/);

      const form = await desk('/manager/orders/new?subject=' + subject);
      assert.ok(form.text.includes('<option value="' + payment + '"'));
      const created = await desk('/manager/orders/new', { ...body, subject, expected_delivery:'0',
        token:hidden(form, 'token'), key:hidden(form, 'key'), revision:hidden(form, 'revision'),
        lines:JSON.stringify([{ ...product, qty:1 }]) });
      assert.equal(created.status, 200);
      const rows = (await db.query('SELECT created_by,details FROM orders WHERE id=ANY($1::int[]) ORDER BY id',
        [[placed.location.match(/orders\/(\d+)/)[1], JSON.parse(created.text).url.split('/').pop()]])).rows;
      assert.deepEqual(rows.map(o => o.created_by), [null, manager.id]);
      for (const { details } of rows) {
        assert.equal(details.payment, payment);
        assert.equal(details.sberLink, marked ? true : undefined);
        assert.equal(details.sberNumberLink, marked ? true : undefined);
      }
    }
    assert.equal((await db.query('SELECT FROM order_payment_links')).rowCount, 0);
  });
}
