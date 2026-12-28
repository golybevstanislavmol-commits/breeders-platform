const test=require('node:test'),assert=require('node:assert/strict');
const u=require('../src/services/v2/ut');
const service='00000000-0000-4000-a000-000000000888';
const order={id:101,status:'confirmed',edit_revision:1,total:'9550.00',items:[{id:18,sku:'LL1',qty:10,cash:910000}],details:{feeCents:45000,warehouse:'M'}};
const config={service,verified:true,company:'sandbox'};
test('UT-01 AC-08-07 AC-27-05 · допуск перепроверяется на каждой попытке',async()=>{
 for(const status of ['new','cancelled','delivered'])assert.equal((await u.gate({},{status,retail:true,auto:true})).jobs,0);
 assert.equal((await u.gate({},{...order,approval:2})).jobs,0);
 assert.equal((await u.gate({},{...order,approval:1})).jobs,1);
});
test('UT-02 AC-07-08 AC-09-28 AC-09-33 · доставка отдельной строкой',async()=>{
 assert.equal((await u.deliveryItem({},{goods:910000,delivery:45000,serviceMapped:false})).send,false);
 for(const c of [{}, {...config,verified:false},{...config,service:'bad'}])assert.equal(u.payload(order,c).send,false);
 const doc=u.payload(order,config);
 assert.equal(doc.total,955000);assert.equal(doc.items.at(-1).service,service);assert.equal(doc.items.length,2);
 assert.equal(u.payload({...order,total:'9100'},config).send,false);
});
test('UT-03 AC-50-04 · после таймаута только однозначный поиск',async()=>{
 assert.equal((await u.send({},{remote:'unknown',retries:2})).additionalCreates,0);
 const doc=u.payload(order,config),r={...doc,ref:'U',number:'00УТ-019598',posted:true};
 const bill={ref:'B',orderRef:'U',company:doc.company,revision:1,total:955000,posted:true};
 for(const matches of [[],[r,r],[{...r,company:'other'}],[{...r,total:9999}],[{...r,key:'other'}]])
   assert.equal(u.recover(doc,matches,[bill]).ok,false);
 assert.equal(u.recover(doc,[r],[bill,bill]).ok,false);
 assert.equal(u.recover(doc,[r],[{...bill,revision:2}]).ok,false);
 assert.equal(u.recover(doc,[r],[bill]).ok,true);
});
test('UT-04 AC-09-09 AC-09-10 · номер 1С только после проведения',async()=>{
 assert.equal((await u.accepted({},{posted:true,number:'00УТ-019598',site:101})).label,'Заказ № 101 — 19598');
 assert.equal((await u.accepted({},{posted:false,number:'00УТ-019598',site:101})).label,'Заказ № 101');
});
test('UT-05 AC-09-12 AC-09-14 AC-27-06 AC-61-03 · сравнение с первым снимком',async()=>{
 assert.equal((await u.changes({},{initial:100,changes:[90,100]})).showDiff,false);
 assert.equal((await u.changes({},{initial:100,changes:[90]})).showDiff,true);
});
test('UT-06 AC-09-11 AC-09-13 AC-10-02 · количество по строкам, складу и серии',async()=>{
 assert.equal((await u.coverage({},{required:10,posted:9,paid:true})).publishReady,false);
 const line={id:18,qty:10,revision:1,warehouse:'M',series:'a',posted:true,stage:'ready'};
 for(const patch of [{qty:9},{qty:11},{id:19},{warehouse:'R'},{revision:2},{posted:false},{stage:'draft'}])
  assert.equal(u.stock(order,[{...line,...patch}]).ready,false);
 assert.equal(u.stock(order,[line,line]).ready,false);
 assert.equal(u.stock(order,[{...line,qty:5},{...line,qty:5,series:'b'}]).ready,true);
 assert.equal(u.stock(order,[line]).shipped,false);
 assert.equal(u.stock(order,[{...line,stage:'shipped'}]).shipped,true);
});
test('UT-07 AC-09-04 AC-51-03 · сумма без связи не является оплатой',async()=>{
 assert.equal((await u.settlement({},{sameAmount:true,codeMatch:false,onlyAmount:true})).manual,true);
 const doc={ref:'R',bill:'B',code:'C',number:'00УТ-019598'};
 const row={ref:'P',orderRef:'R',bill:'B',posted:true,method:'transfer',paid:455000,code:'C',purpose:'Оплата по заказу №УТ-19598 от 24.12.2026'};
 for(const patch of [{code:''},{bill:'X'},{purpose:'УТ-195980'},{orderRef:'R2'}]) assert.equal(u.money(doc,[{...row,...patch}]).manual,true);
 assert.equal(u.money(doc,[row,row]).paid,455000);
 assert.equal(u.money(doc,[row,{...row,ref:'P2',method:'cash'}]).paid,910000);
});
