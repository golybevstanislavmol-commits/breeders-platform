'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const replay=require('../replay/ut.cts');

const ref='39d68232-2c38-4774-8338-3565a00919c4', number='00УТ-001004';
function example(){
  const items=[{id:77,sku:'unit',qty:2,cash:910000,lineId:'77'}];
  const order={id:7,total:9550,items,edit_revision:3,status:'confirmed',
    details:{method:'delivery',warehouse:'M',feeCents:45000}};
  const ctx={order,goods:910000,total:955000,fee:45000,revision:3,history:[]};
  const row={id:'7',order:{...order,items:[{...items[0],ref:'food',packRef:'big'}]},events:[],related:{}};
  return {row,ctx};
}

function linked(){
  const {row,ctx}=example();
  const link={state:'synced',ref,number,posted:true,invoice_ref:'bill',invoice_posted:true,version:'1'};
  const line={product:'food',pack:'big',packs:1,amountCents:455000,cancelled:false};
  const invoice={ref:'bill',posted:true,annulled:false,deleted:false,totalCents:955000};
  row.ut={ref,number,posted:true,deleted:false,totalCents:955000,version:'1',
    items:[line,{...line,series:'second'},{...line,cancelled:true},{product:'delivery',packs:1,amountCents:45000,cancelled:false}],
    invoices:[invoice,{...invoice,ref:'old',annulled:true}]};
  link.shipment={stage:'prepared',uncertain:false,orders:[{posted:true,status:'Подготовлен',deleted:false}]};
  row.related={ut:link,ut_payment:{ref,state:'partial',total:'955000',paid:'910000',due:'45000',stale:false}};
  return {row,ctx};
}

test('UT · граничные пробы не дают наблюдения без данных УТ и не меняют исходный заказ',async()=>{
  const {row,ctx}=example();
  const before=structuredClone({row,ctx});
  const report=await replay(row,ctx);
  assert.equal(Object.keys(report).length,7);
  for(const r of Object.values(report)){
    assert.ok(r.checks>0);
    assert.equal(r.observed,false);
    assert.equal(r.conflict,false);
  }
  assert.deepEqual({row,ctx},before);
});

test('UT · сверены два номера, поставка из разных серий, сумма, действующий счёт, склад и остаток',async()=>{
  const {row,ctx}=linked();
  const report=await replay(row,ctx);
  for(const r of Object.values(report)){
    assert.equal(r.observed,true);
    assert.equal(r.conflict,false);
  }
  row.order.status='new';
  row.related.ut.state='queued';
  row.ut.totalCents++;
  row.ut.items[1].pack='different';
  row.ut.number='00УТ-002004';
  row.ut.invoices.push({...row.ut.invoices[0],ref:'another'});
  row.related.ut.shipment.orders[0].posted=false;
  row.related.ut_payment.due='45001';
  const conflict=await replay(row,ctx);
  for(const r of Object.values(conflict))assert.equal(r.conflict,true);
});

test('UT · ошибка чтения, неподтверждённый склад и устаревший баланс исключены из наблюдений',async()=>{
  const {row,ctx}=linked();
  row.failed=true;
  row.related.ut.shipment.uncertain=true;
  row.related.ut_payment.stale=true;
  const results=await replay(row,ctx);
  for(const id of ['UT-02','UT-03','UT-04','UT-05','UT-06','UT-07']){
    assert.equal(results[id].observed,false,id);
    assert.equal(results[id].conflict,false,id);
  }
});

test('UT · заказ с нулевой доставкой и без прямой ссылки на товар, сумма и упаковки проверяются отдельно',async()=>{
  const {row,ctx}=linked();
  ctx.order.details.feeCents=ctx.fee=0;
  ctx.order.total=9100;
  ctx.total=ctx.goods;
  row.ut.items.pop();
  row.ut.totalCents=row.ut.invoices[0].totalCents=910000;
  row.related.ut_payment={ref,state:'paid',total:910000,paid:910000,due:0,stale:false};
  delete row.order.items[0].ref;
  const ok=await replay(row,ctx);
  assert.equal(ok['UT-05'].observed,true);
  assert.equal(ok['UT-05'].conflict,false);
  row.ut.items[0].packs=2;
  assert.equal((await replay(row,ctx))['UT-05'].conflict,true);
});

test('UT · снятое проведение отменённого заказа не считается расхождением сумм и состава',async()=>{
  const {row,ctx}=linked();
  row.order.status='cancelled';
  row.ut.posted=false;
  row.ut.totalCents=0;
  row.ut.items=[];
  const report=await replay(row,ctx);
  for(const r of Object.values(report))assert.equal(r.conflict,false);
});

test('UT · текущее сопоставление каталога не доказывает ошибку старой поставки',async()=>{
  const {row,ctx}=linked();
  row.order.items[0].ref='catalog-today';
  row.order.items[0].catalogMapping=true;
  const report=await replay(row,ctx);
  assert.equal(report['UT-05'].observed,false);
  assert.equal(report['UT-05'].conflict,false);
});

test('UT · сумма и число упаковок в истории сверяются с первым доступным документом, без принятия повторов',async()=>{
  const {row,ctx}=linked();
  const first=structuredClone(row);
  first.ut.items[0].packs=4;
  first.ut.totalCents=12000;
  ctx.history=[structuredClone(row),first];
  row.events=[{kind:'accepted',id:'v2-101'},{kind:'accepted',id:'v2-102'}];
  const before=structuredClone({row,ctx});
  const report=await replay(row,ctx);
  assert.equal(report['UT-05'].conflict,false);
  assert.equal(report['UT-04'].conflict,true);
  assert.deepEqual({row,ctx},before);
});

test('UT · взаиморасчёты другой версии не считаются подтверждением по заказу',async()=>{
  const {row,ctx}=linked();
  row.related.ut_payment.source_version='s:7:confirmed:1:1';
  const report=await replay(row,ctx);
  assert.equal(report['UT-07'].observed,false);
  assert.equal(report['UT-07'].conflict,false);
});

test('UT · старый заказ с баллами и отдельно оплаченной доставкой, складской журнал той же версии',async()=>{
  const {context,enrich}=require('../replay/context.cts');
  const {row}=linked();
  row.order={...row.order,total:'9200.00',points_used:100,
    details:{method:'courier',delivery_price:450},items:[{product_id:77,qty:2,price:4600}]};
  enrich(row,new Map([[77,{onec_ref:'food',onec_pack:'big'}]]));
  row.ut.totalCents=910000;
  row.ut.invoices[0].totalCents=910000;
  row.ut.items.pop();
  row.related.ut_payment={ref,state:'paid',total:910000,paid:910000,due:0,stale:false,source_version:'s:7:confirmed:3:1'};
  const report=await replay(row,context(row));
  for(const r of Object.values(report)){
    assert.equal(r.observed,true);
    assert.equal(r.conflict,false);
  }
  row.order.details.delivery_price=null;
  assert.equal((await replay(row,context(row)))['UT-02'].observed,false);
});
