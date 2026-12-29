const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {exchange}=require('../src/onec/exchange');
const {gateway}=require('../src/onec/orderInvoice');
const {stockKey}=require('../src/onec/identity');

function state(){
 const line={Номенклатура_Key:id(),Упаковка_Key:id(),Склад_Key:id(),СтавкаНДС_Key:id(),
  ИдентификаторСтроки:id(),КлючСвязи:'1',Количество:6,КоличествоУпаковок:3,
  Сумма:30.03,СуммаСНДС:30.03,СуммаНДС:5.42,Цена:10.01,Отменено:false,ВариантОбеспечения:'СоСклада'};
 const doc={НомерПоДаннымКлиента:'KM-000015',Date:'2026-12-22T10:50:42',Партнер_Key:id(),Контрагент_Key:id(),Склад_Key:line.Склад_Key,
  Валюта_Key:id(),БанковскийСчет_Key:id(),Организация_Key:id(),Менеджер_Key:id(),Соглашение_Key:id(),
  СуммаДокумента:30.03,СкидкиРассчитаны:true,Статус:'КОбеспечению',Товары:[line],
  ЭтапыГрафикаОплаты:[{ПроцентПлатежа:100,ДатаПлатежа:'2026-12-22T00:00:00',СуммаПлатежа:30.03}]};
 const job={doc,map:{retail:true},dispatch:true,action:'create',names:['Товар']};
 const io={invoice:require('./invoiceFake')(),free:6,patches:0,posts:0,state:'clear',
  warehouse:async()=>io.state,
  create:async body=>{assert.ok(!io.x);io.x={...structuredClone(body),Ref_Key:id(),Number:'00УТ-019406',DataVersion:id()}},
  lookup:async()=>structuredClone(io.x),
  patch:async(k,d)=>{io.patches++;Object.assign(io.x,structuredClone(d),{DataVersion:id()})},
  post:async()=>{io.posts++;Object.assign(io.x,{Posted:true,Согласован:true,DataVersion:id()})},
  stock:async d=>d.Товары.map(t=>{
   const own=io.x?.Posted?io.x.Товары.filter(x=>!x.Отменено&&stockKey(x)===stockKey(t)):[];
   const qty=m=>own.filter(x=>x.ВариантОбеспечения===m).reduce((a,x)=>a+x.Количество,0);
   const shipping=qty('Отгрузить');
   return {shipping,paperwork:shipping,need:qty('КОбеспечению'),reserved:qty('СоСклада'),picking:false,free:io.free,...io.override};
  })
 };
 async function sync(){
  const result=await exchange(job,p=>Object.assign(job,p),io);
  Object.assign(job,result,{action:'poll',invoiceStep:null,orderCheckpoint:null,editAttempted:false,prior:null,revision:null});
  return result;
 }
 function edit(packs){
  const amount=Number((10.01*packs).toFixed(2));
  const next={...line,Количество:2*packs,КоличествоУпаковок:packs,Сумма:amount,СуммаСНДС:amount,СуммаНДС:Math.round(amount*2200/122)/100};
  job.action='edit';job.prior=job.doc;job.revision={details:{}};
  job.doc={...doc,Товары:[next],СуммаДокумента:amount,ЭтапыГрафикаОплаты:[{...doc.ЭтапыГрафикаОплаты[0],СуммаПлатежа:amount}]};
 }
 return {io,job,sync,edit};
}

for(const step of ['create','post'])test('УТ уточнила подразделение на шаге '+step+' · повторная запись не требуется',async()=>{
 const {job,io,sync}=state();
 const alternate=id(),send=io[step];
 job.doc.Подразделение_Key=id();
 io[step]=async body=>{
  await send(body);
  io.x.Подразделение_Key=alternate;
 };
 let reads=0;
 io.read=async(entity,fields,filter)=>{
  reads++;
  assert.ok(filter.includes(alternate));
  return [{Ref_Key:alternate,Description:'Москва',DeletionMark:false}];
 };
 const result=await sync();
 assert.equal(reads,1);
 assert.deepEqual(result.division,{id:alternate,name:'Москва'});
 assert.equal(job.doc.Подразделение_Key,alternate);
 assert.equal(io.patches,0);
 assert.equal(io.posts,1);
 assert.equal(io.invoice.posts,1);
 await sync();
 assert.equal(io.posts,1);
 assert.equal(io.invoice.posts,1);
});

function courierState(){
 const s=state(),{job,io,edit}=s;
 const address='Тест, ул. Пример, 1',date='2026-12-23',ship=date+'T00:00:00',zone=id();
 const info=method=>'Курьером · '+address+'\nКогда: СР, 23 дек\nОплата: '+method;
 const cash='Наличными при получении',qr='QR при получении';
 Object.assign(job.doc,{
  ДатаОтгрузки:ship,ТребуетсяДоставка:true,СпособДоставки:'ДоКлиента',СпособДоставки25:'НашимиСилами',
  СпособУказанияДоставки:'НаВесьДокумент',ВидПланированияДоставки:'ТекущимДокументом',
  ТочкаДоставки_Key:id(),ЗонаДоставки_Key:zone,АдресДоставки:address,
  АдресДоставкиЗначение:JSON.stringify({version:5,type:'Адрес',addressType:'РФ',value:address}),
  АдресДоставкиЗначенияПолей:'<КонтактнаяИнформация Представление="'+address+'"/>',
  СкладыСведенияДоставки:[{LineNumber:1,Склад_Key:job.doc.Склад_Key,ТочкаСклада_Key:id(),ЗонаСклада_Key:zone}],
  Комментарий:'Заказ сайта № KM-000015\nОплата: '+cash,
  ДополнительнаяИнформацияПоДоставке:info(cash)
 });
 job.doc.Товары[0].ДатаОтгрузки=ship;
 Object.assign(job.doc.ЭтапыГрафикаОплаты[0],{ДатаПлатежа:ship,ДатаОтгрузки:ship});
 const patch=io.patch;
 io.patch=async(key,body)=>{
  assert.equal(key,io.x.Ref_Key);
  io.lastPatch=structuredClone(body);
  await patch(key,body);
 };
 function revise(role,paymentOnly=false){
  const qty=paymentOnly?3:4;
  edit(qty);
  // В админке правка количества передаёт только строки и сумму, без revision.details.
  job.revision={items:[{product_id:1,qty,price:10.01}],total:job.doc.СуммаДокумента};
  if(role==='manager'){
   job.revision.details={method:'courier',date,address,payment:paymentOnly?'qr':'cash',delivery_price:0};
   if(paymentOnly)job.doc.Комментарий=job.doc.Комментарий.replace(cash,qr);
  }
  job.doc.ДополнительнаяИнформацияПоДоставке=info(paymentOnly?qr:cash);
  return job.doc.ДополнительнаяИнформацияПоДоставке;
 }
 return {...s,revise};
}

test('Оплата по ссылке · пустая форма «Любая» не разрешает изменение формы в УТ',async()=>{
 for(const step of ['before','patch','post','same']){
  const {io,job,edit,sync}=state();
  await sync();
  edit(4);
  job.revision.details.payment='online';
  io.x.ФормаОплаты=step==='before'?'Наличная':'';
  if(step==='patch'||step==='post'){
   const write=io[step];
   io[step]=async(...args)=>{await write(...args);io.x.ФормаОплаты='Наличная'};
  }
  const run=()=>exchange(job,p=>Object.assign(job,p),io,null,null,null,async()=>{});
  if(step==='same'){
   await run();
   assert.equal(io.invoice.patches,1);
  }else{
   await assert.rejects(run(),/форму оплаты/i);
   assert.equal(io.patches,step==='before'?0:1);
   assert.equal(io.posts,step==='post'?2:1);
   assert.equal(io.invoice.patches,0);
  }
 }
});

test('Оплата по ссылке · потеря ответа правки не повторяет PATCH или проведение, счёт остаётся один',async()=>{
 for(const step of ['patch','post']){
  const {io,job,edit,sync}=state();
  await sync();
  edit(4);
  job.revision.details.payment='online';
  const save=p=>Object.assign(job,p), calls=[];
  const retry=()=>exchange(job,save,io,null,null,null,async amount=>calls.push(amount));
  const write=io[step];
  io[step]=async(...args)=>{await write(...args);throw Error('timeout')};
  await assert.rejects(retry(),/timeout/);
  io[step]=write;
  const result=await retry();
  // До PATCH сверяем старый итог. При возобновлении, проведении заказа
  // и обеих записях счёта допустима уже только его новая сумма.
  assert.deepEqual(calls,[30.03,40.04,40.04,40.04,40.04]);
  assert.equal(result.invoice.ref,job.invoice.ref);
  assert.equal(io.invoice.x.СуммаДокумента,40.04);
  assert.deepEqual([io.patches,io.posts,io.invoice.creates,io.invoice.patches],[1,2,1,1]);
 }
});

test('Курьер · смена только способа оплаты менеджером меняет информацию для курьера без правки товаров',async()=>{
 const {io,sync,revise}=courierState();
 await sync();
 const expected=revise('manager',true);
 await sync();
 assert.equal(io.lastPatch.ДополнительнаяИнформацияПоДоставке,expected);
 assert.equal(io.x.ДополнительнаяИнформацияПоДоставке,expected);
 assert.match(io.x.Комментарий,/QR при получении/);
 assert.ok(!Object.hasOwn(io.lastPatch,'Товары'));
 assert.deepEqual([io.patches,io.posts,io.invoice.patches],[1,2,0]);
 assert.equal(io.invoice.x.СуммаДокумента,30.03);
});

for(const role of ['manager','admin']){
 const who=role==='manager'?'менеджер':'администратор';
 test('Курьер · '+who+' меняет количество, обновляет заказ и счёт без суммы в инструкции',async()=>{
  const {io,sync,revise}=courierState();
  await sync();
  const bill=io.invoice.x.Ref_Key;
  const expected=revise(role);
  await sync();
  assert.ok(!Object.hasOwn(io.lastPatch,'ДополнительнаяИнформацияПоДоставке'));
  assert.equal(io.x.ДополнительнаяИнформацияПоДоставке,expected);
  assert.equal(io.x.Товары[0].КоличествоУпаковок,4);
  assert.deepEqual([io.x.СуммаДокумента,io.invoice.x.СуммаДокумента,io.invoice.x.Ref_Key],[40.04,40.04,bill]);
  assert.deepEqual([io.patches,io.posts,io.invoice.patches],[1,2,1]);
 });
 test('Курьер · '+who+' не перезаписывает вручную изменённую информацию в 1С',async()=>{
  for(const legacy of [false,true]){
   const {io,job,sync,revise}=courierState();
   if(legacy)delete job.doc.ДополнительнаяИнформацияПоДоставке;
   await sync();
   // Версия уже известна сайту. Проверяем именно сравнение с сохранённым текстом.
   const manual='Изменено в 1С вручную. Сверить способ оплаты перед выездом.';
   io.x.ДополнительнаяИнформацияПоДоставке=manual;
   revise(role);
   await assert.rejects(sync(),/Заказ изменён в 1С/);
   assert.equal(io.x.ДополнительнаяИнформацияПоДоставке,manual);
   assert.deepEqual([io.patches,io.posts,io.invoice.patches],[0,1,0]);
  }
 });
}

test('Курьер · искажение текста при создании или проведении останавливает обмен до выставления счёта',async()=>{
 for(const step of ['create','post']){
  const {io,sync}=courierState();
  const send=io[step];
  io[step]=async(...args)=>{
   await send(...args);
   io.x.ДополнительнаяИнформацияПоДоставке=io.x.ДополнительнаяИнформацияПоДоставке.replace('Наличными','Картой');
  };
  await assert.rejects(sync(),/дополнительную информацию по доставке/i);
  assert.equal(io.posts,step==='create'?0:1);
  assert.equal(io.invoice.creates,0);
 }
});

test('Следующая правка с сайта сохраняет отменённую в УТ позицию и причину без восстановления потребности',async()=>{
 const {job,io,sync,edit}=state();
 await sync();
 const removed={...io.x.Товары[0],Номенклатура_Key:id(),ИдентификаторСтроки:id(),КлючСвязи:'2',
   Отменено:true,ПричинаОтмены_Key:id(),ВариантОбеспечения:'КОбеспечению'};
 io.x.Товары.unshift(removed);
 const snapshot={...removed};
 delete snapshot.ПричинаОтмены_Key;
 job.doc.Товары.unshift(snapshot);
 job.names.unshift(null);
 edit(2);
 await sync();
 assert.equal(io.patches,1);
 assert.equal(io.x.Товары.length,2);
 assert.equal(io.x.Товары[0].Отменено,true);
 assert.equal(io.x.Товары[0].ИдентификаторСтроки,removed.ИдентификаторСтроки);
 assert.equal(io.x.Товары[0].ПричинаОтмены_Key,removed.ПричинаОтмены_Key);
 assert.equal(io.x.Товары[1].КоличествоУпаковок,2);
 assert.equal(io.x.СуммаДокумента,20.02);
 assert.deepEqual(job.pendingSupply,[]);
 await sync();
 assert.equal(io.patches,1);
});

test('Счёт ищем только по типизированному основанию и отклоняем неполный ответ',async()=>{
 const id1=id();
 const io=gateway(async url=>{
  assert.ok(decodeURIComponent(url).includes("ДокументОснование eq cast(guid'"+id1+"', 'Document_ЗаказКлиента')"));
  return {value:[],'odata.nextLink':'next'};
 });
 assert.equal(await io.find(id1),null);
});

test('Отгрузить, дефицит и частичная доступность. Счёт на весь заказ, без дубля при сверке',async()=>{
 for(const free of [0,3,6]){
  const {io,job,sync}=state();
  io.free=free;
  const {balances:[b]}=await sync();
  assert.equal(b.shipping,Math.floor(free/2)*2);
  assert.equal(b.need,6-b.shipping);
  assert.equal(b.reserved,0);
  const x=io.invoice.x;
  assert.equal(x.ДокументОснование,io.x.Ref_Key);
  assert.equal(x.ДокументОснование_Type,'StandardODATA.Document_ЗаказКлиента');
  assert.equal(x.НазначениеПлатежа,'Оплата по заказу клиента №УТ-19406 от 22.12.2026');
  assert.equal(x.Товары,undefined);
  assert.equal(x.СуммаДокумента,30.03);
  assert.equal(x.ЭтапыГрафикаОплаты[0].СуммаПлатежа,30.03);
  assert.equal(job.invoice.ref,x.Ref_Key);
  await sync();
  assert.deepEqual([io.posts,io.invoice.creates,io.invoice.posts],[1,1,1]);
 }
});

test('Редактирование при нулевом остатке использует собственное количество, отмена снимает движения',async()=>{
 const {io,job,edit,sync}=state();
 await sync();io.free=0;edit(4);
 await sync();
 assert.deepEqual(io.x.Товары.map(t=>[t.ВариантОбеспечения,t.Количество]),[['Отгрузить',6],['КОбеспечению',2]]);
 assert.equal(io.invoice.x.СуммаДокумента,40.04);
 edit(1);await sync();
 assert.equal(job.balances[0].shipping,2);
 assert.equal(job.balances[0].need,0);
 assert.equal(io.invoice.x.ЭтапыГрафикаОплаты[0].СуммаПлатежа,10.01);
 job.action='cancel';await sync();
 assert.equal(io.invoice.x.Аннулирован,true);
 assert.equal(job.balances[0].shipping,0);
 assert.equal(io.invoice.creates,1);
 assert.equal(io.invoice.posts,4);
});

test('Отмена менеджером · перед записью в УТ повторно проверяем оплату, после подтверждения возвращаем баллы',async t=>{
 const {startLocal}=require('../scripts/local-test');
 const {fingerprint}=require('../src/onec/exchange');
 const {cancel,tick}=require('../src/onec/queue');
 const {number}=require('../src/onec/simulator');
 const {db,close}=await startLocal();
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new (require('pg').Pool)({connectionString:url.href,types:require('../src/money').types});
 t.after(async()=>{await pool.end();await close()});
 const tx=async f=>{
  await db.query('BEGIN');
  try{const result=await f(db);await db.query('COMMIT');return result}
  catch(e){await db.query('ROLLBACK');throw e}
 };
 const one=async(sql,params)=>(await db.query(sql,params)).rows[0];
 const {id:buyer}=await one('SELECT id FROM users WHERE is_admin LIMIT 1');
 const {id:actor}=await one(`INSERT INTO users(name,phone,password_hash,role,referral_code)
  SELECT 'Менеджер','+79000000541',password_hash,'manager',$1 FROM users WHERE id=$2 RETURNING id`,[id(),buyer]);
 const cases={
  unpaid:{}, paid:{state:'paid',paid:3003,due:0}, partial:{state:'partial',paid:1,due:3002},
  review:{state:'review',reason:'pending'}, mismatch:{total:3004,due:3004}, missing:null, timeout:null, locked:{},
  overpaid:{state:'extra',paid:3004,due:-1}, bank:{}, lateLock:{}, lostResponse:{}, lostPost:{}
 };
 for(const [mode,changes] of Object.entries(cases))await t.test(mode,async()=>{
  const {job,io,sync}=state();
  const items=[{name:'Товар',product_id:1,qty:3,price:11.01}];
  const o=await one(`INSERT INTO orders(user_id,items,total,address,details,status,points_used,created_by,onec_auto)
   VALUES($1,$2,33.03,'Москва',$3,'confirmed',3,$4,true) RETURNING *`,
   [buyer,JSON.stringify(items),{method:'pickup',point:'Москва',payment:'online',delivery_price:0},actor]);
  job.doc.НомерПоДаннымКлиента=number(o.id);
  await sync();
  job.hash=fingerprint(o);
  await db.query("INSERT INTO ut_orders(order_id,state,actor,job) VALUES($1,'synced',$2,$3)",[o.id,actor,job]);
  // В карточке все заказы ещё не оплачены. Между нажатием кнопки и обменом данные могут измениться.
  await db.query(`INSERT INTO ut_payment_snapshots(ref,state,total,paid,due,checked_at,next_check,source_version)
   VALUES($1,'unpaid',3003,0,3003,now(),now()+interval '5 minutes',$2)`,
   [job.ref,['s',o.id,o.status,o.edit_revision,job.version].join(':')]);
  const saved=()=>one(`SELECT o.status,o.cancel_request_id,e.actor,e.note,u.state,u.job,u.error,
    (SELECT coalesce(sum(amount),0)::int FROM points WHERE user_id=o.user_id AND ref_type='order'
      AND ref_id=o.id AND reason='refund') AS refunded
   FROM orders o JOIN ut_orders u ON u.order_id=o.id LEFT JOIN order_events e ON e.id=o.cancel_request_id
   WHERE o.id=$1`,[o.id]);
  await tx(c=>cancel(c,o,actor,{verifyPayment:true,note:'Передумал'}));
  assert.equal((await saved()).refunded,0);
  const reads=[];
  io.readPayments=async refs=>{
   reads.push(refs);
   if(mode==='timeout')throw Error('timeout');
   if(mode==='lateLock')io.state='locked';
   if(mode==='bank')await db.query(`INSERT INTO order_payment_checks
    (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state)
    VALUES ($1,$2,$3,0,3003,'paid')`,[o.id,id(),id()]);
   const payment={state:'unpaid',paid:0,due:3003,total:3003,closed:false,reason:null,...changes};
   return new Map(mode==='missing'?[]:[[job.ref,payment]]);
  };
  if(mode==='locked')io.state='locked';
  if(mode==='lostResponse'){
   const patch=io.patch;
   io.patch=async(...args)=>{await patch(...args);throw Error('timeout')};
  }
  if(mode==='lostPost'){
   const post=io.post;
   io.post=async(...args)=>{await post(...args);throw Error('timeout')};
  }
  const post=io.invoice.post;
  io.invoice.post=async key=>{
   assert.equal((await saved()).refunded,0);
   await post(key);
  };
  await tick(pool,tx,io);
  const r=await saved();
  if(mode!=='locked')assert.deepEqual(reads,[[job.ref]],r.error);
  if(mode==='lostResponse'||mode==='lostPost'){
   assert.equal(r.state,'error');
   assert.equal(r.status,'confirmed');
   assert.equal(r.job.cancelAttempted,true);
   assert.equal(r.refunded,0);
   await db.query("UPDATE ut_orders SET state='queued',due=now() WHERE order_id=$1",[o.id]);
   await tick(pool,tx,io);
   assert.equal((await saved()).refunded,3);
   assert.equal((await saved()).status,'cancelled');
   assert.equal(io.posts,2); // Создание и одно проведение отмены.
   assert.deepEqual([io.patches,io.invoice.patches],[1,1]);
   return;
  }
  if(mode==='unpaid'){
   assert.equal(r.state,'done',r.error);
   assert.equal(r.status,'cancelled');
   assert.equal(r.cancel_request_id,null);
   assert.equal(io.x.Статус,'Закрыт');
   assert.equal(io.invoice.x.Аннулирован,true);
   await tick(pool,tx,io);
   assert.equal((await saved()).refunded,3);
   assert.deepEqual([io.patches,io.invoice.patches],[1,1]);
   return;
  }
  assert.deepEqual([io.patches,io.posts,io.invoice.patches,io.invoice.posts],[0,1,0,1]);
  assert.equal(r.status,'confirmed');
  assert.equal(r.refunded,0);
  assert.equal(r.job.action,'poll',r.error);
  if(mode==='locked'||mode==='lateLock')assert.equal(r.job.warehouse,'locked');
  else{
   assert.equal(r.state,'synced',r.error);
   assert.ok(r.cancel_request_id);
   assert.equal(r.actor,actor);
   assert.match(r.note,/Передумал/);
  }
 });
});

test('После импорта «СоСклада» собственный резерв учитывается один раз, с проверкой серий и пересчётом счёта',async()=>{
 for(const [free,expected] of [[0,6],[-2,4],[2,8]]){
  const {job,io,sync,edit}=seriesState();
  await sync();
  const invoice=io.invoice.x.Ref_Key;
  for(const d of [job.doc,io.x]){
   const line=d.Товары[0];
   Object.assign(line,{ВариантОбеспечения:'СоСклада',Количество:6,КоличествоУпаковок:3,
    Сумма:30.03,СуммаСНДС:30.03,СуммаНДС:5.42,СтатусУказанияСерий:0});
   delete line.Серия_Key;
   d.Товары=[line];
  }
  io.free=free;
  edit(5);
  const {balances:[b]}=await sync();
  assert.deepEqual([b.shipping,b.need,b.reserved],[expected,10-expected,0]);
  assert.ok(io.x.Товары.filter(t=>t.ВариантОбеспечения==='Отгрузить').every(t=>t.Серия_Key));
  assert.deepEqual([io.invoice.x.Ref_Key,io.invoice.x.СуммаДокумента],[invoice,50.05]);
 }
});

test('Резерв другого документа или расхождение со старым заказом не увеличивают доступный остаток',async()=>{
 for(const attempt of ['new','missing','excess','unexpected']){
  const {job,io,sync,edit}=state();
  if(attempt!=='new'){
   await sync();
   if(attempt!=='unexpected')
    for(const d of [job.doc,io.x])d.Товары[0].ВариантОбеспечения='СоСклада';
   edit(4);
  }
  io.free=0;
  io.override={reserved:attempt==='missing'?0:attempt==='excess'?8:6};
  await assert.rejects(sync(),/Изменились движения/);
  assert.equal(io.patches,0);
  if(attempt==='new')assert.ok(!io.x);
 }
});

test('Приоритет собственной зарезервированной фасовки сохраняется при добавлении другой фасовки',async()=>{
 const {job,io,sync,edit}=state();
 await sync();
 for(const d of [job.doc,io.x])d.Товары[0].ВариантОбеспечения='СоСклада';
 io.free=0;
 edit(3);
 const d=job.doc;
 d.Товары.unshift({...d.Товары[0],Упаковка_Key:id(),ИдентификаторСтроки:id(),КлючСвязи:'2'});
 d.СуммаДокумента=d.ЭтапыГрафикаОплаты[0].СуммаПлатежа=60.06;
 job.names.unshift('Новая фасовка');
 await sync();
 assert.deepEqual(io.x.Товары.map(t=>[t.ВариантОбеспечения,t.Количество]),[['КОбеспечению',6],['Отгрузить',6]]);
});

test('Сбой после создания, обновления или проведения счёта не дублирует документы и движения',async()=>{
 for(const op of ['create','post','patch']){
  const {io,job,sync,edit}=state();
  if(op==='patch'){await sync();edit(4)}
  const call=io.invoice[op];
  io.invoice[op]=async(...a)=>{await call(...a);throw Error('timeout')};
  await assert.rejects(sync(),/timeout/);
  assert.ok(job.orderCheckpoint);
  io.invoice[op]=call;
  await sync();
  assert.equal(io.invoice.creates,1);
  assert.equal(io.invoice.posts,op==='patch'?2:1);
  assert.equal(io.invoice.patches,op==='patch'?1:0);
  assert.equal(io.posts,op==='patch'?2:1);
 }
});

test('Неясный исход создания без видимого счёта не вызывает повторный POST',async()=>{
 const {io,sync}=state();
 let calls=0;
 io.invoice.create=async()=>{calls++;throw Error('timeout')};
 await assert.rejects(sync(),/timeout/);
 await assert.rejects(sync(),/Неизвестен результат/);
 assert.equal(calls,1);
});

test('Блокировка до правки при ордере, расхождении движений или изменении счёта',async()=>{
 for(const reason of ['locked','unknown','picking','paperwork','version','duplicate','absent','another']){
  const {io,sync,edit}=state();
  await sync();edit(1);
  if(['locked','unknown'].includes(reason))io.state=reason;
  if(reason==='picking')io.override={picking:true};
  if(reason==='paperwork')io.override={paperwork:0};
  if(reason==='version')io.invoice.x.DataVersion=id();
  if(reason==='duplicate')io.invoice.find=async()=>[io.invoice.x,io.invoice.x];
  if(reason==='absent')io.invoice.find=async()=>[];
  if(reason==='another')io.invoice.x.Контрагент_Key=id();
  await assert.rejects(sync(),/ордер|движения|отгрузке|счёт|Счёт/i);
  assert.equal(io.patches,0);assert.equal(io.invoice.patches,0);
 }
});

test('Расхождение после проведения останавливает выставление счёта',async()=>{
 const {io,job,sync}=state();
 const post=io.post;
 io.post=async()=>{await post();io.override={paperwork:0}};
 await assert.rejects(sync(),/Движения/);
 assert.equal(io.invoice.creates,0);
 io.override={};
 await sync();
 assert.equal(io.posts,1);
 assert.equal(job.invoice.posted,true);
});

test('Заказ из старой очереди остаётся на резерве и не получает счёт при сверке',async()=>{
 const {io,job,sync}=state();
 delete job.dispatch;
 io.stock=async d=>d.Товары.map(t=>({shipping:0,need:0,free:10,reserved:io.x?.Posted?t.Количество:0}));
 await sync();await sync();
 assert.equal(io.x.Товары[0].ВариантОбеспечения,'СоСклада');
 assert.equal(io.invoice.creates,0);
 assert.equal(io.posts,1);
});


function seriesState(){
 const s=state(),{io,job}=s;
 const t=job.doc.Товары[0],zero=require('../src/onec/identity').zero;
 job.seriesStatus=14;
 job.doc.ДатаОтгрузки='2030-01-01T00:00:00';
 const lots=[{id:id(),have:8,expiry:'2099-08-01'},{id:id(),have:4,expiry:'2099-07-01',other:2}];
 io.read=async(path,fields,filter,limit,order,skip,strict)=>{
  assert.equal(strict,true);
  if(path==='Catalog_СерииНоменклатуры'){
   return lots.map(l=>({Ref_Key:l.id,DeletionMark:false,ГоденДо:l.expiry+'T00:00:00'}));
  }
  if(path==='AccumulationRegister_ТоварыКОтгрузке/Balance'){
   return lots.flatMap(l=>[{
    Номенклатура_Key:t.Номенклатура_Key,Склад_Key:t.Склад_Key,Характеристика_Key:zero,Назначение_Key:zero,
    Серия_Key:l.id,ДокументОтгрузки:id(),ВРезервеBalance:0,КОтгрузкеBalance:l.other||0
   },...(io.x?.Товары||[]).filter(x=>x.Серия_Key===l.id).map(x=>({
    ...x,Характеристика_Key:zero,Назначение_Key:zero,ДокументОтгрузки:io.x.Ref_Key,КОтгрузкеBalance:x.Количество,ВРезервеBalance:0
   }))]);
  }
  assert.equal(path,'AccumulationRegister_ТоварыНаСкладах/Balance');
  assert.ok(filter.includes(t.Склад_Key)&&filter.includes(t.Номенклатура_Key));
  return lots.map(l=>({
   Номенклатура_Key:t.Номенклатура_Key,Склад_Key:t.Склад_Key,
   Характеристика_Key:zero,Назначение_Key:zero,Серия_Key:l.id,ВНаличииBalance:l.have,
   КОтгрузкеBalance:l.picking||0
  }));
 };
 return {...s,lots};
}

// Оставляем штатные чтения OData. Подменяем только ответы HTTP и запись документов.
function liveSeries(t){
 const s=seriesState(),{io,job}=s,rows=io.read,events=[];
 const env={ONEC_ODATA_URL:'https://example.invalid/',ONEC_USER:'test',ONEC_PASSWORD:'test'};
 for(const [key,value] of Object.entries(env)){
  const old=process.env[key];
  process.env[key]=value;
  t.after(()=>{if(old===undefined)delete process.env[key];else process.env[key]=old});
 }
 io.stock=require('../src/onec/orderStock').stock;
 delete io.read;
 t.mock.method(global,'fetch',async url=>{
  const path=decodeURIComponent(url.pathname.slice(1));
  const fields=url.searchParams.get('$select').split(',');
  const name=path.split('_')[1].split('/')[0]+
   (path.includes('ТоварыКОтгрузке')&&fields.includes('Назначение_Key')?'ПоСериям':'');
  events.push(name);
  const value=name==='ЗапасыИПотребности'?[{Склад:job.doc.Склад_Key,ВНаличииBalance:io.free,
   РезервироватьНаСкладеBalance:0,ЗаблокированоВНаличииBalance:0}]:
   await rows(path,fields,url.searchParams.get('$filter'),null,null,null,true);
  if(name==='ТоварыКОтгрузке')for(const r of value)
   Object.assign(r,{КОформлениюBalance:r.КОтгрузкеBalance,КСборкеBalance:0,СобираетсяBalance:0,СобраноBalance:0});
  return Response.json({value,...(io.incomplete===name?{'@odata.nextLink':'more'}:{})});
 });
 for(const op of ['create','patch']){
  const write=io[op];
  io[op]=async(...args)=>{events.push(op);await write(...args)};
 }
 return {...s,events};
}

const liveReads=['ЗапасыИПотребности','ТоварыКОтгрузке','ТоварыНаСкладах','ТоварыКОтгрузкеПоСериям','СерииНоменклатуры'];

test('Перед созданием и правкой читаем остатки и сроки из 1С заново, даже для того же склада и товара',async t=>{
 const {io,lots,sync,edit,events}=liveSeries(t);
 for(const op of ['create','patch']){
  events.length=0;
  if(op==='patch'){
   lots[1].expiry='2020-01-01';
   io.free=0;
   edit(2);
  }
  await sync();
  assert.ok(events.includes(op));
  for(const name of liveReads)assert.ok(events.slice(0,events.indexOf(op)).includes(name),name);
  assert.deepEqual(io.x.Товары.map(r=>r.Серия_Key),op==='create'?[lots[1].id,lots[0].id]:[lots[0].id]);
 }
});

test('Неполный ответ 1С по любому регистру или срокам запрещает запись заказа и счёта',async t=>{
 const {io,sync,edit,events}=liveSeries(t);
 for(const op of ['create','patch']){
  if(op==='patch'){io.incomplete=null;await sync();edit(2)}
  for(const name of liveReads){
   events.length=0;
   io.incomplete=name;
   await assert.rejects(sync(),/format|серии из 1С/);
   assert.ok(events.includes(name));
   assert.ok(!events.includes(op));
   assert.equal(io.posts,op==='create'?0:1);
   assert.equal(io.invoice.posts,io.posts);
  }
 }
});

test('Серии · проведение и правка, чужие отгрузки, общий счёт и сверка без повторной записи',async()=>{
 const {io,job,sync,edit,lots}=seriesState();
 await sync();
 assert.deepEqual(io.x.Товары.map(t=>[t.Серия_Key,t.СтатусУказанияСерий,t.Количество]),[[lots[1].id,14,2],[lots[0].id,14,4]]);
 assert.equal(io.invoice.x.СуммаДокумента,30.03);
 assert.equal(Object.values(job.lineStatuses.byLine)[0][0].packs,3);
 await sync();
 assert.equal(io.posts,1);
 io.free=0;
 edit(4);
 await sync();
 assert.deepEqual(io.x.Товары.map(t=>[t.Серия_Key,t.Количество]),[[lots[1].id,2],[lots[0].id,4],[undefined,2]]);
 assert.equal(io.invoice.x.СуммаДокумента,40.04);
 assert.equal(io.invoice.creates,1);
});

test('Серии · потеря ответа не приводит к новому подбору и дублированию',async()=>{
 const {io,sync}=seriesState();
 const create=io.create;
 io.create=async body=>{await create(body);throw Error('timeout')};
 await assert.rejects(sync(),/timeout/);
 io.read=async()=>{throw Error('лишнее чтение')};
 await sync();
 assert.equal(io.posts,1);
 assert.equal(io.invoice.creates,1);
});

test('Серии · потеря серии или статуса в УТ останавливает обмен до счёта',async()=>{
 for(const step of ['create','post']){
  const {io,sync}=seriesState();
  const send=io[step];
  io[step]=async(...a)=>{
   await send(...a);
   if(step==='create')delete io.x.Товары[0].Серия_Key;
   else io.x.Товары[1].СтатусУказанияСерий=0;
  };
  await assert.rejects(sync(),/Серии товаров/);
  assert.equal(io.posts,step==='create'?0:1);
  assert.equal(io.invoice.creates,0);
 }
});

test('Серии · ошибка чтения, просрочка и неверный склад блокируют создание, полная потребность проходит без серий',async()=>{
 for(const reason of ['failed','expired','wrong','demand','incomplete']){
  const {io,lots,sync}=seriesState();
  const read=io.read;
  if(reason==='expired')lots.forEach(l=>l.expiry='2020-01-01');
  if(reason==='wrong')io.read=async(...args)=>(await read(...args)).map(r=>({...r,Склад_Key:id()}));
  if(reason==='incomplete')io.read=async(...args)=>args[0].startsWith('Catalog_')?[]:read(...args);
  if(reason==='failed'||reason==='demand')io.read=async()=>{throw Error('HTTP400')};
  if(reason==='demand'){
   io.free=0;
   await sync();
   assert.equal(io.x.Товары[0].ВариантОбеспечения,'КОбеспечению');
   assert.equal(io.x.Товары[0].Серия_Key,undefined);
   continue;
  }
  await assert.rejects(sync(),/сери/);
  assert.equal(io.x,undefined);
 }
});

test('Серия с остатком на складе уже целиком назначена до начала сборки',async()=>{
 const {io,lots,sync}=seriesState();
 lots[1].have=2;
 lots[1].other=2;
 lots[1].picking=0;
 lots[0].other=2;
 lots[0].picking=2;
 await sync();
 assert.equal(io.x.Товары.length,1);
 assert.equal(io.x.Товары[0].Серия_Key,lots[0].id);
 assert.equal(io.x.Товары[0].Количество,6);
});

test('Движение на другую серию при верном количестве останавливает выставление счёта',async()=>{
 const {io,sync}=seriesState();
 const post=io.post;
 io.post=async()=>{await post();io.override={seriesMatch:false}};
 await assert.rejects(sync(),/Движения по сериям/);
 assert.equal(io.invoice.creates,0);
});

function choose(job,...byLine){
 job.seriesChoices=require('../src/onec/orderSeries').choices(job.doc,byLine.map(seriesChoice=>({seriesChoice})));
}

test('Ручной выбор трёх серий сохраняет упаковки, единицы, цену, НДС и один счёт',async t=>{
 const {job,io,lots,sync,events}=liveSeries(t);
 lots.push({id:id(),have:2,expiry:'2099-09-01'});
 choose(job,lots.map(l=>({id:l.id,packs:1,label:'Подпись для истории'})));
 await sync();
 for(const name of liveReads)assert.ok(events.slice(0,events.indexOf('create')).includes(name));
 const lines=io.x.Товары;
 assert.deepEqual(lines.map(r=>[r.Серия_Key,r.КоличествоУпаковок,r.Количество,r.Цена,r.СтатусУказанияСерий]),
  lots.map(l=>[l.id,1,2,10.01,14]));
 assert.equal(new Set(lines.map(r=>r.ИдентификаторСтроки)).size,3);
 assert.equal(new Set(lines.map(r=>r.КлючСвязи)).size,3);
 assert.deepEqual(lines.map(r=>r.СуммаНДС),[1.81,1.8,1.81]);
 assert.doesNotMatch(JSON.stringify(io.x),/seriesChoice|Подпись для истории/);
 assert.equal(io.invoice.x.СуммаДокумента,30.03);
 assert.ok(job.balances.every(b=>b.seriesMatch&&b.shipping===6&&b.need===0));
});

test('При нехватке общий остаток и выбранная серия сначала выделяются ручной фасовке',async()=>{
 const {job,io,lots,sync}=seriesState();
 const d=job.doc;
 d.Товары.push({...d.Товары[0],Упаковка_Key:id(),КлючСвязи:'2',ИдентификаторСтроки:id(),
  Количество:2,КоличествоУпаковок:2,Сумма:20.02,СуммаСНДС:20.02,СуммаНДС:3.61});
 d.СуммаДокумента=d.ЭтапыГрафикаОплаты[0].СуммаПлатежа=50.05;
 job.names.push('Малая упаковка');
 choose(job,null,[{id:lots[1].id,packs:2}]);
 await sync();
 assert.deepEqual(io.x.Товары.map(r=>[r.ВариантОбеспечения,r.Количество,r.КоличествоУпаковок,r.Серия_Key]),[
  ['Отгрузить',4,2,lots[0].id],['КОбеспечению',2,1,undefined],['Отгрузить',2,2,lots[1].id]
 ]);
 assert.equal(io.invoice.x.СуммаДокумента,50.05);
});

test('Нехватка выбранной партии, истечение срока и неверные назначения не заменяются FEFO или потребностью',async()=>{
 for(const reason of ['missing','expiry','free','series','invalid','duplicate','fraction','total','untracked']){
  const {job,io,lots,sync}=seriesState();
  const list=[{id:lots[0].id,packs:3,label:'[М]'}];
  if(reason==='missing')list[0].id=id();
  if(reason==='expiry')lots[0].expiry=job.doc.ДатаОтгрузки.slice(0,10);
  if(reason==='free')io.free=3;
  if(reason==='series')lots[0].other=5;
  if(reason==='invalid')list[0].id='ошибка';
  if(reason==='duplicate'){list[0].packs=2;list.push({...list[0],packs:1})}
  if(reason==='fraction')list[0].packs=1.5;
  if(reason==='total')list[0].packs=1;
  if(reason==='untracked'){lots.length=1;lots[0].id=require('../src/onec/identity').zero}
  choose(job,list);
  await assert.rejects(sync(),err=>{
   assert.equal(err.manualSeries,true,reason);
   if(['missing','expiry'].includes(reason))assert.match(err.message,/\[М\].*доступно 0 из 3 уп/);
   if(['series','free'].includes(reason))assert.match(err.message,/доступно 1 из 3 уп/);
   return true;
  });
  assert.ok(!job.attempted&&!io.x&&!io.invoice.creates);
 }
});

test('Смена только серии перепроводит тот же заказ. После потери ответа PATCH не повторяется',async t=>{
 const {job,io,lots,sync,edit,events}=liveSeries(t);
 lots[1].have=8;
 choose(job,[{id:lots[0].id,packs:3}]);
 await sync();
 const ref=io.x.Ref_Key,bill=io.invoice.x.Ref_Key;
 io.free=0;
 edit(3);
 choose(job,[{id:lots[1].id,packs:3}]);
 const patch=io.patch;
 events.length=0;
 io.patch=async(...args)=>{await patch(...args);throw Error('timeout')};
 await assert.rejects(sync(),/timeout/);
 for(const name of liveReads)assert.ok(events.slice(0,events.indexOf('patch')).includes(name));
 assert.ok(job.editAttempted);
 await sync();
 assert.deepEqual([io.x.Ref_Key,io.invoice.x.Ref_Key,io.x.Товары[0].Серия_Key],[ref,bill,lots[1].id]);
 assert.deepEqual([io.patches,io.posts,io.invoice.creates,io.invoice.patches],[1,2,1,0]);
 assert.ok(job.balances[0].seriesMatch);
});

test('Если PATCH не дошёл, серия проверяется вновь, подмена и повторное использование чужой отгрузки исключены',async()=>{
 const {job,io,lots,sync,edit}=seriesState();
 lots[1].have=8;
 await sync();
 edit(3);
 choose(job,[{id:lots[0].id,packs:3}]);
 const patch=io.patch;
 io.patch=async()=>{throw Error('timeout')};
 await assert.rejects(sync(),/timeout/);
 io.patch=patch;
 lots[0].other=5;
 await assert.rejects(sync(),/доступно 1 из 3 уп/);
 assert.equal(io.patches,0);
 assert.equal(io.x.Товары[0].Серия_Key,lots[1].id);
});

test('Собственная партия доступна при правке, её остаток не вычитается повторно',async()=>{
 const {job,io,lots,sync,edit}=seriesState();
 lots[0].have=6;
 choose(job,[{id:lots[0].id,packs:3}]);
 await sync();
 io.free=0;
 edit(2);
 choose(job,[{id:lots[0].id,packs:2}]);
 await sync();
 assert.deepEqual(io.x.Товары.map(t=>[t.Серия_Key,t.Количество]),[[lots[0].id,4]]);
 assert.equal(io.invoice.x.СуммаДокумента,20.02);
});

test('Закрепление уже подобранной серии сверяет остаток без пустого PATCH и перепроведения',async()=>{
 const {job,io,lots,sync,edit}=seriesState();
 lots[1].have=8;
 await sync();
 edit(3);
 choose(job,[{id:lots[1].id,packs:3}]);
 lots[1].other=4;
 await assert.rejects(sync(),/доступно 2 из 3/);
 lots[1].other=2;
 await sync();
 assert.deepEqual([io.patches,io.posts,io.invoice.creates,io.invoice.posts],[0,1,1,1]);
 assert.equal(job.doc.Товары[0].Серия_Key,lots[1].id);
});

test('Расхождение суммы, ставки или GUID выбранной серии блокирует счёт',async()=>{
 for(const field of ['Сумма','СтавкаНДС_Key','Серия_Key']){
  const {job,io,lots,sync}=seriesState();
  choose(job,[{id:lots[0].id,packs:3}]);
  const post=io.post;
  io.post=async()=>{await post();io.x.Товары[0][field]=field==='Сумма'?31:id()};
  await assert.rejects(sync(),/Сумма|Серии товаров/);
  assert.equal(io.invoice.creates,0);
 }
});

test('Очередь возвращает редактор при отказе до записи, но не после попытки PATCH',async()=>{
 const {tick}=require('../src/onec/queue');
 const {fingerprint}=require('../src/onec/exchange');
 for(const mode of ['create','limited','unsupported','edit','retry']){
  const {io,job,lots,sync,edit}=seriesState();
  const create=['create','limited','unsupported'].includes(mode);
  const p={qty:3,sku:'123456',name:'Товар',product_id:81};
  const o={id:15,user_id:7,status:'confirmed',created_by:9,items:[{...p}],
   details:{orderWarehouse:'Варшавка',phone:'не сохраняем',address:'не сохраняем'}};
  if(!create){
   await sync();
   job.priorNames=job.names;
   edit(3);
   job.editActor=22;
   job.revision.details={...o.details,date:'2030-01-01'};
   io.free=0;
  }
  if(mode==='limited')io.free=3;
  if(mode==='unsupported')delete job.seriesStatus;
  lots.push({id:id(),expiry:'2030-01-01',have:20});
  const choice=[{id:lots[1].id,packs:1,label:'А'},{id:lots[0].id,packs:2,label:'Б'}];
  choose(job,choice);
  if(create)o.items[0].seriesChoice=choice;
  else job.revision.items=[{...p,seriesChoice:choice}];
  if(mode==='retry'){
   io.patch=async()=>{throw Error('timeout')};
   await assert.rejects(sync(),/timeout/);
  }
  lots[0].other=5;
  job.hash=fingerprint(o);
  const prior=structuredClone(job.prior);
  let row={job,state:'working',order_id:o.id,actor:11};
  const db={release(){},async query(sql,args){
   if(sql.includes('pg_try_advisory_lock'))return {rows:[{ok:true}]};
   if(sql.includes('pg_advisory_unlock'))return {};
   if(sql.startsWith('SELECT * FROM orders'))return {rows:[structuredClone(o)]};
   if(sql.includes("SET state='working'")||sql.startsWith('SELECT * FROM ut_orders'))return {rows:[structuredClone(row)]};
   if(sql.startsWith('UPDATE orders SET onec_review'))Object.assign(o,{onec_review:args[1],series_alert:args[2]});
   else if(sql.startsWith('UPDATE orders SET series_alert'))o.series_alert=args[1];
   else if(sql.startsWith('DELETE FROM ut_orders'))row=null;
   else if(sql.includes("SET state='synced'"))Object.assign(row,{state:'synced',job:args[1]});
   else if(sql.includes("SET state='error'"))Object.assign(row,{state:'error',error:args[1],job:args[2]});
   else assert.fail(sql);
   return {};
  }};
  await tick({connect:async()=>db},fn=>fn(db),io);
  if(create){
   assert.equal(row,null);
   assert.match(o.onec_review,mode==='unsupported'?/нет отгрузки/:mode==='limited'?/доступно 1 из 3/:/доступно 1 из 2/);
   assert.ok(!io.x);
  }else if(mode==='edit'){
   assert.equal(row.state,'synced');
   assert.match(row.job.seriesWarning,/доступно 1 из 2/);
   assert.deepEqual(row.job.doc,prior);
   assert.equal(row.job.action,'poll');
   assert.ok(!row.job.revision&&!row.job.seriesChoices);
  }else{
   assert.equal(row.state,'error');
   assert.ok(row.job.editAttempted);
   assert.match(row.error,/доступно 1 из 2/);
   assert.equal(o.series_alert,undefined);
   continue;
  }
  const at=o.series_alert.at;
  assert.equal(new Date(at).toISOString(),at);
  const expected={actor:create?11:22,at,message:create?o.onec_review:row.job.seriesWarning,edit:!create};
  if(mode!=='unsupported')Object.assign(expected,{
   productId:p.product_id,sku:p.sku,name:p.name,qty:3,choice,store:'Варшавка',date:create?'':'2030-01-01',
   units:2,available:mode==='limited'?3:6,item:job.doc.Товары[0].Номенклатура_Key,
   variant:require('../src/onec/identity').zero,warehouse:job.doc.Склад_Key,
   lots:mode==='limited'?null:[
    {id:lots[1].id,expiry:lots[1].expiry,free:2},
    {id:lots[0].id,expiry:lots[0].expiry,free:3}
   ]
  });
  assert.deepEqual(o.series_alert,expected);
 }
});

test('Отказ по серии переживает сверку и снимается при успешном создании, правке или отмене',async()=>{
 const {tick}=require('../src/onec/queue');
 const {fingerprint}=require('../src/onec/exchange');
 for(const action of ['create','edit','cancel','poll']){
  const {io,job,sync,edit}=seriesState();
  if(action!=='create')await sync();
  if(action==='edit')edit(2);
  const o={id:15,user_id:7,status:'confirmed',items:[],details:{payment:'cash'},series_alert:{message:'Проверить'}};
  Object.assign(job,{action,hash:fingerprint(o),seriesWarning:o.series_alert.message});
  const row={job,state:'working',order_id:o.id,actor:11};
  const db={release(){},async query(sql,args){
   if(sql.includes('pg_try_advisory_lock'))return {rows:[{ok:true}]};
   if(sql.includes('pg_advisory_unlock'))return {};
   if(sql.startsWith('SELECT * FROM orders')||sql.startsWith('UPDATE orders SET items'))return {rows:[structuredClone(o)]};
   if(sql.includes("SET state='working'")||sql.startsWith('SELECT * FROM ut_orders'))return {rows:[structuredClone(row)]};
   if(sql.startsWith('UPDATE orders SET series_alert=NULL'))o.series_alert=null;
   else if(sql.startsWith('UPDATE ut_orders SET job='))row.job=args[1];
   else if(sql.startsWith('UPDATE ut_orders SET state=$2'))Object.assign(row,{job:args[2],state:args[1]});
   else if(sql.startsWith("UPDATE orders SET status='cancelled'"))o.status='cancelled';
   else if(sql.startsWith('INSERT INTO order_events')||sql.startsWith('DELETE FROM order_edit_drafts'))return {rows:[{id:1}]};
   else assert.fail(sql);
   return {};
  }};
  await tick({connect:async()=>db},fn=>fn(db),io);
  assert.equal(row.state,action==='cancel'?'done':'synced');
  assert.equal(Boolean(o.series_alert),action==='poll');
  assert.equal(Boolean(row.job.seriesWarning),action==='poll');
 }
});

test('Акция 2 + 1 · проверка цен в УТ и счёта при полном и частичном наличии',async()=>{
 for(const free of [0,2,4,6]){
  const {io,job,sync}=state(),d=job.doc,t=d.Товары[0];
  io.free=free;
  const net=5060.90;
  Object.assign(t,{Цена:1686.96,Сумма:net,СуммаСНДС:net,СуммаНДС:912.62});
  d.СуммаДокумента=d.ЭтапыГрафикаОплаты[0].СуммаПлатежа=net;
  job.offerRounding={[require('../src/onec/identity').lineKey(t)]:{rate:22,extra:2}};
  await sync();
  const rows=io.x.Товары;
  assert.equal(io.invoice.x.СуммаДокумента,net);
  assert.equal(rows.reduce((n,r)=>n+Math.round(r.Сумма*100),0),506090);
  assert.equal(rows.reduce((n,r)=>n+(r.ВариантОбеспечения==='Отгрузить'?r.Количество:0),0),free);
  assert.equal(new Set(rows.map(t=>t.ИдентификаторСтроки)).size,rows.length);
  assert.equal(new Set(rows.map(t=>t.КлючСвязи)).size,rows.length);
  for(const t of rows){
   assert.ok([1686.96,1686.97].includes(t.Цена));
   assert.equal(Math.round(t.Цена*100)*t.КоличествоУпаковок,Math.round(t.Сумма*100));
   assert.equal(t.Сумма,t.СуммаСНДС);
   assert.equal(t.Количество,t.КоличествоУпаковок*2);
   assert.equal(t.СуммаНДС,Math.round(t.Сумма*2200/122)/100);
  }
  await sync();
  assert.equal(io.posts,1);
  assert.equal(io.invoice.creates,1);
 }
});

test('Подарок · при нехватке в 1С отправка останавливается до записи документа',async()=>{
 const {io,job,sync}=state();
 io.free=2;
 job.offerGift=require('../src/onec/identity').lineKey(job.doc.Товары[0]);
 await assert.rejects(sync,/недостаточно подарков/);
 assert.equal(io.x,undefined);
});
