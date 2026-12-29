'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./v2DeptFixture');
const sandbox=require('../src/services/v2/sandbox');
const ut=require('../src/services/v2/ut');
const pay=require('../src/services/v2/pay');

test('V2 · согласование способа оплаты в изолированной базе',async t=>{
 const {db,m,n,a,l,one,create}=await fixture(t);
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
 await t.test('При смене счёта, появлении оплаты или начале сборки прежнее согласование недействительно',async()=>{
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
   assert.ok(version(page));
   assert.notEqual(version(page),b.paymentVersion);
   await submit(id,b);
   const other=await accepted(),input=await form(other);
   assert.equal((await sandbox.advance(db,other,'partial',1)).ok,true);
   await submit(other,input);
   // A later correction clearing packages must not re-open payment editing.
   await one("UPDATE ut_sandbox SET packages='[]' WHERE order_id=$1",other);
   assert.ok((await ut.reconcile(db,other,ut.simulation)).ok);
   await submit(other,input);
   assert.equal(version(await m.visit(url(other))),undefined);
   assert.equal((await order(other)).edit_revision,1);
   assert.equal((await order(id)).edit_revision,1);
 });
 const delivery={method:'delivery',point:null};
 const remote=id=>one('SELECT * FROM ut_sandbox WHERE order_id=$1',id);
 const cash=(id,s,paid=10000)=>({posted:true,orderRef:s.ref,ref:'CASH-'+id,paid,method:'cash'});
 const receipts=async(id,rows)=>{
   await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,JSON.stringify(rows));
   return ut.reconcile(db,id,ut.simulation);
 };
 await t.test('Наличные и перевод зачтены один раз, ссылка только на остаток, счёт на полную сумму',async()=>{
   const id=await accepted(delivery),s=await ut.state(db,id),original=await remote(id);
   const qr={...cash(id,s,15000),ref:'QR-'+id,method:'transfer',bill:s.bill,code:original.bills[0].code,
     purpose:'Оплата по заказу клиента №'+s.number};
   const rows=[cash(id,s),qr];
   assert.ok((await receipts(id,rows)).ok);
   const b=await form(id);
   assert.ok(b.paymentVersion);
   const page=await m.visit(url(id));
   assert.match(page.replace(/<[^>]*>/g,''),/Частичная оплата по данным 1С · 250.*Остаток · 550/);
   assert.match(page,/К получению курьером · 550/);
   await submit(id,b,303);
   await submit(id,b);
   const changed=await remote(id);
   assert.deepEqual(changed.payments,rows);
   assert.equal(changed.documents[0].ref,s.ref);
   assert.equal(changed.bills[0].ref,s.bill);
   assert.equal(changed.bills[0].total,80000);
   assert.equal(changed.bills[0].paymentInstruction.onReceipt,false);
   assert.match(await m.visit(url(id)),/Курьеру не принимать оплату/);
   const audit=await one("SELECT details FROM crm_events WHERE order_id=$1 AND action='ops_payment'",id);
   assert.equal(audit.details.amount,55000);
   assert.equal(audit.details.paid,25000);
   assert.equal(audit.details.total,80000);
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
   assert.ok((await sandbox.advance(db,id,'ready',2)).ok);
   const pending=await pay.sync(db,id);
   assert.equal(pending.due,55000);
   assert.equal(pending.canPay,true);
   await pay.sync(db,id);
   const [attempt,...more]=(await db.query('SELECT * FROM pay_attempts WHERE order_id=$1',[id])).rows;
   assert.equal(Number(attempt.amount),55000);
   assert.equal(more.length,0);
   await one("UPDATE pay_sandbox SET status='paid' WHERE attempt_id=$1",attempt.id);
   assert.equal((await pay.sync(db,id)).paid,80000);
   for(let n=0;n<2;n++)assert.ok((await sandbox.advance(db,id,'settle',2)).ok);
   const done=await pay.sync(db,id);
   assert.deepEqual([done.paid,done.due,done.canPay],[80000,0,false]);
   assert.equal((await remote(id)).payments.length,3);
   assert.equal((await one('SELECT count(*)::int n FROM pay_attempts WHERE order_id=$1',id)).n,1);
 });
 await t.test('При переходе на оплату при выдаче курьер принимает ровно остаток',async()=>{
   const id=await accepted({...delivery,payment:'online',paymentLabel:'Ссылка',collectMoney:false}),s=await ut.state(db,id);
   assert.ok((await receipts(id,[cash(id,s,15125)])).ok);
   const b=await form(id);
   assert.ok(b.paymentVersion);
   await submit(id,{...b,payment:'qr_cash'},303);
   assert.match(await m.visit(url(id)),/К получению курьером · 648,75/);
   const bill=(await remote(id)).bills[0];
   assert.equal(bill.total,80000);
   assert.equal(bill.paymentInstruction.onReceipt,true);
   assert.ok((await sandbox.advance(db,id,'settle',2)).ok);
   assert.deepEqual((await remote(id)).payments.map(x=>x.paid),[15125,64875]);
   assert.match(await m.visit(url(id)),/Оплачено. Курьеру не принимать оплату/);
   assert.equal((await sandbox.advance(db,id,'settle',2)).ok,false);
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
 });
 const customer=id=>a.visit('/app/orders/'+id);
 const visible=page=>page.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
 await t.test('Внесённые деньги отделены от остатка при выдаче, после сборки и после полного расчёта',async()=>{
   const id=await accepted(delivery),s=await ut.state(db,id);
   const due=/Зачтено · 151,25 ₽ Осталось оплатить · 648,75 ₽/;
   const before=visible(await customer(id));
   assert.doesNotMatch(before,/При выдаче · 0 ₽/);
   assert.match(before,/Осталось оплатить · 800 ₽/);
   assert.ok((await receipts(id,[cash(id,s,15125)])).ok);
   const partial=visible(await customer(id));
   assert.match(partial,due);
   assert.doesNotMatch(partial,/При выдаче · 151,25|Сменить способ оплаты|К получению курьером|по данным 1С/);
   assert.ok((await sandbox.advance(db,id,'ready',1)).ok);
   const ready=await m.visit(url(id));
   assert.equal(version(ready),undefined);
   assert.match(visible(ready),due);
   assert.match(ready,/К получению курьером · 648,75 ₽/);
   assert.ok((await sandbox.advance(db,id,'settle',1)).ok);
   for(const page of [await customer(id),await m.visit(url(id))]){
     assert.match(visible(page),/Оплачено · 800 ₽/);
     assert.doesNotMatch(page,/Осталось оплатить|К получению курьером|name="paymentVersion"/);
   }
   assert.match(await customer(id),/Повторно платить не нужно/);
   assert.match(await m.visit(url(id)),/Оплачено. Курьеру не принимать оплату/);
 });
 await t.test('После смены на ссылку видно зачёт до готовности и после открытия банка',async()=>{
   const id=await accepted(delivery),s=await ut.state(db,id);
   assert.ok((await receipts(id,[cash(id,s,15125)])).ok);
   await submit(id,await form(id),303);
   const due=/Зачтено · 151,25 ₽ Осталось оплатить · 648,75 ₽/;
   assert.match(visible(await customer(id)),due);
   await one('UPDATE ut_state SET revision=1 WHERE order_id=$1',id);
   const oldBill=await customer(id);
   assert.match(oldBill,/Не платите повторно/);
   assert.doesNotMatch(oldBill,/Зачтено ·|Осталось оплатить|name="ticket"/);
   await one('UPDATE ut_state SET revision=2 WHERE order_id=$1',id);
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
   assert.ok((await sandbox.advance(db,id,'ready',2)).ok);
   assert.equal((await pay.sync(db,id)).due,64875);
   const page=visible(await customer(id));
   assert.match(page,due);
   assert.match(page,/Доплатить 648,75 ₽/);
   assert.doesNotMatch(page,/Ожидает оплаты · 151,25|Заказ согласовывается · 151,25/);
 });
 await t.test('До сверки и при сторно старая сумма не становится новым требованием к оплате',async()=>{
   const id=await accepted(delivery),s=await ut.state(db,id),first=cash(id,s,15125);
   assert.ok((await receipts(id,[first])).ok);
   const review=async()=>{
     const buyer=await customer(id),staff=await m.visit(url(id));
     assert.match(buyer,/Не платите повторно/);
     assert.match(staff,/До сверки оплаты деньги не принимать/);
     for(const page of [buyer,staff])
       assert.doesNotMatch(page,/Осталось оплатить|К получению курьером|Зачтено ·|name="paymentVersion"/);
   };
   await one("UPDATE ut_sandbox SET payments='[]' WHERE order_id=$1",id);
   await review();
   await receipts(id,[{...first,posted:false}]);
   await review();
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
 });
 await t.test('Новый платёж до подтверждения требует заново согласовать остаток',async()=>{
   const id=await accepted(delivery),s=await ut.state(db,id),first=cash(id,s);
   assert.ok((await receipts(id,[first])).ok);
   const b=await form(id);
   assert.ok(b.paymentVersion);
   assert.ok((await receipts(id,[first,{...first,ref:'ADD-'+id,paid:1000}])).ok);
   await submit(id,b);
   assert.equal((await order(id)).edit_revision,1);
   assert.match(await m.visit(url(id)),/К получению курьером · 690/);
   assert.notEqual((await form(id)).paymentVersion,b.paymentVersion);
 });
 await t.test('Сторно или подмена исходного платежа после смены не открывает оплату полной суммы',async()=>{
   for(const kind of ['withdraw','replace','amount']){
     const id=await accepted(delivery),s=await ut.state(db,id),r=cash(id,s);
     assert.ok((await receipts(id,[r])).ok);
     await submit(id,await form(id),303);
     const row=kind==='withdraw'?{...r,posted:false}:kind==='replace'?{...r,ref:'NEW-'+id}:{...r,paid:r.paid-1};
     assert.equal((await receipts(id,[row])).issue,'settlement');
     assert.equal((await sandbox.advance(db,id,'ready',2)).ok,false);
     assert.equal((await pay.sync(db,id)).canPay,false);
     assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
   }
 });
 await t.test('Сомнительные подтверждения, возврат, платёж сверх суммы и чужая привязка требуют сверки',async()=>{
   for(const mode of ['duplicate','terminal','reversed','history','unknown','dispute','otherBill','full','extra','refund','bank']){
     const id=await accepted(delivery),s=await ut.state(db,id),row=cash(id,s);
     if(mode==='terminal')Object.assign(row,{method:'card',bankId:'POS-'+id});
     if(mode==='otherBill')row.bill='foreign';
     if(mode==='full'||mode==='extra')row.paid=mode==='full'?80000:80001;
     if(mode==='reversed')row.posted=false;
     if(mode==='unknown')row.reversed=true;
     if(mode==='dispute')row.disputed=true;
     await receipts(id,mode==='duplicate'?[row,row]:[row]);
     if(mode==='history')await one('INSERT INTO ut_payment_keys(order_id,payment_key) VALUES($1,$2)',id,'ref:OLD-'+id);
     if(mode==='refund')await ut.event(db,id,'refund',id,{amount:100});
     if(mode==='bank')await one(`INSERT INTO pay_attempts(order_id,revision,merchant_number,status,amount,until_at,created_at)
        VALUES($1,1,'BANK-REVIEW','review',70000,now(),now())`,id);
     assert.equal(version(await m.visit(url(id))),undefined,mode);
     await submit(id,{...await form(id),paymentVersion:'previous'});
     assert.equal((await order(id)).edit_revision,1);
   }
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
 await t.test('Тестовый перевод из обмена · сумма, права, двойной клик, запрет после сборки и банка',async()=>{
   await l.signInAsAdmin();
   const path='/admin/exchange';
   const paymentForm=async id=>{
     const card=(await l.visit(path)).split('id="order-'+id+'"')[1].split('</section>')[0];
     const paymentSeq=card.match(/name="paymentSeq" value="(\d+)"/)?.[1];
     if(!paymentSeq)return;
     assert.match(card,/Ожидает сборки/);
     assert.match(card,/Внести частичную оплату/);
     return {id,revision:1,paymentSeq,action:'partialPayment',amount:'151,25'};
   };
   const id=await accepted(delivery),b=await paymentForm(id);
   assert.ok(b);
   await m.visit(path,b,403);
   await a.visit(path,b,403);
   await l.visit(path,{...b,paid:'100'},422);
   await l.visit(path,{...b,revision:2},409);
   await l.visit(path,{...b,paymentSeq:Number(b.paymentSeq)+1},409);
   for(const amount of ['','0','-1','0.006','abc','1e3','800','800,01'])
     await l.visit(path,{...b,amount},422);
   assert.deepEqual((await remote(id)).payments,[]);
   const post=async()=>{
     try{await l.visit(path,b);return 303;}
     catch(e){if(e.code==='ERR_ASSERTION'&&e.actual===409)return 409;throw e;}
   };
   assert.deepEqual((await Promise.all([post(),post()])).sort(),[303,409]);
   assert.equal(await paymentForm(id),undefined);
   const current=await ut.state(db,id),doc=await remote(id);
   assert.equal(doc.payments.length,1);
   assert.equal(doc.payments[0].method,'transfer');
   assert.equal(doc.payments[0].bill,current.bill);
   assert.equal(doc.bills[0].total,80000);
   assert.equal(Number(current.paid),15125);
   assert.equal(await one('SELECT FROM pay_attempts WHERE order_id=$1',id),undefined);
   assert.match(await m.visit(url(id)),/К получению курьером · 648,75/);
   await l.visit(path,{...b,paymentSeq:current.sequence},409);
   await submit(id,await form(id),303);
   assert.match(await m.visit(url(id)),/Курьеру не принимать оплату/);
   assert.ok((await sandbox.advance(db,id,'ready',2)).ok);
   assert.equal((await pay.sync(db,id)).due,64875);
   assert.equal((await remote(id)).payments.length,1);
   for(const mode of ['bank','assembly','pause']){
     const other=await accepted(delivery),input=await paymentForm(other);
     assert.ok(input);
     if(mode==='bank')await one(`INSERT INTO pay_attempts(order_id,revision,merchant_number,status,amount,until_at,created_at)
       VALUES($1,1,'TEST-STARTED','pending',80000,now(),now())`,other);
     if(mode==='assembly')assert.ok((await sandbox.advance(db,other,'partial',1)).ok);
     if(mode==='pause')await l.visit(path,{action:'switch',feature:'ut_dispatch',previous:1,controlRev:0});
     await l.visit(path,{...input,paymentSeq:(await ut.state(db,other)).sequence},409);
     assert.equal(await paymentForm(other),undefined);
     assert.deepEqual((await remote(other)).payments,[]);
   }
   await l.visit(path,{action:'switch',feature:'ut_dispatch',previous:0,controlRev:1});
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
