'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {openStore,mismatch}=require('../store.cts');
const {context}=require('../replay/context.cts');
const {ledger,rehearse}=require('../replay/recovery.cts');
const {audit,summary}=require('../replay/index.cts');
const {cjm,detail}=require('../view.cts');
const {synchronizer}=require('../sync.cts');
const stamp='2026-12-29T02:01:03Z';
const blocked='secret-draft';
function record(id=756781){
  return {id:String(id),order:{id,total:9200,status:'confirmed',points_used:100,
    details:{method:'courier',delivery_price:450},items:[{price:4600,qty:2,product_id:23}]},
    related:{buyer:{phone:'+70000000001',name:'SECRET'},payments:[],points:[]},events:[{id:88,note:'SECRET'}]};
}
const control={orders:1,open:1,gross:920000};
const reports={readOnly:true,source:'sample',count:1};
function make(t){
  const s=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>s.close());
  return s;
}
test('V2 rule bundle is derived from this checkout without loading the shop',()=>{
  require('node:child_process').execFileSync(process.execPath,[require.resolve('../compile-rules.cts'),'--check']);
});
test('Legacy shipping included once, V2 shipping and points already included',()=>{
  const row=record();
  assert.equal(context(row).total,955000);
  assert.equal(context(row).order.items[0].cash,910000);
  assert.equal(mismatch(row,{posted:true,totalCents:955000}),false);
  assert.equal(mismatch(row,{posted:true,totalCents:910000}),true);
  const page=detail({row:{...row,ut:{posted:true,totalCents:910000}}});
  assert.match(page,/доставка учтена отдельно/);
  assert.match(page,/9\s550 ₽/);
  row.order.details={version:2,method:'delivery',feeCents:45000};
  row.order.total=9550;row.order.items[0].cash=910000;
  assert.equal(context(row).total,955000);
  assert.equal(mismatch(row,{posted:true,totalCents:955000}),false);
  row.order.items[0].cash=100;
  assert.equal(context(row),null);
});
test('Complete CJM pass preserves drafts and sessions, excludes tombstones and publishes only totals',async t=>{
  const s=make(t);
  s.page([record(),record(9999)]);s.publish({...reports,count:2},stamp);
  s.page([record()]);s.publish(reports,stamp);
  s.draft('756781',1,{note:blocked});
  const before=s.status();
  const r=await audit(s,{control},stamp);
  assert.equal(r.scanned,1);assert.equal(r.usable,1);
  assert.equal(r.errors,0);assert.equal(r.recovered,true);assert.equal(r.matched,true);
  assert.equal(Object.keys(r.tasks).length,27);
  assert.ok(Object.values(r.tasks).every(x=>x.runs===1&&x.checks>0));
  assert.equal(r.tasks['RET-08'].observed,0);
  assert.equal(r.tasks['MSG-02'].observed,0);
  assert.deepEqual(s.status(),before);
  assert.equal(s.get('756781').draft.note,blocked);
  const page=cjm({report:r,status:{...s.status(),matched:true,readOnly:true},token:'a'});
  assert.equal(page.match(/data-task=/g).length,27);
  assert.match(page,/Восстановлено ключей без повторов/);
  assert.doesNotMatch(page,/SECRET|70000000001|secret-draft/);
  r.examples['RET-08'].issues.push('756781');
  assert.doesNotMatch(JSON.stringify(summary(r)),/756781|SECRET|70000000001|secret-draft|examples|invalidRows/);
});
test('A new poll cannot replace an order already pinned for replay',t=>{
  const s=make(t);
  s.page([record()]);s.publish(reports,stamp);
  const pinned=s.pin();
  const next=record();next.order.status='delivered';
  s.page([next]);s.publish(reports,stamp);
  assert.equal(s.get(next.id).order.status,'delivered');
  const [{row,history}]=[...pinned()];
  assert.equal(row.order.status,'confirmed');assert.equal(history.length,0);
});
test('Malformed lines cannot become a successful replay. Independent totals detect a missing row',async t=>{
  const s=make(t),row=record();
  row.order.items=[];
  s.page([row]);s.publish(reports,stamp);
  const r=await audit(s,{control:{...control,orders:2}},stamp);
  assert.equal(r.matched,false);assert.equal(r.invalid,1);
  assert.equal(r.tasks['PAY-01'].runs,0);assert.equal(r.tasks['CUT-02'].errors,1);
});
test('An interrupted copy resumes the exact set. Duplicate keys cannot overwrite a different event',async()=>{
  const check=ledger();
  check.capture(record());check.capture(record(98));
  assert.equal(check.entries.length,4);
  assert.ok(check.entries.flat().every(k=>/^[a-f0-9]{64}$/.test(k)));
  assert.deepEqual(await rehearse(check.entries),{keys:4,recovered:true,duplicates:0});
  check.capture(record());
  await assert.rejects(rehearse(check.entries),/UNIQUE/);
});
test('After each successful refresh the runner verifies the newly committed snapshot',async t=>{
  const s=make(t);
  const postgres={sourceId:()=>reports.source,scan:async(url,page,opts)=>{
    opts.audit.control=control;page([record()]);return reports;
  }};
  const sync=synchronizer(s,{SHADOW_SOURCE_URL:'example'},{postgres,access:{available:async()=>true}});
  await sync.site();
  assert.equal(sync.audit().errors,0);
  assert.equal(sync.audit().stamp,s.status().syncedAt);
  assert.ok(sync.status().owner);
});
test('Legacy cumulative allocation exactly matches deskRedemption, including a half kopeck',()=>{
  const row=record();row.order.total=4520;row.order.points_used=500;
  row.order.items=[{price:550.31,qty:1},{price:3969.69,qty:1}];
  const amounts=[];
  require('../../public/deskRedemption').fits(row.order.items,4520,500,(_,x)=>amounts.push(Math.round(x*100)));
  assert.deepEqual(amounts,[48943,353057]);
  assert.deepEqual(context(row).order.items.map(x=>x.cash),amounts);
  row.order.details={version:2,feeCents:null,method:'delivery'};
  assert.equal(require('../amount.mts').amounts(row.order).provisional,true);
  assert.match(detail({row}),/Не согласована/);
});
test('A changed order does not inherit evidence for an older 1C revision',async t=>{
  const s=make(t),row=record();
  const ref='10000000-0000-4000-8000-000000000020';
  row.related.ut={ref,state:'synced',version:'1'};
  s.page([row]);s.publish(reports,stamp);
  s.reconcile(s.next(1),{ref,posted:true,version:'1',totalCents:955000},1);
  assert.equal([...s.pin()()][0].row.ut.version,'1');
  row.related.ut.version='2';s.page([row]);s.publish(reports,stamp);
  assert.equal(s.get(row.id).pending,true);
  assert.equal([...s.pin()()][0].row.ut,null);
  const r=await audit(s,{control},stamp);
  assert.equal(r.read,0);
  assert.equal(r.tasks['UT-04'].observed,0);
});
test('One invoice mismatch triggers one isolated hold and one extra read, no extra creation',async t=>{
  const s=make(t),r=record();
  const ref='10000000-0000-4000-8000-000000000020';
  r.related.ut={ref,number:'УТ-120',version:'a',state:'synced'};
  let reads=0,now=Date.parse(stamp);
  const onec={createOnec:()=>async id=>{
    reads++;assert.equal(id,ref);
    return {ref,version:'a',number:'УТ-120',posted:true,deleted:false,totalCents:955000,
      items:[{packs:2,amountCents:955000}],invoices:[{posted:true,totalCents:955001,ref:'test'}]};
  }};
  const postgres={sourceId:()=>reports.source,scan:async(url,page,o)=>{
    o.audit.control=control;page([r]);return reports;
  }};
  const sync=synchronizer(s,{SHADOW_SOURCE_URL:'local',SHADOW_ONEC_URL:'fake'},
    {postgres,onec,clock:()=>now,access:{available:async()=>true}});
  await sync.site();await sync.document();now+=10000;
  await sync.site();
  assert.deepEqual(sync.audit().issues,{distinct:1,both:1,blocked:1,rechecked:0,reasons:{amount:1}});
  assert.match(detail({row:s.get(r.id)}),/Сумма счёта отличается от суммы заказа 1С/);
  await sync.document();now+=10000;await sync.site();await sync.document();
  assert.equal(reads,2);
  assert.equal(sync.audit().issues.rechecked,1);
  assert.equal(sync.audit().errors,0);
  assert.doesNotMatch(JSON.stringify(summary(sync.audit())),/756781|955001|УТ-120/);
});
test('A stale debt is not used for reminders. SMS acceptance never qualifies as delivery',async()=>{
  const row=record();
  row.related.ut={ref:'abc',version:'1'};
  row.related.ut_payment={ref:'abc',state:'partial',total:'955000',paid:'30000',due:'925000',stale:false,source_version:'s:1:confirmed:1'};
  row.related.sms={attempts:2,accepted:1,uncertain:1,other:true};
  row.events=[{id:'v2-22',note:'accepted'},{id:'v2-23',note:'accepted'}];
  const c=await require('../replay/contacts.cts')(row,context(row));
  const u=await require('../replay/ut.cts')(row,context(row));
  assert.equal(u['UT-04'].conflict,true);
  assert.equal(u['UT-07'].observed,false);
  assert.equal(c['MSG-05'].observed,false);
  assert.equal(c['MSG-02'].observed,true);
  assert.equal(c['MSG-04'].conflict,true);
});

test('Сверка отличает пустую выборку, обновление остатков и предупреждение после отмены',async t=>{
  const s=make(t);
  s.page([record()]);s.publish(reports,stamp);
  const at=Date.parse('2026-11-11T07:12:00Z'),fields={mini:new Map(),products:new Map([[23,{valid:true,at,stores:{Варшавка:9}}]])};
  const source=await audit(s,{control,fields},stamp);
  const report=require('../replay/integrations.cts').withAvailability(source,
    {products:[{id:23,sku:'SKU<test>'}]},{stocks:new Map([[23,{Варшавка:4,СПБ:0}]]),at:stamp,
      hasStock:(id,store)=>id===23&&store==='Варшавка'},[{id:'Варшавка'},{id:'СПБ'}]);
  report.integrations.diffs=[{id:'22',site:3270100,total:3270100,bill:3622200},{id:'34',cancelled:true,total:0,printed:201600}];
  const page=cjm({report,status:{...s.status(),matched:true,readOnly:true},role:'admin',token:'a'});
  const panel=id=>page.split('data-integration="'+id+'"')[1].split('</article>')[0];
  assert.match(panel('C14'),/Нет данных для проверки/);
  assert.doesNotMatch(panel('C14'),/Проверено заказов/);
  assert.match(panel('E12'),/Проверено фасовок · 1/);
  assert.match(panel('E12'),/Копия каталога · 11\.11\.(?:20)?26, 10:12/);
  assert.match(panel('E12'),/Есть данные последнего обновления · 1/);
  assert.match(panel('E12'),/Из них только по части складов · 1/);
  assert.match(panel('E12'),/В сверке такой ноль не учитываем/);
  assert.doesNotMatch(panel('E12'),/свеж/);
  assert.match(panel('E12'),/Снимок остатков на витрине · 29\.12\.(?:20)?26, 05:01/);
  assert.match(panel('E12'),/SKU&lt;test&gt;[\s\S]*Москва · 9 → 4 шт/);
  assert.match(page,/Действующие заказы · 1[\s\S]*№ 22[\s\S]*Отменённые заказы · 1[\s\S]*№ 34[\s\S]*Указание курьеру 2\s016 ₽/);
  assert.doesNotMatch(JSON.stringify(summary(report)),/SKU<test>|Варшавка|201600|3270100|756781/);
});
