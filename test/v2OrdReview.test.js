'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {purchase}=require('./v2PurchaseFixture');
const {zero}=require('../src/onec/identity');
const {moscowDay}=require('../src/delivery/runs');

async function setup(t,available=12){
 const {one,manager,browser}=await purchase(t);
 const buyer=await browser('breeder');
 const warehouse=randomUUID(),item=randomUUID(),pack=randomUUID();
 await one("UPDATE ship_points SET warehouse=$1 WHERE point='TEST-MSK'",warehouse);
 await one('UPDATE sku_config SET cities=$1,stock_version=1,price_version=1',{'москва':warehouse});
 const {id:pid}=await one(`INSERT INTO products(brand,name,sku,price,pack,onec_ref,onec_pack,onec_units)
   VALUES('Тест','Корм','TEST-A',1000,'10 кг',$1,$2,1) RETURNING id`,item,pack);
 await one(`INSERT INTO sku_prices(product_id,price_type,item,variant,pack,coefficient,cents,version)
   SELECT p.id,c.breeder,p.onec_ref,$1,p.onec_pack,p.onec_units,100000,1 FROM products p CROSS JOIN sku_config c WHERE p.id=$2`,zero,pid);
 await one(`INSERT INTO sku_stock(item,variant,warehouse,version,available,lots)
   VALUES ($1,$2,$3,1,$4,'[]')`,item,zero,warehouse,available);
 await one(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
   VALUES('old',$1,'breeder',1,now()-interval '2 days',true,100000,0)`,buyer.uid);
 const fields={method:'pickup',point:'TEST-MSK',payment:'qr_cash',redeem:0,desiredDate:moscowDay(1)};
 async function order(edit=false){
   await one("INSERT INTO iam_cart_items(user_id,kind,product_id,qty,selected) VALUES($1,'breeder',$2,8,true)",buyer.uid,pid);
   const path='/app/checkout';
   const first=await buyer.visit(path);
   const preview=await buyer.visit(path,{...first.hidden,...fields,action:'recalc'},200);
   const {to}=await buyer.visit(path,{...preview.hidden,...fields,action:'submit'});
   const id=Number(to.split('/').at(-1)),desk='/manager/v2-orders/'+id;
   const draft=edit&&await buyer.visit(to+'/edit');
   const work='/manager/crm/orders/'+id;
   if((await one('SELECT worker FROM crm_open_orders WHERE order_id=$1',id)).worker)
     await manager.visit(work,{action:'start',version:(await manager.visit(work)).hidden.version},302);
   else await manager.visit(work,{action:'claim'},302);
   const get=()=>one('SELECT * FROM orders WHERE id=$1',id);
   const queued=async()=>Number((await one('SELECT count(*) n FROM ut_queue WHERE order_id=$1',id)).n);
   return {id,desk,to,draft,get,queued};
 }
 return {one,manager,browser,buyer,fields,pid,order};
}

test('ORD-05 UT-01 AC-08-03 AC-08-07 AC-27-01 AC-27-02 · повтор, цены и остатки меняются после оформления и после просмотра',async t=>{
 const {one,manager,order,fields,buyer}=await setup(t);
 const {desk,to,get,queued}=await order();
 const before=await manager.visit(desk);
 assert.doesNotMatch(before.html,/name="agreed"/);
 await one('UPDATE sku_stock SET available=2,version=2');
 await one('UPDATE sku_prices SET cents=120000,version=2');
 await one('UPDATE sku_config SET stock_version=2,price_version=2');
 await manager.visit(desk,{...before.hidden,action:'approve',agreed:1},409);
 const changed=await manager.visit(desk);
 assert.match(changed.html,/1\s200/);
 assert.match(changed.html,/1\s000/);
 assert.match(changed.html,/Мало/);
 assert.match(changed.html,/name="agreed"/);
 assert.ok(changed.hidden.stockCheck);
 const data={...changed.hidden,action:'approve',pickupDate:moscowDay(3)};
 await manager.visit(desk,data,422);
 await one('UPDATE sku_prices SET cents=125000');
 await manager.visit(desk,{...data,agreed:1},409);
 assert.equal(await queued(),0);
 assert.equal((await get()).status,'new');
 const current=await manager.visit(desk);
 await manager.visit(desk,{...data,...current.hidden,agreed:1});
 const row=await get();
 assert.equal(row.status,'confirmed');
 assert.equal(row.items[0].shortage,true);
 assert.equal(row.items[0].qty,8);
 assert.equal(+row.total,8000);
 assert.equal(row.details.desiredDate,fields.desiredDate);
 assert.equal(row.details.date,data.pickupDate);
 assert.equal(await queued(),1);
 const customer=await buyer.visit(to);
 assert.match(customer.html,/Желаемый день/);
 assert.match(customer.html,/Согласованная дата/);
 assert.doesNotMatch(customer.html,/stockCheck|Дату согласует менеджер/);
});

test('SHIP-04 CRM-07 AC-07-18 AC-07-19 AC-27-03 · нехватка, согласованная дата и недоступная фасовка',async t=>{
 const {one,manager,order,pid}=await setup(t,2);
 const {desk,queued,get}=await order();
 const view=await manager.visit(desk);
 assert.match(view.html,/name="pickupDate"/);
 const form={...view.hidden,action:'approve',agreed:1};
 await manager.visit(desk,form,422);
 await manager.visit(desk,{...form,pickupDate:moscowDay(-1)},422);
 await one('UPDATE products SET active=false WHERE id=$1',pid);
 const data={...form,pickupDate:moscowDay(4)};
 await manager.visit(desk,data,409);
 assert.match((await manager.visit(desk)).html,/фасовк/i);
 assert.equal(await queued(),0);
 await one('UPDATE products SET active=true WHERE id=$1',pid);
 await manager.visit(desk,data);
 assert.equal((await get()).details.date,data.pickupDate);
});

test('ORD-03 AC-07-30 AC-07-34 · предложение отдельно от заказа, решение менеджера, повтор и права',async t=>{
 const {one,manager,buyer,browser,order,fields,pid}=await setup(t);
 const colleague=await browser('manager');
 for(const accept of [true,false]){
   const {id,desk,to,draft,get,queued}=await order(true);
   const proposal={...fields,...draft.hidden,recipient:'other',recipientName:'Получатель Тест',recipientPhone:'+79000000087',
     desiredDate:moscowDay(3),['qty_'+pid]:6,action:'submit'};
   const change=await buyer.visit(to+'/edit',proposal,409);
   const check=html=>{
     assert.ok(html.includes(proposal.recipientName)&&html.includes(proposal.recipientPhone));
     assert.ok(html.includes(proposal.desiredDate.split('-').reverse().join('.')));
   };
   check(change.html);
   const old=await manager.visit(desk);
   assert.ok(!old.html.includes(proposal.recipientName));
   await buyer.visit(to+'/edit',{...change.hidden,action:'forward'});
   const proposed=await manager.visit(desk);
   check(proposed.html);
   await manager.visit(desk,{...old.hidden,action:'approve',agreed:1},409);
   assert.equal(await queued(),0);
   assert.equal((await get()).items[0].qty,8);
   const decision={revision:1,proposal:proposed.hidden.proposal,action:accept?'acceptChanges':'declineChanges'};
   assert.ok(decision.proposal);
   await colleague.visit(desk,decision,403);
   await manager.visit(desk,decision,422);
   const data={...decision,agreed:1,reason:'Клиент оставил исходный заказ'};
   await manager.visit(desk,data);
   await manager.visit(desk,data,409);
   const row=await get();
   assert.equal(row.edit_revision,accept?2:1);
   assert.equal(row.items[0].qty,accept?6:8);
   assert.equal(+row.total,accept?6000:8000);
   assert.equal(row.details.desiredDate,accept?proposal.desiredDate:fields.desiredDate);
   assert.equal((await one('SELECT done_at IS NOT NULL done FROM crm_tasks WHERE order_id=$1',id)).done,true);
   assert.equal(await queued(),0);
   const info=await buyer.visit(to);
   if(accept)check(info.html);else assert.ok(info.html.includes(data.reason));
   const page=await manager.visit(desk);
   await manager.visit(desk,{...page.hidden,action:'approve',agreed:1});
   assert.equal(await queued(),1);
 }
});

test('SHIP-03 ORD-05 AC-08-03 · привязка маршрута и единицы фасовки действуют при подтверждении',async t=>{
 const {one,manager,pid,buyer}=await setup(t);
 const zone={id:'local',name:'Рейс',warehouse:'Москва',active:true,days:[1,2,3,4,5,6,7],
   cutoff:'00:00',price:0,include:['Тула']};
 await one(`INSERT INTO settings(key,value) VALUES ('delivery_zones',$1)
   ON CONFLICT(key) DO UPDATE SET value=excluded.value`,JSON.stringify({enabled:true,zones:[zone]}));
 const path='/manager/v2-orders/create/'+buyer.uid;
 const fields={method:'delivery',city:'Тула',street:'Тестовая, 10',payment:'online',redeem:0,['qty_'+pid]:2};
 const first=await manager.visit(path);
 const preview=await manager.visit(path,{...first.hidden,...fields,action:'recalc'},200);
 const {to}=await manager.visit(path,{...preview.hidden,...fields,action:'submit'});
 const id=+to.split('/').at(-1);
 const {details}=await one('SELECT details FROM orders WHERE id=$1',id);
 assert.equal(details.zoneId,'local');
 const approve={...(await manager.visit(to)).hidden,action:'approve',agreed:1};
 await one('UPDATE sku_config SET cities=$1',{'москва':randomUUID()});
 await manager.visit(to,approve,409);
 assert.match((await manager.visit(to)).html,/маршрут/i);
 await one('UPDATE sku_config SET cities=$1',{'москва':details.warehouse});
 // Even if the SKU, pack label and retail price stay identical, a replaced
 // catalog link is not consent for another packaging unit.
 const key=randomUUID();
 await one('UPDATE products SET onec_pack=$1 WHERE id=$2',key,pid);
 await one('UPDATE sku_prices SET pack=$1 WHERE product_id=$2',key,pid);
 await manager.visit(to,approve,409);
 assert.equal(await one('SELECT FROM ut_queue WHERE order_id=$1',id),undefined);
});

test('Менеджер меняет состав сразу. Сайт пересчитывает сумму и не принимает правки оплаты и чужих заказов.',async t=>{
 const {order,manager,browser,buyer,pid,one}=await setup(t);
 const {id,desk,to,get}=await order();
 const path=desk+'/edit';
 const other=await browser('manager');
 await other.visit(path,null,403);
 assert.match((await manager.visit(desk)).html,/Изменить состав/);
 const first=await manager.visit(path),stale=await manager.visit(path);
 const initial=await get();
 await one("UPDATE users SET name='Новое имя в профиле' WHERE id=$1",buyer.uid);
 const change={['qty_'+pid]:3,redeem:1000,payment:'online',total:1};
 const recalc=await manager.visit(path,{...first.hidden,...change,action:'recalc'},200);
 await manager.visit(path,{...recalc.hidden,...change,action:'submit'});
 assert.equal((await get()).items[0].qty,3);
 assert.equal((await get()).details.recipientName,initial.details.recipientName);
 assert.equal((await get()).details.payment,'qr_cash');
 assert.equal((await get()).total,3000);
 assert.equal((await get()).status,'new');
 assert.match((await buyer.visit(to)).html,/3\s000/);
 assert.equal((await one('SELECT count(*)::int n FROM ut_queue WHERE order_id=$1',id)).n,0);
 await manager.visit(path,{...recalc.hidden,...change,action:'submit'});
 assert.equal((await get()).edit_revision,2);
 await manager.visit(path,{...stale.hidden,...change,action:'submit'},409);
 await one('UPDATE sku_prices SET cents=110000');
 assert.match((await manager.visit(path)).html,/изменилась цена упаковки/);
 await one('UPDATE sku_prices SET cents=100000');
 await one("UPDATE products SET pack='1 кг' WHERE id=$1",pid);
 await manager.visit(path,null,409);
 await one("UPDATE products SET pack='10 кг' WHERE id=$1",pid);
 const after=await manager.visit(path);
 await one("UPDATE orders SET warehouse_status='shipped' WHERE id=$1",id);
 await manager.visit(path,{...after.hidden,...change,action:'submit'},409);
 assert.equal((await get()).edit_revision,2);
});
