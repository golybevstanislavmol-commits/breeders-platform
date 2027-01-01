'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const crypto=require('node:crypto');
const {openStore,mismatch}=require('../store.cts');
const {synchronizer}=require('../sync.cts');
const key=()=>crypto.randomBytes(32).toString('base64url');
const stamp='2026-12-29T00:00:00.000Z';
const ref='3984935d-e21a-4696-b66f-59d454c63a77';
const sample=(i=12)=>({id:String(i),order:{id:i,status:'new',total:'610.30',points_used:20,items:[],address:'Проспект Тестовый'},
  related:{ut:{ref},buyer:{name:'Покупатель теста',phone:'+70000000001'}},events:[{id:1,note:'Событие'}]});
const report={source:'example',count:1,readOnly:true};
const invoice={ref,version:'001',posted:true,totalCents:59030};
const now=Date.parse(stamp);
const connect=t=>{const store=openStore(':memory:',key());t.after(()=>store.close());return store};
function accept(store,record=sample()){store.page([record]);store.publish(report,stamp)}

test('Все страницы появляются одновременно. Обрыв или смена источника не портят текущую копию',t=>{
  const s=connect(t);
  accept(s);
  for(const item of [{count:2},{source:'other'},{readOnly:false}]){
    s.page([sample(17)]);
    assert.equal(s.get(17),null);
    assert.throws(()=>s.publish({...report,...item},stamp));
    assert.equal(s.get(12).removed,false);
    assert.equal(s.status().count,1);
    s.clear();
  }
  s.page([sample(12)]);
  assert.throws(()=>s.page([sample(12)]));
  s.clear();
  assert.throws(()=>s.page([{...sample(17),id:12}]));
  assert.equal(s.get(17),null);
});
test('Неизменённый заказ не дублируется, исторические записи и исчезновения видны',t=>{
  const s=connect(t);
  for(let i=0;i<3;i++)accept(s);
  assert.equal(s.status().changes,0);
  const r=sample();r.order.total='710.30';r.events.push({id:2,status:'confirmed'});
  accept(s,r);
  assert.equal(s.history(12)[0].order.total,'610.30');
  assert.equal(s.get(12).events.length,2);
  accept(s,sample(55));
  assert.equal(s.get(12).removed,true);
  assert.equal(s.draft(12,3,{}),false);
  assert.equal(s.status().count,1);
  accept(s,r);
  assert.equal(s.get(12).revision,4);
  assert.equal(s.get(55).removed,true);
});
test('Проба локальна и привязана к исходной версии, сверка защищена от опоздавших ответов',t=>{
  const s=connect(t);accept(s);
  const job=s.next(now);
  const draft={note:'заметка',total:'30.00',status:'delivered'};
  assert.ok(s.draft(12,1,draft));
  accept(s);
  assert.deepEqual(s.get('12').draft,draft);
  assert.equal(s.get('12').order.total,'610.30');
  const changed=sample();changed.order.status='confirmed';accept(s,changed);
  assert.equal(s.draft(12,1,draft),false);
  assert.equal(s.get(12).draft,null);
  s.reconcile(job,invoice,now);
  assert.equal(s.get(12).ut,null);
  s.reconcile(s.next(now),invoice,now);
  assert.equal(s.get(12).different,false);
  assert.equal(s.next(now),null);
  assert.equal(s.get(12).revision,3);
  s.reconcile(s.next(now+600000),invoice,now+600000);
  assert.equal(s.get(12).revision,3);
  s.reconcile(s.next(now+1200000),{...invoice,totalCents:80000},now+1200000);
  assert.equal(s.status().different,1);
  s.reconcile(s.next(now+1800000),null,now+1800000);
  assert.equal(s.get(12).failed,true);
  assert.equal(s.get(12).ut.totalCents,80000);
  assert.equal(s.status().failed,1);
});
test('Баллы вычитаются один раз с учётом схемы V2',()=>{
  const row=sample();
  assert.equal(mismatch(row,invoice),false);
  row.order.details={version:2};
  assert.equal(mismatch(row,invoice),true);
  assert.equal(mismatch(row,{...invoice,totalCents:61030}),false);
  assert.equal(mismatch(row,{...invoice,totalCents:61030,deleted:true}),true);
});
test('Хранилище переживает перезапуск и не содержит контактов, текстов и черновиков в открытом виде',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ll-shadow-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'orders.sqlite'),secret=key(),s=openStore(file,secret);
  accept(s);s.draft('12',1,{note:'local-draft-only'});
  for(const name of fs.readdirSync(dir)){
    const bin=fs.readFileSync(path.join(dir,name));
    for(const term of ['+70000000001','Проспект','Покупатель теста','local-draft-only',ref])assert.equal(bin.includes(term),false);
  }
  s.close();
  assert.throws(()=>openStore(file,key()),/KEY_MISMATCH/);
  const again=openStore(file,secret);
  assert.equal(again.get(12).draft.note,'local-draft-only');
  assert.equal(again.list('ТЕСТОВЫЙ').total,1);
  assert.equal(again.list('покупатель').rows[0].related.buyer.phone,'+70000000001');
  again.close();
});
test('Повторы после прерывания не задваивают историю, один запрос к одному источнику одновременно',async t=>{
  const s=connect(t);let complete=false,attempts=0;
  const pg={sourceId:()=>report.source,scan:async(url,batch)=>{
    attempts++;batch([sample()]);await new Promise(r=>setImmediate(r));
    if(!complete)throw Error('interrupt');
    return report;
  }};
  const mock={createOnec:()=>async id=>{assert.equal(id,ref);return invoice}};
  const sync=synchronizer(s,{SHADOW_SOURCE_URL:'fake',SHADOW_ONEC_URL:'fake'},{postgres:pg,onec:mock,clock:()=>now});
  await Promise.all([sync.site(),sync.site()]);
  assert.equal(attempts,1);assert.equal(sync.status().source,'error');assert.equal(s.status().count,0);
  complete=true;await sync.site();await sync.document();
  assert.equal(sync.status().readOnly,true);assert.equal(s.get(12).ut.ref,ref);
  await sync.site();assert.equal(s.get(12).revision,2);
});

test('Номер заказа и номер УТ не подменяются цифрами чужого адреса и телефона',t=>{
  const s=connect(t),first=sample(100),second=sample(1001);
  first.related.ut.number='00УТ-019766';
  second.order.address='Дом 100';
  s.page([first,second]);
  s.publish({...report,count:2},stamp);
  for(const q of ['100','№ 100','Заказ №100','#100','№ 00ут-019766'])
    assert.deepEqual(s.list(q).rows.map(x=>x.id),['100']);
  assert.equal(s.list('#10').total,0);
  assert.equal(s.list('Дом 100').total,1);
});

test('Полные телефоны в архиве ищутся с маской, без неё и с 8. Закрытые контакты исключены',t=>{
  const s=connect(t);
  const rows=[100,101,102,103].map(sample);
  rows[0].order.details={buyer_phone:'+7 999 000 00 01',recipientOther:true,recipientPhone:'8 (912) 123-45-67'};
  rows[1].order.details={for_other:true,phone:'4951234567'};
  rows[2].related.buyer.stopped=true;
  rows[3].related.buyer.unavailable=true;
  for(const row of rows.slice(2)){
    row.order.details={buyer_phone:'+79990000001',recipientPhone:'+79121234567',phone:'+74951234567'};
    row.related.buyer.phone='+79121234567';
  }
  s.page(rows);
  s.publish({...report,count:rows.length},stamp);
  for(const q of ['+7 (912) 123-45-67','89121234567','9121234567','+7 999 000-00-01'])
    assert.deepEqual(s.list(q).rows.map(r=>r.id),['100']);
  assert.deepEqual(s.list('8 (495) 123‑45‑67').rows.map(r=>r.id),['101']);
  assert.deepEqual(s.list('№ 100').rows.map(r=>r.id),['100']);
  assert.equal(s.list('000000001').total,2);
});
