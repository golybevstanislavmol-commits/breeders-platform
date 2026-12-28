'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const {moscowDay}=require('../src/delivery/runs');
const ut=require('../src/services/v2/ut');
const pay=require('../src/services/v2/pay');
const {advance}=require('../src/services/v2/sandbox');

test('OPS-04 AC-09-31 · выезд до доплаты, проверка через локальные УТ и банк',async t=>{
 const {m,n,one,db,create}=await fixture(t);
 await one('INSERT INTO ut_demo_delivery(revision,enabled,actor) SELECT 1,true,id FROM users WHERE is_admin LIMIT 1');
 const step=async(id,action,rev=2,issue)=>{
   await db.query('BEGIN');
   try{
     const r=action==='bank'?await require('../src/services/v2/bankScenario').apply(db,{
       id,revision:rev,action,...await one(`SELECT a.id AS attempt,s.scenario_revision AS "scenarioRev",
         (SELECT id FROM users WHERE is_admin LIMIT 1) AS actor FROM pay_attempts a
         JOIN pay_sandbox s ON s.attempt_id=a.id WHERE order_id=$1 AND a.status='pending'`,id)
     }):await advance(db,id,action,rev);
     assert.equal(r.issue,issue,action+' · '+String(r.issue));
     assert.equal(r.ok,!issue,action);
     await db.query('COMMIT');
   }catch(e){await db.query('ROLLBACK');throw e;}
 };
 const status=id=>pay.sync(db,id,{register:false});
 async function first(payment='online',paid=true){
   const id=await create('delivery',{payment,date:moscowDay(1)});
   await one('DELETE FROM ut_state WHERE order_id=$1',id);
   await one('UPDATE ord_approval SET snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1',id);
   await step(id,'accept',1);await step(id,'ready',1);
   if(paid){
     if(payment==='online')await step(id,'bank',1);
     await step(id,'settle',1);
   }
   await step(id,'shipped',1);
   return id;
 }
 async function ride({allow=0,fee='120',payment,paid}={}){
   const id=await first(payment,paid);
   const path='/manager/v2-orders/'+id+'/ops';
   const b={action:'ride',revision:1,date:moscowDay(2),fee,allow,agreed:1,reason:'Согласовано'};
   await m.visit(path,{action:'fail',fault:'buyer',location:'Склад',reason:'Покупатель не ответил',revision:1});
   await n.visit(path,{...b,allow:1},403);
   await m.visit(path,{...b,agreed:0},422);
   await m.visit(path,b);
   await step(id,'accept');
   return id;
 }
 async function waiting(id){
   const s=await ut.state(db,id);
   assert.equal(s.shipped,false);
   assert.equal(await one("SELECT FROM v2_events WHERE order_id=$1 AND event_key=$2",id,id+':shipped:2'),undefined);
   const row=await one("SELECT packages FROM ut_sandbox WHERE order_id=$1",id);
   assert.ok(row.packages.every(p=>p.stage!=='shipped'));
 }
 await t.test('Сборка и доплата до выезда, сверенный Сбер без второго зачёта УТ',async()=>{
   const id=await ride();
   await step(id,'partial');
   assert.equal((await status(id)).canPay,false);
   await step(id,'ready');
   const before=await status(id);
   assert.equal(before.paid,85000);assert.equal(before.due,12000);assert.equal(before.canPay,true);
   await step(id,'shipped',2,'redelivery_due');
   await waiting(id);
   assert.equal((await status(id)).ticket,before.ticket);
   await step(id,'bank');
   await step(id,'shipped');
   const s=await ut.state(db,id);
   assert.equal(s.shipped,true);assert.equal(+s.paid,85000);
   await step(id,'settle');
   assert.equal((await status(id)).paid,97000);
   assert.equal((await one('SELECT count(*)::int n FROM pay_attempts WHERE order_id=$1',id)).n,2);
 });
 await t.test('Явное разрешение менеджера сохраняет долг и прежнюю ссылку',async()=>{
   const id=await ride({allow:1});
   await step(id,'ready');
   const before=await status(id);
   await step(id,'shipped');
   const after=await status(id);
   assert.equal((await ut.state(db,id)).shipped,true);
   assert.equal(after.due,12000);assert.equal(after.paid,85000);
   assert.equal(after.canPay,true);assert.equal(after.ticket,before.ticket);
 });
 await t.test('При получении учитываются подтверждённые поступления УТ',async()=>{
   const id=await ride({payment:'qr_cash'});
   await step(id,'ready');
   await step(id,'shipped',2,'redelivery_due');await waiting(id);
   const original=(await one('SELECT payments FROM ut_sandbox WHERE order_id=$1',id)).payments[0];
   await step(id,'settle');await step(id,'shipped');
   const {payments}=await one('SELECT payments FROM ut_sandbox WHERE order_id=$1',id);
   assert.deepEqual(payments[0],original);
   assert.deepEqual(payments.map(r=>r.paid),[85000,12000]);
   assert.equal((await ut.state(db,id)).shipped,true);
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
 });
 await t.test('Отмена подтверждения оплаты в имитаторе УТ до выезда возвращает блокировку',async()=>{
   const id=await ride({payment:'qr_cash'});
   await step(id,'ready');await step(id,'settle');
   await one("UPDATE ut_sandbox SET payments='[]' WHERE order_id=$1",id);
   await step(id,'shipped',2,'redelivery_due');await waiting(id);
 });
 await t.test('Неясный ответ банка не разрешает выезд и повторный платёж',async()=>{
   const id=await ride();
   await step(id,'ready');
   await one(`UPDATE pay_sandbox s SET status='unknown' FROM pay_attempts a
     WHERE a.order_id=$1 AND a.id=s.attempt_id AND a.revision=2`,id);
   await step(id,'shipped',2,'redelivery_review');
   await waiting(id);
   const order=await status(id);
   assert.equal(order.state,'review');assert.equal(order.canPay,false);
 });
 await t.test('Выезд, согласованный до добавления суммы выезда в снимок, проверяют по журналу',async()=>{
   const id=await ride();
   await one("UPDATE orders SET details=details-'redeliveryCents' WHERE id=$1",id);
   await one("UPDATE ord_approval SET snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1",id);
   await step(id,'ready');await step(id,'shipped',2,'redelivery_due');
   await waiting(id);
 });
 await t.test('У старого выезда не сохранилась цена. Бесплатный выезд не предполагаем',async()=>{
   const id=await ride();
   await one("UPDATE orders SET details=details-'redeliveryCents' WHERE id=$1",id);
   await one("UPDATE ord_approval SET snapshot=(SELECT to_jsonb(o) FROM orders o WHERE id=$1) WHERE order_id=$1",id);
   await one("UPDATE crm_events SET details=details-'rate' WHERE order_id=$1 AND action='ops_ride'",id);
   await step(id,'ready');
   await step(id,'shipped',2,'redelivery_review');
   await waiting(id);
 });
 await t.test('Несогласованное обнуление стоимости не меняет расходник',async()=>{
   const id=await ride();
   await step(id,'ready');
   await one("UPDATE orders SET details=jsonb_set(details,'{redeliveryCents}','0') WHERE id=$1",id);
   await step(id,'shipped',2,'redelivery_review');
   await waiting(id);
 });
 await t.test('Изменение разрешения вне подтверждённой версии не открывает выезд',async()=>{
   const id=await ride();
   await step(id,'ready');
   await one("UPDATE orders SET details=jsonb_set(details,'{allowBeforePayment}','true') WHERE id=$1",id);
   await step(id,'shipped',2,'redelivery_review');
   await waiting(id);
 });
 await t.test('При правке получателя сохраняется ожидание доплаты, после перехода на самовывоз оно не блокирует выдачу',async()=>{
   const id=await ride({paid:false});
   const path='/manager/v2-orders/'+id+'/ops';
   const form={agreed:1,recipient:'me',reason:'Позвонили покупателю'};
   await m.visit(path,{...form,action:'receiver',revision:2,allow:1});
   await step(id,'accept',3);await step(id,'ready',3);
   await step(id,'shipped',3,'redelivery_due');
   await m.visit(path,{...form,action:'pickup',revision:3,point:'TEST-MSK',date:moscowDay(3),fee:'0'});
   await step(id,'accept',4);await step(id,'ready',4);
   assert.equal((await status(id)).due,80000);
   await step(id,'shipped',4);
   assert.equal((await ut.state(db,id)).shipped,true);
 });
 await t.test('OPS-05 · выезд был до согласования повторной доставки. Сохраняем согласованную плату при самовывозе',async()=>{
   const id=await ride({payment:'qr_cash'});
   await waiting(id);
   const path='/manager/v2-orders/'+id;
   const pickup={action:'pickup',agreed:1,recipient:'previous',reason:'Выезд согласован',
     revision:2,point:'TEST-MSK',date:moscowDay(2)};
   assert.match(await m.visit(path),/Оставить за прежний выезд/);
   await m.visit(path+'/ops',pickup,422);
   await m.visit(path+'/ops',{...pickup,fee:'30'});
   const row=await one('SELECT total,details FROM orders WHERE id=$1',id);
   assert.equal(row.details.pickupTripCents,3000);
   assert.equal(+row.total,830);
   await step(id,'accept',3);
   assert.match(await m.visit(path),/Переплата · 20 ₽/);
 });
 await t.test('OPS-05 AC-09-34 AC-09-35 AC-09-36 · согласованная часть платы, прежний получатель и переплата',async()=>{
   const id=await first('qr_cash');
   const path='/manager/v2-orders/'+id+'/ops';
   const original=await one('SELECT details FROM orders WHERE id=$1',id);
   const change={action:'pickup',recipient:'previous',agreed:1,revision:1,fee:'200',point:'TEST-MSK',date:moscowDay(1)};
   await m.visit(path,change,422);
   const body={...change,fee:'200',reason:'Согласовано с покупателем'};
   await m.visit(path,{...body,fee:'600'},422);
   await m.visit(path,{...body,fee:'20',date:'2020-01-01'},422);
   await m.visit(path,{...body,fee:'20',recipient:'previous',phone:'+79000000000'});
   const now=await one('SELECT total,details FROM orders WHERE id=$1',id);
   assert.equal(Number(now.total),820);
   assert.equal(now.details.recipientPhone,original.details.recipientPhone);
   assert.equal(now.details.recipientScope,'deliveryOnly');
   await step(id,'accept',2);
   const card=await m.visit('/manager/v2-orders/'+id);
   assert.match(card,/Согласованная плата за выезд/);
   assert.match(card,/Переплата · 30 ₽/);
   assert.match(card,/Заказ изменён на сайте/);
   assert.match(card,/Подтверждено в 1С/);
   assert.doesNotMatch(card,/Можно забирать/);
   await step(id,'ready',2);
   assert.match(await m.visit('/manager/v2-orders/'+id),/Можно забирать/);
 });
 await t.test('Первый платный и повторный бесплатный выезды не требуют доплаты',async()=>{
   const id=await ride({fee:'0',paid:false});
   await step(id,'shipped');
   assert.equal((await ut.state(db,id)).shipped,true);
   assert.equal((await status(id)).due,85000);
 });
});
