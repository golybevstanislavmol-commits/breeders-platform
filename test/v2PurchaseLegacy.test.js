'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');

test('Витрина · оформление заказа в обеих ролях',async t=>{
  const {one,browser}=await purchase(t);
  const path='/app/checkout';
  const {id}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES ('Питомник','Корм','2 кг',1000,'CO-LEGACY') RETURNING id");
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1200)',id);
  for(const kind of ['breeder','owner']){
    const user=await browser(kind);
    await one('INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,$2,$3,1,true)',user.uid,kind,id);
    const first=await user.visit(path);
    assert.match(first.html,/id="co" class="cart co"/);
    for(const field of ['addressLabel','orderNote','recipient','payment','method','desiredDate','comment','wish','contact']){
      assert.ok(first.html.includes('name="'+field+'"'),field);
    }
    const fields={...first.hidden,method:'delivery',addressId:'new',addressBase:'new',city:'Москва',street:'Проверочная, 3',addressLabel:'Дом',
      recipient:'other',recipientName:'Получатель',recipientPhone:'+79000002444',contact:kind==='owner'?'telegram':'whatsapp',
      payment:'online',comment:'Въезд со двора',orderNote:'Перезвонить <мне>',redeem:'0'};
    const preview=await user.visit(path,{...fields,action:'recalc'},200);
    assert.ok(preview.hidden.attempt);
    assert.match(preview.html,/Перезвонить &lt;мне&gt;/);
    assert.equal(await one('SELECT id FROM orders WHERE user_id=$1',user.uid),undefined);
    const done=await user.visit(path,{...fields,...preview.hidden,action:'submit'});
    const order=await one('SELECT id,details FROM orders WHERE user_id=$1',user.uid);
    assert.equal(done.to,'/app/orders/'+order.id);
    assert.equal(order.details.gross,kind==='owner'?120000:100000);
    assert.equal(order.details.contact,fields.contact);
    assert.equal(order.details.orderNote,fields.orderNote);
    assert.equal(order.details.comment,fields.comment);
    assert.equal(order.details.recipientName,fields.recipientName);
    assert.deepEqual(await one('SELECT label,note FROM user_addresses WHERE user_id=$1',user.uid),{label:'Дом',note:fields.comment});
    assert.match((await user.visit(done.to)).html,/Перезвонить &lt;мне&gt;/);
  }
});

test('Оформление · пересчёт не принимает новую цену и пропавший подарок за покупателя',async t=>{
  const {one,browser,manager}=await purchase(t);
  const buyer=await browser('owner');
  const {id}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES ('Клуб','Корм','2 кг',1000,'CO-PRICE') RETURNING id");
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1200)',id);
  await one("INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,'owner',$2,3,true)",buyer.uid,id);
  const sale=await one(`INSERT INTO v2_campaigns(title,params,starts,ends,actor) VALUES
    ('2+1','{"mode":"bundle","buy":2,"free":1,"mix":true,"repeat":5,"skus":["CO-PRICE"]}',now()-interval '1 day',now()+interval '2 days',$1)
    RETURNING id`,manager.uid);
  const path='/app/checkout';
  const first=await buyer.visit(path);
  const fields={method:'pickup',point:'TEST-MSK',payment:'online',redeem:'50',action:'recalc'};
  const preview=await buyer.visit(path,{...first.hidden,...fields},200);
  assert.match(preview.html,/В подарок 1/);
  await one('UPDATE iam_owner_prices SET price=1300 WHERE product_id=$1',id);
  const raised=await buyer.visit(path,{...preview.hidden,...fields},409);
  assert.match(raised.html,/Изменились цены товаров/);
  await one('UPDATE v2_campaigns SET enabled=false WHERE id=$1',sale.id);
  const lost=await buyer.visit(path,{...raised.hidden,...fields},409);
  assert.match(lost.html,/Подарок больше не действует/);
  assert.match(lost.html,/Изменились акции/);
  await buyer.visit(path,{...lost.hidden,...fields,action:'gift-'+id},200);
  assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',buyer.uid,id)).qty,2);
  assert.equal(await one('SELECT id FROM orders WHERE user_id=$1',buyer.uid),undefined);
  assert.equal(await one('SELECT order_id FROM level_spending WHERE user_id=$1',buyer.uid),undefined);
});
