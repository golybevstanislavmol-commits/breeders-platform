'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {eligibility}=require('../siteEligibility.cts');
const ref='a9ad3044-9f5e-48e0-937e-d76491b573f8',bill='e14f3d35-211a-4d6d-b36d-c457f7e62a12';

function site(){
  return {id:'10',revision:1,order:{id:10,user_id:9,status:'confirmed',points_used:0,total:'1024.00',
    items:[{product_id:2,sku:'ABC',price:512,qty:2}],details:{method:'pickup',payment:'qr_cash'},edit_revision:0},
    related:{buyer:{id:9},payments:[]}};
}
function linked(){
  const r=site();
  r.related.ut={state:'synced',ref,posted:true,version:'v1',warehouse:'clear',remote:'КОбеспечению',
    invoice_ref:bill,invoice_posted:true,invoice_version:'v2'};
  r.ut={ref,totalCents:102400,posted:true,deleted:false,version:'v1',status:'КОбеспечению',
    invoices:[{ref:bill,totalCents:102400,posted:true,annulled:false,deleted:false,version:'v2'}]};
  r.related.ut_payment={ref,total:'102400',paid:'0',due:'102400',stale:false,
    closed:false,state:'unpaid',source_version:'s:10:confirmed:0:v1'};
  return r;
}
function expect(r,edit,pay){
  const result=eligibility(r);
  assert.equal(result.canEdit,edit,result.reason);
  assert.equal(result.canPay,pay,result.reason);
  if(!edit||!pay)assert.ok(result.reason);
  return result;
}
test('Копия до отправки. Состав доступен до согласования доставки, смена оплаты требует полной суммы',()=>{
  const r=site();
  assert.equal(expect(r,true,true).due,102400);
  r.order.details={method:'courier',payment:'online'};
  assert.equal(expect(r,true,false).due,null);
  r.order.details.delivery_price=10.55;
  assert.equal(expect(r,true,true).due,103455);
  r.order.points_used=4;
  assert.equal(expect(r,false,true).due,103055);
  r.order.items[0].qty++;
  expect(r,false,false);
});
test('Одинаковые факты дают ту же версию. Изменение цены, банка, клиента, версии документа или статуса отменяет старую форму',()=>{
  const row=linked(),before=structuredClone(row);
  const state=expect(row,true,true);
  assert.deepEqual(row,before);
  assert.match(state.version,/^[a-f0-9]{64}$/);
  const sorted=Object.fromEntries(Object.entries(row).reverse());
  assert.equal(eligibility({...sorted,draft:{notes:'текст'}}).version,state.version);
  for(const update of [r=>r.order.items[0].price++,r=>r.related.payments.push({bank_state:'pending'}),
      r=>r.related.buyer.id++,r=>r.ut.version='v3',r=>r.order.status='shipped']){
    const r=linked();update(r);
    assert.notEqual(expect(r,false,false).version,state.version);
  }
});
test('Оплачено 800 ₽ из 1024 ₽. Состав заблокирован, изменить способ можно на оставшиеся 224 ₽',()=>{
  const r=linked();
  Object.assign(r.related.ut_payment,{paid:'80000',due:'22400',state:'partial'});
  const state=expect(r,false,true);
  assert.equal(state.paid,80000);
  assert.equal(state.due,22400);
  for(const patch of [{paid:'102400',due:'0',state:'paid'},{paid:'105000',due:'-2600',state:'extra'},
      {due:22401},{source_version:'s:10:confirmed:1:v1'},{stale:true,unpaid_at_import:true},{reason:'refund'}]){
    const copy=structuredClone(r);
    Object.assign(copy.related.ut_payment,patch);expect(copy,false,false);
  }
});
test('Старый нулевой остаток внесённых денег разрешает только локальную правку при совпадении заказа и счёта',()=>{
  const r=linked();r.related.ut_payment.stale=true;
  expect(r,false,false);
  r.related.ut_payment.unpaid_at_import=true;
  const result=expect(r,true,false);
  assert.equal(result.paid,null);
  assert.equal(result.due,null);
  assert.equal(r.related.ut_payment.stale,true);
  r.ut.invoices[0].version='v3';
  expect(r,false,false);
});
test('Не редактируются недоступные заказы, заказы с оплатой в банке, сборкой, отменой или расхождениями',()=>{
  for(const patch of [r=>r.removed=true,r=>r.order.cancel_request_id=5,r=>r.related.buyer.stopped=true,
      r=>r.related.buyer.unavailable=true,r=>r.order.delivery_status='courier',r=>r.order.warehouse_status='warehouse',
      r=>r.related.payment={state:'pending'},r=>r.related.page={ut_ref:ref},
      r=>r.related.payments=[{closed_at:'2024-02-01',bank_state:'expired'}],r=>r.order.details.payment_review=true,
      r=>r.order.status='cancelled',r=>r.pending=true,r=>r.failed=true,r=>r.different=true]){
    for(const r of [site(),linked()]){patch(r);expect(r,false,false)}
  }
  for(const patch of [r=>r.related.ut.shipment={orders:[{posted:false}]},r=>r.related.ut.warehouse='locked',
      r=>r.related.ut.shipment={warning:{kind:'mismatch'}},r=>r.related.ut.warehouse='unknown',
      r=>r.related.ut.state='queued',r=>r.ut.invoices.push({...r.ut.invoices[0]}),
      r=>r.ut.invoices[0].totalCents++,r=>r.ut.totalCents++,r=>r.related.ut_payment.closed=true,
      r=>r.related.ut_payment=null,r=>r.related.ut=null,r=>r.ut=null]){
    const r=linked();patch(r);expect(r,false,false);
  }
});
test('На независимой БД дата импорта подтверждает только тогда актуальную нулевую оплату, не изменяя текущий признак stale',async t=>{
  const {PGlite}=require('@electric-sql/pglite');
  const {Client}=require('pg');
  const db=await PGlite.create();
  t.after(()=>db.close());
  await db.exec(`
    CREATE SCHEMA v2;
    CREATE TABLE v2.snapshot(singleton boolean,version int,imported_at timestamptz);
    INSERT INTO v2.snapshot VALUES(true,1,now()-interval '1 day');
    CREATE TABLE users(id int,name text,phone text);
    INSERT INTO users VALUES (9,'Тест',NULL);
    CREATE TABLE orders(id int,user_id int,items jsonb,total numeric,status text,created_at timestamptz,updated_at timestamptz);
    INSERT INTO orders VALUES(10,9,'[]',1024,'confirmed',now(),now());
    CREATE TABLE order_events(id int, order_id int,created timestamptz,status text);
    CREATE TABLE ut_orders(order_id int,state text,job jsonb);
    INSERT INTO ut_orders VALUES(10,'synced','{"ref":"${ref}"}');
    CREATE TABLE ut_payment_sync(singleton boolean,last_scan timestamptz);
    CREATE TABLE ut_payment_snapshots(ref uuid,checked_at timestamptz,next_check timestamptz,
      stale boolean,closed boolean,state text,total bigint,paid bigint,due bigint,reason text,source_version text);
    INSERT INTO ut_payment_snapshots VALUES('${ref}',now()-interval '1 day 5 minutes',now()-interval '1 day',
      false,false,'unpaid',102400,0,102400,NULL,'s:10:confirmed:0:v1');`);
  t.mock.method(Client.prototype,'connect',async()=>{});
  t.mock.method(Client.prototype,'end',async()=>{});
  t.mock.method(Client.prototype,'query',(sql,params)=>db.query(sql,params));
  async function sample(independent=true){
    const rows=[];
    await require('../source.cts').scan('postgresql://reader:pw@example.invalid/copy',page=>rows.push(...page),{independent});
    const p=rows[0].related.ut_payment;
    assert.equal(p.stale,true);
    assert.equal(p.checked_at,undefined);
    return p.unpaid_at_import;
  }
  assert.equal(await sample(false),undefined);
  assert.equal(await sample(),true);
  for(const change of ["stale=true","checked_at=now()","state='partial',paid=15000,due=87400",
    "next_check=now()-interval '1 day 16 minutes'"]){
    await db.exec("UPDATE ut_payment_snapshots SET "+change);
    assert.equal(await sample(),undefined);
    await db.exec("UPDATE ut_payment_snapshots SET stale=false,state='unpaid',paid=0,due=102400,checked_at=now()-interval '1 day 5 minutes'");
  }
});

test('Смена оплаты фиксирует только способ для остатка. Запоздалый банк, другой статус и отзыв прав останавливают сохранение',async()=>{
  const commands=require('../orderChanges.cts');
  const row=linked(),buyer={id:9,name:'Тест',phone:'+79000000001'};
  row.related.buyer=buyer;
  Object.assign(row.related.ut_payment,{paid:'80000',due:'22400',state:'partial'});
  const before=structuredClone(row);
  let local=null;
  const ctx={store:{get:()=>row,changes:{get:()=>local,save(id,version,rev,value){
    assert.equal(id,'10');assert.equal(version,1);assert.equal(rev,1);
    local={...value,version:version+1};return true;
  }}},orders:{health:()=>({confirmed:false,enabled:false})},orderAccess:{},desk:{},
    session:{role:'manager',identity:{role:'manager',id:'1'},token:'token'},valid:()=>true};
  const key='site-10',s=await commands.load(ctx,key);
  assert.equal(s.canEdit,false);
  assert.equal(s.due,22400);
  assert.match(require('../orderChangeView.cts').actions(s,'token').content,/остатка · 224/);
  const pay=()=>commands.payment(ctx,{order:key,proof:commands.proof(s),payment:'online'},code=>code,url=>url);
  row.related.payments.push({bank_state:'pending'});
  assert.equal(await pay(),409);
  row.related.payments=[];
  row.order.status='shipped';
  assert.equal(await pay(),409);
  row.order.status='confirmed';
  ctx.valid=()=>false;
  assert.equal(await pay(),409);
  assert.equal(local,null);
  ctx.valid=()=>true;
  assert.equal(await pay(),'/orders/10');
  const result=await commands.load(ctx,key);
  assert.equal(result.record.details.payment,'online');
  assert.equal(result.due,22400);
  assert.equal(result.paid,80000);
  assert.equal(result.record.total,1024);
  assert.equal(result.canEdit,false);
  assert.deepEqual(row,before);
  assert.equal(await commands.load({...ctx,orderAccess:null},key),null);
  assert.equal(await commands.load({...ctx,session:{role:'owner'}},key),null);
  assert.equal(await commands.load({...ctx,orders:{health:()=>({confirmed:true,enabled:true})}},key),null);
});
