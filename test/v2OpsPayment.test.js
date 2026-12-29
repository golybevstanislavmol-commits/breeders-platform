'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const sandbox=require('../src/services/v2/sandbox');
const ut=require('../src/services/v2/ut');

test('V2 · согласование способа оплаты в изолированной базе',async t=>{
 const {db,m,n,a,one,create}=await fixture(t);
 const url=id=>'/manager/v2-orders/'+id;
 const version=page=>page.match(/name="paymentVersion" value="([a-f0-9]{64})"/)?.[1];
 const form=async id=>({action:'payment',payment:'online',paymentVersion:version(await m.visit(url(id))),
   revision:1,agreed:1,reason:'Покупатель подтвердил новый способ'});
 const submit=(id,b,status=409,user=m)=>user.visit(url(id)+'/ops',b,status);
 const order=id=>one('SELECT * FROM orders WHERE id=$1',id);
 async function accepted(overrides={}){
  const id=await create('pickup',{payment:'qr_cash',paymentLabel:'При выдаче',paymentForm:'',collectMoney:true,comment:'Просьба позвонить',...overrides});
  await one('UPDATE crm_order_work SET taken_at=now(),taken_by=$2 WHERE order_id=$1',id,m.id);
  await one('UPDATE ord_approval SET snapshot=to_jsonb(o) FROM orders o WHERE o.id=$1 AND order_id=o.id',id);
  await one('DELETE FROM ut_state WHERE order_id=$1',id);
  assert.equal((await sandbox.advance(db,id,'accept',1)).ok,true);
  return id;
 }
 await t.test('Подтверждение, повторная сверка счёта, защита от гонок и старых форм',async()=>{
   const id=await accepted(),b=await form(id),prior=await order(id),s=await ut.state(db,id);
   assert.ok(b.paymentVersion);
   await submit(id,{...b,agreed:0},422);
   await submit(id,{...b,payment:'unknown'},422);
   await submit(id,{...b,amount:100},422);
   await submit(id,b,403,n);
   await submit(id,b,403,a);
   assert.doesNotMatch(await a.visit('/app/orders/'+id),/name="paymentVersion"/);
   await one('UPDATE ship_rules SET revision=revision+1');
   await submit(id,b);
   const fresh=await form(id);
   await submit(id,fresh,303);
   await submit(id,fresh);
   const updated=await order(id),after=await ut.state(db,id);
   assert.equal(updated.edit_revision,2);
   assert.equal(updated.details.payment,'online');
   assert.equal(updated.details.collectMoney,false);
   assert.equal(updated.details.comment,prior.details.comment);
   assert.deepEqual(updated.items,prior.items);
   assert.equal(updated.total,prior.total);
   assert.equal(updated.points_used,prior.points_used);
   assert.equal(after.revision,2);
   assert.deepEqual(after.last_snapshot.paymentInstruction,{method:'online',onReceipt:false,label:updated.details.paymentLabel});
   assert.match(await a.visit('/app/orders/'+id),/Способ оплаты[^]*При выдаче[^]*Оплата по ссылке/);
   assert.equal(after.ref,s.ref);
   assert.equal(after.bill,s.bill);
   assert.equal(after.bill_total,s.bill_total);
   const bill=(await one('SELECT bills FROM ut_sandbox WHERE order_id=$1',id)).bills[0];
   assert.deepEqual(bill.paymentInstruction,after.last_snapshot.paymentInstruction);
   assert.equal(bill.payment,updated.details.paymentForm);
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
   const audit=await one("SELECT actor,details FROM crm_events WHERE order_id=$1 AND action='ops_payment'",id);
   assert.equal(audit.actor,m.id);
   assert.equal(audit.details.from,'qr_cash');
   assert.equal(audit.details.to,'online');
 });
 await t.test('Частичная оплата, замена счёта и начало сборки останавливают смену',async()=>{
   const id=await accepted(),b=await form(id),s=await ut.state(db,id);
   assert.ok(b.paymentVersion);
   const snapshot=await one('SELECT bills FROM ut_sandbox WHERE order_id=$1',id);
   await one("UPDATE ut_sandbox SET bills=jsonb_set(bills,'{0,payment}',to_jsonb('other'::text)) WHERE order_id=$1",id);
   await submit(id,b);
   assert.equal(version(await m.visit(url(id))),undefined);
   await one('UPDATE ut_sandbox SET bills=$2 WHERE order_id=$1',id,JSON.stringify(snapshot.bills));
   await one("UPDATE ut_sandbox SET bills=jsonb_set(bills,'{0,total}','100') WHERE order_id=$1",id);
   await submit(id,b);
   await one("UPDATE ut_sandbox SET bills=jsonb_set(bills,'{0,total}',to_jsonb($2::bigint)),payments=$3 WHERE order_id=$1",id,s.bill_total,
     JSON.stringify([{posted:true,orderRef:s.ref,ref:'TEST-CASH-'+id,paid:10000,method:'cash'}]));
   await submit(id,b);
   assert.equal((await ut.reconcile(db,id,ut.simulation)).ok,true);
   const page=await m.visit(url(id));
   assert.match(page,/Частичная оплата по данным 1С.*Остаток/);
   assert.equal(version(page),undefined);
   await submit(id,b);
   const other=await accepted(),input=await form(other);
   assert.equal((await sandbox.advance(db,other,'partial',1)).ok,true);
   await submit(other,input);
   assert.equal((await order(other)).edit_revision,1);
   assert.equal((await order(id)).edit_revision,1);
 });
 await t.test('Указание курьеру использует только подтверждённый остаток',async()=>{
   const id=await accepted({method:'delivery',point:null}),s=await ut.state(db,id);
   assert.match(await m.visit(url(id)),/К получению курьером · 800/);
   await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,
     JSON.stringify([{posted:true,orderRef:s.ref,ref:'TEST-CASH-'+id,paid:10000,method:'cash'}]));
   assert.match(await m.visit(url(id)),/До сверки оплаты деньги не принимать/);
   assert.equal((await ut.reconcile(db,id,ut.simulation)).ok,true);
   assert.match(await m.visit(url(id)),/К получению курьером · 700/);
   const other=await accepted({method:'delivery',point:null});
   await submit(other,await form(other),303);
   const page=await m.visit(url(other));
   assert.match(page,/Курьеру не принимать оплату/);
   assert.doesNotMatch(page,/К получению курьером/);
 });
 await t.test('Даже закрытая попытка банка запрещает смену',async()=>{
   const id=await accepted({payment:'online',collectMoney:false}),b=await form(id);
   assert.ok(b.paymentVersion);
   await one(`INSERT INTO pay_attempts(order_id,revision,merchant_number,status,amount,until_at,created_at)
     VALUES($1,1,'TEST-CLOSED','closed',80000,now(),now())`,id);
   await submit(id,{...b,payment:'qr_cash'});
   assert.match(await m.visit(url(id)),/Банковская оплата уже запускалась/);
 });
 await t.test('Старая операционная очередь, карточки и обмен не получают заказ V2',async()=>{
   const id=await accepted(),D=require('../src/deskData'),queue=require('../src/onec/queue');
   const o=await order(id);
   assert.match(require('../src/orderFlow').editBlock(o),/V2/);
   assert.equal(require('../src/payments/orderBill').eligible(o),false);
   assert.equal(await require('../src/payments/orderLinks').panel(db,o),null);
   assert.deepEqual(await D.orderChats(db,id),[]);
   await assert.rejects(queue.plan(db,id,{}));
   await assert.rejects(queue.locked(db,id));
   await assert.rejects(D.order(db,{is_admin:true},id),e=>e.status===404);
   await m.visit('/manager/orders/'+id,null,403);
   await m.visit('/manager/orders/'+id+'/edit',null,403);
   await n.signInAsAdmin();
   const token=(await n.visit('/admin/desk/new')).match(/(?:name="token"\s+value|data-token)="([^"]+)"/)[1];
   const desk='/admin/desk/'+id;
   await n.visit(desk,null,404);
   await n.visit(desk+'/status',{token,status:'cancelled'},404);
   await n.visit(desk+'/payment-method',{token,version:'old',payment:'online'},404);
   await n.visit(desk+'/delivery-point',{token,version:'a'.repeat(64),point:'b'.repeat(64)},404);
   assert.deepEqual(await order(id),o);
 });
});
