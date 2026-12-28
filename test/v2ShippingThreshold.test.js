'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val}=require('./v2PurchaseFixture');
test('SHIP-02 ORD-01 AC-07-08 AC-07-09 AC-07-10 AC-07-11 AC-41-04 · скидка до расчёта доставки, баллы после, изменение тарифа между вкладками',async t=>{
 const {one,admin,browser}=await purchase(t);
 const buyer=await browser('owner');
 const {id}=await one("INSERT INTO products(brand,name,sku,pack,price,in_stock,stock) VALUES ('Тест','Корм','LIMIT-1','4 кг',5000,true,80) RETURNING id");
 await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,5000)',id);
 await admin.visit('/manager/terms',{title:'Скидка',kind:'owner',mode:'percent',percent:20,skus:'LIMIT-1',
    starts:'2020-01-01',ends:'2040-01-01'});
 const zone={id:'limit',name:'Тестовый рейс',warehouse:'Москва',active:true,days:[1,2,3,4,5,6,7],
   cutoff:'00:00',price:500,include:['Тула']};
 async function rates(min,freeFrom){
   await one(`INSERT INTO settings(key,value) VALUES ('delivery_zones',$1)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value`,JSON.stringify({enabled:true,zones:[{...zone,min,freeFrom}]}));
 }
 await rates(12001,14000);
 const offer=await buyer.visit('/app/product/'+id);
 await buyer.visit('/app/cart',{...val(offer.html.match(/<form class="iam-add"[\s\S]*?<\/form>/)[0]),qty:3});
 const path='/app/checkout';
 const form={...(await buyer.visit(path)).hidden,method:'delivery',city:'Тула',street:'Тестовая, 12',date:'manager',payment:'online',redeem:500};
 const calc=async()=>buyer.visit(path,{...form,action:'recalc'},200);
 const below=await calc();
 assert.match(below.html,/До минимума ещё 1 ₽/);
 await buyer.visit(path,{...form,...below.hidden,action:'submit'},422);
 await rates(12000,12000);
 const free=await calc();
 assert.match(free.html,/Стоимость · Бесплатно/);
 await rates(12000,12001);
 const warn=await buyer.visit(path,{...form,...free.hidden,action:'submit'},409);
 assert.match(warn.html,/Изменилась стоимость доставки/);
 assert.match(warn.html,/До бесплатной доставки ещё 1 ₽/);
 assert.equal(await one('SELECT id FROM orders WHERE user_id=$1',buyer.uid),undefined);
 assert.equal(await one('SELECT order_id FROM level_spending WHERE user_id=$1',buyer.uid),undefined);
 const order=await buyer.visit(path,{...form,...warn.hidden,action:'submit'});
 const o=await one('SELECT total,details,points_used FROM orders WHERE id=$1',+order.to.split('/').at(-1));
 assert.deepEqual([o.details.gross,o.details.discount,o.details.feeCents,o.points_used,Number(o.total)],[1500000,300000,50000,500,12000]);
});
