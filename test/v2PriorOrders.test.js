'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val}=require('./v2PurchaseFixture');

test('Переход · заказ виден своей роли и всем менеджерам, повтор пересчитывается отдельно',async t=>{
 const {one,browser,admin,manager,lead}=await purchase(t);
 const a=await browser('breeder'),b=await browser('breeder');
 const p=await one("INSERT INTO products(brand,name,sku,pack,price,weight) VALUES ('Тест','Товар','P-22','10 кг',150,10) RETURNING id");
 const items=[{product_id:p.id,sku:'P-22',name:'Товар',pack:'10 кг',price:100,qty:3,offerGiftQty:1}];
 const {id}=await one(`INSERT INTO orders(user_id,items,address,total,status,warehouse_status,details)
  VALUES ($1,$2,'Проверка истории',200,'new','shipped','{"method":"courier"}') RETURNING id`,a.uid,JSON.stringify(items));
 const link='/app/orders/'+id,desk='/manager/v2-orders/'+id,rep='/app/repeat?id='+id;
 assert.match((await a.visit('/app/orders')).html,/Отгружен/);
 const card=await a.visit(link);
 assert.match(card.html,/На сайте · Новый · Склад · Отгружен/);
 assert.doesNotMatch(card.html,/Изменить заказ|name="action" value="cancel"/);
 await b.visit(link,null,404);
 await b.visit(rep,null,404);
 await manager.visit(desk);
 await manager.visit(desk+'/edit',null,404);
 await lead.visit(desk);
 await admin.visit(desk);
 assert.match((await manager.visit('/manager/v2-orders?history=1')).html,/Прежний заказ/);
 await one("INSERT INTO analytics_actions(subject,manager,result,actor,owner_change,note) VALUES ($1,$2,'owner',$3,true,'Проверка')",'u'+a.uid,manager.uid,lead.uid);
 assert.match((await manager.visit(desk)).html,/Проверка истории/);
 assert.match((await manager.visit('/manager/v2-orders?history=1&q='+id)).html,/Отгружен/);
 await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,'owner','approved','application')",a.uid);
 await one("UPDATE iam_active SET kind='owner',epoch=epoch+1 WHERE user_id=$1",a.uid);
 await a.visit(link,null,404);
 await a.visit(rep,null,404);
 assert.doesNotMatch((await a.visit('/app/orders')).html,/Отгружен/);
 await one("UPDATE iam_active SET kind='breeder',epoch=epoch+1 WHERE user_id=$1",a.uid);
 const preview=await a.visit(rep);
 assert.match(preview.html,/2 шт\./);
 assert.match(preview.html,/150/);
 await a.visit(rep,{...preview.hidden,action:'merge'});
 assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1',a.uid)).qty,2);
 const legacy=[{sku:'P-22',name:'Тест — Товар (10 кг)',qty:2},
   {product_id:p.id,sku:'P-22',name:'Подарок',offerGift:true,qty:1}];
 await one('UPDATE orders SET items=$1 WHERE id=$2',JSON.stringify(legacy),id);
 assert.match((await a.visit(rep)).html,/2 шт\./);
 await one("UPDATE products SET pack='5 кг' WHERE id=$1",p.id);
 await a.visit(rep,null,409);
 await one("UPDATE products SET pack='10 кг' WHERE id=$1",p.id);
 await one("UPDATE products SET sku='REPLACED' WHERE id=$1",p.id);
 await a.visit(rep,null,409);
 await one('UPDATE users SET home_closed_at=now() WHERE id=$1',a.uid);
 await lead.visit('/manager/v2-orders/create/'+a.uid+'?kind=breeder&repeat='+id,null,403);
 assert.doesNotMatch((await lead.visit(desk)).html,/Повторить по текущим ценам/);
 assert.equal((await one('SELECT count(*)::int n FROM orders')).n,1);
 assert.equal((await one('SELECT count(*)::int n FROM ut_queue')).n,0);
 assert.equal((await one('SELECT count(*)::int n FROM ord_approval')).n,0);
});

test('Переход · ведомость обоих форматов и запрет смены статуса V2 старой админкой',async t=>{
 const {one,browser,admin}=await purchase(t);
 const a=await browser('breeder');
 const p=await one("INSERT INTO products(brand,name,sku,price,weight) VALUES ('Тест','Товар','P1',100,2) RETURNING id");
 const date='2027-01-08';
 const put=async (details,i,points_used=0)=>one(`INSERT INTO orders(user_id,items,address,total,status,details,points_used)
   VALUES ($1,$2,'Тест',200,'new',$3,$4) RETURNING id`,a.uid,
   JSON.stringify([{...i,sku:'P1',qty:2,name:'Товар',price:100}]),{date,...details},points_used);
 const old=await put({method:'courier',delivery:{warehouse:'Кладовая',route:'Рейс 1',zoneId:'a'}},{product_id:p.id});
 const v2=await put({method:'delivery',version:2,kind:'breeder',zoneId:'a',warehouse:'Кладовая',route:'Рейс 1',
   gross:24000,discount:1000,feeCents:2000,interval:'11–12'},{id:p.id},50);
 await put({method:'pickup',version:2,kind:'breeder'},{id:p.id});
 const runs=(await admin.visit('/admin/delivery/runs?day='+date)).html;
 assert.match(runs,/Заказов в работе — 2/);
 assert.match(runs,/Заказов — 2 · 430.*8 кг/);
 assert.match(runs,/Кладовая · Рейс 1/);
 assert.match(runs,/11–12/);
 const page=(await admin.visit('/admin/orders')).html;
 assert.doesNotMatch(page,new RegExp('action="/admin/orders/'+v2.id+'"'));
 const token=val(page.match(new RegExp('<form [^>]*action="/admin/orders/'+old.id+'"[^>]*>[\\s\\S]*?</form>'))[0]).token;
 await admin.visit('/admin/orders/'+v2.id,{from:'new',status:'confirmed',token},409);
 assert.equal((await one('SELECT status FROM orders WHERE id=$1',v2.id)).status,'new');
 assert.equal((await one('SELECT count(*)::int n FROM ord_approval')).n,0);
});

test('Переход · адрес меняется и удаляется только владельцем, история заказа сохраняется',async t=>{
 const {one,browser}=await purchase(t);
 const a=await browser('breeder'),b=await browser('breeder'),path='/app/checkout/addresses';
 await a.visit(path,{action:'address',city:'Тула',street:'Улица, 1',label:'Дом',main:1});
 const {id}=await one('SELECT * FROM user_addresses WHERE user_id=$1',a.uid);
 const o=await one("INSERT INTO orders(user_id,items,address,total) VALUES ($1,'[]','Улица, 1',200) RETURNING id",a.uid);
 const before=(await a.visit(path)).hidden.stamp;
 const update={action:'update',id,city:'Тула',street:'Улица, 2',label:'Новый дом',stamp:before};
 await b.visit(path,update,404);
 await a.visit(path,{...update,stamp:''},409);
 await a.visit(path,update);
 await a.visit(path,update,409);
 const current=await a.visit(path);
 assert.match(current.html,/Новый дом/);
 const remove={action:'removeAddress',id,confirm:1,stamp:current.hidden.stamp};
 await b.visit(path,remove,404);
 await a.visit(path,{...remove,confirm:0},409);
 await a.visit(path,remove);
 assert.equal(await one('SELECT * FROM user_addresses WHERE id=$1',id),undefined);
 assert.equal((await one('SELECT primary_id FROM ship_preferences WHERE user_id=$1',a.uid)).primary_id,null);
 assert.equal((await one('SELECT address FROM orders WHERE id=$1',o.id)).address,'Улица, 1');
});
