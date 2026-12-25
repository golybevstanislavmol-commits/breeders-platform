const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');
const { hint, maxPoints } = require('../public/shopOffers');
const { totalFor } = require('../src/money');

test('Порог в корзине учитывает состав акции, способ группировки и копейки', () => {
  const cart = [{ id: 1, qty: 1, price: 80.05 }, { id: 2, qty: 1, price: 10 }, { id: 3, qty: 1, price: 50 }];
  const r = { title: 'Набор', mode: 'min', ids: [1, 2], min: 100 };
  assert.match(hint(cart, [r]), /9,95 ₽/);
  assert.equal(hint(cart, [{ ...r, scope: 'cart' }]), '');
  assert.match(hint(cart, [{ ...r, mode: 'two', group: 'sku' }]), /ещё 2 шт/);
  assert.match(hint(cart, [{ ...r, mode: 'two', group: 'mix' }]), /ещё 1 шт/);
  assert.equal(hint([cart[2]], [r]), '');
  const items = [{ id:1, qty:3, price:66.67, offerTotal:200 }];
  assert.equal(maxPoints({id:1},items,200,200),199);
  assert.equal(maxPoints({id:1},items,200,10),10);
});

test('Акции покупателя от карточки до повторного заказа', async t => {
  const { db, password, base, close } = await startLocal();
  t.after(close);
  let cookie = '';
  async function buyer(path, data) {
    const response = await fetch(base + path, { redirect: 'manual', headers: { cookie },
      method: data ? 'POST' : 'GET', body: data && new URLSearchParams(data) });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    assert.equal(response.status, data ? 302 : 200, path);
    return data ? response.headers.get('location') : response.text();
  }
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  await buyer('/register', { phone:'70000000001', name:'Тест', consent:'1', password });
  const { id } = await one("SELECT id FROM users WHERE phone='+70000000001'");
  const [a,b] = (await db.query('SELECT id FROM products WHERE active AND in_stock ORDER BY id LIMIT 2')).rows.map(p => p.id);
  await db.query('UPDATE products SET stock=100,price=100 WHERE id IN ($1,$2)', [a,b]);
  const set = (product_id, qty) => buyer('/app/cart', { product_id, qty, set:1 });
  const key = page => page.match(/name="checkout_key" value="([^"]+)"/)[1];
  const submit = checkout_key => buyer('/app/order', { checkout_key, method:'courier', payment:'qr_cash',
    city:'Москва', street:'Улица, 3', use_points:1, points:1000, offer:'fake' });
  const add = async (name, rule) => (await one(`INSERT INTO product_offers (title,rule,starts_on,ends_on)
    VALUES ($1,$2,current_date-2,current_date+2) RETURNING id`, [name, { channel:'shop', ids:[a], ...rule }])).id;
  const order = () => one('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC LIMIT 1',[id]);
  await db.query("INSERT INTO points(user_id,amount,reason) VALUES ($1,1000,'manual')",[id]);
  await set(a,3);
  await set(b,1);
  await buyer('/app/cart/select', { product_id:b, on:'0' });
  const before = key(await buyer('/app/checkout'));
  const deal = await add('Корм <2+1>', { mode:'two', group:'sku' });
  await add('Чужой канал', { mode:'pct', pct:99, channel:'desk' });
  const page = await buyer('/app/product/'+a);
  assert.match(page,/Действующие акции/);
  assert.match(page,/Корм &lt;2\+1&gt;/);
  assert.match(page,/включительно/);
  assert.doesNotMatch(page,/Чужой канал|Корм <2\+1>/);
  assert.doesNotMatch(await buyer('/app/product/'+b),/Действующие акции/);
  assert.equal(await submit(before),'/app/cart');
  const cart = await buyer('/app/cart');
  assert.match(cart,/id="pay">200 ₽/);
  assert.match(cart,/id="earnPts">10</);
  assert.match(cart,/id="itemsTotal">300 ₽/);
  assert.doesNotMatch(cart,/Чужой канал/);
  const checkout = await buyer('/app/checkout');
  assert.match(checkout,/name="expected_goods" value="20000"/);
  assert.match(checkout,/Корм &lt;2\+1&gt;/);
  await db.query('UPDATE product_offers SET version=version+1 WHERE id=$1',[deal]);
  assert.equal(await submit(key(checkout)),'/app/cart');
  assert.equal(await order(), undefined);
  assert.equal((await one('SELECT sum(amount)::int AS n FROM points WHERE user_id=$1',[id])).n,1000);
  const confirmed = await buyer('/app/checkout');
  const path = await submit(key(confirmed));
  assert.match(path,/^\/app\/orders\/\d+\?new=1$/);
  const placed = await order();
  assert.equal(placed.details.offer.id,deal);
  assert.equal(placed.total,200);
  assert.equal(totalFor(placed.items),200);
  assert.equal(placed.items[0].offerTotal,200);
  assert.equal(placed.points_used,+confirmed.match(/data-max="(\d+)"/)[1]);
  assert.equal(await submit(key(confirmed)),path);
  const confirmation = await buyer(path);
  assert.match(confirmation,/Корм &lt;2\+1&gt;/);
  assert.match(confirmation,/class="c-sum">200 ₽/);
  assert.doesNotMatch(confirmation,/200,01 ₽/);
  await db.query('UPDATE product_offers SET enabled=false');
  await add('Пробник', { mode:'gift', buy:2, gift:b, bonus:1 });
  await set(a,2);
  const giftKey = key(await buyer('/app/checkout'));
  await db.query('UPDATE products SET in_stock=false WHERE id=$1',[b]);
  assert.equal(await submit(giftKey),'/app/cart');
  await db.query('UPDATE products SET in_stock=true WHERE id=$1',[b]);
  const giftPage = await buyer('/app/checkout');
  assert.match(giftPage,/Подарок · /);
  assert.match(giftPage,/name="expected_goods" value="20000"/);
  const giftPath = await submit(key(giftPage));
  const giftOrder = await order();
  assert.equal(giftOrder.items.find(i => i.product_id===b).offerGiftQty,1);
  assert.equal(giftOrder.total,200);
  assert.equal((await one('SELECT selected FROM cart_items WHERE product_id=$1',[b])).selected,false);
  assert.match(await buyer(giftPath),/Пробник/);
  await set(a,2);
  await buyer('/app/cart/select', { product_id:b, on:'1' });
  const merged = await buyer('/app/checkout');
  assert.match(merged,/name="expected_goods" value="30000"/);
  await submit(key(merged));
  const mergedOrder = await order();
  assert.equal(mergedOrder.items.find(i => i.product_id===b).qty, 2);
  await buyer('/app/orders/'+mergedOrder.id+'/repeat',{});
  assert.equal((await one('SELECT qty FROM cart_items WHERE product_id=$1',[b])).qty,1);
  await db.query('UPDATE product_offers SET enabled=false');
  await db.query('DELETE FROM cart_items WHERE user_id=$1',[id]);
  await buyer('/app/orders/'+giftOrder.id+'/repeat',{});
  assert.deepEqual((await db.query('SELECT product_id,qty FROM cart_items WHERE user_id=$1',[id])).rows,
    [{product_id:a,qty:2}]);
});
test('При выборе позиций без перезагрузки меняются скидка, сумма, баллы и подарок', () => {
  const vm = require('node:vm'), fs = require('node:fs');
  const rules = [
    { id:4, title:'Два по цене одного', mode:'one', group:'mix', ids:[1,2] },
    { id:5, title:'Пробник', mode:'gift', ids:[1], buy:1, gift:2, bonus:1,
      giftProduct:{ id:2, price:90, name:'Мяч' } }
  ];
  const rows = [1,2].map(id => {
    const check = { checked:true, value:String(id), classList:{contains:() => true} };
    return { classList:{toggle() {}}, dataset:{pid:id,price:id===1?100:90}, check,
      querySelector:selector => selector==='.js-sel' ? check : {textContent:'1'} };
  });
  const label = { b:{}, strong:{}, small:{} };
  const el = { cartOffer:{dataset:{rules:JSON.stringify(rules)},classList:{toggle(){}},querySelector:s => label[s]},
    cartSum:{dataset:{earn:5,redeem:10,balance:500}},selAll:{},itemsCount:{},itemsTotal:{},pay:{},barTotal:{},earnPts:{},maxPts:{} };
  const handlers = [];
  const document = { getElementById:k => el[k], querySelector:()=>null, addEventListener:(k,fn) => { if (k==='change') handlers.push(fn); },
    querySelectorAll:s => s==='.cart-row[data-price]' ? rows : [] };
  const sandbox = { document, location:{pathname:'/app/cart'}, URLSearchParams, fetch:async()=>({ok:true}), addEventListener(){} };
  sandbox.window=sandbox;
  const context = vm.createContext(sandbox);
  for (const file of ['loyaltyPoints','deskRedemption','productOffers','shopOffers','shop']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/'+file+'.js'),'utf8'),context);
  }
  assert.equal(label.b.textContent,'Два по цене одного');
  assert.equal(el.pay.textContent,'100 ₽');
  assert.equal(el.itemsTotal.textContent,'190 ₽');
  assert.equal(el.barTotal.textContent,'100 ₽');
  assert.equal(el.earnPts.textContent,'5');
  assert.equal(el.maxPts.textContent,'10');
  for (const row of rows.reverse()) {
    row.check.checked=false;
    handlers.forEach(fn=>fn({target:row.check}));
    if (row.dataset.pid===2) {
      assert.equal(label.b.textContent,'Пробник');
      assert.match(label.small.textContent,/Подарок · Мяч × 1/);
      assert.equal(el.pay.textContent,'100 ₽');
      assert.equal(el.itemsCount.textContent,2);
    }
  }
  assert.equal(el.cartOffer.hidden,true);
  assert.equal(el.pay.textContent,'0 ₽');
  assert.equal(el.earnPts.textContent,'0');
});
