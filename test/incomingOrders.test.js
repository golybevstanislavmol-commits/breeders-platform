const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const {Pool}=require('pg');
const {startLocal}=require('../scripts/local-test');
const {fingerprint}=require('../src/onec/exchange');
const {watch}=require('../src/onec/orderWatch');
const {tick}=require('../src/onec/queue');
const {number}=require('../src/onec/simulator');

test('Автоматическое получение заказов из 1С через наблюдатель и очередь',async t=>{
 const vat=id(),manager=id();
 const env={TEST_PORT:process.env.TEST_PORT||'35473',ONEC_ORDER_EXCHANGE:'1',ONEC_ORDER_AUTO:'1',
  ONEC_ORDER_MODE:'retail',ONEC_VAT_RATES:JSON.stringify({[vat]:22})};
 for(const [key,value] of Object.entries(env)){
  const prev=process.env[key];
  process.env[key]=value;
  t.after(()=>{if(prev==null)delete process.env[key];else process.env[key]=prev});
 }
 const {db,close}=await startLocal();
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
 t.after(async()=>{await pool.end();await close()});
 const tx=async f=>{
  await db.query('BEGIN');
  try{const r=await f(db);await db.query('COMMIT');return r}
  catch(e){await db.query('ROLLBACK');throw e}
 };
 const one=async(sql,params)=>(await db.query(sql,params)).rows[0];
 const {id:buyer}=await one('SELECT id FROM users WHERE is_admin LIMIT 1');
 const {id:actor}=await one(`INSERT INTO users(name,phone,password_hash,role,referral_code)
  SELECT 'Менеджер','+79000000541',password_hash,'manager',$1 FROM users WHERE id=$2 RETURNING id`,[id(),buyer]);
 await db.query("INSERT INTO ut_managers(uid,manager_ref,label) VALUES($1,$2,'Менеджер')",[actor,manager]);
 const p=await one(`INSERT INTO products(brand,name,sku,price,stock,onec_ref,onec_pack,onec_units)
  VALUES('Марка','Корм','T100',122,30,$1,$2,1) RETURNING *`,[id(),id()]);

 async function setup(sub,{edit=false,error=false,attempted=false,payment='cash',sberLink=false}={}){
  const item={product_id:p.id,sku:p.sku,name:p.name,price:122,qty:1};
  const details={method:'pickup',point:'Москва',orderWarehouse:'Москва',payment,delivery_price:0};
  if(sberLink)details.sberLink=true;
  const o=await one(`INSERT INTO orders(user_id,items,total,address,status,details,created_by,onec_auto,
    onec_manager_id,onec_manager_ref) VALUES($1,$2,122,'Москва','new',$3,$4,true,$4,$5) RETURNING *`,
   [buyer,JSON.stringify([item]),details,actor,manager]);
  // В каждом подтесте только один активный заказ попадает в очередь.
  sub.after(async()=>{await db.query("UPDATE ut_orders SET state='done' WHERE order_id=$1",[o.id])});
  const map={retail:true,partner:id(),party:id(),warehouse:id()};
  const keys={Организация_Key:id(),Партнер_Key:map.partner,Контрагент_Key:map.party,
   Валюта_Key:id(),БанковскийСчет_Key:id(),БанковскийСчетКонтрагента_Key:id(),Менеджер_Key:manager};
  const date='2030-01-15T00:00:00';
  const line={LineNumber:1,КлючСвязи:'1',ИдентификаторСтроки:id(),СтавкаНДС_Key:vat,
   Номенклатура_Key:p.onec_ref,Упаковка_Key:p.onec_pack,Склад_Key:map.warehouse,ДатаОтгрузки:date,
   ВариантОбеспечения:'Отгрузить',Отменено:false};
  const header={...keys,НомерПоДаннымКлиента:number(o.id),ДатаОтгрузки:date,Date:date,Склад_Key:map.warehouse,
   Соглашение_Key:id(),Подразделение_Key:id(),Статус:'КОбеспечению',СкидкиРассчитаны:true,ЦенаВключаетНДС:true,
   ТребуетсяДоставка:false,СпособДоставки:'Самовывоз',Комментарий:'Тест',Posted:false};
  const doc=(qty,price)=>({...header,СуммаДокумента:qty*price,
   ЭтапыГрафикаОплаты:[{LineNumber:1,ДатаПлатежа:date,ПроцентПлатежа:100,СуммаПлатежа:qty*price,ЭтоЗалогЗаТару:false}],
   Товары:[{...line,КоличествоУпаковок:qty,Количество:qty,Цена:price,Сумма:qty*price,СуммаСНДС:qty*price,
    СуммаНДС:Math.round(qty*price*2200/122)/100}]});
  const job={hash:fingerprint(o),doc:doc(1,122),map,ref:id(),action:'poll',dispatch:true,seriesStatus:14,
   posted:true,warehouse:'clear',remote:header.Статус,number:'UT-'+o.id,version:'v1',names:[item.name],
   invoice:{ref:id(),version:'i1',number:'INV-'+o.id,posted:true,annulled:false}};
  const payload={fields:{},lines:[{id:p.id,sku:p.sku,price:122,qty:3}]};
  if(edit){
   Object.assign(job,{action:'edit',editAttempted:attempted,editActor:actor,prior:job.doc,priorNames:job.names,
    doc:doc(3,122),revision:{items:[{...item,qty:3}],details,total:366,address:o.address,comment:o.comment}});
   await db.query(`INSERT INTO order_edit_drafts(order_id,editor_id,version,revision,writer,seq,payload)
    VALUES($1,$2,$3,$4,$5,1,$6)`,[o.id,actor,'a'.repeat(64),'b'.repeat(43),id(),payload]);
  }
  const message=edit?'Заказ изменён в 1С. Сверьте его вручную':'Состав или сумма изменены в 1С';
  await db.query(`INSERT INTO ut_orders(order_id,state,actor,job,due,error,updated_at,observed_version)
   VALUES($1,$2,$3,$4,now()+$5::interval,$6,now()-interval '1 day',$7)`,
   [o.id,error?'error':edit?'queued':'synced',actor,job,edit?'0 seconds':'10 minutes',error?message:null,error?'v2':null]);
  const x={...doc(2,244),Ref_Key:job.ref,Number:job.number,DataVersion:'v2',Posted:true,Согласован:true,DeletionMark:false};
  const bill={...keys,Ref_Key:job.invoice.ref,Number:job.invoice.number,DataVersion:'i2',Posted:true,DeletionMark:false,
   ДокументОснование:x.Ref_Key,ДокументОснование_Type:'StandardODATA.Document_ЗаказКлиента',
   ЧастичнаяОплата:false,Аннулирован:false,СуммаДокумента:488,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты};
  const writes=[];
  const write=async()=>{writes.push('write');throw Error('Запись в УТ не ожидалась')};
  const io={create:write,patch:write,post:write,createPoint:write,read:assert.fail,
   lookup:async n=>{assert.equal(n,number(o.id));return structuredClone(x)},
   warehouse:async()=>'clear',
   stock:async()=>[{free:20,shipping:2,paperwork:2,reserved:0,need:0,picking:false}],
   invoice:{create:write,patch:write,post:write,find:async ref=>{
    assert.equal(ref,x.Ref_Key);return [structuredClone(bill)];
   },byId:async()=>structuredClone(bill)}};
  sub.after(()=>assert.deepEqual(writes,[]));
  const run=()=>tick(pool,tx,io);
  const minute=()=>watch(pool,tx,async()=>[{Ref_Key:x.Ref_Key,DataVersion:x.DataVersion}]);
  const state=()=>one(`SELECT o.*,u.job,u.state,u.error FROM orders o JOIN ut_orders u ON u.order_id=o.id
   WHERE o.id=$1`,[o.id]);
  const history=async()=>(await db.query('SELECT actor,source,note,changes FROM order_events WHERE order_id=$1 ORDER BY id',[o.id])).rows;
  const imported=async()=>{
   const saved=await state();
   assert.equal(saved.state,'synced',saved.error);
   assert.equal(saved.total,488);
   assert.deepEqual(saved.items,[{...item,price:244,qty:2,base_price:122}]);
   assert.equal(saved.created_by,actor);
   assert.equal(saved.edit_revision,o.edit_revision+1);
   assert.equal(saved.job.action,'poll');
   assert.equal(saved.job.hash,fingerprint(saved));
   assert.equal(saved.job.version,x.DataVersion);
   assert.equal(saved.job.invoice.version,bill.DataVersion);
   assert.equal(saved.job.doc.Товары[0].КоличествоУпаковок,2);
   assert.equal(saved.job.doc.СуммаДокумента,488);
   assert.ok(saved.job.lineStatuses?.byLine);
   assert.ok(!saved.job.revision&&!saved.job.prior);
   assert.ok((await history()).some(e=>e.source==='onec'&&e.actor===null&&e.changes?.length));
  };
  const receipt={number:'УТ-00000123',status:'Подготовлен',posted:true,deleted:false};
  const lock=()=>{
   io.warehouse=async()=>'locked';
   io.shipment=async ref=>{
    assert.equal(ref,job.ref);
    return {state:'locked',orders:[{...receipt}]};
   };
   io.stock=async()=>[{free:20,shipping:0,paperwork:0,reserved:0,need:0,picking:true,seriesMatch:false}];
  };
  const poll=async()=>{
   await db.query('UPDATE ut_orders SET due=now() WHERE order_id=$1',[o.id]);
   await run();
  };
  return {o,x,job,io,bill,run,minute,state,history,imported,payload,receipt,lock,poll};
 }

 await t.test('Изменение версии ускоряет опрос, новые количества, цены и счёт принимаются один раз',async sub=>{
  const {o,minute,run,imported,history}=await setup(sub);
  await minute();
  await run();
  await imported();
  const events=await history();
  await minute();
  await db.query('UPDATE ut_orders SET due=now() WHERE order_id=$1',[o.id]);
  await run();
  await imported();
  assert.deepEqual(await history(),events);
 });
 for(const marked of [true,false])await t.test('Изменение состава из УТ · '+(marked?'отмена строки':'удаление строки')+' и добавление товара',async sub=>{
  const {o,x,job,io,bill,minute,run,poll,state,history}=await setup(sub,{error:true,payment:'qr'});
  const extra=await one(`INSERT INTO products(brand,name,sku,price,stock,onec_ref,onec_pack,onec_units)
   VALUES('Марка','Пробник',$1,244,30,$2,$3,1) RETURNING *`,['A'+o.id,id(),id()]);
  const removed={...job.doc.Товары[0],Отменено:true,ВариантОбеспечения:'КОбеспечению'};
  const added={...x.Товары[0],Номенклатура_Key:extra.onec_ref,Упаковка_Key:extra.onec_pack,
   LineNumber:marked?2:1,КлючСвязи:'2',ИдентификаторСтроки:id(),Серия_Key:id(),СтатусУказанияСерий:14};
  x.Товары=marked?[removed,added]:[added];
  x.ДополнительнаяИнформацияПоДоставке='К получению: 122 ₽';
  bill.Ref_Key=id();
  bill.Number='NEW-'+o.id;
  // В заменённом счёте дата платежа может отличаться от даты отгрузки.
  bill.ЭтапыГрафикаОплаты=[{...x.ЭтапыГрафикаОплаты[0],ДатаПлатежа:'2030-01-14T00:00:00'}];
  io.invoice.byId=async key=>{assert.equal(key,job.invoice.ref);return {Ref_Key:key,DeletionMark:true}};
  let need=1;
  io.stock=async doc=>doc.Товары.map(t=>t.Номенклатура_Key===p.onec_ref?
   {shipping:0,paperwork:0,reserved:0,need,picking:false,free:0}:
   {shipping:2,paperwork:2,reserved:0,need:0,picking:false,free:10,seriesMatch:true});
  // УТ ещё не сняла потребность. Снимок нельзя принять, о сбое ордеров не сообщаем.
  await minute();
  await run();
  const failed=await state();
  assert.equal(failed.state,'error');
  assert.equal(failed.job.warehouse,'clear');
  assert.equal(failed.job.version,job.version);
  assert.deepEqual(failed.items,o.items);
  need=0;
  await db.query("UPDATE ut_orders SET updated_at=now()-interval '6 minutes' WHERE order_id=$1",[o.id]);
  await minute();
  await run();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.job.invoice.number,bill.Number);
  assert.deepEqual(saved.items.map(i=>[i.sku,i.qty]),[[extra.sku,2]]);
  assert.equal(saved.total,488);
  assert.deepEqual(saved.job.names,marked?[null,saved.items[0].name]:[saved.items[0].name]);
  assert.deepEqual(saved.job.pendingSupply,[]);
  assert.deepEqual(saved.job.shipment.warning,{order:488,invoice:488,collect:122,kind:'mismatch'});
  const queue=require('../src/onec/queue');
  await assert.rejects(queue.cancel(db,saved,actor),/приостановлены/);
  await assert.rejects(queue.deskRevision(db,{...saved,remote_ref:job.ref,remote_version:x.DataVersion},actor,{}),/приостановлены/);
  const events=await history();
  assert.deepEqual(events.filter(e=>e.source==='onec'&&!e.actor).flatMap(e=>e.changes||[]).map(c=>c.item).filter(Boolean),
   [{sku:p.sku,fromQty:1,toQty:0},{sku:extra.sku,fromQty:0,toQty:2}]);
  await poll();
  assert.deepEqual(await history(),events);
  assert.equal((await state()).state,'synced');
  assert.equal((await state()).edit_revision,saved.edit_revision);
  x.ДополнительнаяИнформацияПоДоставке='Оплата: QR при получении';
  x.DataVersion='v3';
  bill.ЭтапыГрафикаОплаты=x.ЭтапыГрафикаОплаты;
  bill.DataVersion='i3';
  await poll();
  assert.equal((await state()).job.shipment.warning,null);
  assert.equal((await state()).edit_revision,saved.edit_revision);
 });
 await t.test('Состав принимается при отставании суммы корректного счёта до сборки, запись заблокирована до сверки',async sub=>{
  const {job,bill,x,state,poll,history}=await setup(sub);
  bill.СуммаДокумента=job.doc.СуммаДокумента;
  bill.ЭтапыГрафикаОплаты=job.doc.ЭтапыГрафикаОплаты;
  await poll();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.total,488);
  assert.equal(saved.job.shipment.warning.invoice,122);
  const events=await history();
  await poll();
  assert.equal((await state()).state,'synced');
  assert.deepEqual(await history(),events);
  bill.СуммаДокумента=488;
  bill.ЭтапыГрафикаОплаты=x.ЭтапыГрафикаОплаты;
  bill.DataVersion='i3';
  await poll();
  assert.equal((await state()).job.shipment.warning,null);
  assert.equal((await state()).edit_revision,saved.edit_revision);
 });
 await t.test('Новый менеджер по GUID меняется в заказе и истории, автор остаётся прежним',async sub=>{
  const {x,bill,minute,run,imported,state,history}=await setup(sub);
  const next=id();
  const {id:uid}=await one(`INSERT INTO users(name,phone,password_hash,role,referral_code)
   SELECT 'Другой менеджер','+79000000542',password_hash,'manager',$1 FROM users WHERE id=$2 RETURNING id`,[id(),buyer]);
  await db.query("INSERT INTO ut_managers(uid,manager_ref,label) VALUES($1,$2,'Другой менеджер')",[uid,next]);
  x.Менеджер_Key=bill.Менеджер_Key=next;
  await minute();
  await run();
  await imported();
  const saved=await state();
  assert.equal(saved.onec_manager_id,uid);
  assert.equal(saved.onec_manager_ref,next);
  assert.equal(saved.job.doc.Менеджер_Key,next);
  assert.equal(saved.created_by,actor);
  const changes=(await history()).flatMap(e=>e.changes||[]);
  assert.deepEqual(changes.find(c=>c.label==='Менеджер 1С'),
   {label:'Менеджер 1С',from:'Менеджер',to:'Другой менеджер'});
 });
 await t.test('Смена версии заказа во время сверки не закрепляет промежуточный состав или счёт',async sub=>{
  const {o,io,job,minute,run,state}=await setup(sub);
  const lookup=io.lookup;
  let reads=0;
  io.lookup=async n=>{
   const doc=await lookup(n);
   if(++reads>1)doc.DataVersion='v3';
   return doc;
  };
  await minute();
  await run();
  const saved=await state();
  assert.ok(reads>=2);
  assert.equal(saved.state,'error');
  assert.deepEqual(saved.items,o.items);
  assert.equal(saved.total,o.total);
  assert.equal(saved.edit_revision,o.edit_revision);
  assert.equal(saved.job.version,job.version);
  assert.deepEqual(saved.job.invoice,job.invoice);
 });
 for(const [name,opts] of [
  ['1С приоритетнее ожидающей отправки правки, черновик автора сохранён',{edit:true}],
  ['Заказ со старым расхождением получает уже замеченную версию',{error:true}],
  ['Конфликт до первой записи может разрешиться автоматически',{edit:true,error:true}]
 ])await t.test(name,async sub=>{
  const {o,minute,run,imported,payload}=await setup(sub,opts);
  if(opts.error)await minute();
  await run();
  await imported();
  if(opts.edit){
   const draft=await one('SELECT payload FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2',[o.id,actor]);
   assert.deepEqual(draft.payload,payload);
  }
 });
 await t.test('Этапы склада следуют ордеру независимо от версии заказа, доставки, платежей и баллов',async sub=>{
  const {o,io,x,job,receipt,lock,poll,state,history}=await setup(sub);
  const D=require('../src/deskData');
  const {orderStatus}=require('../src/orderStatus');
  const admin=await one('SELECT * FROM users WHERE id=$1',[buyer]);
  const request=async(status,overrides={})=>{
   const saved=await state();
   const {last}=await one('SELECT max(id) AS last FROM order_events WHERE order_id=$1',[o.id]);
   return tx(db=>D.update(db,{user:admin,params:{id:String(o.id)},session:{accessEpoch:admin.access_epoch},
    body:{status,from:saved.status,stage:saved.warehouse_status,delivery_stage:saved.delivery_status,
     edit_revision:String(saved.edit_revision),last_event:String(last),...overrides}}));
  };
  const points=async()=>(await db.query("SELECT FROM points WHERE ref_type='order' AND ref_id=$1",[o.id])).rowCount;
  lock();
  receipt.posted=false;
  let coverage;
  io.shipment=async(ref,_,lines)=>{
   assert.equal(ref,job.ref);
   assert.deepEqual(lines,x.Товары);
   return {state:'locked',orders:[{...receipt}],coverage};
  };
  await poll();
  const start=await state();
  assert.equal(start.warehouse_status,'warehouse',start.error);
  assert.equal(start.job.version,x.DataVersion);
  const filter=async view=>D.list(db,admin,{view,q:'№'+o.id});
  assert.equal((await filter('new')).counts.new,0);
  const stages=['warehouse','to_ship','prepared','partial','shipped'];
  for(const [status,check,expected] of [
   ['КОтгрузке',undefined,'to_ship'],['Подготовлен',undefined,'prepared'],
   ['Отгружен','partial','partial'],['Отгружен','unknown','partial'],['Отгружен','full','shipped'],
   ['Подготовлен',undefined,'prepared'],['Отгружен','full','shipped']]){
   Object.assign(receipt,{posted:true,status});
   coverage=check;
   await poll();
   const s=await state();
   assert.equal(s.state,'synced',s.error);
   assert.equal(orderStatus(s),expected);
   assert.equal(s.job.shipment.uncertain,check==='unknown');
   assert.equal(s.edit_revision,start.edit_revision);
   assert.equal(s.delivery_status,null);
   assert.equal(s.details.payment,'cash');
   assert.equal(await points(),0);
   const list=await filter(expected);
   assert.deepEqual(list.rows.map(o=>o.id),[o.id]);
   assert.equal(stages.reduce((n,k)=>n+list.counts[k],0),1);
   if(expected!=='shipped')await assert.rejects(request('delivered'));
  }
  const {mins}=await one('SELECT extract(epoch from (due-updated_at))/60 AS mins FROM ut_orders WHERE order_id=$1',[o.id]);
  assert.equal(+mins,5);
  const events=await history();
  await poll();
  assert.deepEqual(await history(),events);
  assert.equal((await db.query('SELECT FROM order_payment_checks WHERE order_id=$1',[o.id])).rowCount,0);
  await assert.rejects(request('delivery_courier')); // самовывоз
  await assert.rejects(request('delivered',{stage:'prepared'}));
  await assert.rejects(request('shipped'));
  await db.query("UPDATE orders SET details=details||jsonb_build_object('method','courier','date','2030-01-15') WHERE id=$1",[o.id]);
  const before=await history();
  for(const action of ['delivery_courier','delivery_failed','delivered'])await assert.rejects(request(action));
  assert.equal(orderStatus(await state()),'shipped');
  assert.equal((await state()).delivery_status,null);
  assert.equal(await points(),0);
  assert.deepEqual(await history(),before);
  assert.equal((await filter('shipped')).counts.shipped,1);
  assert.equal((await filter('delivered')).counts.delivered,0);
 });
 async function shippedAlerts(sub){
  const fixture=await setup(sub);
  const {o,io,receipt,lock,poll,state}=fixture;
  lock();
  receipt.status='Отгружен';
  const check=async (coverage,reason)=>{
   io.shipment=async()=>({state:'locked',orders:[{...receipt}],coverage,reason});
   await poll();
   const saved=await state();
   assert.equal(saved.state,'synced',saved.error);
   assert.equal(saved.warehouse_status,'shipped');
   return saved.job.shipment.failures??0;
  };
  await check('full');
  const token=process.env.TELEGRAM_BOT_TOKEN;
  const {tg_chat_id}=await one('SELECT tg_chat_id FROM users WHERE id=$1',[buyer]);
  sub.after(async()=>{
   if(token===undefined)delete process.env.TELEGRAM_BOT_TOKEN;
   else process.env.TELEGRAM_BOT_TOKEN=token;
   await db.query('UPDATE users SET tg_chat_id=$2 WHERE id=$1',[buyer,tg_chat_id]);
  });
  sub.mock.method(require('../src/telegram'),'send',assert.fail);
  process.env.TELEGRAM_BOT_TOKEN='test';
  await db.query('UPDATE users SET tg_chat_id=201 WHERE id=$1',[buyer]);
  const messages=async()=>(await db.query('SELECT parts FROM tg_admin_orders WHERE order_id=$1 ORDER BY id',[o.id])).rows.map(r=>r.parts);
  return {...fixture,check,messages};
 }
 const warning=['Не удалось подтвердить отгрузку 3 раза подряд'];
 await t.test('Только третья неудачная сверка подряд предупреждает администратора, история сохраняет оба перехода',async sub=>{
  const {check,messages,history,receipt}=await shippedAlerts(sub);
  const transitions=async()=>(await history()).flatMap(e=>e.changes||[]).filter(c=>c.label==='Проверка отгрузки').map(c=>c.to);
  assert.equal(await check('unknown'),1);
  assert.equal(await check('unknown'),2);
  assert.equal(await check('full'),0);
  assert.deepEqual(await messages(),[]);
  assert.deepEqual(await transitions(),['Требуется сверка','Проверено']);
  for(const n of [1,2,3,3]){
   assert.equal(await check('unknown'),n);
   assert.deepEqual(await messages(),n<3?[]:[warning]);
  }
  assert.equal(await check('full'),0);
  assert.deepEqual(await messages(),[warning]);
  receipt.number='УТ-00000124';
  assert.equal(await check('unknown'),1);
  assert.deepEqual(await messages(),[warning,['Расходный ордер']]);
  await check('unknown');
  await check('unknown');
  assert.deepEqual(await messages(),[warning,['Расходный ордер'],warning]);
 });
 await t.test('Расхождение сумм видно сразу, журнал различает причины и восстановление',async sub=>{
  const {bill,check,messages,receipt,state}=await shippedAlerts(sub);
  const logs=[];
  sub.mock.method(console,'log',(key,line)=>{if(key==='ut-order shipment')logs.push(JSON.parse(line))});
  bill.СуммаДокумента=610;
  bill.ЭтапыГрафикаОплаты=[{...bill.ЭтапыГрафикаОплаты[0],СуммаПлатежа:610}];
  await check('unknown','lines_timeout');
  assert.deepEqual(await messages(),[['Сверка сумм']]);
  await check('unknown','секрет 1С');
  await check('full');
  assert.deepEqual(logs.map(l=>[l.failures,l.reason]),[[1,'lines_timeout'],[2,'coverage_unknown'],[0,null]]);
  assert.ok(!JSON.stringify(logs).includes(receipt.number));
  assert.equal((await state()).job.shipment.reason,undefined);
  assert.deepEqual(await messages(),[['Сверка сумм']]);
 });
 await t.test('Ошибка чтения ордера засчитывается один раз и не означает снятие ордера',async sub=>{
  const {o,io,check,poll,state,receipt,minute,messages}=await shippedAlerts(sub);
  assert.equal(await check('unknown'),1);
  io.shipment=async()=>({state:'unknown',orders:[],reason:'headers_timeout'});
  await poll();
  const failed=await state();
  assert.equal(failed.state,'error');
  assert.equal(failed.job.shipment.failures,2);
  assert.equal(failed.job.shipment.reason,'headers_timeout');
  assert.deepEqual(failed.job.shipment.orders,[receipt]);
  assert.deepEqual(await messages(),[]);
  await db.query("UPDATE ut_orders SET updated_at=now()-interval '6 minutes' WHERE order_id=$1",[o.id]);
  await minute();
  assert.equal(await check('unknown'),3);
  assert.deepEqual(await messages(),[warning]);
 });
 // После POST номер ещё не записан на сайте. Сотрудник УТ сменил
 // подразделение, провёл и закрыл продажу, затем товар полностью отгрузили.
 async function failedCreate(sub){
  const fixture=await setup(sub,{error:true});
  const {o,job,x,bill,io,receipt,lock,run}=fixture;
  const details={...o.details,division:{id:job.doc.Подразделение_Key,name:'Склад'}};
  const original=await one('UPDATE orders SET details=$2 WHERE id=$1 RETURNING *',[o.id,details]);
  const attempted={action:'create',attempted:true,hash:fingerprint(original),doc:job.doc,map:job.map,
   names:job.names,dispatch:true,seriesStatus:14};
  await db.query(`UPDATE ut_orders SET job=$2,observed_version=NULL,due=now()-interval '1 day',
    error='Проверьте поле в созданном заказе 1С · Подразделение' WHERE order_id=$1`,[o.id,attempted]);
  const division={id:id(),name:'Продажи'};
  Object.assign(x,structuredClone(job.doc),{Статус:'Закрыт',Posted:true,Подразделение_Key:division.id});
  Object.assign(bill,{СуммаДокумента:x.СуммаДокумента,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  lock();
  receipt.status='Отгружен';
  io.shipment=async ref=>{
   assert.equal(ref,x.Ref_Key);
   return {state:'locked',orders:[{...receipt}],coverage:'full'};
  };
  io.stock=async()=>[{free:20,shipping:0,paperwork:0,reserved:0,need:0,picking:false}];
  io.read=async(entity,fields,filter)=>{
   assert.equal(entity,'Catalog_СтруктураПредприятия');
   assert.ok(filter.includes("Ref_Key eq guid'"+division.id+"'"));
   return [{Ref_Key:division.id,DeletionMark:false,IsFolder:false,Description:division.name}];
  };
  let reads=0;
  const lookup=io.lookup;
  io.lookup=async external=>{reads++;return lookup(external)};
  const recover=async()=>{
   await run();
   assert.ok(reads>0,'Очередь должна проверить документ 1С');
  };
  // setup дополнительно проверяет, что create, patch и post заказа, точки
  // доставки и счёта не вызывались, даже если очередь перехватила исключение.
  return {...fixture,original,division,recover};
 }
 await t.test('После ошибки подразделения при создании привязываем уже закрытую и отгруженную продажу за один опрос',async sub=>{
  const {original,division,recover,receipt,x,bill,state,history}=await failedCreate(sub);
  x.ДатаОтгрузки=x.Товары[0].ДатаОтгрузки=x.ЭтапыГрафикаОплаты[0].ДатаПлатежа='2030-01-16T00:00:00';
  await recover();
  const s=await state();
  assert.equal(s.state,'synced',s.error);
  assert.equal(s.error,null);
  assert.equal(s.job.action,'poll');
  assert.equal(s.job.ref,x.Ref_Key);
  assert.equal(s.job.number,x.Number);
  assert.equal(s.job.version,x.DataVersion);
  assert.equal(s.job.posted,true);
  assert.equal(s.job.remote,'Закрыт');
  assert.equal(s.job.closed,false);
  assert.equal(s.job.hash,fingerprint(s));
  assert.equal(s.job.doc.Подразделение_Key,division.id);
  assert.equal(s.job.doc.ДатаОтгрузки,x.ДатаОтгрузки);
  assert.deepEqual(s.details,{...original.details,division});
  assert.deepEqual(s.job.invoice,{ref:bill.Ref_Key,number:bill.Number,version:bill.DataVersion,posted:true,annulled:false});
  assert.equal(s.job.warehouse,'locked');
  assert.deepEqual(s.job.shipment.orders,[receipt]);
  assert.equal(s.job.shipment.stage,'shipped');
  assert.equal(s.job.shipment.uncertain,false);
  assert.equal(s.job.shipment.warning,null);
  assert.equal(s.warehouse_status,'shipped');
  assert.equal(s.status,original.status);
  assert.equal(s.delivery_status,original.delivery_status);
  assert.deepEqual(s.items,original.items);
  assert.equal(s.total,original.total);
  assert.equal(s.points_used,original.points_used);
  assert.ok((await history()).some(e=>e.source==='onec'&&e.actor===null&&e.changes?.length));
 });
 for(const [reason,change] of [
  ['счёт не проведён',({bill})=>{bill.Posted=false}],
  ['найдены два счёта',({io,bill})=>{io.invoice.find=async()=>[bill,{...bill,Ref_Key:id()}]}],
  ['поменялась серия',({x})=>{Object.assign(x.Товары[0],{Серия_Key:id(),СтатусУказанияСерий:14})}],
  ['нет ордера',({io})=>{
   io.warehouse=async()=>'clear';
   io.shipment=async()=>({state:'clear',orders:[]});
  }],
  ['ордер не покрывает заказ',({io,receipt})=>{
   io.shipment=async()=>({state:'locked',orders:[receipt],coverage:'partial'});
  }],
  ['другой товар при прежней сумме',({x})=>{x.Товары[0].Номенклатура_Key=id()}],
  ['другая сумма даже при совпадающем счёте',({x,bill})=>{
   x.СуммаДокумента=bill.СуммаДокумента=244;
   x.ЭтапыГрафикаОплаты[0].СуммаПлатежа=244;
   Object.assign(x.Товары[0],{Цена:244,Сумма:244,СуммаСНДС:244,СуммаНДС:44});
  }]
 ])await t.test('Не восстанавливаем связь после ошибки подразделения, если '+reason,async sub=>{
  const f=await failedCreate(sub);
  change(f);
  const before=await f.state();
  await f.recover();
  const after=await f.state();
  assert.equal(after.state,'error');
  assert.equal(after.job.action,'recoverDivision');
  assert.equal(after.job.attempted,true);
  assert.ok(!after.job.ref&&!after.job.invoice&&!after.job.version);
  assert.deepEqual(after.job.doc,before.job.doc);
  assert.deepEqual(after.details,before.details);
  assert.deepEqual(after.items,before.items);
  assert.equal(after.total,before.total);
  assert.equal(after.warehouse_status,before.warehouse_status);
  assert.equal(after.status,before.status);
 });
 await t.test('Когда в УТ закрыта продажа, продолжаем читать её ордера без подтверждения доставки',async sub=>{
  const {o,io,x,receipt,lock,poll,state,minute}=await setup(sub);
  lock();
  await poll();
  x.Статус='Закрыт';
  x.DataVersion='v3';
  await minute();
  const event=await one('SELECT from_status,status,note FROM order_events WHERE order_id=$1 ORDER BY id DESC LIMIT 1',[o.id]);
  assert.deepEqual(event,{from_status:'prepared',status:'prepared',note:'Заказ изменён в 1С'});
  await poll();
  assert.equal((await state()).job.remote,'Закрыт');
  receipt.status='Отгружен';
  io.shipment=async()=>({state:'locked',orders:[{...receipt}],coverage:'full'});
  await poll();
  const s=await state();
  assert.equal(s.state,'synced',s.error);
  assert.equal(s.warehouse_status,'shipped');
  assert.equal(s.status,'new');
  assert.equal(s.delivery_status,null);
 });
 await t.test('При смене версии между чтением заказа и отгрузки сохраняем прежний этап',async sub=>{
  const {io,x,lock,poll,state,receipt}=await setup(sub);
  lock();
  await poll();
  receipt.status='Отгружен';
  io.shipment=async()=>{
   x.DataVersion='v3';
   return {state:'locked',orders:[{...receipt}],coverage:'full'};
  };
  await poll();
  const s=await state();
  assert.equal(s.warehouse_status,'prepared');
  assert.equal(s.state,'error');
  assert.equal(s.job.version,'v2');
 });
 await t.test('Исчезновение ордера требует второй проверки, сбой не снимает этап',async sub=>{
  const {io,lock,poll,state,receipt}=await setup(sub);
  lock();
  await poll();
  assert.equal((await state()).warehouse_status,'prepared');
  let calls=0;
  io.shipment=async()=> ++calls===1?{state:'clear',orders:[]}:{state:'locked',orders:[receipt]};
  await poll();
  assert.equal(calls,2);
  assert.equal((await state()).warehouse_status,'prepared');
  assert.equal((await state()).state,'error');
 });
 await t.test('Пометка на удаление убирает этап, но связь с ордером сохраняет блокировку',async sub=>{
  const {lock,poll,state,receipt}=await setup(sub);
  lock();
  await poll();
  receipt.deleted=true;
  await poll();
  const s=await state();
  assert.equal(s.state,'synced',s.error);
  assert.equal(s.warehouse_status,null);
  assert.equal(s.job.warehouse,'locked');
 });
 await t.test('После отгрузки получаем состав, сохраняем блокировку, сверяем три суммы и снимаем предупреждение',async sub=>{
  const {o,x,bill,job,minute,run,state,history,lock,receipt,poll}=await setup(sub,{error:true});
  lock();
  receipt.status='Отгружен';
  x.ДополнительнаяИнформацияПоДоставке='К получению: 610 ₽';
  x.Товары[0].Серия_Key=id();
  x.Товары[0].СтатусУказанияСерий=14;
  bill.СуммаДокумента=610;
  bill.ЭтапыГрафикаОплаты=[{...bill.ЭтапыГрафикаОплаты[0],СуммаПлатежа:610}];
  await minute();
  await run();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.status,'new');
  assert.equal(saved.total,488);
  assert.equal(saved.items[0].qty,2);
  assert.equal(saved.job.version,x.DataVersion);
  assert.equal(saved.job.doc.Товары[0].Серия_Key,x.Товары[0].Серия_Key);
  assert.deepEqual(saved.job.shipment.orders,[receipt]);
  assert.deepEqual(saved.job.shipment.warning,{kind:'mismatch',order:488,invoice:610,collect:610});
  assert.equal(saved.job.warehouse,'locked');
  const queue=require('../src/onec/queue');
  await assert.rejects(queue.cancel(db,saved,actor),e=>e.warehouse==='locked');
  await assert.rejects(queue.deskRevision(db,{...saved,remote_ref:job.ref,remote_version:x.DataVersion},actor,{}),
   e=>e.warehouse==='locked');
  const events=await history();
  await poll();
  assert.deepEqual(await history(),events);
  assert.equal((await state()).edit_revision,saved.edit_revision);
  bill.СуммаДокумента=488;
  bill.DataVersion='i3';
  bill.ЭтапыГрафикаОплаты=x.ЭтапыГрафикаОплаты;
  await poll();
  assert.equal((await state()).job.shipment.warning.invoice,488);
  x.ДополнительнаяИнформацияПоДоставке='К получению: 488 ₽';
  x.DataVersion='v3';
  await poll();
  assert.equal((await state()).job.shipment.warning,null);
  assert.ok((await history()).some(e=>e.changes?.some(c=>c.to==='Расхождений нет')));
 });
 await t.test('Заменённый счёт и статус ордера обновляются без новой версии заказа',async sub=>{
  const {o,x,bill,job,io,state,history,lock,receipt,poll}=await setup(sub);
  lock();
  Object.assign(x,job.doc,{DataVersion:job.version,Posted:true});
  const old={...bill,Posted:false,DeletionMark:true};
  Object.assign(bill,{Ref_Key:id(),Number:'INV-NEW',СуммаДокумента:o.total,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  io.invoice.find=async()=>[old,bill];
  io.invoice.byId=async()=>old;
  await poll();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.job.invoice.ref,bill.Ref_Key);
  assert.equal(saved.job.version,job.version);
  assert.equal(saved.edit_revision,o.edit_revision);
  assert.equal(saved.job.shipment.warning,null);
  assert.ok((await history()).some(e=>e.changes?.some(c=>c.label==='Счёт 1С'&&c.to===bill.Number)));
  receipt.status='КОтгрузке';
  await poll();
  assert.deepEqual((await state()).job.shipment.orders,[receipt]);
  assert.equal((await state()).job.warehouse,'locked');
  assert.ok((await history()).at(-1).changes.some(c=>c.label==='Расходный ордер'));
 });
 async function allocation(sub){
  const f=await setup(sub,{payment:'online',error:true});
  const {o,x,job,bill,receipt,lock}=f;
  job.doc.Товары[0].ВариантОбеспечения='КОбеспечению';
  await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
  await db.query(`INSERT INTO order_payment_checks (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state,checked_at)
   VALUES($1,$2,$3,0,12200,'paid',now())`,[o.id,id(),id()]);
  Object.assign(x,structuredClone(job.doc),{Posted:true});
  Object.assign(x.Товары[0],{ВариантОбеспечения:'Отгрузить',Серия_Key:id(),СтатусУказанияСерий:14});
  Object.assign(bill,{СуммаДокумента:o.total,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  receipt.status='КОтгрузке';
  lock();
  return f;
 }
 for(const [form,remote,accept] of [['',undefined,true],['','Наличная',false],['Наличная',undefined,false]]){
  await t.test('Складская правка и форма оплаты · '+(form||'Любая')+' → '+(remote||'поле отсутствует'),async sub=>{
   const {o,job,x,state,minute,run}=await allocation(sub);
   job.doc.ФормаОплаты=form;
   if(remote!==undefined)x.ФормаОплаты=remote;
   await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
   await minute();
   await run();
   const saved=await state();
   assert.equal(saved.state,accept?'synced':'error',saved.error);
   assert.equal(saved.job.version,accept?x.DataVersion:job.version);
   assert.equal(saved.job.doc.ФормаОплаты,form);
   assert.equal(saved.edit_revision,o.edit_revision);
  });
 }
 await t.test('Для заказа по ссылке принимаем отгрузку и серию, не трогая платёж',async sub=>{
  const {o,x,state,minute,run,history,poll}=await allocation(sub);
  await minute();
  await run();
  const s=await state();
  assert.equal(s.state,'synced',s.error);
  assert.equal(s.job.version,x.DataVersion);
  assert.equal(s.job.action,'poll');
  assert.equal(s.job.warehouse,'locked');
  assert.equal(s.warehouse_status,'to_ship');
  assert.equal(s.job.doc.Товары[0].Серия_Key,x.Товары[0].Серия_Key);
  assert.equal(s.job.doc.Товары[0].ВариантОбеспечения,'Отгрузить');
  assert.equal(Object.values(s.job.lineStatuses.byLine)[0][0].series[0].id,x.Товары[0].Серия_Key);
  assert.deepEqual(s.job.pendingSupply,[]);
  assert.equal(s.edit_revision,o.edit_revision);
  assert.deepEqual(s.items,o.items);
  assert.deepEqual(s.details,o.details);
  assert.equal(s.total,o.total);
  assert.equal(s.points_used,o.points_used);
  assert.equal((await one('SELECT state FROM order_payment_checks WHERE order_id=$1',[o.id])).state,'paid');
  const events=await history();
  for(const k of ['Серии','Обеспечение'])assert.ok(events.some(e=>e.changes?.some(c=>c.label.startsWith(k))));
  await poll();
  assert.deepEqual(await history(),events);
 });
 for(const [reason,change] of [
  ['цена',({x})=>{x.Товары[0].Цена=121}],
  ['количество',({x})=>{x.Товары[0].КоличествоУпаковок=2}],
  ['номенклатура',({x})=>{x.Товары[0].Номенклатура_Key=id()}],
  ['налог',({x})=>{x.Товары[0].СуммаНДС=0}],
  ['срок оплаты',({x})=>{x.ЭтапыГрафикаОплаты[0].ДатаПлатежа='2030-02-12T00:00:00'}],
  ['сумма счёта',({bill})=>{
   bill.СуммаДокумента=123;
   bill.ЭтапыГрафикаОплаты=[{...bill.ЭтапыГрафикаОплаты[0],СуммаПлатежа:123}];
  }]
 ])await t.test('Не считаем складской правкой онлайн-заказа изменение поля · '+reason,async sub=>{
  const f=await allocation(sub);
  change(f);
  await f.minute();
  await f.run();
  const s=await f.state();
  assert.equal(s.state,'error');
  assert.equal(s.job.version,f.job.version);
  assert.deepEqual(s.job.doc,f.job.doc);
  assert.deepEqual(s.items,f.o.items);
  assert.equal(s.warehouse_status,null);
 });
 await t.test('После списания баллов и смены серии не возвращаем старый ручной выбор в редактор',async sub=>{
  const {o,x,job,minute,run,state}=await allocation(sub);
  const lot=id();
  const items=[{...o.items[0],price:132,seriesChoice:[{id:lot,packs:1,label:'А'}]}];
  const row=await one('UPDATE orders SET items=$2,total=132,points_used=10 WHERE id=$1 RETURNING *',
   [o.id,JSON.stringify(items)]);
  job.hash=fingerprint(row);
  Object.assign(job.doc.Товары[0],{Серия_Key:lot,СтатусУказанияСерий:14,ВариантОбеспечения:'Отгрузить'});
  await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
  await minute();
  await run();
  const s=await state();
  assert.equal(s.state,'synced',s.error);
  assert.equal(s.job.doc.Товары[0].Серия_Key,x.Товары[0].Серия_Key);
  assert.equal(s.job.hash,fingerprint(s));
  assert.deepEqual(s.items,[{...o.items[0],price:132}]);
  assert.equal(s.total,132);
  assert.equal(s.points_used,10);
  assert.equal(s.edit_revision,o.edit_revision);
 });
 await t.test('Принимаем подразделение по справочнику без изменения оплаты и реквизитов клиента',async sub=>{
  const {job,x,io,o,state,minute,run,bill,history}=await setup(sub,{payment:'online',error:true});
  const division={id:id(),name:'Москва'};
  Object.assign(x,structuredClone(job.doc),{Posted:true,Подразделение_Key:division.id});
  io.read=async()=>[{Ref_Key:division.id,Description:division.name,DeletionMark:false}];
  Object.assign(bill,{СуммаДокумента:o.total,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  io.stock=async()=>[{free:20,shipping:1,paperwork:1,reserved:0,need:0,picking:false}];
  await minute();
  await run();
  const s=await state();
  assert.equal(s.state,'synced',s.error);
  assert.deepEqual(s.details,{...o.details,division});
  assert.equal(s.job.doc.Подразделение_Key,division.id);
  assert.equal(s.job.hash,fingerprint(s));
  assert.equal(s.edit_revision,o.edit_revision);
  assert.ok((await history()).some(e=>e.changes?.some(c=>c.label==='Подразделение')));
 });
 async function onlineOrder(sub){
  const data=await setup(sub,{payment:'online',sberLink:true});
  const {job,x,io,lock}=data;
  lock();
  const order={Ref_Key:id(),Number:'ORD-1',DataVersion:'ord1',Статус:'КОтгрузке',Posted:true,DeletionMark:false};
  const row={Ref_Key:order.Ref_Key,Распоряжение:job.ref,Распоряжение_Type:'StandardODATA.Document_ЗаказКлиента',
   LineNumber:1,Номенклатура_Key:x.Товары[0].Номенклатура_Key,Характеристика_Key:require('../src/onec/identity').zero,Количество:2};
  const rows=[row];
  io.shipment=(ref,_,items,payment)=>require('../src/onec/warehouse').shipment(ref,
   async path=>path.endsWith('_ТоварыПоРаспоряжениям')?rows:[order],items,payment);
  const payment={state:'unpaid',closed:false,reason:null,paid:0,total:48800,due:48800};
  io.readPayments=async refs=>{
   assert.deepEqual(refs,[job.ref]);
   return new Map([[job.ref,payment]]);
  };
  return {...data,order,row,rows,payment};
 }
 const {verifyPaymentReady}=require('../src/onec/orderShipment');
 const attempt=o=>db.query(`INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,now()+interval '7 days')`,[id(),o.id,id(),o.edit_revision,o.total*100,actor]);

 await t.test('Ссылка после смены на «Любая» · допускаем отсутствие пустого значения, блокируем другую форму или НДС',async sub=>{
  const {o,job,x,io,poll,state}=await onlineOrder(sub);
  job.doc.ФормаОплаты='';
  job.doc.НалогообложениеНДС=x.НалогообложениеНДС='ПродажаОблагаетсяНДС';
  await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
  await poll();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.job.shipment.paymentReady,true);
  assert.equal(await verifyPaymentReady(saved,saved.job,io),true);
  x.ФормаОплаты='Наличная';
  await assert.rejects(verifyPaymentReady(saved,saved.job,io),/сверки/);
  x.ФормаОплаты='';
  delete x.НалогообложениеНДС;
  await assert.rejects(verifyPaymentReady(saved,saved.job,io),/сверки/);
 });
 await t.test('Ссылка · принимаем состав до первой попытки, проверяем покрытие, открытая ссылка разрешена и после полной отгрузки',async sub=>{
  const {x,imported,state,poll,io,order,row,bill,minute}=await onlineOrder(sub);
  await poll();
  await imported();
  const saved=await state();
  assert.equal(saved.job.shipment.paymentReady,true);
  assert.equal(saved.job.shipment.paymentConflict,undefined);
  assert.equal(await verifyPaymentReady(saved,saved.job,io),true);
  await attempt(saved);
  row.Количество=1;
  assert.equal(await verifyPaymentReady(saved,saved.job,io),false);
  await poll();
  assert.equal((await state()).job.shipment.paymentReady,false);
  assert.equal((await state()).job.shipment.paymentConflict,true);
  row.Количество=2;
  order.Статус='Отгружен';
  await poll();
  const sent=await state();
  assert.equal(sent.warehouse_status,'shipped');
  assert.equal(sent.job.shipment.paymentReady,true);
  assert.equal(sent.job.shipment.paymentConflict,undefined);
  assert.equal(await verifyPaymentReady(sent,sent.job,io),true);
  bill.DataVersion='i3';
  await assert.rejects(verifyPaymentReady(sent,sent.job,io),/сверки/);
  bill.DataVersion='i2';
  const find=io.invoice.find;
  let reads=0;
  io.invoice.find=async ref=>++reads===1?find(ref):[{...bill,Ref_Key:id()}];
  await assert.rejects(verifyPaymentReady(sent,sent.job,io),/сверки/);
  io.invoice.find=find;
  x.DataVersion='v3';
  await assert.rejects(verifyPaymentReady(sent,sent.job,io),/сверки/);
  await minute();
  assert.equal((await state()).job.shipment.paymentReady,false);
  x.Товары[0].Количество=3;
  x.СуммаДокумента=732;
  assert.equal(await verifyPaymentReady(sent,sent.job,io),false);
  await poll();
  const refused=await state();
  assert.equal(refused.state,'error');
  assert.notEqual(refused.job.shipment.paymentReady,true);
  assert.equal(refused.job.shipment.paymentConflict,true);
  assert.deepEqual(refused.items,sent.items);
 });
 await t.test('Ссылка · единственный пустой ответ в процессе сборки не подтверждает снятие ордера',async sub=>{
  const {poll,state,io,order}=await onlineOrder(sub);
  order.Статус='КОтбору';
  await poll();
  const saved=await state();
  assert.equal(saved.warehouse_status,'warehouse');
  assert.equal(saved.job.shipment.paymentReady,true);
  const read=io.shipment;
  let count=0;
  io.shipment=async(...args)=>++count%2?{state:'clear',orders:[]}:read(...args);
  await assert.rejects(verifyPaymentReady(saved,saved.job,io),/Изменились расходные ордера/);
  await poll();
  assert.equal((await state()).job.shipment.paymentConflict,undefined);
  io.shipment=async()=>({state:'clear',orders:[]});
  io.warehouse=async()=>'clear';
  io.stock=async()=>[{free:20,shipping:2,paperwork:2,reserved:0,need:0,picking:false}];
  assert.equal(await verifyPaymentReady(saved,saved.job,io),false);
 });
 await t.test('Ссылка · неполное покрытие должно подтвердиться повторным запросом, таймаут не аннулирует оплату',async sub=>{
  const {poll,state,io,row}=await onlineOrder(sub);
  await poll();
  const saved=await state();
  const read=io.shipment;
  let count=0;
  io.shipment=async(...args)=>{row.Количество=++count;return read(...args)};
  await assert.rejects(verifyPaymentReady(saved,saved.job,io),/Изменились расходные ордера/);
  io.shipment=async()=>({state:'unknown',orders:[]});
  await assert.rejects(verifyPaymentReady(saved,saved.job,io),/Не удалось проверить/);
  await poll();
  const failed=await state();
  assert.equal(failed.state,'error');
  assert.equal(failed.job.shipment.paymentConflict,undefined);
 });
 await t.test('Ссылка · при потребности в строке не выставляем счёт даже при формальном совпадении всех количеств',async sub=>{
  const {poll,state,x,io,order}=await onlineOrder(sub);
  x.Товары[0].ВариантОбеспечения='КОбеспечению';
  await poll();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.job.shipment.paymentReady,false);
  x.Товары[0].ВариантОбеспечения='Отгрузить';
  x.DataVersion='v3';
  order.Posted=false;
  await poll();
  assert.equal((await state()).job.shipment.paymentReady,false);
  order.Posted=true;
  await poll();
  const ready=await state();
  assert.equal(ready.job.shipment.paymentReady,true);
  order.Статус='НеизвестныйСтатус';
  await assert.rejects(verifyPaymentReady(ready,ready.job,io),/сверки/);
  order.Статус='КОтбору';
  x.Статус='Закрыт';
  await assert.rejects(verifyPaymentReady(ready,ready.job,io),/сверки/);
 });
 await t.test('Ссылка · отказ опроса снимает прежнее разрешение, долг по обеспечению тоже исключает выдачу',async sub=>{
  const {poll,state,io,x}=await onlineOrder(sub);
  await poll();
  assert.equal((await state()).job.shipment.paymentReady,true);
  io.stock=async()=>[{need:1}];
  await poll();
  assert.equal((await state()).job.shipment.paymentReady,false);
  io.stock=async()=>[{need:0}];
  await poll();
  assert.equal((await state()).job.shipment.paymentReady,true);
  io.lookup=async()=>{throw Error('timeout')};
  await poll();
  const error=await state();
  assert.equal(error.state,'error');
  assert.notEqual(error.job.shipment.paymentReady,true);
  assert.equal(error.job.version,x.DataVersion);
 });
 async function managedLink(o,{paid=false,amount=o.total*100,bank=id(),suffix=''}={}){
  const link=await one(`INSERT INTO order_payment_links
   (code,order_id,bank_number,bank_id,edit_revision,amount_kopecks,expires_at,managed,order_hash,ut_ref,
    bank_state,bank_checked_at,total_kopecks,credit_kopecks,next_check,closed_at,paid_at)
   VALUES($1,$2,$3,$4,$5,$6,now()+interval '7 days',true,$7,$8,
    $9,CASE WHEN $9::text IS NOT NULL THEN now() END,$10,$10::bigint-$6::bigint,
    now()+interval '1 day',CASE WHEN $11 THEN now() END,CASE WHEN $11 THEN now() END) RETURNING *`,
   [id(),o.id,o.job.number+suffix,bank,o.edit_revision,amount,o.job.hash,o.job.ref,bank?(paid?'paid':'pending'):null,o.total*100,paid]);
  await db.query(`INSERT INTO order_payment_pages(order_id,code,ut_ref) VALUES($1,$2,$3)
    ON CONFLICT(order_id) DO NOTHING`,[o.id,link.code,o.job.ref]);
  if(bank)await db.query(`INSERT INTO order_payment_checks
   (order_id,bank_number,bank_id,amount_kopecks,state,edit_revision) VALUES($1,$2,$3,$4,$5,$6)
   ON CONFLICT(order_id) DO UPDATE SET bank_number=excluded.bank_number,bank_id=excluded.bank_id,
    state=excluded.state,edit_revision=excluded.edit_revision,amount_kopecks=excluded.amount_kopecks`,
   [o.id,link.bank_number,bank,o.total*100,paid?'paid':'pending',o.edit_revision]);
  await db.query("UPDATE orders SET sber_next_try=now()+interval '1 day' WHERE id=$1",[o.id]);
  return link;
 }
 const bankState=o=>one('SELECT * FROM order_payment_checks WHERE order_id=$1',[o.id]);
 const linkState=l=>one('SELECT * FROM order_payment_links WHERE code=$1',[l.code]);
 await t.test('Ссылка · после оплаты УТ добавляет товар по своей цене, затем отменяет строку и уменьшает количество',async sub=>{
  const {x,bill,rows,row,order,io,payment,poll,state,history}=await onlineOrder(sub);
  await poll();
  const original=await state();
  assert.equal(original.total,488);
  const paid=await managedLink(original,{paid:true});
  const page=()=>one('SELECT * FROM order_payment_pages WHERE order_id=$1',[original.id]);
  const publicPage=await page();
  const before=await bankState(original);
  const extra=await one(`INSERT INTO products(brand,name,sku,price,stock,onec_ref,onec_pack,onec_units)
   VALUES('Марка','Второй товар',$1,150,30,$2,$3,1) RETURNING *`,['D'+original.id,id(),id()]);
  function update(version,total,mode){
   x.DataVersion='v'+version;
   order.DataVersion='ord'+version;
   bill.DataVersion='i'+version;
   x.СуммаДокумента=bill.СуммаДокумента=x.ЭтапыГрафикаОплаты[0].СуммаПлатежа=total;
   Object.assign(payment,{state:mode,total:total*100,paid:48800,due:total*100-48800});
  }
  io.stock=async doc=>doc.Товары.map(()=>({free:10,shipping:0,paperwork:0,reserved:0,need:0,picking:true}));
  x.Товары.push({...x.Товары[0],LineNumber:2,КлючСвязи:'2',ИдентификаторСтроки:id(),
   Номенклатура_Key:extra.onec_ref,Упаковка_Key:extra.onec_pack,Количество:1,КоличествоУпаковок:1,
   Цена:122,Сумма:122,СуммаСНДС:122,СуммаНДС:22});
  update(3,610,'partial');
  await poll();
  const added=await state();
  assert.equal(added.state,'synced',added.error);
  assert.equal(added.total,610);
  assert.equal(added.edit_revision,original.edit_revision+1);
  assert.equal(added.items[1].price,122);
  assert.equal(added.items[1].base_price,150);
  assert.equal(added.job.shipment.paymentReady,false);
  assert.equal(added.sber_next_try,null);
  assert.deepEqual(await bankState(added),before);
  rows.push({...row,LineNumber:2,Номенклатура_Key:extra.onec_ref,Количество:1});
  order.DataVersion='ord4';
  await poll();
  const ready=await state();
  assert.equal(ready.edit_revision,added.edit_revision);
  assert.equal(ready.job.shipment.paymentReady,true);
  assert.equal(await verifyPaymentReady(ready,ready.job,io),true);
  const open=await managedLink(ready,{amount:12200,suffix:'/1'});
  const summary=await bankState(ready);
  assert.notEqual(summary.amount_kopecks,open.amount_kopecks);
  x.Товары[1].Отменено=true;
  rows.pop();
  update(5,488,'paid');
  await poll();
  const removed=await state();
  assert.equal(removed.state,'synced',removed.error);
  assert.equal(removed.total,488);
  assert.equal(removed.edit_revision,ready.edit_revision+1);
  assert.deepEqual(removed.items,original.items);
  assert.equal(removed.sber_next_try,null);
  const next=await linkState(open);
  assert.ok(next.next_check<open.next_check);
  assert.deepEqual(next,{...open,next_check:next.next_check});
  assert.deepEqual(await linkState(paid),paid);
  assert.deepEqual(await bankState(removed),summary);
  x.Товары.pop();
  Object.assign(x.Товары[0],{Количество:1,КоличествоУпаковок:1,Сумма:244,СуммаСНДС:244,СуммаНДС:44});
  row.Количество=1;
  update(6,244,'extra');
  await poll();
  const smaller=await state();
  assert.equal(smaller.state,'synced',smaller.error);
  assert.equal(smaller.total,244);
  assert.equal(smaller.edit_revision,removed.edit_revision+1);
  assert.deepEqual(await bankState(smaller),summary);
  assert.deepEqual(await linkState(paid),paid);
  assert.deepEqual(await page(),publicPage);
  const events=await history(),attempt=await linkState(open);
  await poll();
  assert.deepEqual(await history(),events);
  assert.deepEqual(await linkState(open),attempt);
 });
 await t.test('Ссылка · ошибка расчётов, повтор из очереди и незавершённая регистрация',async sub=>{
  const {state,poll,minute,run,payment,io}=await onlineOrder(sub);
  const original=await state();
  const link=await managedLink(original,{bank:null});
  payment.reason='pending';
  await poll();
  const failed=await state();
  assert.equal(failed.state,'error');
  assert.deepEqual(await linkState(link),link);
  assert.equal(failed.edit_revision,original.edit_revision);
  await db.query("UPDATE ut_orders SET updated_at=now()-interval '6 minutes' WHERE order_id=$1",[original.id]);
  await minute();
  assert.equal((await state()).state,'queued');
  payment.reason=null;
  const read=io.readPayments;
  io.readPayments=async refs=>{
   assert.equal((await state()).state,'working');
   return read(refs);
  };
  await run();
  const changed=await state();
  assert.equal(changed.state,'synced',changed.error);
  assert.equal(changed.edit_revision,original.edit_revision+1);
  assert.equal(changed.sber_next_try,null);
  assert.ok((await linkState(link)).next_check<link.next_check);
  assert.equal(await bankState(changed),undefined);
 });
 for(const [name,change,status,revision] of [
  ['правка на сайте',({o})=>db.query('UPDATE orders SET edit_revision=edit_revision+1 WHERE id=$1',[o.id]),'error',1],
  ['новое задание',({o})=>db.query("UPDATE ut_orders SET state='queued' WHERE order_id=$1",[o.id]),'queued',0],
  ['новая версия в 1С',({x})=>{x.DataVersion='v3'},'error',0]
 ])await t.test('Ссылка · во время чтения расчётов получены другие данные · '+name,async sub=>{
  const data=await onlineOrder(sub);
  const original=await data.state(),link=await managedLink(original);
  const read=data.io.readPayments;
  data.io.readPayments=async refs=>{await change(data);return read(refs)};
  await data.poll();
  const saved=await data.state();
  assert.equal(saved.state,status);
  assert.deepEqual(saved.items,original.items);
  assert.equal(saved.total,original.total);
  assert.equal(saved.edit_revision,original.edit_revision+revision);
  assert.ok(saved.sber_next_try);
  assert.deepEqual(await linkState(link),link);
 });
 await t.test('Ссылка · правка товаров после списания баллов требует однозначного распределения',async sub=>{
  const {o,job,poll,state}=await onlineOrder(sub);
  const items=[{...o.items[0],price:132}];
  const initial=await one('UPDATE orders SET items=$2,total=132,points_used=10 WHERE id=$1 RETURNING *',
   [o.id,JSON.stringify(items)]);
  job.hash=fingerprint(initial);
  await db.query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',[o.id,job]);
  await poll();
  const blocked=await state();
  assert.equal(blocked.state,'error');
  assert.equal(blocked.points_used,10);
  assert.deepEqual(blocked.items,items);
  assert.notEqual(blocked.job.shipment.paymentReady,true);
 });
 for(const [name,change] of [
  ['не сходится частичная оплата',({payment})=>Object.assign(payment,{state:'partial',paid:100,due:48701})],
  ['статус не совпадает с долгом',({payment})=>Object.assign(payment,{state:'paid',paid:100,due:48700})],
  ['сумма не в целых копейках',({payment})=>Object.assign(payment,{state:'partial',paid:0.5,due:48799.5})],
  ['неизвестный статус',({payment})=>{payment.state='review'}],
  ['есть несвязанная оплата',async({state})=>{
   const saved=await state();
   await managedLink(saved);
   await db.query('UPDATE order_payment_checks SET bank_id=$2 WHERE order_id=$1',[saved.id,id()]);
  }],
  ['наряду с автоматической была ручная попытка',async({state})=>{
   const saved=await state();
   await managedLink(saved,{paid:true});
   await attempt(saved);
  }],
  ['оплата обрабатывается',({payment})=>{payment.reason='pending'}],
  ['другая сумма расчётов',({payment})=>{payment.due=12200}],
  ['расчёты закрыты',({payment})=>{payment.closed=true}],
  ['попытка без ответа банка',({o})=>attempt(o)],
  ['сумма счёта не совпадает',({job,bill})=>Object.assign(bill,{СуммаДокумента:122,ЭтапыГрафикаОплаты:job.doc.ЭтапыГрафикаОплаты})],
  ['изменилась схема расчётов',({x})=>{x.ЭтапыГрафикаОплаты[0].ВариантОплаты='Другой'}]
 ])await t.test('Ссылка · не меняем состав, если '+name,async sub=>{
  const data=await onlineOrder(sub);
  await change(data);
  await data.poll();
  const saved=await data.state();
  assert.equal(saved.state,'error');
  assert.notEqual(saved.job.shipment.paymentReady,true);
  assert.deepEqual(saved.items,data.o.items);
  assert.equal(saved.edit_revision,data.o.edit_revision);
 });
 await t.test('Онлайн-оплата не мешает принять комментарий и отгрузку без изменения корзины и платёжной ревизии',async sub=>{
  const {o,x,bill,job,state,lock,receipt,minute,run}=await setup(sub,{payment:'online',error:true});
  lock();
  receipt.status='Отгружен';
  Object.assign(x,job.doc,{Posted:true,Комментарий:'Правка из УТ'});
  Object.assign(bill,{СуммаДокумента:o.total,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  await db.query(`INSERT INTO order_payment_checks (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state,checked_at)
    VALUES($1,$2,$3,0,12200,'paid',now())`,[o.id,id(),id()]);
  await minute();
  await run();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.deepEqual(saved.job.shipment.orders,[receipt]);
  assert.equal(saved.job.doc.Комментарий,x.Комментарий);
  assert.equal(saved.comment,o.comment);
  assert.equal(saved.edit_revision,o.edit_revision);
  assert.deepEqual(saved.items,o.items);
  assert.equal(saved.total,o.total);
  assert.equal((await one('SELECT state FROM order_payment_checks WHERE order_id=$1',[o.id])).state,'paid');
 });
 await t.test('Не перепривязываем несколько действующих счетов, предупреждаем и оставляем версию сайта',async sub=>{
  const {job,io,bill,state,lock,poll}=await setup(sub);
  lock();
  io.invoice.find=async()=>[bill,{...bill,Ref_Key:id()}];
  await poll();
  const saved=await state();
  assert.equal(saved.state,'error');
  assert.equal(saved.job.warehouse,'locked');
  assert.equal(saved.job.shipment.warning.kind,'ambiguous');
  assert.deepEqual(saved.job.invoice,job.invoice);
  assert.equal(saved.job.version,job.version);
 });
 for(const [name,change] of [
  ['нет ответа по ордеру',({io})=>{io.warehouse=async()=>'unknown'}],
  ['во время чтения ордер исчез',({io,lock})=>{lock();io.warehouse=async()=>'clear'}],
  ['прежний счёт всё ещё действует',({bill,lock})=>{lock();bill.Ref_Key=id()}],
  ['после отгрузки появилась оплата и изменилась сумма',async({o,lock})=>{
   lock();
   await db.query(`INSERT INTO order_payment_checks (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state,checked_at)
    VALUES($1,$2,$3,0,12200,'paid',now())`,[o.id,id(),id()]);
  }],
  ['изменена упаковка без связи',({x})=>{x.Товары[0].Упаковка_Key=id()}],
  ['изменена ссылка на заказ',({x})=>{x.Ref_Key=id()}],
  ['сумма счёта отличается',({bill})=>{bill.СуммаДокумента=122}],
  ['цена не включает НДС',({x})=>{x.ЦенаВключаетНДС=false}],
  ['скидки не рассчитаны',({x})=>{x.СкидкиРассчитаны=false}],
  ['есть ручная скидка в строке',({x})=>{x.Товары[0].СуммаРучнойСкидки=1}],
  ['есть автоматическая скидка в строке',({x})=>{x.Товары[0].СуммаАвтоматическойСкидки=1}],
  ['появилась оплата',({o})=>db.query(`INSERT INTO order_payment_checks
   (order_id,bank_id,bank_number,edit_revision,amount_kopecks,state,checked_at)
   VALUES($1,$2,$3,0,12200,'paid',now())`,[o.id,id(),id()])]
 ])await t.test('Не переносим изменения, если '+name,async sub=>{
  const data=await setup(sub);
  await change(data);
  await db.query('UPDATE ut_orders SET due=now() WHERE order_id=$1',[data.o.id]);
  await data.run();
  const saved=await data.state();
  assert.deepEqual(saved.items,data.o.items);
  assert.equal(saved.total,data.o.total);
  assert.equal(saved.edit_revision,data.o.edit_revision);
 });
 for(const replace of [false,true])await t.test('Отдельное изменение счёта при той же версии заказа · '+(replace?'замена':'обновление'),async sub=>{
  const {o,job,x,bill,io,run,state}=await setup(sub);
  Object.assign(x,job.doc,{DataVersion:job.version,Posted:true});
  Object.assign(bill,{СуммаДокумента:o.total,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  if(replace){
   bill.Ref_Key=id();
   bill.Number='REPLACED-'+o.id;
   io.invoice.byId=async key=>{assert.equal(key,job.invoice.ref);return null};
  }
  io.stock=async()=>[{free:20,shipping:1,paperwork:1,reserved:0,need:0,picking:false}];
  await db.query('UPDATE ut_orders SET due=now() WHERE order_id=$1',[o.id]);
  await run();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.job.version,job.version);
  assert.equal(saved.job.invoice.ref,bill.Ref_Key);
  assert.equal(saved.job.invoice.version,bill.DataVersion);
  assert.equal(saved.job.invoice.number,bill.Number);
  assert.equal(saved.total,o.total);
  assert.deepEqual(saved.items,o.items);
 });
 await t.test('Неизвестный результат PATCH не запускает ни импорт, ни повтор',async sub=>{
  const {minute,run,state}=await setup(sub,{edit:true,error:true,attempted:true});
  const before=await state();
  await minute();
  await run();
  assert.deepEqual(await state(),before);
 });
 await t.test('Замену счёта замечаем до записи правки сайта, даже когда версия самого заказа прежняя',async sub=>{
  const {job,o,x,bill,io,state,run,payload,lock}=await setup(sub,{edit:true});
  lock();
  Object.assign(x,job.prior,{DataVersion:job.version,Posted:true});
  const old={...bill,Аннулирован:true};
  Object.assign(bill,{Ref_Key:id(),Number:'INV-NEXT',СуммаДокумента:o.total,ЭтапыГрафикаОплаты:x.ЭтапыГрафикаОплаты});
  io.invoice.byId=async()=>old;
  await run();
  const saved=await state();
  assert.equal(saved.state,'synced',saved.error);
  assert.equal(saved.job.warehouse,'locked');
  assert.equal(saved.job.invoice.ref,bill.Ref_Key);
  assert.equal(saved.job.action,'poll');
  assert.deepEqual(saved.items,o.items);
  const draft=await one('SELECT payload FROM order_edit_drafts WHERE order_id=$1 AND editor_id=$2',[o.id,actor]);
  assert.deepEqual(draft.payload,payload);
 });
});
