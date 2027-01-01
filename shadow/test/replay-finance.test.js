'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const finance = require('../replay/finance.cts');

const created = '2026-12-24T21:00:00.000Z';
const attempt = {bank_id:'fake-bank', managed:true, created_at:created,
  amount_kopecks:'45000', total_kopecks:'955000', credit_kopecks:'910000',
  bank_state:'paid', expires_at:'2027-01-01T20:59:59.000Z'};
const context = {total:955000, fee:45000, goods:910000, revision:2,
  order:{id:123, items:[{qty:3,cash:910000}]}};
const row = (...payments) => ({
  order:{created_at:created, status:'confirmed', edit_revision:2, address:'hidden-address'},
  related:{payments,ut:{ref:'doc',version:'v1'}},
  ut:{ref:'doc',posted:true,version:'v1',totalCents:955000,
    invoices:[{posted:true,totalCents:955000}, {posted:true,annulled:true,totalCents:1}]}
});
const subset = (x, field) => Object.keys(x).filter(k => x[k][field]);
test('PAY и RET · реальные признаки отделены от проб, входные данные и адреса не публикуются',async()=>{
  const input = row(attempt);
  const before = structuredClone(input);
  const r = await finance(input,context);
  assert.deepEqual(input,before);
  assert.deepEqual(subset(r,'observed'),['PAY-01','PAY-02','PAY-03','PAY-04']);
  assert.deepEqual(subset(r,'conflict'),[]);
  assert.equal(Object.keys(r).length,10);
  for (const v of Object.values(r)) {
    assert.deepEqual(Object.keys(v),['checks','observed','conflict']);
    assert.ok(Number.isInteger(v.checks) && v.checks>0);
  }
  assert.doesNotMatch(JSON.stringify(r), /hidden-address|fake-bank|910000|955000/);
  assert.deepEqual(r,await finance(input,context));
});
test('PAY-01/02/04 · недостоверный документ исключён, копейки и сроки ссылок проверяются отдельно',async()=>{
  const input = row({...attempt, expires_at:'2027-01-02T20:59:59.000Z', amount_kopecks:'45001'});
  input.ut.invoices[0].totalCents--;
  assert.deepEqual(subset(await finance(input,context),'conflict'),['PAY-01','PAY-02','PAY-04']);
  input.failed = true;
  assert.equal((await finance(input,context))['PAY-01'].observed,false);
  input.failed = false;
  input.related.ut.ref = 'other';
  assert.equal((await finance(input,context))['PAY-01'].observed,false);
  const fresh = row({...attempt, total_kopecks:'955001', bank_state:'pending', ut_ref:'doc',edit_revision:2});
  assert.equal((await finance(fresh,context))['PAY-01'].conflict,true);
  fresh.related.ut.observed_version='v2';
  assert.equal((await finance(fresh,context))['PAY-01'].conflict,false);
});
test('PAY-03/05/06 · сводка не дублирует платёж, банковские идентификаторы различают одинаковые суммы',async()=>{
  const expired = {...attempt, bank_id:'late', bank_state:'expired', closed_at:attempt.expires_at};
  const input = row(attempt,{...attempt,bank_id:'second'},expired);
  input.related.payment = {...attempt,amount_kopecks:'955000'};
  const r = await finance(input,context);
  assert.equal(r['PAY-05'].observed,true);
  assert.equal(r['PAY-06'].observed,true);
  assert.deepEqual(subset(r,'conflict'),[]);
  input.related.payments.push({...attempt, amount_kopecks:'45001'});
  assert.equal((await finance(input,context))['PAY-06'].conflict,true);
  const cancelled = row(attempt);
  cancelled.order.status='cancelled';
  assert.equal((await finance(cancelled,context))['PAY-06'].observed,true);
});
test('RET-03/05/07/08 · сумма по банку не считается квитанцией о приёмке товара или решением спора',async()=>{
  const refund = {...attempt, bank_state:'partial',refunded_kopecks:'500'};
  const input = row(refund);
  input.related.points=[{reason:'refund',amount:100}];
  const result = await finance(input,context);
  assert.deepEqual(subset(result,'observed').filter(k=>k.startsWith('RET')),['RET-07']);
  assert.equal(result['RET-07'].conflict,false);
  refund.refunded_kopecks='45001';
  assert.equal((await finance(input,context))['RET-07'].conflict,true);
  refund.refunded_kopecks=null;
  assert.equal((await finance(input,context))['RET-07'].observed,false);
});
test('Пробы без документов и при оплате в одну копейку не имитируют наблюдаемые факты', async()=>{
  const without = {order:{created_at:created}};
  const one = {...context,total:1,goods:1,fee:0,order:{id:1,items:[{qty:3,cash:1}]}};
  const result = await finance(without,one);
  assert.deepEqual(subset(result,'observed'),[]);
  assert.deepEqual(subset(result,'conflict'),[]);
  assert.ok(Object.values(result).every(r=>r.checks>0));
  assert.equal((await finance(without,{...context,order:{items:[]}}))['RET-03'].checks,0);
  for (const total of [0,-1,NaN,Infinity]) {
    assert.deepEqual(subset(await finance(without,{...context,total}),'checks'),[]);
  }
});
