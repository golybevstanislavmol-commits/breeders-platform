const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {Pool}=require('pg');
const {startLocal}=require('../scripts/local-test');
const {draft,exchange}=require('../src/onec/exchange');
const {previous,automatic,tick,confirm,cancel,enqueue}=require('../src/onec/queue');
const {stock}=require('../src/onec/orderStock');
const item=id(),wh=id(),partner=id(),party=id(),vat=id(),unit=id(),ref=id(),agreement=id(),org=id(),currency=id();
const map={partner,party,warehouse:wh};
function fake(){
 let version=0;
 const io={invoice:require('./invoiceFake')(),creates:0,patches:0,posts:0,
  warehouse:async()=> 'clear',
  lookup:async()=>structuredClone(io.x),
  create:async d=>{io.creates++;io.x={...structuredClone(d),Number:'UT-91',Ref_Key:ref,DataVersion:String(++version)}},
  patch:async(k,p)=>{assert.equal(k,ref);io.patches++;Object.assign(io.x,structuredClone(p),{DataVersion:String(++version)})},
  post:async k=>{assert.equal(k,ref);io.posts++;Object.assign(io.x,{Posted:true,Согласован:true,DataVersion:String(++version)})},
  stock:async d=>d.Товары.map(t=>{
   const x=io.x?.Posted&&io.x.Товары.find(v=>v.Номенклатура_Key===t.Номенклатура_Key&&!v.Отменено);
   const shipping=x?.ВариантОбеспечения==='Отгрузить'?x.Количество:0;
   return {reserved:x&&!shipping?t.Количество:0,free:80,shipping,paperwork:shipping,picking:false,need:0};
  })
 };
 return io;
}
function job(){
 return {action:'create',doc:{НомерПоДаннымКлиента:'KM-000123',Партнер_Key:partner,Контрагент_Key:party,Склад_Key:wh,
  СуммаДокумента:512,СкидкиРассчитаны:true,Статус:'КОбеспечению',ЭтапыГрафикаОплаты:[{СуммаПлатежа:512}],
  Товары:[{Номенклатура_Key:item,Количество:1,КоличествоУпаковок:1,Цена:512,СуммаСНДС:512,Отменено:false}]}};
}
test('Потерянный ответ создания не порождает дубль',async()=>{
 const io=fake(),j=job(),create=io.create;
 io.create=async d=>{await create(d);throw Error('timeout')};
 await assert.rejects(exchange(j,p=>Object.assign(j,p),io),/timeout/);
 const result=await exchange(j,assert.fail,io);
 assert.equal(io.creates,1);assert.equal(result.posted,true);
 io.x=null;
 await assert.rejects(exchange(j,assert.fail,io),/попытки/);
 assert.equal(io.creates,1);
});
test('Чужой номер, недостаток остатка и параллельная правка блокируют запись',async()=>{
 const io=fake(),j=job();
 const stock=io.stock;
 io.stock=async()=>[{free:0,reserved:0,shipping:0}];
 await assert.rejects(exchange(j,assert.fail,io),/Недостаточно/);
 io.stock=stock;
 await io.create(j.doc);
 await assert.rejects(exchange(j,assert.fail,io),/занят/);
 j.ref=ref;j.action='cancel';j.version='old';io.x.Posted=true;
 await assert.rejects(exchange(j,assert.fail,io),/изменён/);
 assert.equal(io.patches,0);
});
test('Правка комментария · версия 1С, потеря ответа PATCH и повтор без дубля',async()=>{
 const io=fake(),j=job();
 Object.assign(j.doc,{Комментарий:'До',ТребуетсяДоставка:false});
 const save=p=>Object.assign(j,p);
 Object.assign(j,await exchange(j,save,io),{action:'edit',prior:structuredClone(j.doc),revision:{details:{payment:'cash'}}});
 j.doc.Комментарий='После';
 io.x.DataVersion='changed';
 await assert.rejects(exchange(j,save,io),/изменён в 1С/);
 io.x.DataVersion=j.version;
 io.x.Статус='Закрыт';
 await assert.rejects(exchange(j,save,io),/изменён в 1С/);
 io.x.Статус='КОбеспечению';
 io.x.Комментарий='Чужая правка';
 await assert.rejects(exchange(j,save,io),/изменён в 1С/);
 io.x.Комментарий='До';
 assert.equal(io.patches,0);
 const patch=io.patch;
 io.patch=async(k,p)=>{
  assert.deepEqual(p,{Комментарий:'После'});
  await patch(k,p);
  throw Error('timeout');
 };
 await assert.rejects(exchange(j,save,io),/timeout/);
 const result=await exchange(j,save,io);
 assert.equal(io.patches,1);
 assert.equal(io.creates,1);
 assert.equal(io.posts,2);
 assert.equal(result.posted,true);
 assert.equal(result.balances[0].reserved,1);
});
test('Ордер при нуле к отгрузке блокирует изменение, отмену и проведение',async()=>{
 for(const action of ['edit','cancel','create']){
  for(const state of ['locked','unknown']){
   const j=job(),io=fake();
   await io.create(j.doc);
   if(action==='create')j.attempted=true;
   else{
    io.x.Posted=true;
    Object.assign(j,{action,ref,version:io.x.DataVersion,prior:structuredClone(j.doc)});
    if(action==='edit')j.doc.Товары[0].Количество=2;
   }
   io.warehouse=async key=>{assert.equal(key,ref);return state};
   await assert.rejects(exchange(j,assert.fail,io),e=>e.warehouse===state);
   assert.equal(io.patches,0);
   assert.equal(io.posts,0);
  }
 }
});
test('Ордер появляется во время сверки остатков или между PATCH и проведением',async()=>{
 for(const afterPatch of [false,true]){
  const j=job(),io=fake();
  await io.create(j.doc);
  io.x.Posted=true;
  Object.assign(j,{action:'edit',ref,version:io.x.DataVersion,prior:structuredClone(j.doc)});
  j.doc.Товары[0].Количество=2;
  const stock=io.stock;
  let checked=false;
  io.stock=async(...args)=>{checked=true;return stock(...args)};
  io.warehouse=async()=> (afterPatch?io.patches:checked)?'locked':'clear';
  await assert.rejects(exchange(j,assert.fail,io),/расходный ордер/);
  assert.equal(io.patches,Number(afterPatch));
  assert.equal(io.posts,0);
 }
});
test('Сверка видит новый ордер без смены версии заказа и без записи в УТ',async()=>{
 const j=job(),io=fake();
 Object.assign(j,await exchange(j,p=>Object.assign(j,p),io),{action:'poll'});
 for(const state of ['locked','unknown','clear']){
  io.warehouse=async()=>state;
  const result=await exchange(j,assert.fail,io);
  assert.equal(result.warehouse,state);
  assert.equal(result.version,j.version);
 }
 assert.equal(io.posts,1);
 assert.equal(io.patches,0);
});
test('Резерв отделён по заказу и складу',async()=>{
 const rows=await stock(job().doc,ref,async path=>path.includes('Отгрузке')?
  [[wh,ref,2],[wh,id(),5],[id(),ref,4]].map(([Склад_Key,ДокументОтгрузки,ВРезервеBalance])=>({Склад_Key,ДокументОтгрузки,ВРезервеBalance,КОтгрузкеBalance:0})):
  [{Склад:wh,ВНаличииBalance:80,РезервироватьНаСкладеBalance:7,ЗаблокированоВНаличииBalance:1}]);
 assert.equal(rows[0].reserved,2);assert.equal(rows[0].free,72);
});
test('Потребность относится только к этому заказу, складу и характеристике',async()=>{
 const d=job().doc,variant=id();
 const type='StandardODATA.Document_ЗаказКлиента';
 d.Товары[0].Характеристика_Key=variant;
 const [b]=await stock(d,ref,async path=>path.includes('Отгрузке')?[]:
  [[wh,ref,variant,type,2],[wh,ref,variant,type,1],[wh,ref,id(),type,8],[id(),ref,variant,type,3],
   [wh,id(),variant,type,4],[wh,ref,variant,'other',5]].map(([Склад,Заказ,Характеристика_Key,Заказ_Type,КОбеспечениюBalance])=>
    ({Склад,Заказ,Характеристика_Key,Заказ_Type,КОбеспечениюBalance,ВНаличииBalance:0,РезервироватьНаСкладеBalance:0,ЗаблокированоВНаличииBalance:0})));
 assert.equal(b.need,3);
 assert.equal(b.reserved,0);
});
function retailJob(){
 const j=job(),t=j.doc.Товары[0];
 Object.assign(j,{map:{retail:true},names:['Товар А']});
 Object.assign(t,{КлючСвязи:'1',ИдентификаторСтроки:id(),ВариантОбеспечения:'СоСклада',Упаковка_Key:unit,
   Количество:6,КоличествоУпаковок:3,Цена:10.01,Сумма:30.03,СуммаСНДС:30.03,СуммаНДС:5.42});
 j.doc.СуммаДокумента=j.doc.ЭтапыГрафикаОплаты[0].СуммаПлатежа=30.03;
 return j;
}
test('Тексты 1С · пустые поля при создании и правке, повтор после потери ответа без дублей',async()=>{
 const info='ДополнительнаяИнформацияПоДоставке';
 for(const clear of [false,true]){
  const j=retailJob(),io=fake(),save=p=>Object.assign(j,p);
  j.manualNotes=true;
  Object.assign(j.doc,{Комментарий:clear?'Складу':'',[info]:clear?'Курьеру':'',ТребуетсяДоставка:true,
   АдресДоставки:'Москва',АдресДоставкиЗначение:'{"type":"Адрес","value":"Москва"}',
   АдресДоставкиЗначенияПолей:'<КонтактнаяИнформация Представление="Москва"/>',
   СкладыСведенияДоставки:[{Склад_Key:wh,ТочкаСклада_Key:id(),ЗонаСклада_Key:id()}]});
  const create=io.create;
  io.create=async d=>{await create(d);throw Error('timeout')};
  await assert.rejects(exchange(j,save,io),/timeout/);
  const result=await exchange(j,save,io);
  assert.equal(io.creates,1);
  assert.equal(io.posts,1);
  if(clear){
   Object.assign(j,result,{action:'edit',prior:structuredClone(j.doc),revision:{details:{onecNotes:{order:'',delivery:''}}}});
   j.doc.Комментарий=j.doc[info]='';
   const patch=io.patch;
   io.patch=async(k,p)=>{
    assert.deepEqual(p,{Комментарий:'',[info]:''});
    await patch(k,p);
    throw Error('timeout');
   };
   await assert.rejects(exchange(j,save,io),/timeout/);
   assert.equal((await exchange(j,save,io)).posted,true);
   assert.equal(io.patches,1);
   assert.equal(io.posts,2);
  }
  assert.equal(io.x.Комментарий,'');
  assert.equal(io.x[info],'');
  assert.equal(io.x.НомерПоДаннымКлиента,'KM-000123');
 }
});
test('Тексты 1С · сверка ручного комментария после проведения не пропускает скрытые дописки',async()=>{
 const j=retailJob(),io=fake(),save=p=>Object.assign(j,p);
 j.manualNotes=true;
 j.doc.Комментарий='';
 const post=io.post;
 io.post=async key=>{
  await post(key);
  io.x.Комментарий='Заказ сайта № KM-000123';
 };
 await assert.rejects(exchange(j,save,io),/Комментарий в 1С отличается/);
 await assert.rejects(exchange(j,save,io),/Комментарий в 1С отличается/);
 assert.equal(io.creates,1);
 assert.equal(io.posts,1);
});
test('Тексты 1С · значимые пробелы сохраняются, переводы строк УТ не вызывают лишнего PATCH',async()=>{
 const j=retailJob(),io=fake(),save=p=>Object.assign(j,p);
 j.manualNotes=true;
 Object.assign(j.doc,{Комментарий:'Складу\nПроверить',ТребуетсяДоставка:false});
 Object.assign(j,await exchange(j,save,io),{action:'edit',prior:structuredClone(j.doc),revision:{details:{}}});
 io.x.Комментарий='Складу\r\nПроверить';
 Object.assign(j,await exchange(j,save,io));
 assert.equal(io.patches,0);
 j.doc.Комментарий='  Складу\nПроверить';
 await exchange(j,save,io);
 assert.equal(io.patches,1);
 assert.equal(io.x.Комментарий,j.doc.Комментарий);
});
test('Розница · полное и частичное отсутствие, целые упаковки, НДС, потеря ответа и отмена',async()=>{
 for(const free of [0,3,6]){
  const j=retailJob(),io=fake(),save=p=>Object.assign(j,p);
  const reserved=2*Math.floor(free/2),need=6-reserved;
  io.stock=async d=>d.Товары.map(()=>({free,shipping:0,reserved:io.x?.Posted&&!io.x.Товары[0].Отменено?reserved:0,
   need:io.x?.Posted&&!io.x.Товары[0].Отменено?need:0}));
  const create=io.create;
  io.create=async d=>{await create(d);throw Error('timeout')};
  await assert.rejects(exchange(j,save,io),/timeout/);
  assert.deepEqual(io.x.Товары,j.doc.Товары);
  const result=await exchange(j,save,io);
  assert.equal(io.creates,1);
  assert.equal(io.posts,1);
  const lines=io.x.Товары;
  assert.equal(lines.length,free===3?2:1);
  for(const key of ['КлючСвязи','ИдентификаторСтроки','LineNumber'])
   assert.equal(new Set(lines.map(t=>t[key])).size,lines.length);
  for(const key of ['Сумма','СуммаСНДС','СуммаНДС'])
   assert.equal(lines.reduce((n,t)=>n+Math.round(t[key]*100),0),key==='СуммаНДС'?542:3003);
  assert.equal(lines.find(t=>t.ВариантОбеспечения==='КОбеспечению')?.Количество||0,need);
  assert.equal(lines.find(t=>t.ВариантОбеспечения==='СоСклада')?.Количество||0,reserved);
  assert.equal(result.pendingSupply[0]?.need||0,need);
  const rows=Object.values(result.lineStatuses.byLine)[0];
  assert.deepEqual(rows,[
   {mode:'СоСклада',packs:reserved/2,inReserve:true},
   {mode:'КОбеспечению',packs:need/2,inReserve:false}
  ].filter(r=>r.packs));
  Object.assign(j,result,{action:'cancel'});
  const cancelled=await exchange(j,save,io);
  assert.equal(cancelled.closed,true);
  assert.deepEqual(Object.values(cancelled.lineStatuses.byLine)[0],[{mode:'Отменено',packs:3,inReserve:false}]);
 }
});
test('При сверке вариант строки берётся из УТ даже без изменения статуса заказа',async()=>{
 const j=retailJob(),io=fake();
 Object.assign(j,await exchange(j,p=>Object.assign(j,p),io),{action:'poll'});
 io.x.Товары[0].ВариантОбеспечения='Отгрузить';
 io.stock=async()=>[{reserved:0,shipping:6,need:0,free:0}];
 const result=await exchange(j,assert.fail,io);
 assert.equal(result.remote,j.remote);
 assert.equal(j.doc.Товары[0].ВариантОбеспечения,'СоСклада');
 assert.deepEqual(Object.values(result.lineStatuses.byLine)[0],[{mode:'Отгрузить',packs:3,inReserve:false}]);
 assert.equal(io.patches,0);
 assert.equal(io.posts,1);
});
test('Разные фасовки одного товара делят остаток и сохраняют уже занятые упаковки',()=>{
 const {allocate,totals}=require('../src/onec/orderSupply');
 const j=retailJob(),a=j.doc.Товары[0];
 const b={...a,Упаковка_Key:id(),ИдентификаторСтроки:id(),КлючСвязи:'2',Количество:3};
 const doc={...j.doc,Товары:[a,b]},balances=[0,1].map(()=>({free:2,reserved:3}));
 const plan=allocate(doc,balances,{Товары:[b]},['Большая','Малая'],assert.ok);
 assert.deepEqual(plan.doc.Товары.map(t=>t.Количество),[2,4,3]);
 assert.equal(plan.doc.Товары[2].ИдентификаторСтроки,b.ИдентификаторСтроки);
 assert.deepEqual(totals(plan.doc)[0],{reserved:5,need:4});
 const retry=allocate(doc,balances,plan.doc,['Большая','Малая'],assert.ok);
 assert.deepEqual(plan.doc,retry.doc);
});
test('Правка · замена резервируемого товара отсутствующим, проверка снятия резерва и потребности',async()=>{
 for(const fail of ['','need','removed','shipping']){
  const j=retailJob(),io=fake(),save=p=>Object.assign(j,p);
  await io.create(j.doc);
  await io.post(ref);
  Object.assign(j,{ref,version:io.x.DataVersion,action:'edit',prior:structuredClone(j.doc),revision:{details:{}}});
  const next=id();
  Object.assign(j.doc.Товары[0],{Номенклатура_Key:next,ИдентификаторСтроки:id(),КлючСвязи:'2'});
  io.stock=async d=>d.Товары.map(t=>({free:0,shipping:fail==='shipping'?1:0,
   reserved:t.Номенклатура_Key===item&&(!io.patches||fail==='removed')?6:0,
   need:t.Номенклатура_Key===next&&io.patches&&fail!=='need'?6:0}));
  if(fail)await assert.rejects(exchange(j,save,io),/потребность|отгрузка/);
  else{
   const result=await exchange(j,save,io);
   assert.equal(result.pendingSupply[0].need,6);
   assert.equal(result.balances[0].reserved,0);
   assert.equal(io.x.Товары[0].ВариантОбеспечения,'КОбеспечению');
  }
  assert.equal(io.patches,fail==='shipping'?0:1);
  assert.equal(io.creates,1);
 }
});
test('PostgreSQL · подтверждение, изменение, сверка и отмена с возвратом баллов',async t=>{
 process.env.TEST_PORT='35446';
 const {db,close,base}=await startLocal();
 // Connect exclusively to the disposable test database created by startLocal.
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
 t.after(async()=>{await pool.end();await close()});
 assert.equal((await pool.query('select current_database() db')).rows[0].db,db.database);
 assert.notEqual((await fetch(base+'/admin/onec/orders',{redirect:'manual'})).status,200);
 const tx=async f=>{await db.query('BEGIN');try{const v=await f(db);await db.query('COMMIT');return v}
 catch(e){await db.query('ROLLBACK');throw e}};
 const uid=(await db.query('SELECT id FROM users WHERE is_admin')).rows[0].id;
 const phone='+79000000011';
 await db.query('INSERT INTO verified_phones(uid,phone) VALUES($1,$2)',[uid,phone]);
 const pid=(await db.query("INSERT INTO products(brand,name,sku,price,onec_ref,onec_pack,onec_units) VALUES('Food','Sample','TEST991',512,$1,$2,1) RETURNING id",[item,unit])).rows[0].id;
 const items=[{product_id:pid,name:'Food — Sample',qty:1,price:512}];
 const oid=(await db.query("INSERT INTO orders(user_id,items,total,address,status,points_used,details) VALUES($1,$2,512,'','confirmed',12,$3) RETURNING id",
  [uid,JSON.stringify(items),{method:'pickup',payment:'card',name:'Test',phone,point:'Test'}])).rows[0].id;
 const query=async name=>({
  Document_ЗаказКлиента:[],
  Catalog_УпаковкиЕдиницыИзмерения:[{Ref_Key:unit,Owner:item,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:1,Знаменатель:1}],
  Catalog_Номенклатура:[{ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать',Артикул:'REPLACED',Ref_Key:item,ЕдиницаИзмерения_Key:id(),СтавкаНДС_Key:vat}],
  Catalog_Партнеры:[{КонтактнаяИнформация:[{НомерТелефона:phone}]}],
  Catalog_Контрагенты:[{Партнер_Key:partner}],Catalog_Склады:[{}],
  Catalog_СоглашенияСКлиентами:[{Ref_Key:agreement,Статус:'Действует',ЦенаВключаетНДС:true,Валюта_Key:currency,Организация_Key:org}]
 })[name];
 const config={ONEC_VAT_RATES:JSON.stringify({[vat]:22})};
 const p={map,...await draft(db,oid,map,config,query),action:'create',id:oid,expires:Date.now()+50000};
 assert.equal(p.doc.СуммаДокумента,500);
 assert.equal(p.doc.Товары[0].Упаковка_Key,unit);
 assert.equal(p.doc.Товары[0].СуммаНДС,90.16);
 const locks=require('../src/orderEditLocks');
 const editor=await locks.acquire(db,oid,uid);
 await assert.rejects(tx(c=>confirm(c,p,uid)),/только просмотр/);
 assert.equal((await db.query('SELECT FROM ut_orders WHERE order_id=$1',[oid])).rowCount,0);
 await locks.release(db,oid,uid,editor.lease);
 await tx(c=>confirm(c,p,uid));
 await assert.rejects(tx(c=>confirm(c,p,uid)),/изменён/);
 const io=fake(),run=()=>tick(pool,tx,io);
 const row=async()=> (await db.query('SELECT * FROM ut_orders WHERE order_id=$1',[oid])).rows[0];
 await run();
 assert.equal((await row()).state,'synced');
 const j=(await row()).job;
 const revision={items:[{...items[0],qty:2}],total:1024};
 const next=await draft(db,oid,map,config,query,revision);
 // A pending cancellation or edit must not execute on retry after an order was released.
 for(const action of ['cancel','edit']){
  const original=(await row()).job;
  if(action==='cancel')await tx(async c=>cancel(c,(await c.query('SELECT * FROM orders WHERE id=$1',[oid])).rows[0],uid));
  else await tx(c=>confirm(c,{...original,prior:original.doc,doc:next.doc,revision,action},uid));
  io.warehouse=async()=> 'locked';
  await run();
  const blocked=await row();
  assert.equal(blocked.state,'error');
  assert.equal(blocked.job.action,'poll');
  assert.equal(blocked.job.warehouse,'locked');
  assert.equal(blocked.job.revision,null);
  assert.equal(io.patches,0);
  assert.equal(io.posts,1);
  io.warehouse=async()=> 'clear';
  await enqueue(db,oid,uid,blocked.job);
  await run();
  assert.equal((await row()).state,'synced');
  assert.equal(io.patches,0);
  assert.equal(io.posts,1);
 }
 await tx(c=>confirm(c,{...j,doc:next.doc,revision,action:'edit'},uid));
 await run();
 assert.equal(io.x.СуммаДокумента,1012);
 assert.equal((await row()).state,'synced');
 const order=async()=> (await db.query('SELECT * FROM orders WHERE id=$1',[oid])).rows[0];
 assert.equal((await order()).total,1024);
 await enqueue(db,oid,uid,(await row()).job);
 await run();assert.equal(io.posts,2);
 const fresh=(await db.query("INSERT INTO orders(user_id,items,total,address,status,points_used,details) SELECT user_id,items,total,address,status,points_used,details FROM orders WHERE id=$1 RETURNING *",[oid])).rows[0];
 assert.deepEqual(await previous(db,fresh),map);
 assert.equal(await previous(db,{...fresh,details:{...fresh.details,point:'Other'}}),null);
 await automatic(db,fresh,uid);
 assert.equal((await db.query('SELECT * FROM ut_orders WHERE order_id=$1',[fresh.id])).rowCount,0);
 process.env.ONEC_ORDER_EXCHANGE='1';process.env.ONEC_ORDER_AUTO='1';
 process.env.ONEC_PICKUP_WAREHOUSES=JSON.stringify({Test:wh});
 await automatic(db,fresh,uid);
 assert.equal((await db.query('SELECT * FROM ut_orders WHERE order_id=$1',[fresh.id])).rowCount,0);
 await automatic(db,{...fresh,onec_auto:true},uid);
 delete process.env.ONEC_PICKUP_WAREHOUSES;
 assert.equal((await db.query('SELECT job FROM ut_orders WHERE order_id=$1',[fresh.id])).rows[0].job.action,'prepare');
 delete process.env.ONEC_ORDER_EXCHANGE;delete process.env.ONEC_ORDER_AUTO;
 await db.query('DELETE FROM ut_orders WHERE order_id=$1',[fresh.id]);
 await tx(async c=>cancel(c,await order(),uid));
 assert.equal((await order()).status,'confirmed');
 await run();await run();
 assert.equal((await row()).state,'done');
 assert.equal((await order()).status,'cancelled');
 const log=(await db.query('SELECT actor,source,changes,from_status,status FROM order_events WHERE order_id=$1 ORDER BY id',[oid])).rows;
 assert.equal(log.length,2);
 assert.ok(log.every(e=>e.source==='onec' && e.actor===uid));
 assert.ok(log[0].changes.some(c=>c.label==='Food — Sample' && c.from.startsWith('1 шт.') && c.to.startsWith('2 шт.')));
 assert.equal(log[1].from_status,'confirmed');
 assert.equal(log[1].status,'cancelled');
 assert.equal(io.x.Статус,'Закрыт');
 assert.equal((await db.query("SELECT amount FROM points WHERE reason='refund' AND ref_id=$1",[oid])).rows[0].amount,12);
});
test('История изменений в 1С · каждую новую версию замечаем один раз, даже после расхождения',async t=>{
 const {watch}=require('../src/onec/orderWatch');
 process.env.TEST_PORT='35446';
 const {db,close}=await startLocal();
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
 t.after(async()=>{await pool.end();await close()});
 const tx=async f=>{
  await db.query('BEGIN');
  try{const result=await f(db);await db.query('COMMIT');return result}catch(e){await db.query('ROLLBACK');throw e}
 };
 const one=async(sql,values)=>(await db.query(sql,values)).rows[0];
 const {id:uid}=await one('SELECT id FROM users WHERE is_admin');
 const o=await one(`INSERT INTO orders(user_id,items,total,address,status,details)
   VALUES($1,$2,512,'','confirmed',$3) RETURNING *`,
   [uid,JSON.stringify([{name:'Корм',product_id:7,price:512,qty:1}]),{method:'pickup',payment:'cash'}]);
 const io=fake();
 const run=()=>tick(pool,tx,io);
 const due=async()=>{
  await db.query('UPDATE ut_orders SET due=now() WHERE order_id=$1',[o.id]);
  await run();
 };
 const row=()=>one('SELECT * FROM ut_orders WHERE order_id=$1',[o.id]);
 const history=()=>require('../src/deskData').history(db,o.id);
 await enqueue(db,o.id,uid,{...job(),hash:require('../src/onec/exchange').fingerprint(o)});
 await run();
 await due();
 const initial=await row();
 assert.equal(initial.state,'synced');
 let calls=0;
 const minute=()=>watch(pool,tx,async(set,fields,filter,top,order,skip,complete)=>{
  calls++;
  assert.equal(set,'Document_ЗаказКлиента');
  assert.deepEqual(fields,['Ref_Key','DataVersion']);
  assert.equal(filter,"Ref_Key eq guid'"+ref+"'");
  assert.deepEqual([top,order,skip,complete],[2,'',0,true]);
  return [{Ref_Key:io.x.Ref_Key,DataVersion:io.x.DataVersion}];
 });
 assert.deepEqual(await minute(),{orders:1,received:1,changes:0});
 for(const docs of [[],[{Ref_Key:ref,DataVersion:' '}],[io.x,io.x]]){
  assert.deepEqual(await watch(pool,tx,async()=>docs),{orders:1,received:0,changes:0});
 }
 assert.deepEqual(await history(),[]);
 io.x.Комментарий='Скрытый текст 1С';
 io.x.DataVersion='v3';
 assert.deepEqual(await minute(),{orders:1,received:1,changes:1});
 assert.deepEqual(await minute(),{orders:1,received:1,changes:0});
 assert.equal((await history()).length,1);
 assert.deepEqual(await row(),{...initial,observed_version:'v3'});
 await due();
 await minute();
 const events=await history();
 assert.equal(events.length,1);
 const [event]=events;
 assert.equal(event.note,'Заказ изменён в 1С');
 assert.equal(event.actor,null);
 assert.equal(event.source,'onec');
 assert.equal(event.from_status,event.status);
 assert.equal(event.changes,null);
 const card=String(require('../src/deskView').detail('/manager/orders',{...o,subject:'u'+uid},
  events,'test','',null,[],{rows:[]},0));
 assert.equal(card.match(/Заказ изменён в 1С/g)?.length,1);
 assert.match(card,/Обнаружено .* МСК/);
 assert.doesNotMatch(card,/Запись сотрудника|Скрытый текст 1С/);
 const verified=(await row()).job;
 assert.equal(verified.version,'v3');
 io.x.DataVersion='v4';
 io.x.СуммаДокумента=101;
 await due();
 const error=await row();
 assert.equal(error.state,'error');
 assert.match(error.error,/Состав или сумма/);
 assert.equal(error.observed_version,'v4');
 assert.deepEqual(error.job,verified);
 assert.equal((await history()).length,2);
 await minute();
 assert.equal((await history()).length,2);
 await assert.rejects(watch(pool,tx,async()=>{throw Error('timeout')}),/timeout/);
 assert.deepEqual(await row(),error);
 assert.equal((await history()).length,2);
 io.x.DataVersion='v5';
 io.x.Ref_Key=id();
 await minute();
 assert.equal((await history()).length,2);
 io.x.Ref_Key=ref;
 await minute();
 await minute();
 assert.deepEqual(await row(),{...error,observed_version:'v5'});
 assert.equal((await history()).length,3);
 assert.deepEqual(await one('SELECT * FROM orders WHERE id=$1',[o.id]),o);
 // Повторная сверка той же версии из админки не добавляет запись.
 await enqueue(db,o.id,uid,verified);
 await run();
 assert.equal((await history()).length,3);
 io.x.DataVersion='v6';
 const reads=calls;
 // Изменение из 1С во время правки на сайте · отказ до PATCH можно наблюдать,
 // после начала записи исход неизвестен и автоматические действия исключены.
 const failedEdit={...verified,map:{...map,retail:true},action:'edit',editAttempted:false};
 await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,failedEdit]);
 await minute();
 assert.equal((await row()).state,'error');
 assert.deepEqual((await row()).job,failedEdit);
 assert.equal(calls,reads+1);
 assert.equal((await history()).length,4);
 io.x.DataVersion='v7';
 await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,{...failedEdit,editAttempted:true}]);
 await minute();
 assert.equal((await row()).state,'error');
 assert.equal(calls,reads+1);
 assert.equal((await history()).length,4);
 assert.deepEqual([io.creates,io.posts,io.patches],[1,1,0]);
 // Ответ, пришедший после ручного запуска, не трогает новое задание.
 await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,verified]);
 await watch(pool,tx,async()=>{
  await enqueue(db,o.id,uid,verified);
  return [{Ref_Key:ref,DataVersion:'v8'}];
 });
 assert.equal((await row()).state,'queued');
 assert.equal((await history()).length,4);

 // Группируем до 20 активных заказов. Порядок ответа 1С не связан с порядком GUID.
 const wanted=new Map();
 for(let i=0;i<25;i++){
  const status=['delivered','cancelled','confirmed','confirmed'][i]||'new';
  const state=['synced','synced','working','done'][i]||'synced';
  const copy=await one(`INSERT INTO orders(user_id,items,total,address,status,details)
   SELECT user_id,items,total,address,$2,details FROM orders WHERE id=$1 RETURNING id`,[o.id,status]);
  const key=id();
  await db.query('INSERT INTO ut_orders(order_id,state,job) VALUES($1,$2,$3)',[copy.id,state,{...verified,ref:key}]);
  if(i>=4)wanted.set(key,'batch-'+copy.id);
 }
 const batches=[];
 await watch(pool,tx,async(set,fields,filter,top)=>{
  const keys=filter.split(' or ').map(c=>c.match(/^Ref_Key eq guid'([^']+)'$/)[1]);
  assert.equal(top,keys.length+1);
  batches.push(keys);
  return keys.reverse().map(key=>({Ref_Key:key,DataVersion:wanted.get(key)}));
 });
 assert.deepEqual(batches.map(batch=>batch.length),[20,1]);
 assert.deepEqual(new Set(batches.flat()),new Set(wanted.keys()));
 const observed=(await db.query('SELECT order_id,observed_version FROM ut_orders WHERE order_id<>$1 AND observed_version IS NOT NULL',[o.id])).rows;
 assert.equal(observed.length,wanted.size);
 for(const r of observed)assert.equal(r.observed_version,'batch-'+r.order_id);
 assert.equal((await db.query('SELECT FROM order_events WHERE order_id<>$1',[o.id])).rowCount,wanted.size);
});
test('Входящая отмена распознаётся только для закрытого документа без резерва',async()=>{
 const io=fake(),j=job();
 Object.assign(j,await exchange(j,p=>Object.assign(j,p),io),{action:'poll'});
 io.x.Статус='Закрыт';
 assert.equal((await exchange(j,assert.fail,io)).closed,false);
 io.x.СуммаДокумента=0;
 io.x.Товары[0].Отменено=true;
 assert.equal((await exchange(j,assert.fail,io)).closed,true);
 io.stock=async()=>[{reserved:1,shipping:0}];
 await assert.rejects(exchange(j,assert.fail,io),/Резерв/);
 assert.equal(io.posts,1);
});

test('Старый покупатель · новая пара карточек, сохранность архива, остановка при неопределённом результате',async t=>{
 process.env.TEST_PORT='35447';
 const {db,close}=await startLocal();
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
 t.after(async()=>{await pool.end();await close()});
 const {candidate,provision}=require('../src/onec/newClient');
 const P='Catalog_Партнеры',C='Catalog_Контрагенты';
 const phone='+79000000042',name='Покупатель Тестовый';
 const uid=(await db.query("INSERT INTO users(phone,name,password_hash,referral_code) VALUES($1,$2,'test','test-client') RETURNING id",[phone,name])).rows[0].id;
 const pid=(await db.query("INSERT INTO products(brand,name,sku,price,onec_ref,onec_pack,onec_units) VALUES('Food','Sample','TEST991',512,$1,$2,1) RETURNING id",[item,unit])).rows[0].id;
 const details={method:'pickup',point:'Shop',payment:'card',for_other:true,name:'Получатель Другой',phone:'+79000000055',buyer:{name,phone}};
 const o=(await db.query("INSERT INTO orders(user_id,items,total,address,status,details) VALUES($1,$2,512,'','confirmed',$3) RETURNING *",
  [uid,JSON.stringify([{product_id:pid,name:'Food — Sample',qty:1,price:512}]),details])).rows[0];
 const env={ONEC_NEW_CLIENTS:'1',ONEC_ORDER_AUTO:'1',ONEC_ORDER_EXCHANGE:'1',
  ONEC_PICKUP_WAREHOUSES:JSON.stringify({Shop:wh}),ONEC_VAT_RATES:JSON.stringify({[vat]:22})};
 Object.assign(process.env,env);
 t.after(()=>{for(const k of Object.keys(env))delete process.env[k]});
 assert.equal(await candidate(db,{...o,status:'new'}),null);
 assert.equal(await candidate(db,o,{}),null);
 assert.equal((await db.query('SELECT * FROM ut_clients')).rowCount,0);
 await db.query('INSERT INTO archive_contacts(phone) VALUES($1)',[phone]);
 const archive=(await db.query("INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data) VALUES(gen_random_uuid(),'LEGACY',now(),true,'',100,'RUB',$1,'{}') RETURNING *",[[phone]])).rows[0];
 await automatic(db,{...o,onec_auto:true},uid);
 assert.equal((await db.query('SELECT * FROM ut_clients')).rowCount,1);
 assert.equal(await candidate(db,{...o,details:{...details,payment:'invoice'}}),null);
 await assert.rejects(provision(db,o,assert.fail,assert.fail),/подтверждённый/);
 await db.query('INSERT INTO verified_phones(uid,phone) VALUES($1,$2)',[uid,phone]);
 const io=fake(),created=[],directory={[P]:[],[C]:[]};
 const sample={Тип:'Телефон',Вид_Key:id(),НомерТелефона:'79000000099',Значение:'{"type":"phone","version":1}'};
 io.read=async(set,fields,filter,top,order,skip)=>{
  if(set===P&&filter.includes('ЧастноеЛицо'))return [{КонтактнаяИнформация:[sample]}];
  if(directory[set]){
   if(!filter)return directory[set].slice(skip,skip+top);
   return directory[set].filter(x=>filter.includes(x.Ref_Key)||filter.includes(x.Партнер_Key));
  }
  return {Document_ЗаказКлиента:[],Catalog_Склады:[{Description:'Shop'}],
   Catalog_СоглашенияСКлиентами:[{Ref_Key:agreement,Статус:'Действует',ЦенаВключаетНДС:true,Валюта_Key:currency,Организация_Key:org}],
   Catalog_УпаковкиЕдиницыИзмерения:[{Ref_Key:unit,Owner:item,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:1,Знаменатель:1}],
  Catalog_Номенклатура:[{ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать',Артикул:'REPLACED',Ref_Key:item,ЕдиницаИзмерения_Key:id(),СтавкаНДС_Key:vat}]}[set];
 };
 io.insert=async(set,body)=>{
  const key=set===P?partner:party;
  created.push(set);
  directory[set].push({...body,КонтактнаяИнформация:body.КонтактнаяИнформация||[],Ref_Key:key,DeletionMark:false});
  return key;
 };
 const legacy={Ref_Key:id(),Description:name,КонтактнаяИнформация:[{Представление:phone}]};
 const payer={Ref_Key:id(),Description:name,Партнер_Key:legacy.Ref_Key};
 directory[C].push(structuredClone(payer));
 directory[P].push(structuredClone(legacy));
 const tx=async f=>{await db.query('BEGIN');try{await f(db);await db.query('COMMIT')}catch(e){await db.query('ROLLBACK');throw e}};
 await tick(pool,tx,io);
 const row=(await db.query('SELECT * FROM ut_orders')).rows[0];
 assert.equal(row.state,'synced',row.error);
 assert.deepEqual(row.job.map,map);
 assert.deepEqual(directory[P][0],legacy);
 assert.deepEqual(directory[C][0],payer);
 assert.equal((await db.query('SELECT phone FROM archive_contacts WHERE phone=$1',[phone])).rowCount,1);
 assert.equal(directory[P][1].Description,name);
 assert.equal(directory[P][1].КонтактнаяИнформация[0].НомерТелефона,phone);
 assert.equal(directory[C][1].Партнер_Key,partner);
 assert.equal(io.x.Контрагент_Key,party);
 assert.deepEqual(await provision(db,o,io.read,assert.fail),{partner,party});
 const repeat=(await db.query("INSERT INTO orders(user_id,items,total,address,status,details) SELECT user_id,items,total,address,status,details FROM orders WHERE id=$1 RETURNING *",[o.id])).rows[0];
 await automatic(db,{...repeat,onec_auto:true},uid);
 const again=(await db.query('SELECT job FROM ut_orders WHERE order_id=$1',[repeat.id])).rows[0].job;
 assert.equal(again.newClient,false);
 assert.deepEqual(again.map,map);
 assert.deepEqual((await db.query('SELECT * FROM archive_orders WHERE ref=$1',[archive.ref])).rows[0],archive);
 assert.deepEqual(created,[P,C]);
 // Emulate an interruption after saving the attempt but before receiving a key.
 await db.query('DELETE FROM ut_orders');
 await db.query("UPDATE ut_clients SET phase='partner_pending',partner=NULL,party=NULL");
 await assert.rejects(provision(db,o,assert.fail,assert.fail),/Нет подтверждённого/);
});

test('Розница · сразу проводим новый заказ сотрудника без СМС, сверяем резерв, сохраняем старые заказы',async t=>{
 process.env.TEST_PORT='35447';
 const {db,close}=await startLocal();
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
 const south=id(),division=id(),alternate=id();
 const env={ONEC_NEW_CLIENTS:'0',ONEC_ORDER_AUTO:'1',ONEC_ORDER_EXCHANGE:'1',ONEC_ORDER_MODE:'retail',
  ONEC_RETAIL_PARTNER:partner,ONEC_RETAIL_PARTY:party,ONEC_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:wh,Краснодар:south}),ONEC_VAT_RATES:JSON.stringify({[vat]:22})};
 Object.assign(process.env,env);
 t.after(async()=>{for(const k of Object.keys(env))delete process.env[k];await pool.end();await close()});
 const intake=require('../src/onec/intake');
 const uid=(await db.query('SELECT id FROM users WHERE is_admin')).rows[0].id;
 const pid=(await db.query("INSERT INTO products(brand,name,sku,price,onec_ref,onec_pack,onec_units) VALUES('Food','Sample','TEST991',512,$1,$2,1) RETURNING id",[item,unit])).rows[0].id;
 const items=[{product_id:pid,name:'Food',sku:'TEST991',qty:2,price:512}];
 const d={pickup_location:{point:'Варшавка',city:'Москва',address:'ул. Тестовая, 4',hours:'8–17'},name:'Тестовый Получатель',phone:'+79000000099',method:'pickup',point:'Варшавка',payment:'card',for_other:true,buyer:{name:'Заказчик Тестовый',phone:'+79000000077'}};
 const add=async actor=>(await db.query("INSERT INTO orders(user_id,created_by,items,total,address,details,comment) VALUES($1,$2,$3,1024,'',$4,'Тест') RETURNING *",[uid,actor,JSON.stringify(items),d])).rows[0];
 const old=await add(uid),site=await add(null),o=await add(uid);
 const buyer=(await db.query(`INSERT INTO users(name,phone,role,password_hash,referral_code)
   VALUES ('Тестовый клиент','+79000000077','breeder','!','buyer01') RETURNING id`)).rows[0];
 await db.query('UPDATE orders SET user_id=$2 WHERE id=$1',[o.id,buyer.id]);
 await automatic(db,{...old,status:'confirmed'},uid);
 await intake.record(db,site);
 await t.test('Заказ с сайта без СМС ставится в розничную очередь без привязки контактов',async()=>{
  assert.equal((await db.query('SELECT onec_review FROM orders WHERE id=$1',[site.id])).rows[0].onec_review,null);
  // Изолируем очередь от дальнейшего сценария обработки заказа сотрудника.
  const {rows:[queued]}=await db.query('DELETE FROM ut_orders WHERE order_id=$1 RETURNING state,job',[site.id]);
  assert.equal(queued.state,'queued');
  assert.equal(queued.job.action,'prepare');
  assert.equal(queued.job.map.retail,true);
  assert.equal(queued.job.newClient,undefined);
  assert.equal((await db.query('SELECT FROM verified_phones WHERE uid=$1',[uid])).rowCount,0);
  for(const details of [{...d,phone:'123'},{...d,buyer:{...d.buyer,phone:'123'}}])
   assert.match(await intake.review(db,{...site,details}),/номер телефона/);
 });
 assert.ok(!intake.phoneWarning(o));
 const odd={...d,phone:'123-45',buyer:{...d.buyer,phone:'+7 (495) 000-00-12'}};
 const salesDirectory=async()=>({divisions:[{id:division,name:'Продажи'}],defaults:{Краснодар:division}});
 assert.equal(await require('../src/onec/orderRouting').apply(odd,{orderWarehouse:'Краснодар'},{},salesDirectory,env),undefined);
 assert.ok(intake.phoneWarning({...o,details:odd}));
 assert.match(await intake.review(db,{...site,details:odd}),/номер телефона/);
 for(const missing of [{...odd,phone:'   '},{...odd,buyer:{...odd.buyer,phone:''}}])
  assert.match(await intake.review(db,{...o,details:missing}),/Не заполнены/);
 assert.equal(await intake.review(db,{...o,details:odd}),null);
 await db.query("UPDATE orders SET onec_auto=true,onec_review='Проверьте номер телефона.',details=$2 WHERE id=$1",[o.id,odd]);
 const admin=(await db.query('SELECT id,role,is_admin,access_epoch FROM users WHERE id=$1',[uid])).rows[0];
 const request={user:admin,session:{accessEpoch:admin.access_epoch},params:{id:String(o.id)},
  body:{status:'retry_onec',from:'new',edit_revision:'0',last_event:'0'}};
 const desk=require('../src/deskData');
 assert.match(await desk.update(db,request),/в очереди/);
 await assert.rejects(desk.update(db,request),/изменён/);
 request.body.last_event=String((await db.query('SELECT id FROM order_events WHERE order_id=$1',[o.id])).rows[0].id);
 await assert.rejects(desk.update(db,request),/недоступна/);
 assert.equal((await db.query('SELECT onec_review FROM orders WHERE id=$1',[o.id])).rows[0].onec_review,null);
 const io=fake();
 const own=id(),other=id(),manager=id(),seriesId=id();
 const empty=require('../src/onec/identity').zero;
 const history={Партнер_Key:partner,Контрагент_Key:party,Организация_Key:org,Соглашение_Key:agreement,Валюта_Key:currency,
  БанковскийСчет_Key:own,БанковскийСчетКонтрагента_Key:other};
 const valid={DeletionMark:false,Закрыт:false,ВалютаДенежныхСредств_Key:currency};
 io.read=async (name,fields,filter)=>({
  'AccumulationRegister_ТоварыНаСкладах/Balance':[{Склад_Key:filter?.includes(south)?south:wh,Номенклатура_Key:item,
   Характеристика_Key:empty,Назначение_Key:empty,Серия_Key:seriesId,ВНаличииBalance:80,КОтгрузкеBalance:0}],
  'AccumulationRegister_ТоварыКОтгрузке/Balance':[],
  Catalog_СерииНоменклатуры:[{Ref_Key:seriesId,ГоденДо:'2099-12-31T00:00:00',DeletionMark:false}],
  Document_ЗаказКлиента:fields.includes('БанковскийСчет_Key')?[history,history]:
   io.x&&filter?.includes(io.x.НомерПоДаннымКлиента)?[{Ref_Key:ref}]:[],
  Catalog_БанковскиеСчетаОрганизаций:[{...valid,Ref_Key:own,Owner_Key:org}],
  Catalog_БанковскиеСчетаКонтрагентов:[{...valid,Ref_Key:other,Owner:party,Owner_Type:'StandardODATA.Catalog_Контрагенты'}],
  Catalog_СтруктураПредприятия:[{Ref_Key:filter?.includes(alternate)?alternate:division,
   Description:filter?.includes("Description eq 'Москва'")?'Москва':'Продажи'}],
  Catalog_Пользователи:[{Ref_Key:manager,Description:'Мария Тестовая',Недействителен:false,DeletionMark:false}],
  Catalog_УпаковкиЕдиницыИзмерения:[{Ref_Key:unit,Owner:item,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:1,Знаменатель:1}],
  Catalog_Номенклатура:[{ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать',Ref_Key:item,СтавкаНДС_Key:vat}],
  Catalog_Партнеры:[{Description:'Розничный покупатель'}],
  Catalog_Контрагенты:[{Description:'Розничный покупатель',Партнер_Key:partner}],Catalog_Склады:[{}],
  Catalog_СоглашенияСКлиентами:[{Ref_Key:agreement,Партнер_Key:partner,Контрагент_Key:party,Статус:'Действует',ЦенаВключаетНДС:true,Валюта_Key:currency,Организация_Key:org}]
 })[name];
 const user=(await db.query(`INSERT INTO users(name,staff_login,role,password_hash,referral_code)
  VALUES ('Тестовая Мария','shift.test','manager','!','tstaff1') RETURNING id`)).rows[0];
 await db.query('INSERT INTO ut_managers(uid,manager_ref,label) VALUES ($1,$2,$3)',[user.id,manager,'Мария Тестовая']);
 const staffOrder=await add(user.id);
 await db.query('UPDATE orders SET onec_auto=true WHERE id=$1',[staffOrder.id]);
 const staffDraft=()=>draft(db,staffOrder.id,intake.retailMap(d),env,io.read);
 const prepared=await staffDraft();
 assert.equal(prepared.doc.Менеджер_Key,manager);
 await t.test('Акция, баллы и ручная серия · итог без потери копеек в заказе и счёте',async()=>{
  const offers=require('../src/productOffers');
  const quote=offers.calculate([{...items[0],price:2530.45,qty:3,seriesChoice:[{id:seriesId,packs:3}]}],
   [{mode:'two',group:'sku',id:2,ids:[pid],title:'Третья в подарок'}]);
  assert.equal(quote.total,5060.90);
  const promo=await add(user.id);
  await db.query('UPDATE orders SET onec_auto=true,items=$2,details=$3,total=$4,points_used=1 WHERE id=$1',
   [promo.id,JSON.stringify(offers.orderItems(quote.items)),{...d,offer:quote.offer},quote.total]);
  const remote=fake(),map=intake.retailMap(d);
  remote.read=io.read;
  remote.stock=async doc=>doc.Товары.map(()=>({reserved:0,free:80,need:0,picking:false,seriesMatch:true,
   shipping:remote.x?.Posted?3:0,paperwork:remote.x?.Posted?3:0}));
  const job={...await draft(db,promo.id,map,env,remote.read),map,action:'create',dispatch:true,seriesStatus:14};
  await exchange(job,p=>Object.assign(job,p),remote);
  assert.equal(remote.x.Подразделение_Key,division);
  assert.equal(remote.x.СуммаДокумента,5059.9);
  assert.equal(remote.invoice.x.СуммаДокумента,5059.9);
  assert.deepEqual(remote.x.Товары.map(t=>[t.КоличествоУпаковок,t.Цена,t.Серия_Key]),
   [[1,1686.64,seriesId],[2,1686.63,seriesId]]);
  assert.equal(remote.x.offerRounding,undefined);
 });
 await t.test('Главный менеджер создаёт заказ за коллегу · в заказе и счёте 1С выбранный сотрудник, автор сохранён',async()=>{
  const lead=(await db.query(`INSERT INTO users(name,staff_login,role,password_hash,referral_code)
   VALUES ('Анна Главная','lead.test','lead_manager','!','tstaff2') RETURNING id`)).rows[0];
  const leadRef=id();
  await db.query('INSERT INTO ut_managers(uid,manager_ref,label) VALUES ($1,$2,$3)',[lead.id,leadRef,'Анна Главная']);
  const delegated=await add(lead.id);
  await db.query('UPDATE orders SET onec_auto=true,onec_manager_id=$2,onec_manager_ref=$3 WHERE id=$1',
   [delegated.id,user.id,manager]);
  const remote=fake();
  remote.read=async(name,fields,filter)=>name==='Catalog_Пользователи'&&filter.includes(leadRef)?
   [{Ref_Key:leadRef,Description:'Анна Главная',Недействителен:false,DeletionMark:false}]:io.read(name,fields,filter);
  const map=intake.retailMap(d);
  const job={...await draft(db,delegated.id,map,env,remote.read),map,action:'create',dispatch:true};
  // Подготовленный план не должен уйти от имени другого сотрудника после смены привязки.
  await db.query("INSERT INTO ut_orders(order_id,state,job,due) VALUES ($1,'queued',$2,'2000-01-01')",[delegated.id,job]);
  await db.query('UPDATE ut_managers SET manager_ref=$2 WHERE uid=$1',[user.id,id()]);
  await tick(pool,fn=>fn(db),remote);
  assert.match((await db.query('SELECT error FROM ut_orders WHERE order_id=$1',[delegated.id])).rows[0].error,/привязку выбранного менеджера/);
  assert.equal(remote.creates,0);
  await db.query('DELETE FROM ut_orders WHERE order_id=$1',[delegated.id]);
  await db.query('UPDATE ut_managers SET manager_ref=$2 WHERE uid=$1',[user.id,manager]);
  await exchange(job,patch=>Object.assign(job,patch),remote);
  assert.equal(remote.x.Менеджер_Key,manager);
  assert.equal(remote.invoice.x.Менеджер_Key,manager);
  assert.equal(remote.invoice.x.ДокументОснование,remote.x.Ref_Key);
  assert.equal((await db.query('SELECT created_by FROM orders WHERE id=$1',[delegated.id])).rows[0].created_by,lead.id);
 });
 await t.test('До выставления ссылки правка обновляет тот же заказ и счёт, платёж или расходник останавливают запись',async sub=>{
  const {deskRevision}=require('../src/onec/queue');
  const order=await add(user.id);
  const online={...odd,payment:'online',delivery_price:0,sberLink:true,sberNumberLink:true,onecPaymentForm:'Безналичная'};
  await db.query('UPDATE orders SET details=$2 WHERE id=$1',[order.id,online]);
  await intake.record(db,order,user.id);
  const select=async()=> (await db.query(`SELECT o.*,ut.job,ut.state,ut.error,ut.job->>'ref' AS remote_ref,
   ut.job->>'version' AS remote_version FROM orders o JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1`,[order.id])).rows[0];
  const remote=fake();
  remote.read=async(k,f,q)=>k==='Document_ЗаказКлиента'&&!f.includes('БанковскийСчет_Key')&&
    remote.x&&q.includes(remote.x.НомерПоДаннымКлиента)?[{Ref_Key:ref}]:io.read(k,f,q);
  const run=async()=>{
   await db.query("UPDATE ut_orders SET due='2000-01-01' WHERE order_id=$1",[order.id]);
   await tick(pool,fn=>fn(db),remote);
   return select();
  };
  sub.after(async()=>{
   await db.query('DELETE FROM ut_orders WHERE order_id=$1',[order.id]);
   await db.query('DELETE FROM ut_payment_snapshots WHERE ref=$1',[ref]);
  });
  const linked=await run();
  assert.equal(linked.state,'synced',linked.error);
  remote.x.DeletionMark=false;
  const bill=remote.invoice.x.Ref_Key;
  const revise=(details=linked.details)=>deskRevision(db,linked,user.id,{details,comment:'Уточнение',
   items:[{...items[0],qty:3}],total:1536,address:linked.address});
  await assert.rejects(revise(),/свер|оплат/i);
  await db.query(`INSERT INTO ut_payment_snapshots(ref,state,total,paid,due,checked_at,next_check,source_version)
   VALUES($1,'unpaid',102400,0,102400,now(),now()+interval '5 minutes',$2)`,
   [ref,['s',order.id,linked.status,linked.edit_revision,linked.job.version].join(':')]);
  for(const delta of [{payment:'cash'},{onecPaymentForm:''},{sberLink:false},{sberNumberLink:false},{payment_review:true}])
   await assert.rejects(revise({...online,...delta}),/оплат|ссылк/i);
  await db.query(`INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at,closed_at)
   VALUES($1,$2,$3,0,102400,$4,now(),now())`,[id(),order.id,id(),user.id]);
  await assert.rejects(revise(),/банк|ссылк/i);
  await db.query('DELETE FROM order_payment_links WHERE order_id=$1',[order.id]);
  const reset=async()=>{
   await db.query("UPDATE ut_orders SET state='synced',job=$2,error=NULL,observed_version=NULL WHERE order_id=$1",[order.id,linked.job]);
   await db.query("UPDATE ut_payment_snapshots SET stale=false,next_check=now()+interval '5 minutes' WHERE ref=$1",[ref]);
  };
  for(const doc of [remote.x,remote.invoice.x]){
   await reset();
   await revise();
   const version=doc.DataVersion;
   doc.DataVersion='изменено';
   const stopped=await run();
   assert.equal(stopped.job.action,'poll',stopped.error);
   assert.equal(stopped.state,'queued');
   assert.equal(stopped.job.revision,null);
   assert.equal(stopped.total,1024);
   assert.deepEqual([remote.patches,remote.invoice.patches],[0,0]);
   doc.DataVersion=version;
  }
  const start=structuredClone({x:remote.x,bill:remote.invoice.x,posts:remote.posts,billPosts:remote.invoice.posts});
  const late=['afterPatch','afterPost','oldTotal','timeoutAfterPost','bankAfterPost','afterInvoicePatch'];
  for(const mode of ['paid','partial','missing','timeout','bank','stale','warehouse',...late,'ok']){
   // Для каждого варианта имитатор заново открывает исходную пару документов.
   Object.assign(remote,{x:structuredClone(start.x),patches:0,posts:start.posts});
   Object.assign(remote.invoice,{x:structuredClone(start.bill),patches:0,posts:start.billPosts});
   await reset();
   await revise();
   remote.warehouse=async()=>'clear';
   remote.readPayments=async refs=>{
    assert.deepEqual(refs,[ref]);
    if(mode==='timeout')throw Error('timeout');
    if(mode==='missing')return new Map();
    if(mode==='stale')await db.query('UPDATE ut_payment_snapshots SET stale=true WHERE ref=$1',[ref]);
    if(mode==='bank'||mode==='bankAfterPost'&&remote.posts>start.posts)await db.query(`INSERT INTO order_payment_checks
     (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
     VALUES ($1,$2,$3,0,102400,'review')`,[order.id,id(),id()]);
    if(mode==='warehouse')remote.warehouse=async()=>'locked';
    const posted=remote.posts>start.posts;
    if(mode==='timeoutAfterPost'&&posted)throw Error('timeout');
    const total=mode==='oldTotal'?102400:remote.x.СуммаДокумента*100;
    const arrived=mode==='afterPatch'&&remote.patches||mode==='afterPost'&&posted||
      mode==='afterInvoicePatch'&&remote.invoice.patches;
    const paid=mode==='paid'?total:mode==='partial'||arrived?1:0;
    return new Map([[ref,{state:paid===total?'paid':paid?'partial':'unpaid',total,paid,due:total-paid,closed:false}]]);
   };
   const saved=await run();
   if(mode==='ok'){
    assert.equal(saved.state,'synced',saved.error);
    assert.equal(saved.total,1536);
    assert.equal(saved.details.sberLink,true);
    assert.equal(saved.details.sberNumberLink,true);
    assert.equal(saved.job.ref,ref);
    assert.equal(remote.invoice.x.Ref_Key,bill);
    for(const doc of [remote.x,remote.invoice.x]){
     assert.equal(doc.СуммаДокумента,1536);
     assert.equal(doc.ЭтапыГрафикаОплаты[0].СуммаПлатежа,1536);
     assert.equal(doc.ФормаОплаты,'Безналичная');
    }
    assert.deepEqual([remote.creates,remote.patches,remote.invoice.creates,remote.invoice.patches],[1,1,1,1]);
   }else if(late.includes(mode)){
    assert.equal(saved.state,'error',mode);
    assert.match(saved.error,/оплату/);
    assert.equal(saved.job.action,'edit');
    assert.equal(saved.total,1024);
    assert.equal(remote.patches,1);
    assert.equal(remote.posts-start.posts,['afterPatch','oldTotal'].includes(mode)?0:1);
    assert.equal(remote.invoice.patches,mode==='afterInvoicePatch'?1:0);
    assert.equal(remote.invoice.posts,start.billPosts);
    assert.equal(remote.invoice.x.СуммаДокумента,mode==='afterInvoicePatch'?1536:1024);
    assert.equal(remote.invoice.x.Ref_Key,bill);
    assert.equal(remote.invoice.creates,1);
    await db.query('DELETE FROM order_payment_checks WHERE order_id=$1',[order.id]);
   }else{
    assert.equal(saved.total,1024,mode);
    assert.equal(saved.job.action,'poll',saved.error);
    assert.deepEqual([remote.patches,remote.invoice.patches],[0,0],mode);
    await db.query('DELETE FROM order_payment_checks WHERE order_id=$1',[order.id]);
   }
  }
 });
 await db.query('UPDATE ut_managers SET manager_ref=NULL,label=NULL WHERE uid=$1',[user.id]);
 await assert.rejects(staffDraft(),/привязку менеджера/);
 await t.test('Форму оплаты новых заказов и счетов задаёт привязка в момент оформления',async()=>{
  for(const [payment,form,paymentLabel] of [['cash'],['online'],['qr_cash'],['online','Безналичная'],['qr_cash','СистемаБыстрыхПлатежей'],
   ['custom_r_0123456789abcdef','ПлатежнаяКарта','Терминал'],['custom_p_0123456789abcdef',undefined,'Оплачивается заранее']]){
   const details={...odd,payment,onecPaymentForm:form,paymentLabel};
   assert.equal(await intake.review(db,{...o,details}),null);
   await db.query('UPDATE orders SET details=$2 WHERE id=$1',[o.id,details]);
   const remote=fake(),map=intake.retailMap(odd);
   remote.read=io.read;
   const job={...await draft(db,o.id,map,env,remote.read),map,action:'create',dispatch:true};
   assert.equal(job.doc.ФормаОплаты,form);
   await exchange(job,patch=>Object.assign(job,patch),remote);
   assert.equal(remote.x.ФормаОплаты,form);
   assert.equal(remote.invoice.x.ФормаОплаты,form||'');
   if(payment==='online')assert.match(remote.x.Комментарий,/Оплата: По ссылке/);
   if(paymentLabel){
    assert.ok(remote.x.Комментарий.includes('Оплата: '+paymentLabel));
    assert.ok(!remote.x.Комментарий.includes(payment));
    assert.ok(await intake.review(db,{...o,details:{...details,paymentLabel:''}}));
   }
  }
  await db.query('UPDATE orders SET details=$2 WHERE id=$1',[o.id,{...odd,payment:'online',onecPaymentForm:'НетТакойФормы'}]);
  await assert.rejects(draft(db,o.id,intake.retailMap(odd),env,io.read),/форму оплаты 1С/);
 });
 await db.query('UPDATE orders SET details=$2 WHERE id=$1',[o.id,odd]);
 const run=()=>tick(pool,fn=>fn(db),io);
 const job=async()=>(await db.query('SELECT * FROM ut_orders')).rows;
 assert.equal((await job()).length,1);
 await run();await run();
 const [row]=await job();
 assert.equal(row.state,'synced',row.error);
 assert.equal(row.job.balances[0].shipping,2);
 assert.equal(row.job.invoice.ref,io.invoice.x.Ref_Key);
 assert.equal(io.invoice.x.ДокументОснование,io.x.Ref_Key);
 assert.equal(io.invoice.x.СуммаДокумента,1024);
 assert.equal(io.invoice.posts,1);
 assert.equal(io.x.Соглашение_Key,agreement);
 assert.equal(io.x.АдресДоставки,'Москва, ул. Тестовая, 4');
 assert.equal(io.x.ДополнительнаяИнформацияПоДоставке,undefined);
 assert.equal(io.x.ТребуетсяДоставка,false);
 assert.equal(io.x.Склад_Key,south);
 assert.equal(io.x.Товары[0].Серия_Key,seriesId);
 assert.equal(io.x.Товары[0].СтатусУказанияСерий,14);
 assert.ok(io.x.Товары.every(t=>t.Склад_Key===south));
 assert.equal(io.x.Подразделение_Key,division);
 assert.equal(io.x.БанковскийСчет_Key,own);
 assert.equal(io.x.БанковскийСчетКонтрагента_Key,other);
 assert.equal(io.x.НомерПоДаннымКлиента,'KM-'+String(o.id).padStart(6,'0'));
 assert.ok(!Object.hasOwn(io.x,'ФормаОплаты'));
 assert.equal(io.x.ЭтапыГрафикаОплаты[0].ВариантОплаты,'КредитПослеОтгрузки');
 assert.equal(io.x.Партнер_Key,partner);assert.equal(io.x.Контрагент_Key,party);
 assert.equal(io.posts,1);assert.equal(io.creates,1);
 assert.equal((await db.query('SELECT FROM ut_clients')).rowCount,0);
 for(const value of [odd.name,odd.phone,odd.buyer.name,odd.buyer.phone,'Самовывоз','Картой','Тест'])assert.ok(io.x.Комментарий.includes(value),value);
 assert.match(io.x.Комментарий,/^Получатель: [^\n]+\nСамовывоз · /);
 assert.doesNotMatch(io.x.Комментарий,/^(Связаться|Доставка|Когда):/m);
 assert.ok(io.x.Комментарий.endsWith('\nЗаказ сайта № '+io.x.НомерПоДаннымКлиента));
 const flow=require('../src/orderFlow');
 const edit=require('../src/deskEdit'),warehouse=require('../src/onec/warehouse');
 const {checkoutRevision,checkoutConfig}=require('../src/services/checkoutConfig');
 const editor=(await db.query('SELECT * FROM users WHERE id=$1',[user.id])).rows[0];
 await db.query(`INSERT INTO settings(key,value) VALUES ('checkout',$1)
  ON CONFLICT (key) DO UPDATE SET value=excluded.value`,[JSON.stringify({pickup_locations:[{...d.pickup_location,enabled:true}],
   onecPaymentForms:{qr_cash:'Наличная'}})]);
 const revision=checkoutRevision(await checkoutConfig(db),'desk');
 const card=()=>desk.order(db,editor,String(o.id));
 const initial=await card();
 assert.equal(flow.editBlock(initial),'');
 for(const change of [{warehouse_state:'locked'},{warehouse_state:'unknown'},{status:'shipped'},
   {exchange:'working'},{retail_edit:false},{details:{payment:'online'}},{remote_version:null}])
  assert.ok(flow.editBlock({...initial,...change}));
 t.mock.method(warehouse,'forDisplay',async()=>io.warehouse());
 const change=async(qty,comment,payment,unitId,customPrice)=>{
  const {client,edit:form}=await edit.prepare(db,editor,String(o.id),'/');
  const req={user:editor,session:{accessEpoch:editor.access_epoch,staffEpoch:editor.staff_epoch},params:request.params,
   body:{op:'acquire',version:form.version,revision,subject:client.subject}};
  const {lease}=await edit.lock(db,req);
  Object.assign(req.body,{lease,lines:JSON.stringify([{id:pid,sku:'TEST991',qty,price:form.lines[0].p.price,customPrice}]),
    method:'pickup',point:'0',expected_delivery:'0',payment,comment,who:'me',name:'Тестовый клиент',phone:'+79000000077'});
  if(unitId)req.body.division=unitId;
  await assert.rejects(edit.save(db,{...req,body:{...req.body,payment:'qr_cash'}}),/оплату.*карточке/);
  assert.equal(await edit.save(db,req),'queued');
  assert.match(flow.editBlock(await card()),/отправлены/);
  return req;
 };
 const first=await change(3,'Уточнение 1','card');
 // Старый отказ сохранён до PATCH. Перезапуск не повторяет его без действия менеджера.
 const [outgoing]=await job();
 const error='Недостаточно свободного товара или уже началась отгрузка';
 const refused={...outgoing.job,action:'edit',prior:outgoing.job.doc,priorNames:outgoing.job.names};
 const hold=async j=>db.query("UPDATE ut_orders SET state='error',error=$2,job=$3 WHERE order_id=$1",[o.id,error,j]);
 await hold({...refused,editAttempted:true});
 assert.ok(!(await card()).retry_edit);
 await hold(refused);
 await run();
 assert.equal(io.patches,0);
 const declined=await card();
 assert.equal(declined.retry_edit.total,1536);
 const render=(order,stock=null,base='/manager/orders')=>String(require('../src/deskView').detail(base,order,[],'test','',stock,[],{rows:[]},0));
 const stock=await desk.orderAvailability(db,declined);
 for(const base of ['/manager/orders','/admin/desk']){
  const page=render(declined,stock,base);
  assert.match(page,/Обеспечение по данным 1С на/);
  assert.match(page,/Отгрузить · 2 уп./);
  assert.ok(!page.includes(unit));
 }
 const legacy={...refused,doc:{...refused.doc,Товары:[]}};
 delete legacy.lineStatuses;
 await hold(legacy);
 const before=await card();
 assert.match(render(before,await desk.orderAvailability(db,before)),/Отгрузить · 2 уп./);
 await hold(refused);
 assert.match(render(declined),/Повторить отправку правки в 1С/);
 assert.doesNotMatch(render({...declined,warehouse_state:'locked'}),/Повторить отправку правки в 1С/);
 assert.match(render({...initial,pending_supply:[{name:'Корм',reserved:1,need:2}]}),/нужно обеспечить 2 ед/);
 const retry={...first,body:{status:'retry_edit',from:'new',edit_revision:'0',
  last_event:String((await db.query('SELECT max(id) AS id FROM order_events WHERE order_id=$1',[o.id])).rows[0].id)}};
 assert.match(await desk.update(db,retry),/очереди/);
 await assert.rejects(desk.update(db,retry),/изменён/);
 assert.equal((await card()).total,1024);
 await run();
 const [changed]=await job();
 assert.equal(changed.state,'synced',changed.error);
 assert.equal(changed.job.balances[0].shipping,3);
 assert.equal(io.invoice.x.СуммаДокумента,1536);
 assert.equal(io.invoice.creates,1);
 assert.equal(io.invoice.posts,2);
 assert.equal(changed.job.invoice.ref,row.job.invoice.ref);
 assert.equal(io.x.Товары[0].ИдентификаторСтроки,row.job.doc.Товары[0].ИдентификаторСтроки);
 assert.equal(io.x.БанковскийСчет_Key,own);
 assert.equal((await card()).total,1536);
 await assert.rejects(edit.save(db,first),/уже изменён/);
 assert.equal(io.x.Склад_Key,south);
 assert.equal(io.x.Подразделение_Key,division);
 t.mock.method(require('../src/onec/orderRouting'),'directory',async()=>({divisions:[{id:alternate,name:'Другой отдел'}]}));
 await change(3,'Уточнение 2','card',alternate,'480,25');
 await run();
 assert.equal(io.x.Товары[0].Цена,480.25);
 assert.equal(io.x.Товары[0].КоличествоУпаковок,3);
 assert.equal(io.invoice.x.СуммаДокумента,1440.75);
 assert.equal(io.invoice.creates,1);
 assert.equal(io.x.Подразделение_Key,alternate);
 assert.equal(io.x.Склад_Key,south);
 assert.equal((await card()).details.division.name,'Другой отдел');
 assert.match(io.x.Комментарий,/Уточнение 2/);
 assert.match(io.x.Комментарий,/Оплата: Картой при получении/);
 assert.doesNotMatch(io.x.Комментарий,/^(Связаться|Доставка):/m);
 assert.ok(io.x.Комментарий.endsWith('Комментарий: Уточнение 2\nЗаказ сайта № '+io.x.НомерПоДаннымКлиента));
 assert.ok(!Object.hasOwn(io.x,'ФормаОплаты'));
 assert.equal(io.creates,1);assert.equal(io.posts,3);assert.equal(io.patches,2);
 const fresh=await card();
 assert.equal(fresh.details.payment,'card');
 assert.equal(fresh.details.onecPaymentForm,undefined); // старый документ остаётся без формы
 assert.equal(fresh.comment,'Уточнение 2');
 assert.equal(fresh.edit_revision,2);
 const events=await db.query("SELECT actor,changes FROM order_events WHERE order_id=$1 AND source='onec'",[o.id]);
 assert.equal(events.rowCount,2);
 assert.ok(events.rows.every(e=>e.actor===editor.id&&e.changes.length));
 assert.equal(fresh.status,'new');
 assert.deepEqual(flow.nextStatuses({...fresh,exchange:'synced',warehouse_state:'clear'}),['confirmed','cancelled']);
 assert.deepEqual(await flow.change(db,fresh,{actor:uid,status:'confirmed'}),{});
 await run();assert.equal(io.posts,3);
 await change(4,'Не отправлять','card');
 io.warehouse=async()=>'locked';
 await run();
 const [blocked]=await job();
 assert.equal(blocked.state,'error');
 assert.match(blocked.error,/расходный ордер/);
 assert.equal(blocked.job.action,'poll');
 assert.equal(io.posts,3);assert.equal(io.patches,2);
 assert.equal((await card()).total,1440.75);
 assert.equal((await db.query('SELECT FROM verified_phones WHERE uid=$1',[uid])).rowCount,0);
 const courier={...d,method:'courier',date:'2035-01-14',address:'ул. Пример, д. 1',delivery_price:0,delivery:{warehouse:'Москва',route:'Тест',matched:true}};
 assert.match(await intake.review(db,{...site,details:courier}),/точки доставки/);
 const previous=id(),zone=id(),point=id();
 await db.query("INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data) VALUES($1,'OLD',now(),true,'',10,'RUB',$2,$3)",
  [previous,[courier.phone],{address:courier.address,store:wh}]);
 assert.equal(await intake.review(db,{...site,details:courier}),null);
 const historical={Ref_Key:previous,Склад_Key:wh,ТочкаДоставки_Key:point,ЗонаДоставки_Key:zone,
  АдресДоставки:courier.address,Комментарий:courier.phone,СпособДоставки25:'НашимиСилами',
  СпособУказанияДоставки:'НаВесьДокумент',ВидПланированияДоставки:'ТекущимДокументом',
  СкладыСведенияДоставки:[{Склад_Key:wh,ТочкаСклада_Key:id(),ЗонаСклада_Key:id()}]};
 const pointRow={Ref_Key:point,Адрес:courier.address,ЗонаДоставки_Key:zone,Owner:partner,Owner_Type:'StandardODATA.Catalog_Партнеры',АдресЗначение:'{}',АдресЗначенияПолей:'{}'};
 const baseRead=io.read;
 io.read=async(k,f)=>k==='Catalog_ТочкиДоставки'?[pointRow]:k==='Document_ЗаказКлиента'&&f.includes('ТочкаДоставки_Key')?[historical]:baseRead(k,f);
 assert.match(await intake.review(db,{...site,details:{...courier,delivery_price:10}}),/стоимость/);
 const withNote={...courier,addr_note:'Позвонить за час'};
 await db.query('UPDATE orders SET details=$2,points_used=24 WHERE id=$1',[site.id,withNote]);
 const plan=await draft(db,site.id,intake.retailMap(courier),env,io.read);
 assert.equal(plan.doc.Партнер_Key,partner);
 assert.equal(plan.doc.Контрагент_Key,party);
 assert.equal((await db.query('SELECT FROM verified_phones WHERE uid=$1',[uid])).rowCount,0);
 assert.equal(plan.doc.ДатаОтгрузки,'2035-01-14T00:00:00');
 assert.deepEqual(plan.doc.Комментарий.split('\n'),[
  'Получатель: Тестовый Получатель, +79000000099 (заказ не себе)',
  'Курьером · ул. Пример, д. 1','Когда: Вс, 14 янв',
  'Комментарий к адресу: Позвонить за час','Заказчик: Заказчик Тестовый, +79000000077',
  'Оплата: Картой при получении','Списано баллов: 24','Комментарий: Тест',
  'Заказ сайта № '+plan.doc.НомерПоДаннымКлиента
 ]);
 // Маршрут остаётся в полной сводке, но не дописывается в комментарий УТ.
 assert.doesNotMatch(plan.doc.Комментарий,/Москва · Тест/);
 const notification=require('../src/checkout').detailsText({details:withNote});
 assert.match(notification,/^Курьером · ул. Пример, д. 1\nМосква · Тест\nКомментарий к адресу: Позвонить за час\nКогда:/);
 assert.match(notification,/Связаться: Позвонить\nДоставка: Бесплатно$/);
 assert.equal(plan.doc.ТребуетсяДоставка,true);
 assert.equal(plan.doc.ТочкаДоставки_Key,point);
 assert.equal(plan.doc.АдресДоставки,courier.address);
 assert.equal(plan.doc.ДополнительнаяИнформацияПоДоставке,
  'Курьером · ул. Пример, д. 1\nКогда: ВС, 14 янв\nТестовый Получатель, +79000000099\nОплата: Картой при получении\nДля курьера: Позвонить за час');
 assert.equal(plan.doc.СуммаДокумента,1000);
 assert.equal(plan.doc.ЭтапыГрафикаОплаты[0].СуммаПлатежа,1000);
 pointRow.Owner=id();
 await assert.rejects(draft(db,site.id,intake.retailMap(courier),env,io.read),/зону/);
 await assert.rejects(draft(db,site.id,{...intake.retailMap(courier),party:id()},env,io.read),/настройки/);
 // Реальная очередь PostgreSQL, имитация УТ. При обрыве после POST находим точку повторным GET.
 const addr={city:'Москва',street:'ул. Пример, 11',flat:'23',intercom:'секрет'};
 const details={...courier,payment:'qr',addr,address:require('../src/checkout').composeAddress(addr),delivery:{...courier.delivery,zoneId:'mkad'}};
 assert.equal(await intake.review(db,{...site,details}),null);
 const manual={...details,orderWarehouse:'Варшавка',delivery:{matched:false,route:'',warehouse:'',zoneId:'',price:0}};
 assert.match(await intake.review(db,{...site,details:{...manual,created_by:uid}}),/маршрут/);
 const staffReview=patch=>intake.review(db,{...o,details:{...manual,...patch}});
 assert.equal(await staffReview({}),null);
 assert.match(await staffReview({orderWarehouse:undefined}),/склад/);
 assert.match(await staffReview({date:'2001-01-01'}),/дату/);
 assert.match(await staffReview({address:''}),/адрес/);
 assert.match(await staffReview({delivery_price:null}),/стоимость/);
 assert.match(await staffReview({delivery_price:15}),/стоимость/);
 assert.match(await staffReview({addr:{city:'Москва',street:'Ленина'}}),/точки доставки/);
 const freshOrder=await add(uid);
 await db.query('UPDATE orders SET details=$2 WHERE id=$1',[freshOrder.id,{...manual,delivery:{matched:false},delivery_price:null}]);
 await intake.record(db,freshOrder);
 const current=()=>desk.order(db,admin,String(freshOrder.id));
 assert.match((await current()).onec_review,/стоимость/);
 assert.match(render(await current()),/Доставка вне расписания/);
 const feeRequest={user:admin,session:request.session,params:{id:String(freshOrder.id)},
  body:{from:'new',status:'new',fee:'0',edit_revision:'0'}};
 await desk.update(db,feeRequest);
 assert.equal((await current()).exchange,'queued');
 assert.equal((await current()).details.delivery.matched,false);
 await assert.rejects(desk.update(db,feeRequest));
 const storeKey=id(),pkey=id(),warehousePoint={Ref_Key:storeKey,Owner:wh,Owner_Type:'StandardODATA.Catalog_Склады',НеИспользуется:false};
 const sale={...historical,СкладыСведенияДоставки:[{Склад_Key:wh,ТочкаСклада_Key:storeKey,ЗонаСклада_Key:zone}],
  АдресДоставкиЗначение:JSON.stringify({type:'Адрес',version:5,addressType:'РФ'})};
 const directory=[{...pointRow,Owner:partner,DeletionMark:false,НеИспользуется:false}];
 const courierIO=fake(),create=courierIO.create;
 courierIO.create=async doc=>{await create(doc);courierIO.x.Ref_Key=id()};
 courierIO.post=async key=>{
  assert.equal(key,courierIO.x.Ref_Key);
  courierIO.posts++;
  Object.assign(courierIO.x,{Posted:true,Согласован:true,DataVersion:'2'});
 };
 courierIO.read=async(k,f,filter)=>{
  if(k==='Catalog_ЗоныДоставки')return [{Description:'Москва',Ref_Key:zone,IsFolder:false}];
  if(k==='Catalog_ТочкиДоставки'){
   if(filter.includes(storeKey))return [warehousePoint];
   if(filter.includes(pkey))return directory.slice(1);
   return directory;
  }
  if(f.includes('СкладыСведенияДоставки'))return [sale,sale];
  return baseRead(k,f,filter);
 };
 let writes=0;
 courierIO.createPoint=async body=>{
  writes++;
  directory.push({...body,Ref_Key:pkey,DeletionMark:false});
  throw Error('lost response');
 };
 const previewDelivery=()=>draft(db,freshOrder.id,intake.retailMap(manual),env,courierIO.read);
 await assert.rejects(previewDelivery(),/создана при отправке/);
 assert.equal((await db.query('SELECT * FROM ut_delivery_points')).rowCount,0);
 await tick(pool,fn=>fn(db),courierIO);
 const sent=(await job()).find(r=>r.order_id===freshOrder.id);
 assert.equal(sent.state,'synced',sent.error);
 assert.equal(sent.job.balances[0].shipping,2);
 assert.equal(courierIO.invoice.x.ДокументОснование,courierIO.x.Ref_Key);
 assert.equal(courierIO.invoice.posts,1);
 assert.match(courierIO.x.Комментарий,/Оплата: QR при получении/);
 assert.ok(!Object.hasOwn(courierIO.x,'ФормаОплаты'));
 assert.equal(courierIO.posts,1);
 assert.equal(courierIO.x.ТочкаДоставки_Key,pkey);
 assert.equal(courierIO.x.ЗонаДоставки_Key,zone);
 assert.equal(courierIO.x.АдресДоставки,'Москва, ул. Пример, 11, кв. 23');
 assert.equal(courierIO.x.ДополнительнаяИнформацияПоДоставке,
  'Курьером · Москва, ул. Пример, 11, кв. 23, домофон секрет\nКогда: ВС, 14 янв\nТестовый Получатель, +79000000099\nОплата: QR при получении');
 assert.match(courierIO.x.Комментарий,/секрет/);
 assert.doesNotMatch(JSON.stringify(directory),/секрет/);
 const links=await db.query('SELECT * FROM ut_delivery_points');
 assert.equal(links.rows[0].point,pkey);
 assert.equal((await previewDelivery()).doc.ТочкаДоставки_Key,pkey);
 // Написанный менеджером маршрут не вырезаем и не дублируем.
 for(const onecNotes of [{order:'',delivery:''},{order:'Складу\nЗаказ сайта № KM-000022',delivery:'Позвонить за час'},
  {order:'Передать лично\nМосква · Тест\nВторой рейс',delivery:'  Вход через двор\nЗа час предупредить  '}]){
  const {doc,manualNotes}=await draft(db,freshOrder.id,intake.retailMap(manual),env,courierIO.read,{details:{...manual,delivery:details.delivery,onecNotes}});
  assert.equal(manualNotes,true);
  assert.equal(doc.Комментарий,onecNotes.order);
  assert.equal(doc.ДополнительнаяИнформацияПоДоставке,onecNotes.delivery);
  assert.equal(doc.НомерПоДаннымКлиента,courierIO.x.НомерПоДаннымКлиента);
 }
 directory.pop();
 await assert.rejects(previewDelivery(),/точку доставки/);
 assert.equal(writes,1);

 // Заказ, в котором до обновления уже сохранили дату и 0 ₽, отправляется только по кнопке.
 const pending=await add(uid);
 await db.query("UPDATE orders SET onec_auto=true,onec_review='Согласуйте склад, маршрут, адрес и дату доставки.',details=$2 WHERE id=$1",[pending.id,manual]);
 const retryManual={...feeRequest,params:{id:String(pending.id)},body:{status:'retry_onec',from:'new',edit_revision:'0',last_event:'0'}};
 assert.match(await desk.update(db,retryManual),/в очереди/);
 await assert.rejects(desk.update(db,retryManual));
 assert.equal((await job()).filter(r=>r.order_id===pending.id).length,1);
});

test('Общая карточка · проверяем связанную пару и историю, исключаем неоднозначность',async()=>{
 const {verify}=require('../src/onec/retailAccount');
 const rows={Catalog_Партнеры:[{Ref_Key:partner,Description:'Розничный покупатель'}],
  Catalog_Контрагенты:[{Ref_Key:party,Партнер_Key:partner,Description:'Розничный клиент'}],
  Catalog_СоглашенияСКлиентами:[{Ref_Key:agreement,Статус:'Действует',ЦенаВключаетНДС:true,Партнер_Key:partner,Контрагент_Key:party}],
  Document_ЗаказКлиента:[{Соглашение_Key:agreement,Комментарий:'Москва, ул. Пример, +79000000055'}]};
 const read=async k=>rows[k];
 const x=await verify(read,{});
 assert.equal(x.partner,partner);assert.equal(x.stats.phoneInNote,1);
 await assert.rejects(verify(read,{ONEC_RETAIL_PARTY:id()}),/identity/);
 rows.Catalog_Партнеры.push(rows.Catalog_Партнеры[0]);
 await assert.rejects(verify(read,{}),/identity/);
});

test('Розница · единственная повторяющаяся пара открытых счетов с верными владельцами и валютой',async()=>{
 const {resolve}=require('../src/onec/retailBanks');
 const a={Партнер_Key:partner,Контрагент_Key:party,Организация_Key:org,Валюта_Key:currency,Ref_Key:agreement};
 const keys={БанковскийСчет_Key:id(),БанковскийСчетКонтрагента_Key:id()};
 const row={...a,Соглашение_Key:agreement,...keys};
 const valid={ВалютаДенежныхСредств_Key:currency,Закрыт:false,DeletionMark:false};
 const own={...valid,Owner_Key:org,Ref_Key:keys.БанковскийСчет_Key};
 const other={...valid,Owner:party,Owner_Type:'StandardODATA.Catalog_Контрагенты',Ref_Key:keys.БанковскийСчетКонтрагента_Key};
 const check=(rows,o=own,c=other)=>resolve(async(k,fields,filter)=>{
  if(k==='Document_ЗаказКлиента')assert.ok(filter.includes("НомерПоДаннымКлиента eq ''"));
  assert.ok(!fields.includes('НомерСчета'));
  return {Document_ЗаказКлиента:rows,Catalog_БанковскиеСчетаОрганизаций:[o],Catalog_БанковскиеСчетаКонтрагентов:[c]}[k];
 },a);
 const list=[row,row,{...row,БанковскийСчет_Key:null}];
 assert.deepEqual(await check(list),keys);
 assert.equal(await check([row,{...row,НомерПоДаннымКлиента:'KM-000010'}]),null);
 assert.equal(await check([...list,{...row,БанковскийСчет_Key:id()}]),null);
 assert.equal(await check([row,{...row,Контрагент_Key:id()}]),null);
 for(const patch of [{Owner_Key:id()},{ВалютаДенежныхСредств_Key:id()},{Закрыт:true},{DeletionMark:true}])
  assert.equal(await check(list,{...own,...patch}),null);
 for(const patch of [{Owner:id()},{Owner_Type:'StandardODATA.Catalog_Партнеры'},{Закрыт:true}])
  assert.equal(await check(list,own,{...other,...patch}),null);
});

test('Розница · не проводим документ, если 1С заменила менеджера, счёт или адрес',async()=>{
 for(const key of ['Менеджер_Key','БанковскийСчет_Key','БанковскийСчетКонтрагента_Key','АдресДоставки']){
  const j=job(),io=fake(),create=io.create;
  j.map={retail:true};
  j.doc[key]=id();
  io.create=async d=>{await create(d);delete io.x[key]};
  await assert.rejects(exchange(j,async()=>{},io),/поле в созданном заказе/);
  assert.equal(io.creates,1);assert.equal(io.posts,0);
 }
});
