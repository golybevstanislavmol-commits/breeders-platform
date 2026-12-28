'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./v2DeptFixture');
const {zero}=require('../src/onec/identity');
const {moscowDay}=require('../src/delivery/runs');
const hidden=page=>Object.fromEntries([...page.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)"/g)].map(m=>m.slice(1)));
const desk=id=>'/manager/v2-orders/'+id;
const card=id=>'/app/orders/'+id;

test('SHIP ORD UT · согласование доставки без маршрута',async t=>{
 const {a,b,m,n,db,one,warehouse}=await fixture(t);
 const [item,small,big,inactive,second]=Array.from({length:5},()=>randomUUID());
 const cities={'тула':warehouse,'тульская область':warehouse,'москва':second};
 await one('UPDATE sku_config SET cities=$1,stock_version=1,price_version=1',cities);
 const {rows:products}=await db.query(`INSERT INTO products(brand,name,sku,price,pack,onec_ref,onec_pack,onec_units)
   VALUES('Тест','Банка','W-A',200,'250 г',$1,$2,1),('Тест','Коробка','W-B',1200,'6 шт.',$1,$3,6) RETURNING id`,
   [item,small,big]);
 const [pid,pack]=products.map(x=>x.id);
 await one(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
   SELECT p.id,c.owner,p.onec_ref,$1,p.onec_pack,p.onec_units,10000*p.onec_units,1 FROM products p
   CROSS JOIN sku_config c WHERE p.id IN ($2,$3)`,zero,pid,pack);
 await one(`INSERT INTO sku_stock(item,variant,warehouse,version,available,lots)
   VALUES ($1,$2,$3,1,17,'[]'),($1,$2,$4,1,87128,'[]'),($1,$2,$5,1,25,'[]')`,item,zero,warehouse,inactive,second);
 async function draft(actor,isPickup=false){
   await one(`INSERT INTO iam_cart_items(user_id,kind,product_id,qty)
     VALUES ($1,'owner',$2,7),($1,'owner',$3,2)`,actor.id,pid,pack);
   const checkout='/app/checkout';
   const body={method:isPickup?'pickup':'delivery',point:'TEST-MSK',city:'Адрес вне рейса',street:'Тестовая, 1',
     date:'manager',payment:'qr_cash',redeem:50,warehouse:inactive};
   const initial=await actor.visit(checkout);
   const preview=await actor.visit(checkout,{...hidden(initial),...body,action:'recalc'},200);
   await actor.visit(checkout,{...hidden(preview),...body,action:'submit'});
   const o=await one('SELECT * FROM orders WHERE user_id=$1 ORDER BY id DESC LIMIT 1',actor.id);
   assert.equal(o.details.warehouse,isPickup?warehouse:null);
   if(!(await one('SELECT worker FROM crm_open_orders WHERE order_id=$1',o.id)).worker)
     await m.visit('/manager/crm/orders/'+o.id,{action:'claim'},302);
   return o.id;
 }
 const id=await draft(a);
 const approve={action:'approve',revision:1,agreed:1,fee:0,date:moscowDay(2)};
 const checked=async wh=>m.visit(desk(id)+'?warehouse='+wh);
 const unchanged=async()=>{
   assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,'new');
   assert.equal(await one('SELECT FROM ut_queue WHERE order_id=$1',id),undefined);
   assert.equal(await one('SELECT FROM ord_approval WHERE order_id=$1',id),undefined);
 };
 await t.test('AC-08-07 · список складов доступен исполнителю. Склад из остатка вне настроек и пропуск сверки запрещены',async()=>{
   const staff=await m.visit(desk(id));
   assert.match(staff,/Проверить склад/);
   assert.equal(staff.split(warehouse).length-1,1);
   assert.ok(!staff.includes(inactive));
   assert.doesNotMatch(staff,/Согласовано с клиентом · Подтвердить/);
   await n.visit(desk(id)+'?warehouse='+warehouse,null,403);
   await a.visit(desk(id),approve,403);
   await m.visit(desk(id)+'?warehouse='+inactive,null,422);
   await m.visit(desk(id),approve,422);
   await m.visit(desk(id),{...approve,warehouse},409);
   await unchanged();
 });
 await t.test('AC-08-02 AC-08-03 · проверяем общие единицы, отзываем старую сверку, согласуем всю партию',async()=>{
   const shortage=await checked(warehouse);
   assert.match(shortage,/Не хватает на всю партию/);
   assert.match(shortage,/Склад для подтверждения · Тула, Тульская область/);
   assert.match(await checked(second),/Вся партия в наличии/);
   const form={...approve,...hidden(shortage)};
   assert.equal(form.warehouse,warehouse);
   assert.ok(form.warehouseCheck);
   await m.visit(desk(id),{...form,warehouse:second},409);
   await m.visit(desk(id),{...form,agreed:0},422);
   await m.visit(desk(id),{...form,date:''},422);
   await one('UPDATE sku_stock SET available=87128 WHERE warehouse=$1',warehouse);
   await m.visit(desk(id),form,409);
   await one('UPDATE sku_stock SET available=17 WHERE warehouse=$1',warehouse);
   await one('UPDATE sku_config SET cities=$1',{'москва':second});
   await m.visit(desk(id),form,422);
   await unchanged();
   await one('UPDATE sku_config SET cities=$1',cities);
   await m.visit(desk(id),{...approve,...hidden(await checked(warehouse))});
   const current=await one('SELECT * FROM orders WHERE id=$1',id);
   assert.equal(current.status,'confirmed');
   assert.equal(current.details.warehouse,warehouse);
   assert.equal(current.details.date,approve.date);
   assert.equal(current.details.warehouseReview,'shortage');
   assert.equal(current.points_used,50);
   assert.equal(+current.total,1850);
   assert.deepEqual(current.items.map(i=>i.qty),[7,2]);
   assert.ok(current.items.every(i=>i.shortage));
   const {snapshot}=await one('SELECT snapshot FROM ord_approval WHERE order_id=$1',id);
   assert.deepEqual(snapshot.items,current.items);
   assert.deepEqual(snapshot.details,current.details);
   await m.visit(desk(id),form,409);
   assert.equal((await one('SELECT state FROM ut_queue WHERE order_id=$1',id)).state,'queued');
   const buyer=await a.visit(card(id));
   assert.doesNotMatch(buyer,/warehouseCheck|Проверить склад|Не хватает на всю партию|87128|17 шт|17 уп|Остаток 17/);
   assert.ok(!buyer.includes(warehouse));
 });
 await t.test('AC-08-07 · без настроек нельзя подтвердить, при неизвестных остатках нужна дата, самовывоз не переопределяется',async()=>{
   const other=await draft(b);
   await one("UPDATE sku_config SET cities='{}'");
   assert.match(await m.visit(desk(other)),/Нет доступных складов/);
   await m.visit(desk(other),{...approve,warehouse},422);
   await one('UPDATE sku_config SET cities=$1',cities);
   await one('DELETE FROM sku_stock WHERE warehouse=$1',warehouse);
   const check=await m.visit(desk(other)+'?warehouse='+warehouse);
   assert.match(check,/Наличие нужно уточнить/);
   await m.visit(desk(other),{...approve,...hidden(check),date:moscowDay(-1)},422);
   await m.visit(desk(other),{...approve,...hidden(check),fee:'75,50'});
   const otherOrder=await one('SELECT details,total FROM orders WHERE id=$1',other);
   assert.equal(otherOrder.details.warehouseReview,'unknown');
   assert.equal(otherOrder.details.feeCents,7550);
   assert.equal(+otherOrder.total,1925.50);
   const pick=await draft(a,true);
   const usual=await m.visit(desk(pick));
   assert.doesNotMatch(usual,/Проверить склад/);
   await m.visit(desk(pick),{...approve,warehouse:second},422);
   await m.visit(desk(pick),approve,422);
   await m.visit(desk(pick),{...approve,pickupDate:moscowDay(2)});
   assert.equal((await one('SELECT details FROM orders WHERE id=$1',pick)).details.warehouse,warehouse);
 });
});
