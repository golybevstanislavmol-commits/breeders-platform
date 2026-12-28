'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {purchase}=require('./v2PurchaseFixture');
const {moscowDay}=require('../src/delivery/runs');
test('ORD-06 SHIP-04 AC-52-02 · закрытие после создания до подтверждения, согласование другого пункта того же склада',async t=>{
 const {one,manager,browser}=await purchase(t);
 const buyer=await browser('owner');
 const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
   VALUES ('Марка','Корм','HOLD','1 кг',900,true,100) RETURNING id`);
 await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1100)',pid);
 const url='/manager/v2-orders/create/'+buyer.uid;
 const data={...(await manager.visit(url)).hidden,method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem:0,['qty_'+pid]:2};
 await one(`INSERT INTO ship_points(point,city,address,hours,enabled)
   VALUES ('NOSTOCK','Город без привязки','Выдача без склада','Утро',true)`);
 const missing=await manager.visit(url,{...data,point:'NOSTOCK',action:'recalc'},200);
 assert.doesNotMatch(missing.html,/Выдача без склада/);
 assert.match(missing.html,/Выберите действующий пункт выдачи/);
 await manager.visit(url,{...data,...missing.hidden,point:'NOSTOCK',action:'submit'},422);
 assert.equal(await one('SELECT FROM orders WHERE user_id=$1',buyer.uid),undefined);
 const view=await manager.visit(url,{...data,...(await manager.visit(url)).hidden,action:'recalc'},200);
 const {to}=await manager.visit(url,{...data,...view.hidden,action:'submit'});
 const id=+to.split('/').at(-1);
 const agree={action:'approve',revision:1,agreed:1};
 await one("UPDATE ship_points SET enabled=false WHERE point='TEST-MSK'");
 await one(`INSERT INTO ship_points(point,city,address,hours,warehouse,enabled) VALUES
   ('OTHER','Москва','Чужой склад','Утро',gen_random_uuid(),true)`);
 await manager.visit(to,agree,409);
 assert.doesNotMatch((await manager.visit(to)).html,/name="agreed"/);
 await one(`INSERT INTO ship_points(point,city,address,hours,enabled) VALUES
   ('NEAR','Москва','Пункт рядом','Утро',true)`);
 const page=await manager.visit(to);
 assert.match(page.html,/Пункт рядом/);
 assert.doesNotMatch(page.html,/Чужой склад/);
 const body={...agree,pickupCheck:page.hidden.pickupCheck,pickupPoint:'NEAR',pickupDate:moscowDay(1)};
 assert.ok(body.pickupCheck);
 await manager.visit(to,{...body,agreed:0},422);
 await manager.visit(to,{...body,pickupPoint:'OTHER'},409);
 await manager.visit(to,{...body,pickupDate:'2000-01-01'},422);
 await one("UPDATE ship_points SET address='Новый адрес' WHERE point='NEAR'");
 await manager.visit(to,body,409);
 assert.equal(await one('SELECT FROM ut_queue WHERE order_id=$1',id),undefined);
 const fresh={...body,pickupCheck:(await manager.visit(to)).hidden.pickupCheck};
 await manager.visit(to,fresh);
 await manager.visit(to,fresh,409);
 const order=await one('SELECT status,address,details,total FROM orders WHERE id=$1',id);
 assert.equal(order.status,'confirmed');
 assert.equal(order.details.point,'NEAR');
 assert.equal(order.details.desiredDate,null);
 assert.equal(order.details.date,body.pickupDate);
 assert.equal(order.address,'Москва, Новый адрес');
 assert.equal(order.details.address,order.address);
 assert.equal(+order.total,2200);
 assert.match((await buyer.visit('/app/orders/'+id)).html,/Новый адрес/);
 assert.equal((await one('SELECT count(*)::int n FROM ut_queue WHERE order_id=$1',id)).n,1);
});
