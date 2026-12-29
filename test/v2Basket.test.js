'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { purchase, val } = require('./v2PurchaseFixture');
const { rub } = require('../src/html');

test('Корзина использует цены активной роли и синхронно показывает итог в двух панелях', async t => {
  const { one, browser } = await purchase(t);
  const { id } = await one(`INSERT INTO products(brand,name,price,pack,sku,in_stock,stock)
    VALUES ('Клуб','Корм',2000,'2 кг','basket-control',true,100) RETURNING id`);
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,1500)', id);
  for (const [kind, price] of [['breeder',2000],['owner',1500]]) {
    const { uid, visit } = await browser(kind);
    await one(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected)
      VALUES($1,$2,$3,2,true)`, uid, kind, id);
    const render = async () => (await visit('/app/cart')).html.split('<section class="v2-basket"')[1];
    const page = await render();
    const totals = (html, qty) => {
      for (const marker of ['pay','barTotal']) {
        assert.ok(html.includes(`id="${marker}">${rub(price * qty)}</b>`),kind+' '+marker);
      }
      assert.equal(html.match(/href="\/app\/checkout"/g)?.length,2);
    };
    totals(page,2);
    const qty = page.match(/<form class="basket-qty"[^>]*>[\s\S]*?<\/form>/)[0];
    await visit('/app/cart',{...val(qty),qty:2,step:'inc'});
    const increased = await render();
    totals(increased,3);
    const row = increased.match(/<form[^>]*class="c-chk">[\s\S]*?<\/form>/)[0];
    await visit('/app/cart/select',{...val(row),on:0});
    const deferred = await render();
    assert.ok(deferred.includes('Отложено'));
    assert.ok(!deferred.includes('href="/app/checkout"'));
    assert.ok(!deferred.includes('id="barTotal"'));
  }
});

test('Если вес в кг не задан, берём всю продаваемую упаковку', () => {
  const {weight} = require('../src/services/v2/cart');
  assert.equal(weight({pack:'75 г х 28 шт'}),2.1);
  assert.equal(weight({pack:'850 г х 6 шт'}),5.1);
  assert.equal(weight({pack:'28 × 75 г',weight:2.25}),2.25);
  assert.equal(weight({pack:'1,5 кг'}),1.5);
  assert.equal(weight({pack:'500 мл'}),null);
});

test('Мультиупаковки в каталоге, корзине и при замене по весу', async t => {
  const { one, browser } = await purchase(t);
  const { uid, visit } = await browser('breeder');
  const pouches = await one("SELECT id FROM products WHERE sku='231244' AND pack='75 г х 28 шт'");
  const cans = await one("SELECT id FROM products WHERE sku='231275' AND pack='850 г х 6 шт'");
  const { id:single } = await one(`INSERT INTO products(brand,name,price,pack,sku)
    VALUES ('Клуб','Влажный корм',40,'75 г','basket-75') RETURNING id`);
  await one(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected)
    VALUES($1,'breeder',$2,1,true),($1,'breeder',$3,2,true)`,uid,pouches.id,cans.id);
  for (const [sku, perKg] of [['231244',380.95],['231275',254.90]]) {
    const {html} = await visit('/app/shop?q='+sku);
    assert.ok(html.includes(rub(perKg)+'/кг'),sku);
  }
  const {html} = await visit('/app/cart');
  assert.ok(html.includes('1 шт. · 2,1 кг'));
  assert.ok(html.includes('2 шт. · 10,2 кг'));
  assert.ok(html.includes('3 шт. · 12,3 кг'));
  assert.ok(html.includes('id="pay">'+rub(3400)+'</b>'));
  const row = html.split('id="item-'+pouches.id+'"')[1].split('</article>')[0];
  const replace = row.match(/<form\b[^>]*>[\s\S]*?<\/form>/g).map(val).find(f=>f.action==='replace');
  assert.ok(replace);
  const comparison = await visit('/app/cart/action',{...replace,target:single,qty:1},200);
  assert.ok(comparison.html.includes('Сохранить вес'));
  assert.ok(comparison.html.includes('28 шт. · 2,1 кг'));
});
