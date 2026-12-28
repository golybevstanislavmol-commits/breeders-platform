'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {val}=require('./v2PurchaseFixture');
const {startLocal}=require('../scripts/local-test');
const bcrypt=require('bcryptjs');

test('CART-05 ORD-01 AC-06-05 AC-41-05 AC-41-06 · две сессии покупателя, явный выбор, пустой список и сохранение формы',async t=>{
 const {db,base,close,password}=await startLocal({iam:true,onBlocked(){assert.fail('external')}});
 t.after(close);
 const one=async(sql,...params)=>(await db.query(sql,params)).rows[0];
 async function customer(phone){
   const {id}=await one("INSERT INTO users(phone,name,password_hash,referral_code) VALUES($1,'Клиент',$2,$1) RETURNING id",phone,await bcrypt.hash(password,4));
   await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','application')",id);
   await one("INSERT INTO iam_active(user_id,kind) VALUES($1,'breeder')",id);
   return id;
 }
 async function session(phone){
   const auth=await fetch(base+'/login',{method:'POST',headers:{origin:base},body:new URLSearchParams({phone,password}),redirect:'manual'});
   assert.equal(auth.status,302);
   const headers={origin:base,cookie:auth.headers.get('set-cookie').split(';')[0]};
   async function visit(path,b,status=200){
     const response=await fetch(base+path,{headers,redirect:'manual',...(b&&{method:'POST',body:new URLSearchParams(b)})});
     const html=await response.text();
     assert.equal(response.status,status,path+' '+html.slice(-200));
     return {html,hidden:val(html),to:response.headers.get('location')};
   }
   return {headers,visit};
 }
 const phone='+79000000661',other='+79000000662';
 const uid=await customer(phone);
 await customer(other);
 const {visit}=await session(phone),{headers}=await session(phone),guest=await session(other);
 const cart='/app/cart',checkout='/app/checkout';
 const {id:pid}=await one("INSERT INTO products(brand,name,pack,sku,price) VALUES('Клуб','Корм','10 кг','T-C',1000) RETURNING id");
 const state=()=>one('SELECT qty,selected FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',uid,pid);
 async function change(qty){
   const html=await (await fetch(base+cart,{headers})).text();
   const status=await (await fetch(base+'/app/shop/status',{headers})).json();
   const data={...status,version:html.match(/data-cart-version="(\d+)"/)[1],product_id:pid};
   const res=await fetch(base+cart+(qty? '':'/select'),{headers,method:'POST',redirect:'manual',
     body:new URLSearchParams({...data,...(qty?{set:1,qty}:{on:0})})});
   assert.equal(res.status,303);
 }
 const fields={method:'delivery',city:'Город без маршрута',street:'Проезд, 11',comment:'Въезд через ворота',
   wish:'До обеда',recipient:'other',recipientName:'Дарья',recipientPhone:'+79000000077',payment:'qr_cash',redeem:0};
 const retained=html=>{
   for(const k of ['street','comment','wish','recipientName','recipientPhone'])assert.ok(html.includes(fields[k]),k);
 };
 const send=(prev,action,status)=>visit(checkout,{...prev.hidden,...fields,action},status);
 await change(6);
 const six=await send(await visit(checkout),'recalc',200);
 await change(8);
 const compare=await send(six,'submit',409);
 retained(compare.html);
 for(const x of [/6 ×/,/8 ×/,/60 кг/,/80 кг/,/6\s000 ₽/,/8\s000 ₽/,/value="cart-original"/,/value="cart-current"/])
   assert.match(compare.html,x);
 assert.doesNotMatch(compare.html,/value="submit"/);
 await send(compare,'submit',409);
 await guest.visit(checkout,{...compare.hidden,...fields,action:'cart-original'},403);
 assert.equal((await state()).qty,8);
 assert.equal(await one('SELECT FROM orders WHERE user_id=$1',uid),undefined);
 await change(9);
 const again=await send(compare,'cart-original',409);
 assert.equal((await state()).qty,9);
 assert.match(again.html,/90 кг/);
 const nine=await send(again,'cart-current',200);
 retained(nine.html);
 assert.doesNotMatch(nine.html,/value="cart-original"/);
 assert.match(nine.html,/9 ×/);
 await change(0);
 const empty=await send(nine,'submit',409);
 retained(empty.html);
 assert.match(empty.html,/Нет выбранных товаров/);
 assert.equal((await state()).selected,false);
 const restored=await send(empty,'cart-original',200);
 retained(restored.html);
 assert.deepEqual(await state(),{qty:9,selected:true});
 await change(6);
 const diff=await send(restored,'submit',409);
 const selected=await send(diff,'cart-original',200);
 assert.equal((await state()).qty,9);
 assert.equal(await one('SELECT FROM orders WHERE user_id=$1',uid),undefined);
 const order=await send(selected,'submit',303);
 assert.match(order.to,/^\/app\/orders\/\d+$/);
 const {items,details}=await one('SELECT items,details FROM orders WHERE user_id=$1',uid);
 assert.equal(items[0].qty,9);
 assert.equal(details.comment,fields.comment);
 assert.equal(details.recipientName,fields.recipientName);
});
