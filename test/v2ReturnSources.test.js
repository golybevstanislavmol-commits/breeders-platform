'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {purchase,val,confirmBank}=require('./v2PurchaseFixture');
const ret=require('../src/services/v2/ret');

async function split(t){
  const {db,one,manager,lead,admin,browser,run}=await purchase(t);
  const buyer=await browser('owner');
  const {id:product}=await one("INSERT INTO products(brand,name,sku,pack,price,in_stock,stock) VALUES('Тест','Корм','SPLIT','5 кг',1000,true,20) RETURNING id");
  await one('INSERT INTO iam_owner_prices(product_id,price) VALUES ($1,1000)',product);
  const url='/manager/v2-orders/create/'+buyer.uid;
  const b={...(await manager.visit(url)).hidden,method:'pickup',point:'TEST-MSK',payment:'online',redeem:0,['qty_'+product]:1};
  const preview=await manager.visit(url,{...b,action:'recalc'},200);
  const id=+(await manager.visit(url,{...b,...preview.hidden,action:'confirm'})).to.split('/').at(-1);
  const act=action=>admin.visit('/admin/exchange',{id,revision:1,action});
  await act('accept');
  const {ref:orderRef}=await one('SELECT ref FROM ut_state WHERE order_id=$1',id);
  const cash={ref:'CASH-'+id,orderRef,paid:30000,method:'cash',posted:true};
  await one('UPDATE ut_sandbox SET payments=$2 WHERE order_id=$1',id,JSON.stringify([cash]));
  await act('ready');
  await confirmBank(admin,id,1);
  await act('shipped');
  await act('settle');
  const {movements}=await one('SELECT movements FROM ut_state WHERE order_id=$1',id);
  assert.deepEqual(movements.map(m=>m.paid),[30000,70000]);
  const path='/manager/v2-returns/'+id;
  const page=async(actor=admin)=>(await actor.visit(path)).html;
  const forms=async(op,actor=admin)=>((await page(actor)).match(/<form\b[^>]*>[^]*?<\/form>/g)||[]).map(val).filter(f=>f.operation===op);
  await manager.visit(path,{...(await forms('request',manager))[0],kind:'shortage',verified:1,reason:'Недостача',['qty'+product]:1});
  await lead.visit(path,(await forms('approve',lead))[0]);
  const {id:unitId}=await one('SELECT id FROM ret_units WHERE order_id=$1',id);
  const post=(f,status=303)=>admin.visit(path,f,status);
  const row=()=>one('SELECT paid::int,due::int,issue,corrected_at FROM ret_control WHERE id=$1',unitId);
  const count=async table=>(await one('SELECT count(*)::int n FROM '+table)).n;
  const proof=(operation,extra={})=>run(tx=>ret.payment(tx,{orderId:id,orderRef,unitId,confirmed:true,operation,
    origin:movements[1].bankId,source:'sber',amount:20000,at:new Date(),event:'event-'+operation,...extra}));
  return {admin,manager,lead,buyer,db,one,post,forms,path,row,proof,movements,page,id,count};
}

test('RET-07 RET-08 AC-13-10 AC-53-05 · одна упаковка, наличные и доплата по ссылке',async t=>{
  const {manager,lead,buyer,one,post,forms,row,page,path,id,count,movements}=await split(t);
  const text=(await page()).replace(/<[^>]*>/g,' ').replace(/\s+/g,' ');
  assert.match(text,/Платёж 1 · Наличные/);
  assert.match(text,/Платёж 2 · Карта/);
  const actions=await forms('demoSettle');
  assert.equal(actions.length,2);
  const card=actions.find(f=>f.movement==='2'),cash=actions.find(f=>f.movement==='1');
  await manager.visit(path,card,403);
  await lead.visit(path,card,403);
  await post({...card,movement:'3'},409);
  await post({...card,origin:'fake'},422);
  await post({...card,amount:'99000'},422);
  assert.equal(await count('ret_payouts'),0);
  const clicks=await Promise.all([post(card,[303,409]),post(card,[303,409])]);
  assert.deepEqual(clicks.map(c=>c.status).sort(),[303,409]);
  await post(cash,409);
  assert.deepEqual(await row(),{paid:70000,due:30000,issue:null,corrected_at:null});
  assert.equal((await one('SELECT origin FROM ret_payouts')).origin,movements[1].bankId);
  assert.equal(await count('led_refunds'),0);
  const mirror=(await forms('demoMirror'))[0];
  await post(mirror);
  await post(mirror,409);
  assert.equal(await count('ret_payouts'),1);
  assert.equal((await forms('demoMirror')).length,0);
  const left=await forms('demoSettle');
  assert.equal(left.length,1);
  assert.equal(left[0].movement,'1');
  await post(left[0]);
  assert.equal(await count('ret_payouts'),2);
  assert.equal(await count('led_refunds'),1);
  assert.ok((await row()).corrected_at);
  assert.equal((await one('SELECT status FROM ret_claims')).status,'closed');
  assert.equal((await one("SELECT count(*)::int n FROM v2_events WHERE kind='refund'")).n,2);
  const view=(await buyer.visit('/app/profile/orders/'+id+'/returns')).html;
  assert.match(view.replace(/\s+/g,' '),/Возвращено 1 000 ₽/);
  assert.doesNotMatch(view,/DEMO-|CASH-|Платёж 1|Платёж 2/);
  assert.ok(!view.includes(movements[1].bankId));
});

test('RET-07 AC-13-02 AC-13-03 AC-53-04 · чужой платёж и источник, не совпадающий со способом оплаты',async t=>{
  const {proof,row,count,movements}=await split(t);
  for(const origin of ['OTHER-ORDER',movements[0].ref]){
    assert.equal((await proof('X-'+origin,{origin})).issue,'unmatched');
  }
  assert.equal((await row()).issue,'unmatched');
  assert.equal(await count('ret_payouts'),0);
  assert.equal(await count('led_refunds'),0);
});

test('RET-07 AC-13-02 AC-13-10 · один возврат с разными ссылками на один исходный платёж',async t=>{
  const {proof,row,count,movements}=await split(t);
  assert.equal((await proof('OP-1',{source:'onec',origin:movements[1].ref})).accepted,true);
  assert.equal((await proof('OP-1',{event:'bank-op-1'})).duplicate,true);
  assert.equal((await proof('OP-2')).accepted,true);
  assert.equal(await count('ret_payouts'),2);
  assert.equal((await row()).paid,40000);
  assert.equal((await row()).issue,null);
  assert.equal((await proof('OP-3',{amount:30001})).issue,'conflict');
  assert.equal((await row()).paid,40000);
  assert.equal(await count('ret_payouts'),2);
});

test('RET-07 AC-13-03 · совпадающие ключи, искажённая сумма, пустой идентификатор',()=>{
  const {charges}=require('../src/services/v2/returnPayments');
  const card={ref:'Document-1',bankId:'A0000000-3000-4000-8000-000000000001',method:'card',paid:70000};
  const cash={ref:'Document-2',method:'cash',paid:30000};
  const book=charges([card,cash],100000);
  assert.equal(book.find(' '+card.bankId.toLowerCase()),book.find(card.ref));
  assert.equal(book.find(card.ref.toLowerCase()),undefined);
  assert.equal(charges([card,{...cash,ref:card.bankId.toLowerCase()}],100000),null);
  assert.equal(charges([card,cash],99999),null);
  assert.equal(charges([{...card,bankId:'00000000-0000-0000-0000-000000000000'}],70000),null);
});

test('RET-07 AC-13-10 · после сбоя сверки повторяем то же событие без потери выплаты',async t=>{
  const {proof,one,count,id,row,movements}=await split(t);
  await one("UPDATE ut_state SET issue='settlement' WHERE order_id=$1",id);
  const retry=()=>proof('A',{amount:50000});
  assert.equal((await retry()).retry,true);
  assert.equal(await count('ret_sources'),0);
  await one('UPDATE ut_state SET issue=NULL WHERE order_id=$1',id);
  assert.equal((await retry()).accepted,true);
  assert.equal((await retry()).duplicate,true);
  await one('UPDATE ut_state SET movements=$2,paid=70000 WHERE order_id=$1',id,JSON.stringify([movements[1]]));
  assert.equal((await proof('B',{amount:50000})).retry,true);
  assert.equal((await row()).paid,50000);
  assert.equal(await count('ret_payouts'),1);
  assert.equal(await count('led_refunds'),0);
});

test('RET-07 AC-13-02 · повтор старого события 1С с исходной ссылкой документа',async t=>{
  const {proof,one,count,movements,row}=await split(t);
  const doc=movements[1].ref;
  const previous=()=>proof('ORIGINAL',{source:'onec',origin:doc});
  assert.equal((await previous()).accepted,true);
  await one("UPDATE ret_sources SET data=jsonb_set(data,'{origin}',to_jsonb($1::text))",doc);
  await one('UPDATE ret_payouts SET origin=$1',doc);
  assert.equal((await previous()).duplicate,true);
  assert.equal((await proof('ORIGINAL',{event:'BANK'})).duplicate,true);
  assert.equal(await count('ret_payouts'),1);
  assert.equal((await row()).issue,null);
  assert.equal((await proof('ORIGINAL',{source:'onec',origin:doc,amount:20001})).issue,'conflict');
});
