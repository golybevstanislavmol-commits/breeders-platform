'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase}=require('./v2PurchaseFixture');
const sandbox=require('../src/services/v2/sandbox');
const msg=require('../src/services/v2/msg');

test('UT, PAY, MSG · одна ревизия заказа, разные моменты сверки',async t=>{
 const {one,admin,manager,browser,run}=await purchase(t);
 const buyer=await browser('owner');
 await one('UPDATE users SET tg_chat_id=530045 WHERE id=$1',buyer.uid);
 const {id:pid}=await one(`INSERT INTO products(brand,name,sku,pack,price,in_stock,stock)
   VALUES ('Марка','Корм','PROBE','1 кг',1000,true,20) RETURNING id`);
 await one('INSERT INTO iam_owner_prices(product_id,price) VALUES($1,1000)',pid);
 const notices=(at=new Date(),send)=>run(db=>msg.processQueue(db,{at,send}));
 async function order(){
   const checkout='/manager/v2-orders/create/'+buyer.uid;
   const fields={...(await manager.visit(checkout)).hidden,method:'pickup',point:'TEST-MSK',
     payment:'online',redeem:0,['qty_'+pid]:2};
   const preview=await manager.visit(checkout,{...fields,action:'recalc'},200);
   const result=await manager.visit(checkout,{...fields,...preview.hidden,action:'confirm'});
   const id=+result.to.split('/').at(-1);
   const act=(action,status)=>admin.visit('/admin/exchange',{id,revision:1,action},status);
   await act('accept');
   await act('ready');
   const row=await one('SELECT ticket,id FROM pay_attempts WHERE order_id=$1',id);
   const bank=status=>one('UPDATE pay_sandbox SET status=$1 WHERE attempt_id=$2',status,row.id);
   const sent=kind=>one('SELECT status,attempts FROM msg_outbox WHERE order_id=$1 AND kind=$2',id,kind);
   return {id,act,ticket:row.ticket,bank,sent};
 }
 await t.test('UT · старую версию не подхватывают ни форма, ни фон, у администратора есть контроль перехода',async()=>{
   const {id,act,bank,ticket}=await order();
   await bank('paid');
   await one("UPDATE orders SET details=details-'version' WHERE id=$1",id);
   const page=(await admin.visit('/admin/exchange')).html;
   assert.equal(page.includes('id="order-'+id+'"'),false);
   assert.match(page,/href="\/admin\/cut">Контроль перехода/);
   await act('refresh',409);
   await admin.visit('/admin/exchange',{id,revision:1,action:'simulatePrice',incidentRev:0},409);
   await buyer.visit('/p/'+id+'/extend',{},404);
   await buyer.visit('/p/'+id+'/sandbox/'+ticket,null,303);
   await run(sandbox.tick);
   await notices();
   const r=await one('SELECT status FROM pay_attempts WHERE order_id=$1',id);
   assert.equal(r.status,'pending');
   assert.equal(await one('SELECT FROM msg_outbox WHERE order_id=$1',id),undefined);
 });
 await t.test('UT-06 OPS-04 · выезд по покинувшей склад части, чужой или удалённый документ не подходит',async()=>{
   const {id}=await order();
   const {packages:[first]}=await one('SELECT packages FROM ut_sandbox WHERE order_id=$1',id);
   const shipped={...first,stage:'shipped',qty:1};
   const seen=()=>one("SELECT FROM v2_events WHERE order_id=$1 AND kind='shipment_seen'",id);
   async function check(rows){
     await one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',id,JSON.stringify(rows));
     await run(db=>require('../src/services/v2/ut').reconcile(db,id,require('../src/services/v2/ut').simulation));
   }
   for(const patch of [{DeletionMark:true},{reversed:true},{revision:2},{warehouse:'FOREIGN'},{id:pid+1},{kitId:100,sku:'UNKNOWN'}]){
     await check([{...shipped,...patch}]);
     assert.equal(await seen(),undefined);
   }
   await check([shipped]);
   assert.ok(await seen());
   assert.equal((await one('SELECT shipped FROM ut_state WHERE order_id=$1',id)).shipped,false);
   await check([]);
   assert.ok(await seen());
 });
 await t.test('HOME-01 PAY-02 · старые предложения забрать и оплатить скрыты до новой сверки',async()=>{
   const {id,bank}=await order();
   const panel=async()=> (await buyer.visit('/app/home')).html.split('Заказ № '+id+'\n').at(-1).split('</p>')[0];
   assert.match(await panel(),/Можно забирать/);
   assert.match(await panel(),/Оплатить/);
   await bank('paid');
   assert.doesNotMatch(await panel(),/Оплатить/);
   await one("UPDATE ut_sandbox SET packages='[]' WHERE order_id=$1",id);
   assert.doesNotMatch(await panel(),/Можно забирать|Оплатить/);
   assert.doesNotMatch((await buyer.visit('/app/shop')).html,new RegExp('href="/p/'+id+'"'));
 });
 await t.test('UT · старая складская форма не откатывает полную сборку и отгрузку',async()=>{
   const {id,act}=await order();
   await act('partial',409);
   await act('shipped');
   await act('ready',409);
   await act('partial',409);
   const row=await one('SELECT ready,shipped,covered FROM ut_state WHERE order_id=$1',id);
   assert.deepEqual(row,{ready:false,shipped:true,covered:true});
   const html=(await admin.visit('/admin/exchange')).html.split('id="order-'+id+'"')[1].split('<section class="panel ex-order"')[0];
   assert.doesNotMatch(html,/value="(partial|ready)"/);
 });
 await t.test('PAY · после отзыва ордера устаревшая вкладка не отправляет в банк до фоновой сверки',async()=>{
   const {id,ticket}=await order();
   const path='/p/'+id+'/sandbox/'+ticket;
   assert.equal((await buyer.visit('/pay/confirm',{number:id,ticket})).to,path);
   await one("UPDATE ut_sandbox SET packages='[]' WHERE order_id=$1",id);
   await buyer.visit('/pay/confirm',{number:id,ticket},409);
   assert.equal((await buyer.visit(path,null,303)).to,'/p/'+id);
   assert.doesNotMatch((await buyer.visit('/p/'+id)).html,/action="\/pay\/confirm"/);
 });
 await t.test('UT MSG · карточка и очередь ждут нового подтверждения после отзыва ордера',async()=>{
   const {id,sent}=await order();
   const path='/app/orders/'+id;
   const row=await one('SELECT packages FROM ut_sandbox WHERE order_id=$1',id);
   await one("UPDATE ut_sandbox SET packages='[]' WHERE order_id=$1",id);
   const before=(await buyer.visit(path)).html;
   assert.doesNotMatch(before,/Можно забирать|Состав собран/);
   assert.match(before,/Уточняем готовность/);
   await notices();
   assert.equal(await sent('ready'),undefined);
   await one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',id,JSON.stringify(row.packages));
   await run(sandbox.tick);
   await notices();
   assert.deepEqual(await sent('ready'),{status:'sent',attempts:1});
   assert.match((await buyer.visit(path)).html,/Можно забирать/);
 });
 await t.test('PAY-03 AC-61-04 · три сбоя склада за один период, восстановление и новый сбой',async()=>{
   const {id,ticket}=await order();
   const original=await one('SELECT packages FROM ut_sandbox WHERE order_id=$1',id);
   const path='/p/'+id;
   const queue=()=>one("SELECT count(*)::int n FROM v2_events WHERE kind='shipment_warning' AND order_id=$1",id);
   const set=packages=>one('UPDATE ut_sandbox SET packages=$2 WHERE order_id=$1',id,JSON.stringify(packages));
   const warning=async()=> (await admin.visit('/admin/exchange')).html.includes('Не удалось подтвердить отгрузку 3 раза подряд');
   for(let cycle=0;cycle<2;cycle++){
     await set(cycle?[{error:'повреждённая строка'}]:{error:'некорректный ответ склада'});
     await run(sandbox.tick);
     await run(sandbox.tick);
     assert.equal((await queue()).n,cycle);
     assert.equal(await warning(),false);
     await run(sandbox.tick);
     await run(sandbox.tick);
     assert.equal((await queue()).n,cycle+1);
     assert.equal(await warning(),true);
     assert.equal((await buyer.visit(path)).hidden.ticket,undefined);
     assert.deepEqual(await one('SELECT status,ticket FROM pay_attempts WHERE order_id=$1',id),{ticket,status:'pending'});
     await set(original.packages);
     await run(sandbox.tick);
     assert.equal(await warning(),false);
     assert.equal((await buyer.visit(path)).hidden.ticket,ticket);
   }
   assert.equal(await one("SELECT FROM msg_outbox WHERE order_id=$1 AND kind LIKE 'shipment%'",id),undefined);
 });
 await t.test('PAY · одобренный состав изменился без новой ревизии',async()=>{
   const {id,ticket}=await order();
   await one("UPDATE orders SET items=jsonb_set(items,'{0,sku}','\"CHANGED\"') WHERE id=$1",id);
   await buyer.visit('/pay/confirm',{number:id,ticket},409);
 });
 await t.test('PAY · продление не заменяет первичную выдачу, после двух сроков нужен менеджер',async()=>{
   const {id,act}=await order();
   await one("UPDATE pay_sandbox SET status='closed' WHERE attempt_id IN(SELECT id FROM pay_attempts WHERE order_id=$1)",id);
   const path='/p/'+id+'/extend';
   const attempts=async()=> (await one('SELECT count(*)::int n FROM pay_attempts WHERE order_id=$1',id)).n;
   await buyer.visit(path,{});
   assert.equal(await attempts(),1);
   await act('refresh');
   assert.equal(await attempts(),2);
   const expire=()=>one("UPDATE pay_attempts SET until_at=now()-interval '1 minute' WHERE order_id=$1 AND status='pending'",id);
   await expire();
   await buyer.visit(path,{});
   assert.equal(await attempts(),3);
   await expire();
   await buyer.visit(path,{});
   assert.equal(await attempts(),3);
   const card=(await buyer.visit('/app/orders/'+id)).html;
   assert.match(card,/href="\/help">Обсудить продление с менеджером<\/a>/);
   assert.doesNotMatch(card,/Продлить оплату|action="\/pay\/confirm"/);
 });
 await t.test('UT PAY MSG · поступление в 1С до фоновой сверки блокирует старую ссылку и приглашение оплатить',async()=>{
   const {id,ticket,sent}=await order();
   const movement={ref:'cash-'+id,method:'cash',posted:true,paid:200000,orderRef:'TEST-UT-'+id};
   await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,JSON.stringify([movement]));
   await notices();
   assert.notEqual((await sent('payment_ready'))?.status,'sent');
   await buyer.visit('/pay/confirm',{number:id,ticket},[303,409]).then(r=>assert.ok(!r.to||r.to==='/p/'+id));
   await run(sandbox.tick);
   await notices();
   assert.deepEqual(await sent('received'),{status:'sent',attempts:1});
   assert.equal((await one('SELECT status FROM pay_attempts WHERE order_id=$1',id)).status,'closed');
 });
 await t.test('MSG · если при первом разборе банк не отвечает, той же ссылке дают дождаться сверки',async()=>{
   const {bank,sent}=await order();
   await bank('unknown');
   await notices();
   assert.equal(await sent('payment_ready'),undefined);
   await bank('pending');
   await run(sandbox.tick);
   await notices();
   await notices();
   assert.deepEqual(await sent('payment_ready'),{status:'sent',attempts:1});
 });
 await t.test('MSG · при временной неопределённости банка молчат, затем доставляют ту же попытку один раз',async()=>{
   const {bank,sent}=await order();
   const at=new Date();
   await notices(at,async r=>r.kind==='payment_ready'?'temporary':'sent');
   await bank('unknown');
   await notices(new Date(+at+310000));
   assert.deepEqual(await sent('payment_ready'),{status:'queued',attempts:1});
   await bank('pending');
   await run(sandbox.tick);
   await notices(new Date(+at+320000));
   assert.deepEqual(await sent('payment_ready'),{status:'sent',attempts:2});
 });
});
