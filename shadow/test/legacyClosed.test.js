'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {closedAttempt,existingAttempt,inspectClosed,readClosed,confirmedCapture}=require('../legacyBank.mts');
const staff=require('../staffPayments.cts');

function sample(){
  const total=685600,ut_ref=randomUUID();
  const link={order_id:111,bank_id:randomUUID(),bank_number:'KM-111',bank_state:'expired',ut_ref,
    amount_kopecks:String(total),total_kopecks:String(total),edit_revision:'2',credit_kopecks:'0',refunded_kopecks:'0',
    managed:true,method_changed:false,refused:false,invalidated_at:'2026-12-30T12:00:00Z',closed_at:'2026-12-30T12:01:00Z'};
  const order={id:111,user_id:4,total:'6856',status:'delivered',items:[],edit_revision:2,details:{payment:'online'}};
  const row={id:'111',order,related:{buyer:{id:4},ut:{ref:ut_ref,closed:true},page:{order_id:111,ut_ref,ut_ambiguous:false},
    payment:{order_id:111,state:'paid',bank_id:randomUUID(),bank_number:'old-summary'},payments:[link]}};
  return {row,total,link,entry:{origin:'site',ref:row.id,row,total}};
}
const declined={state:'declined',checkedAt:'2027-01-02T09:00:00.000Z',orderStatus:6,actionCode:4005,refunded:0};

test('Закрытая и отозванная ссылка проверяется по единственной попытке, без доверия старой сводке',async()=>{
  const {row,total,link}=sample(),expected={orderId:link.bank_id,orderNumber:link.bank_number,amount:total};
  assert.deepEqual(closedAttempt(row,total),expected);
  assert.equal(existingAttempt(row,total),undefined);
  assert.equal(confirmedCapture(row,total),false);
  const calls=[];
  const bank={inspectImported:async attempt=>{
    calls.push(attempt);
    return {...declined,orderId:link.bank_id,url:'https://example.invalid/payment',privateField:'private'};
  }};
  const check=(force=false)=>inspectClosed(row,total,bank,force);
  assert.deepEqual(await Promise.all([check(),check(),check(true)]),[declined,declined,declined]);
  assert.deepEqual(await check(),declined);
  assert.deepEqual(calls,[expected]);
  assert.deepEqual(readClosed(structuredClone(row),total),declined);
  assert.deepEqual(await check(true),declined);
  assert.deepEqual(calls,[expected,expected]);
  assert.equal(Object.isFrozen(readClosed(row,total)),true);
  assert.equal(readClosed(row,total+1),undefined);
  for(const change of [
    x=>x.order.user_id++, x=>x.related.payments[0].bank_id=randomUUID(),
    x=>x.related.payments[0].bank_number='KM-112',x=>x.related.payments[0].closed_at='2027-01-01T12:01:00Z'
  ]){
    const other=structuredClone(row);change(other);
    assert.equal(readClosed(other,total),undefined);
  }
});

test('Отзыв без закрытия, подмена заказа, суммы и неоднозначная привязка не вызывают банк',async()=>{
  let calls=0;
  const bank={inspectImported:async()=>{calls++;return declined}};
  for(const change of [
    x=>x.row.id='112',x=>x.row.order.id=112,x=>x.link.order_id=112,x=>x.row.related.page.order_id=112,
    x=>x.row.related.payment.order_id=112,x=>x.row.related.ut.ref=randomUUID(),x=>x.link.ut_ref=randomUUID(),
    x=>x.link.edit_revision=1,x=>x.link.total_kopecks++,x=>x.link.amount_kopecks++,x=>x.total++,
    x=>x.link.credit_kopecks=1,x=>x.link.refunded_kopecks=1,x=>x.link.method_changed=true,x=>x.link.managed=false,
    x=>x.link.refused=true,x=>x.link.bank_id='',x=>x.link.bank_number=' ',x=>x.link.closed_at=null,
    x=>x.link.invalidated_at=null,x=>x.link.paid_at=x.link.closed_at,x=>x.row.related.payments.push(x.link),
    x=>x.row.removed=true,x=>x.row.training=true,x=>x.row.order.status='cancelled',x=>x.row.order.details.payment='cash'
  ]){
    const x=sample();change(x);
    assert.equal(closedAttempt(x.row,x.total),undefined,String(change));
    assert.equal(await inspectClosed(x.row,x.total,bank,true),undefined);
  }
  assert.equal(calls,0);
});

test('При сбоях нет цикла проверок и потери последнего ответа, результат не переходит к изменённой записи',async()=>{
  const {row,total,link}=sample();
  let calls=0;
  const down={inspectImported:async()=>{calls++;throw Error('offline')}};
  const ok={inspectImported:async()=>declined};
  assert.equal(await inspectClosed(row,total,down),undefined);
  assert.equal(await inspectClosed(row,total,down),undefined);
  assert.equal(calls,1);
  assert.deepEqual(await inspectClosed(row,total,ok,true),declined);
  assert.equal(await inspectClosed(row,total,down,true),undefined);
  assert.deepEqual(readClosed(row,total),declined);
  const delayed=inspectClosed(row,total,ok,true);
  link.bank_id=randomUUID();
  assert.equal(await delayed,undefined);
  assert.equal(readClosed(row,total),undefined);
});

test('После доставки ручная проверка доступна только сотруднику с действующими правами',async t=>{
  const {row,entry,total,link}=sample();
  const db=await require('../v2Memory.cts').openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:'+79000000001'};
  const api=require('../liveAccess.cts'),login=api.create(env,{read:fn=>fn(db)});
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  await db.query(`INSERT INTO users(id,name,password_hash,phone,referral_code,is_admin,role) VALUES
    (3,'Сотрудник',$1,'+79000000003','user3',false,'manager'),
    (4,'Клиент',$1,'+79000000004','user4',false,'breeder')`,[hash]);
  await db.query(`INSERT INTO orders(id,user_id,items,address,total,status,edit_revision,details)
    VALUES(111,4,'[]','',6856,'delivered',2,$1)`,[JSON.stringify(row.order.details)]);
  const identity=await login.login('+79000000003',password);
  const scope=api.orderScope({identity,role:identity.role});
  const allowed=paymentOnly=>require('../legacyInstructions.cts').allowed({connect:fn=>fn(db),scope,row,entry,env,paymentOnly});
  assert.equal(await allowed(false),false);
  assert.equal(await allowed(true),true);
  const body=require('../view.cts').detail({row,role:'manager',canCheckPayment:true,bankEnabled:true,token:'test'});
  assert.match(body,/Проверить оплату/);
  assert.doesNotMatch(body,/Отправить СМС|Копировать|Открыть оплату/);
  assert.ok(!body.includes(link.bank_id));
  let calls=0;
  const bank={ready:true,inspectImported:async()=>{calls++;return declined}};
  const run=(body,extra={})=>staff.act(db,env,bank,{scope,legacy:{row,entry,total},key:'111',body,valid:()=>true,...extra});
  assert.equal(await run({action:'sms',proof:'a'.repeat(64),recipient:'buyer'}),undefined);
  const sync={action:'sync'};
  assert.equal(await run(sync,{key:'112'}),undefined);
  assert.equal(await run(sync,{scope:{...scope,customer:true}}),undefined);
  assert.equal(calls,0);
  assert.deepEqual(await inspectClosed(row,total,bank),declined);
  assert.match(await run(sync),/обновлён/);
  assert.equal(calls,2);
  await db.exec('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=3');
  assert.equal(await run(sync),undefined);
  assert.equal(calls,2);
});
