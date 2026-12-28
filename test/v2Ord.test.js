const {test}=require('node:test');
const assert=require('node:assert/strict');
const bcrypt=require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const checkout='/app/checkout',desk='/manager/v2-orders',my='/app/orders';
const pickup={method:'pickup',point:'TEST-MSK',payment:'online'};
const values=html=>Object.fromEntries([...html.matchAll(/<input type="hidden" name="([\w]+)" value="([^"]+)"/g)].map(m=>m.slice(1)));
test('ORD-01..06 · примеры приёмки', async()=>{
 const {review,submit,draft,cancel,contact,approve}=require('../src/services/v2/ord');
 assert.equal((await review({}, {balanceWas:206,balanceNow:100})).writeOrder,false);
 assert.equal((await submit({}, {sameKey:true,requests:2})).debits,1);
 assert.equal((await draft({}, {revision:2,now:3,claimed:true})).save,false);
 assert.equal((await cancel({}, {confirmed:false,spent:206,retries:2})).restored,206);
 assert.equal((await contact({}, {group:'owner',previous:3})).contactRequired,true);
 assert.equal((await contact({}, {group:'breeder',previous:3})).contactRequired,false);
 assert.equal((await approve({}, {action:'create',agreed:false})).confirmed,false);
});

test('ORD · цепочка оформления по HTTP',async t=>{
 const {base,db,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('external request')}});
 t.after(close);
 const one=async(q,...args)=>(await db.query(q,args)).rows[0];
 const hash=await bcrypt.hash(password,4);
 async function user(i,role='breeder'){
   const phone='+7900002200'+i;
   const {id}=await one("INSERT INTO users(role,phone,name,password_hash,referral_code,city) VALUES($1,$2,$3,$4,$5,'Москва') RETURNING id",role,phone,'Покупатель'+i,hash,'ord'+i);
   await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',id,phone);
   if(role==='breeder'){
     await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')",id);
     await one("INSERT INTO iam_active(user_id,kind) VALUES($1,'owner')",id);
   }
   let cookie;
   const visit=async(path,b,status=b?303:200)=>{
    const r=await fetch(base+path,{redirect:'manual',headers:{origin:base,cookie:cookie||''},...(b&&{method:'POST',body:new URLSearchParams(b)})});
    if(r.headers.get('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
    const html=await r.text();assert.equal(r.status,status,path+' '+html.slice(-520));
    return {html,hidden:values(html),to:r.headers.get('location')};
   };
   await visit('/login',{phone,password},302);
   return {visit,id};
 }
 const a=await user(1),b=await user(2),m=await user(3,'manager'),other=await user(4,'manager');
 const {id:pid}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Тест','Особый корм','2 кг',500,'X-ORD') RETURNING id");
 const {id:held}=await one("INSERT INTO products(brand,name,pack,price,sku) VALUES('Тест','Отложенный','2 кг',200,'X-HOLD') RETURNING id");
 await one("INSERT INTO iam_owner_prices(product_id,price) VALUES($1,2060),($2,500)",pid,held);
 await one("INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,'owner',$2,1,true),($1,'owner',$3,3,false)",a.id,pid,held);
 await one(`INSERT INTO v2_baskets(user_id,kind,intent,held) VALUES($1,'owner','206',jsonb_build_object($2::text,2))`,a.id,pid);
 let submit,order;
 await t.test('CART-05 AC-06-05 ORD-01 AC-06-06 AC-07-23 AC-07-24 AC-07-25 AC-07-26 AC-07-27 AC-09-02 AC-50-01 · пересчёт, остановка при смене цены',async()=>{
   const first=await a.visit(checkout);
   assert.match(first.html,/Особый корм/);assert.match(first.html,/1\s854/);assert.doesNotMatch(first.html,/Отложенный/);
   const preview=await a.visit(checkout,{...first.hidden,...pickup,redeem:206,action:'recalc'},200);
   assert.ok(preview.hidden.attempt);
   const data={...preview.hidden,...pickup,redeem:206,action:'submit'};
   await b.visit(checkout,data,403);
   await one("UPDATE iam_owner_prices SET price=2100 WHERE product_id=$1",pid);
   const after=await a.visit(checkout,data,409);
   assert.match(after.html,/Итог изменился/);assert.match(after.html,/1\s854/);assert.match(after.html,/1\s894/);
   assert.equal(await one('SELECT FROM orders WHERE user_id=$1',a.id),undefined);
   assert.equal(await one('SELECT FROM level_spending WHERE user_id=$1',a.id),undefined);
   submit={...data,...after.hidden};
 });
 await t.test('CART-05 AC-06-05 ORD-02 AC-07-28 AC-41-07 AC-50-02 · дубль, восстановление, права, отложенные позиции',async()=>{
   const [x,y]=await Promise.all([a.visit(checkout,submit),a.visit(checkout,submit)]);
   assert.equal(x.to,y.to);
   order=await one('SELECT * FROM orders WHERE user_id=$1',a.id);
   assert.equal(x.to,my+'/'+order.id);assert.equal(order.points_used,206);
   assert.equal(Number(order.total),1894);assert.equal(order.status,'new');
   assert.equal(order.items[0].cash,189400);
   assert.equal(order.details.buyer_phone,'+79000022001');
   assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1',a.id)).n,1);
   assert.equal((await one('SELECT count(*)::int n FROM level_spending WHERE user_id=$1',a.id)).n,1);
   assert.equal((await one('SELECT qty FROM iam_cart_items WHERE product_id=$1 AND NOT selected',pid)).qty,2);
   assert.equal((await one('SELECT qty FROM iam_cart_items WHERE product_id=$1',held)).qty,3);
   assert.equal((await a.visit(checkout+'?attempt='+submit.attempt,null,303)).to,x.to);
   await b.visit(x.to,null,403);await b.visit(checkout+'?attempt='+submit.attempt,null,403);
   assert.match((await a.visit(x.to)).html,/Заказ согласовывается/);
   assert.equal(await one('SELECT FROM ord_approval WHERE order_id=$1',order.id),undefined);
 });
 await t.test('ORD-03 AC-07-29 AC-07-30 AC-07-33 AC-07-34 AC-50-03 · пересчёт, конфликт черновика и передача',async()=>{
   const path=my+'/'+order.id+'/edit';
   const edit=await a.visit(path);
   const form={...edit.hidden,...pickup,['qty_'+pid]:2,redeem:206,action:'recalc'};
   const preview=await a.visit(path,form,200);
   assert.match(preview.html,/3\s994/);
   await a.visit(path,{...form,...preview.hidden,action:'submit'});
   const current=await one('SELECT * FROM orders WHERE id=$1',order.id);
   assert.equal(current.edit_revision,2);assert.equal(current.items[0].qty,2);assert.equal(+current.total,3994);
   const before=await a.visit(path);
   await m.visit('/manager/crm/orders/'+order.id,{action:'claim'},302);
   assert.doesNotMatch((await a.visit(my+'/'+order.id)).html,/Изменить заказ/);
   const conflict=await a.visit(path,{...before.hidden,...pickup,['qty_'+pid]:3,redeem:206,action:'submit'},409);
   assert.match(conflict.html,/Передать изменения менеджеру/);
   assert.doesNotMatch((await m.visit(desk+'/'+order.id)).html,/Редакция покупателя/);
   await a.visit(path,{...conflict.hidden,action:'forward'});
   const sent=await m.visit(desk+'/'+order.id);
   assert.match(sent.html,/Редакция покупателя/);
   await m.visit(desk+'/'+order.id,{action:'approve',agreed:1,revision:2},409);
   await m.visit(desk+'/'+order.id,{action:'declineChanges',revision:2,proposal:sent.hidden.proposal,reason:'Согласованы две упаковки'});
   assert.equal(+(await one('SELECT total FROM orders WHERE id=$1',order.id)).total,3994);
 });
 await t.test('ORD-05 AC-07-32 AC-08-02 AC-08-03 AC-08-04 AC-09-01 AC-27-01 AC-27-02 · контакт и однократное подтверждение',async()=>{
   const path=desk+'/'+order.id;
   const form=await m.visit(path);
   assert.match(form.html,/Согласовано с клиентом/);
   await other.visit(path,null,403);await other.visit(path,{...form.hidden,action:'approve'},403);
   await m.visit(path,{...form.hidden,action:'approve'},422);
   await m.visit(path,{...form.hidden,action:'approve',agreed:1});
   const row=await one('SELECT * FROM ord_approval WHERE order_id=$1',order.id);
   assert.equal(row.actor,m.id);assert.equal(row.revision,2);assert.equal(row.agreed,true);
   await m.visit(path,{...form.hidden,action:'approve',agreed:1},409);
   const cancel=my+'/'+order.id+'/cancel';
   await a.visit(cancel,{action:'cancel'},409);
   await a.visit(cancel,{action:'cancel',revision:1},409);
   assert.equal(await one("SELECT FROM ord_events WHERE order_id=$1 AND event='cancel_requested'",order.id),undefined);
   await a.visit(cancel,{action:'cancel',revision:2});
   assert.equal((await one('SELECT status FROM orders WHERE id=$1',order.id)).status,'confirmed');
   assert.equal((await one("SELECT count(*)::integer n FROM ord_events WHERE order_id=$1 AND event='cancel_requested'",order.id)).n,1);
 });
 await t.test('ORD-01 AC-07-26 · акция закончилась, убрать один бывший подарок, остаток не потерять',async()=>{
   await one("UPDATE iam_cart_items SET selected=true,qty=3 WHERE user_id=$1 AND product_id=$2",a.id,pid);
   const sale=await one(`INSERT INTO v2_campaigns (title,params,starts,ends,actor) VALUES
     ('2+1','{"mode":"bundle","buy":2,"free":1,"mix":true,"repeat":5,"skus":["X-ORD"]}',now()-interval '1 day',now()+interval '2 days',$1)
     RETURNING id`,m.id);
   const first=await a.visit(checkout);
   const second=await a.visit(checkout,{...first.hidden,...pickup,action:'recalc'},200);
   assert.match(second.html,/В подарок 1/);
   await one("UPDATE v2_campaigns SET enabled=false WHERE id=$1",sale.id);
   const stop=await a.visit(checkout,{...second.hidden,...pickup,action:'submit'},409);
   assert.match(stop.html,/Подарок больше не действует/);
   const update={...stop.hidden,...pickup,action:'gift-'+pid};
   await a.visit(checkout,update,200);
   await a.visit(checkout,update,409);
   assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',a.id,pid)).qty,2);
   assert.equal((await one('SELECT qty FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',a.id,held)).qty,3);
 });
 await t.test('CART-05 AC-41-02 · бывший подарок отдельной строкой можно убрать, отложенное сохраняется',async()=>{
   await one("UPDATE iam_cart_items SET selected=true,qty=1 WHERE user_id=$1 AND product_id=$2",a.id,held);
   await one(`UPDATE v2_baskets SET held=jsonb_build_object($2::text,3) WHERE user_id=$1`,a.id,held);
   await one(`UPDATE v2_campaigns SET enabled=true,params=jsonb_set(params,'{skus}','["X-ORD","X-HOLD"]') WHERE title='2+1'`);
   const first=await a.visit(checkout);
   const second=await a.visit(checkout,{...first.hidden,...pickup,action:'recalc'},200);
   await one("UPDATE v2_campaigns SET enabled=false WHERE title='2+1'");
   const stop=await a.visit(checkout,{...second.hidden,...pickup,action:'submit'},409);
   const update={...stop.hidden,...pickup,action:'gift-'+held};
   const changed=await a.visit(checkout,update,200);
   assert.doesNotMatch(changed.html,/Отложенный/);
   await a.visit(checkout,update,409);
   assert.deepEqual(await one('SELECT qty,selected FROM iam_cart_items WHERE user_id=$1 AND product_id=$2',a.id,held),{qty:3,selected:false});
   assert.deepEqual((await one('SELECT held FROM v2_baskets WHERE user_id=$1',a.id)).held,{});
 });
 await t.test('ORD-06 AC-08-05 AC-27-04 · отдельная корзина сотрудника и две кнопки',async()=>{
   assert.match((await m.visit('/manager/crm/clients?q=22002')).html,new RegExp('/manager/v2-orders/create/'+b.id));
   const path=desk+'/create/'+b.id;
   const start=await m.visit(path);
   const form={...start.hidden,...pickup,['qty_'+pid]:1,redeem:50,action:'recalc'};
   const preview=await m.visit(path,form,200);
   const created=await m.visit(path,{...form,...preview.hidden,action:'submit'});
   const row=await one('SELECT * FROM orders WHERE user_id=$1',b.id);
   assert.equal(row.created_by,m.id);assert.equal(row.status,'new');assert.equal(created.to,desk+'/'+row.id);
   assert.equal((await one('SELECT manager FROM crm_open_orders WHERE order_id=$1',row.id)).manager,m.id);
   await other.visit(path,null,403);
   assert.match((await m.visit('/manager/crm/orders/'+row.id)).html,new RegExp(desk+'/'+row.id));
   const second=await m.visit(path);
   const next=await m.visit(path,{...form,...second.hidden},200);
   await m.visit(path,{...form,...next.hidden,action:'confirm'});
   const done=await one("SELECT * FROM orders WHERE user_id=$1 AND status='confirmed'",b.id);
   assert.equal((await one('SELECT actor FROM ord_approval WHERE order_id=$1',done.id)).actor,m.id);
   assert.equal(await one('SELECT FROM iam_cart_items WHERE user_id=$1',b.id),undefined);
 });
 await t.test('ORD-04 AC-07-31 AC-07-35 AC-09-08 AC-50-05 · повтор отмены до подтверждения',async()=>{
   const row=await one("SELECT * FROM orders WHERE user_id=$1 AND status='new'",b.id);
   const path=my+'/'+row.id+'/cancel';
   const balance=async()=>require('../src/services/v2/level').quote(db,{userId:b.id,kind:'owner'});
   const before=(await balance()).balance;
   await Promise.all([b.visit(path,{action:'cancel',revision:row.edit_revision}),b.visit(path,{action:'cancel',revision:row.edit_revision})]);
   assert.equal((await balance()).balance-before,50);
   assert.equal((await one('SELECT status FROM orders WHERE id=$1',row.id)).status,'cancelled');
   assert.equal(await one('SELECT FROM ord_approval WHERE order_id=$1',row.id),undefined);
   assert.equal(await one('SELECT FROM ut_orders WHERE order_id=$1',row.id),undefined);
 });
});
