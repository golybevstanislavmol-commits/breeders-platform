'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val}=require('./v2PurchaseFixture');
const sandbox=require('../src/services/v2/sandbox');
const exchange='/admin/exchange';

async function scenario(t,{deposit=0,total=4550}={}){
 const f=await purchase(t);
 const {admin,manager,browser,one}=f;
 const buyer=await browser('owner');
 async function newOrder(){
   const {id}=await one(`INSERT INTO orders(user_id,items,address,total,details,edit_revision,status)
     VALUES($1,$2,'Тест',$4,$3,1,'confirmed') RETURNING id`,buyer.uid,
     JSON.stringify([{id:18,sku:'FAKE',name:'Корм',qty:2,cash:total*100}]),
     {version:2,kind:'owner',feeCents:0,method:'pickup',warehouse:'TEST-MSK',payment:'online'},total);
   await one(`INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot)
     SELECT id,1,$2,'Тест',true,to_jsonb(o) FROM orders o WHERE id=$1`,id,manager.uid);
   await admin.visit(exchange,{id,revision:1,action:'accept'});
   if(deposit)await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,
     JSON.stringify([{ref:'cash-'+id,orderRef:'TEST-UT-'+id,method:'cash',posted:true,paid:deposit}]));
   await admin.visit(exchange,{id,revision:1,action:'ready'});
   return id;
 }
 const id=await newOrder(),path='/p/'+id;
 async function form(action,index=0){
   const {html}=await admin.visit(exchange);
   const forms=[...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(m=>m[0])
      .filter(f=>val(f).id===String(id)&&f.includes('name="action" value="'+action+'"'));
   assert.ok(forms[index],'На стенде доступно действие '+action);
   return {...val(forms[index]),action};
 }
 const count=async sql=>(await one('SELECT count(*)::int n FROM '+sql,id)).n;
 const visits=async()=>buyer.visit(path);
 const act=async(action,status)=>admin.visit(exchange,await form(action),status);
 return {...f,buyer,id,path,form,count,visits,act,newOrder};
}

test('PAY-03 AC-09-06 AC-61-04 · неизвестный ответ запрещает оплату, подтверждение сохраняет одну попытку',async t=>{
 const {admin,buyer,manager,lead,id,form,visits,count,run,one,act,newOrder}=await scenario(t);
 const before=await visits();
 const cmd=await form('bankUnknown');
 for(const actor of [buyer,manager,lead])await actor.visit(exchange,cmd,403);
 const other=await newOrder();
 await admin.visit(exchange,{...cmd,id:other},409);
 await admin.visit(exchange,{...cmd,revision:9},409);
 await admin.visit(exchange,{...cmd,attempt:'0'},422);
 await admin.visit(exchange,{...cmd,scenarioRev:'no'},422);
 const success=await form('bank');
 const a=await Promise.all([1,2].map(()=>admin.visit(exchange,cmd,[303,409])));
 assert.deepEqual(a.map(x=>x.status).sort(),[303,409]);
 await admin.visit(exchange,success,409);
 await run(sandbox.tick);
 assert.ok(before.hidden.ticket);
 assert.equal((await visits()).hidden.ticket,undefined);
 assert.match((await visits()).html,/Не оплачивайте заказ повторно/);
 await buyer.visit('/pay/confirm',{ticket:before.hidden.ticket,number:id},409);
 await act('bankPending');
 assert.equal((await visits()).hidden.ticket,before.hidden.ticket);
 await admin.visit(exchange,cmd,409);
 await act('bankUnknown');
 await act('bank');
 await run(sandbox.tick);
 assert.match((await visits()).html,/Оплачено/);
 assert.equal(await count('pay_attempts WHERE order_id=$1'),1);
 assert.equal(await count("v2_events WHERE order_id=$1 AND kind='bank_paid'"),1);
 assert.equal(await count('led_credits WHERE order_id=$1'),0);
 await act('settle');
 assert.equal(+(await one('SELECT paid FROM ut_state WHERE order_id=$1',id)).paid,455000);
 assert.equal(await count('led_credits WHERE order_id=$1'),0);
});

test('PAY-05 PAY-06 AC-51-01 AC-51-04 · продление, позднее зачисление первой попытки и переплата',async t=>{
 const {admin,buyer,form,id,path,act,visits,one,count,run}=await scenario(t);
 const first=await form('bank');
 await act('bankExpire');
 await admin.visit(exchange,first,409);
 assert.match((await visits()).html,/Продлить оплату/);
 await buyer.visit(path+'/extend',{});
 const next=await form('bank');
 assert.notEqual(next.attempt,first.attempt);
 await admin.visit(exchange,first,409);
 assert.equal((await one('SELECT status FROM pay_attempts WHERE id=$1',next.attempt)).status,'pending');
 const old=await form('bankLate');
 assert.equal(old.attempt,first.attempt);
 await admin.visit(exchange,next);
 await admin.visit(exchange,old);
 await admin.visit(exchange,old,409);
 await run(sandbox.tick);
 const publicPage=await visits();
 assert.equal(publicPage.hidden.ticket,undefined);
 assert.match(publicPage.html,/Переплата/);
 assert.equal(await count('pay_attempts WHERE order_id=$1'),2);
 assert.equal(await count("v2_events WHERE order_id=$1 AND kind='bank_paid'"),2);
 assert.equal(await count("v2_events WHERE order_id=$1 AND kind='overpaid'"),1);
 const exchangePage=(await admin.visit(exchange)).html;
 assert.match(exchangePage,/Переплата/);
 assert.match(exchangePage,/00УТ-\d+\/1/);
 assert.doesNotMatch(exchangePage,/Ключ попытки|name="ticket"|\b(accepted|pending|paid)\b/);
 assert.equal((await one("SELECT info->>'over' AS excess FROM v2_events WHERE order_id=$1 AND kind='overpaid'",id)).excess,'455000');
});

test('PAY-06 AC-51-05 · при отмене можно зарегистрировать только позднее поступление, без возобновления отгрузки',async t=>{
 const {admin,form,id,one,run,count,visits}=await scenario(t);
 const stale=await form('bank');
 await one("UPDATE orders SET status='cancelled' WHERE id=$1",id);
 await admin.visit(exchange,stale,409);
 await run(sandbox.tick);
 const late=await form('bankLate');
 for(const action of ['accept','ready','partial','shipped','settle'])await admin.visit(exchange,{id,revision:1,action},409);
 await admin.visit(exchange,late);
 await admin.visit(exchange,late,409);
 await run(sandbox.tick);
 assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,'cancelled');
 assert.equal(await count("v2_events WHERE order_id=$1 AND kind='late_payment'"),1);
 assert.equal(await count('led_credits WHERE order_id=$1'),0);
 assert.equal(await count('pay_attempts WHERE order_id=$1'),1);
 assert.equal((await visits()).hidden.ticket,undefined);
 assert.match((await visits()).html,/Заказ отменён/);
 assert.equal((await one("SELECT packages->0->>'stage' stage FROM ut_sandbox WHERE order_id=$1",id)).stage,'ready');
});

test('UT-07 PAY-04 · наличные и доплата через форму обмена, повторная сверка не открывает новый платёж',async t=>{
 const {act,id,one,visits,count,run}=await scenario(t,{deposit:910000,total:9550});
 assert.equal(Number((await one('SELECT amount FROM pay_attempts WHERE order_id=$1',id)).amount),45000);
 await act('bank');
 for(let n=0;n<2;n++){
   await act('settle');
   await run(sandbox.tick);
   assert.equal(Number((await one('SELECT paid FROM ut_state WHERE order_id=$1',id)).paid),955000);
   assert.equal(await count('pay_attempts WHERE order_id=$1'),1);
   assert.equal((await visits()).hidden.ticket,undefined);
   assert.match((await visits()).html,/Оплачено/);
 }
});
