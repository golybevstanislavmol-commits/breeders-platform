'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID:uuid}=require('node:crypto');
const {Pool}=require('pg');
const {startLocal}=require('../scripts/local-test');
const intake=require('../src/onec/intake');
const online=require('../src/onec/onlineEdit');
const queue=require('../src/onec/queue');

const link={payment:'online',sberLink:true,sberNumberLink:true};
const receipt={payment:'qr_cash',onecPaymentForm:'Наличная'};
async function fixture(t){
 const {db,close}=await startLocal();
 const url=new URL(process.env.TEST_DATABASE_URL);
 url.pathname='/'+db.database;
 const pool=new Pool({connectionString:url.href,types:require('../src/money').types});
 const [partner,party,wh,item,pack,vat,series,org,currency,agreement,own,other,ref]=Array.from({length:13},()=>uuid());
 const env={ONEC_ORDER_AUTO:'1',ONEC_ORDER_EXCHANGE:'1',ONEC_ORDER_MODE:'retail',SBER_ORDER_LINKS:'1',
  ONEC_RETAIL_PARTNER:partner,ONEC_RETAIL_PARTY:party,ONEC_PICKUP_WAREHOUSES:JSON.stringify({Краснодар:wh}),
  ONEC_VAT_RATES:JSON.stringify({[vat]:22})};
 const saved={...process.env};
 Object.assign(process.env,env);
 t.after(async()=>{
  for(const k in env)if(k in saved)process.env[k]=saved[k];else delete process.env[k];
  await pool.end();await close();
 });
 const query=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 const {id:actor}=await query('SELECT id FROM users WHERE is_admin');
 const {id:pid}=await query(`INSERT INTO products(brand,name,sku,price,onec_ref,onec_pack,onec_units)
   VALUES('Тест','Корм','PAY-01',512,$1,$2,1) RETURNING id`,item,pack);
 const items=[{product_id:pid,name:'Корм',sku:'PAY-01',qty:2,price:512}];
 const details={method:'pickup',point:'Краснодар',name:'Покупатель',phone:'+79000000077',delivery_price:0,
  pickup_location:{point:'Краснодар',city:'Краснодар',address:'Пункт проверки'}};
 const order=await query(`INSERT INTO orders(user_id,items,total,address,details,comment)
   VALUES($1,$2,1024,'',$3,'Тест') RETURNING *`,actor,JSON.stringify(items),{...details,...receipt});
 const id=order.id;
 const zero=require('../src/onec/identity').zero;
 const history={Партнер_Key:partner,Контрагент_Key:party,Организация_Key:org,Соглашение_Key:agreement,Валюта_Key:currency,
  БанковскийСчет_Key:own,БанковскийСчетКонтрагента_Key:other};
 const valid={DeletionMark:false,Закрыт:false,ВалютаДенежныхСредств_Key:currency};
 const io={invoice:require('./invoiceFake')(),patches:[],posts:0,reads:0,
  read:async(name,fields,filter)=>({
   'AccumulationRegister_ТоварыНаСкладах/Balance':[{Склад_Key:wh,Номенклатура_Key:item,Характеристика_Key:zero,
    Назначение_Key:zero,Серия_Key:series,ВНаличииBalance:80,КОтгрузкеBalance:0}],
   'AccumulationRegister_ТоварыКОтгрузке/Balance':[],
   Catalog_СерииНоменклатуры:[{Ref_Key:series,ГоденДо:'2099-12-31T00:00:00',DeletionMark:false}],
   Document_ЗаказКлиента:fields.includes('БанковскийСчет_Key')?[history,history]:
    io.x&&filter?.includes(io.x.НомерПоДаннымКлиента)?[{Ref_Key:ref}]:[],
   Catalog_БанковскиеСчетаОрганизаций:[{...valid,Ref_Key:own,Owner_Key:org}],
   Catalog_БанковскиеСчетаКонтрагентов:[{...valid,Ref_Key:other,Owner:party,Owner_Type:'StandardODATA.Catalog_Контрагенты'}],
   Catalog_УпаковкиЕдиницыИзмерения:[{Ref_Key:pack,Owner:item,Owner_Type:'StandardODATA.Catalog_Номенклатура',Числитель:1,Знаменатель:1}],
   Catalog_Номенклатура:[{ТипНоменклатуры:'Товар',ИспользованиеХарактеристик:'НеИспользовать',Ref_Key:item,СтавкаНДС_Key:vat}],
   Catalog_Партнеры:[{Description:'Розничный покупатель'}],
   Catalog_Контрагенты:[{Description:'Розничный покупатель',Партнер_Key:partner}],Catalog_Склады:[{}],
   Catalog_СоглашенияСКлиентами:[{...history,Ref_Key:agreement,Статус:'Действует',ЦенаВключаетНДС:true}]
  })[name],
  warehouse:async()=> 'clear',
  lookup:async()=>structuredClone(io.x),
  create:async body=>{assert.ok(!io.x);io.x={...structuredClone(body),Ref_Key:ref,Number:'UT-1',DataVersion:uuid(),DeletionMark:false}},
  patch:async(key,body)=>{assert.equal(key,ref);io.patches.push(body);Object.assign(io.x,structuredClone(body),{DataVersion:uuid()})},
  post:async key=>{assert.equal(key,ref);io.posts++;Object.assign(io.x,{Posted:true,Согласован:true,DataVersion:uuid()})},
  stock:async()=>[{reserved:0,free:80,shipping:io.x?.Posted?2:0,paperwork:io.x?.Posted?2:0,picking:false,need:0}],
  readPayments:async keys=>{
   assert.deepEqual(keys,[ref]);io.reads++;
   return new Map([[ref,{state:'unpaid',total:102400,paid:0,due:102400,closed:false}]]);
  }
 };
 const card=()=>query(`SELECT o.*,ut.job,ut.state,ut.error,ut.job->>'ref' AS remote_ref,
   ut.job->>'version' AS remote_version,${online.fields} FROM orders o JOIN ut_orders ut ON ut.order_id=o.id WHERE o.id=$1`,id);
 const run=async()=>{
  await queue.tick(pool,async fn=>{
   await db.query('BEGIN');
   try{const result=await fn(db);await db.query('COMMIT');return result}
   catch(e){await db.query('ROLLBACK');throw e}
  },io);
  return card();
 };
 const snapshot=()=>query(`INSERT INTO ut_payment_snapshots(ref,state,total,paid,due,checked_at,next_check,source_version)
   VALUES($1,'unpaid',102400,0,102400,now(),now()+interval '5 minutes','test')
   ON CONFLICT (ref) DO UPDATE SET stale=false,checked_at=now(),next_check=now()+interval '5 minutes'`,ref);
 await intake.record(db,order,actor);
 const first=await run();
 assert.equal(first.state,'synced',first.error);
 await snapshot();
 const schedule=async (choice,due=102400)=>{
  const o=await card();
  await require('../src/onec/paymentMethod').enqueue(db,{...o,exchange:o.state},actor,choice,due);
 };
 return {db,io,query,id,actor,ref,card,snapshot,run,schedule,first};
}

test('Смена оплаты после отгрузки и частичного платежа · меняются только реквизиты существующих документов',async t=>{
 const {io,query,id,ref,card,run,schedule,first,actor}=await fixture(t);
 const pay={state:'partial',total:102400,paid:27000,due:75400,closed:false};
 io.readPayments=async()=>new Map([[ref,pay]]);
 const shipping={stage:'shipped',orders:[{posted:true,number:'UT-456'}],paymentReady:true};
 await query("UPDATE orders SET status='shipped',warehouse_status='shipped' WHERE id=$1",id);
 await query("UPDATE ut_orders SET job=job||$1::jsonb WHERE order_id=$2",{warehouse:'locked',shipment:shipping},id);
 await query("UPDATE ut_payment_snapshots SET paid=27000,due=75400,state='partial' WHERE ref=$1",ref);
 const before=await card();
 const posts=io.posts,invoicePosts=io.invoice.posts,savedInvoice=structuredClone(io.invoice.x);
 io.warehouse=()=>assert.fail('Нет повторной отправки на склад');
 io.stock=()=>assert.fail('Нельзя перепроводить резерв');
 io.patch=(key,fields)=>{
   assert.equal(key,ref);
   assert.deepEqual(fields,{ФормаОплаты:'',Комментарий:io.x.Комментарий.replace('Оплата: QR или наличные при получении','Оплата: По ссылке')});
   io.patches.push(fields);Object.assign(io.x,fields,{DataVersion:uuid()});
 };
 await schedule({payment:'online'},75400);
 const inProgress=await card();
 assert.equal(inProgress.state,'queued');
 assert.equal(inProgress.job.action,'payment');
 assert.equal(inProgress.payment_choice.payment,'online');
 assert.deepEqual(inProgress.details,before.details);
 const done=await run();
 assert.equal(done.state,'synced',done.error);
 assert.equal(done.job.action,'poll');
 assert.equal(done.payment_choice,null);
 assert.equal(done.details.payment,'online');
 assert.equal(done.details.sberLink,true);
 assert.equal(done.details.onecPaymentForm,undefined);
 assert.equal(done.job.doc.ФормаОплаты,'');
 assert.equal(done.job.version,io.x.DataVersion);
 assert.equal(done.job.hash,require('../src/onec/exchange').fingerprint(done));
 assert.equal(done.job.invoice.version,io.invoice.x.DataVersion);
 assert.equal(done.job.invoice.ref,first.job.invoice.ref);
 assert.equal(done.job.shipment.paymentReady,false);
 assert.equal(done.job.ref,ref);
 assert.deepEqual(done.job.shipment.orders,shipping.orders);
 for(const k of ['items','status','points_used','total','warehouse_status','address'])assert.deepEqual(done[k],before[k]);
 assert.equal(done.edit_revision,before.edit_revision+1);
 assert.equal(io.invoice.patches,1);
 assert.equal(io.patches.length,1);
 assert.equal(io.posts,posts);assert.equal(io.invoice.posts,invoicePosts);
 assert.deepEqual(io.invoice.x,{...savedInvoice,ФормаОплаты:'',DataVersion:io.invoice.x.DataVersion});
 const event=await query("SELECT actor,changes FROM order_events WHERE order_id=$1 AND actor=$2 ORDER BY id DESC",id,actor);
 assert.equal(event.actor,actor);
 assert.ok(event.changes.some(c=>c.label==='Оплата'));
});

test('Несколько активных счетов · ни одного PATCH, после удаления старого автоматически принимается единственный действующий',async t=>{
 const {io,run,schedule,card,id,query,first}=await fixture(t);
 const alt={...io.invoice.x,Ref_Key:uuid(),Number:'UT-INV-2',DataVersion:uuid()};
 const old=io.invoice.x;
 io.invoice.find=async()=>[old,alt];
 await schedule({payment:'online'});
 const refused=await run();
 assert.match(refused.error,/счёт/i);
 assert.equal(io.patches.length+io.invoice.patches,0);
 assert.equal(refused.details.payment,'qr_cash');
 assert.equal(refused.payment_choice,null);
 assert.equal(refused.job.action,'poll');
 old.DeletionMark=true;
 io.invoice.x=alt;
 io.invoice.find=async()=>[old,structuredClone(io.invoice.x)];
 io.invoice.byId=async()=>old;
 await schedule({payment:'online'});
 const done=await run();
 assert.equal(done.state,'synced',done.error);
 assert.equal(done.details.payment,'online');
 assert.equal(done.job.invoice.ref,alt.Ref_Key);
 assert.notEqual(done.job.invoice.ref,first.job.invoice.ref);
 assert.equal(old.ФормаОплаты,'Наличная');
 assert.equal(io.invoice.creates,1);
});

test('Получение полной оплаты до записи отменяет команду',async t=>{
 const {io,run,schedule,ref}=await fixture(t);
 await schedule({payment:'online'});
 io.readPayments=async()=>new Map([[ref,{state:'paid',total:102400,paid:102400,due:0,closed:false}]]);
 const paid=await run();
 assert.equal(paid.details.payment,'qr_cash');
 assert.equal(paid.payment_choice,null);
 assert.match(paid.error,/остаток|оплат/i);
 assert.equal(io.patches.length+io.invoice.patches,0);
});

test('Смена обратно и потеря ответа при записи счёта · автоматическое восстановление без повторного PATCH',async t=>{
 const {io,run,schedule,query,id}=await fixture(t);
 await schedule({payment:'online'});
 const patch=io.invoice.patch;
 io.invoice.patch=async(...args)=>{await patch(...args);throw Error('unknown')};
 const attempt=await run();
 assert.equal(attempt.state,'queued');
 assert.equal(attempt.details.payment,'qr_cash');
 assert.equal(attempt.payment_choice.payment,'online');
 await query("UPDATE ut_orders SET due=now() WHERE order_id=$1",id);
 const recovered=await run();
 assert.equal(recovered.state,'synced',recovered.error);
 assert.equal(recovered.details.payment,'online');
 assert.equal(io.patches.length,1);
 assert.equal(io.invoice.patches,1);
 io.invoice.patch=patch;
 await schedule(receipt);
 const back=await run();
 assert.equal(back.state,'synced',back.error);
 assert.equal(back.details.payment,'qr_cash');
 assert.equal(back.details.sberLink,undefined);
 assert.equal(io.x.ФормаОплаты,'Наличная');
 assert.equal(io.invoice.x.ФормаОплаты,'Наличная');
 assert.equal(io.patches.length,2);
 assert.equal(io.invoice.patches,2);
});

test('Оплата пришла между записями · при полном расчёте только читаем документы до подтверждения',async t=>{
 const {io,run,ref,schedule,id,query}=await fixture(t);
 const current={state:'unpaid',total:102400,paid:0,due:102400,closed:false};
 io.readPayments=async()=>new Map([[ref,current]]);
 const save=io.patch;
 io.patch=async(...args)=>{
  await save(...args);
  Object.assign(current,{state:'paid',due:0,paid:102400});
 };
 await schedule({payment:'online'});
 const blocked=await run();
 assert.equal(blocked.state,'error');
 assert.equal(blocked.details.payment,'qr_cash');
 assert.equal(io.invoice.patches,0);
 assert.ok(blocked.payment_choice.error);
 const later=async()=>{
  await query("UPDATE ut_orders SET due=now() WHERE order_id=$1",id);
  return run();
 };
 assert.equal((await later()).state,'error');
 assert.equal(io.invoice.patches,0);
 Object.assign(io.invoice.x,{ФормаОплаты:'',DataVersion:uuid()});
 const done=await later();
 assert.equal(done.state,'synced');
 assert.equal(done.details.payment,'online');
 assert.equal(done.payment_choice,null);
 assert.equal(io.patches.length,1);
 assert.equal(io.invoice.patches,0);
});

test('Счёт и заказ с одинаковой формой 1С · меняется только строка об оплате, без перепроведения',async t=>{
 const {io,schedule,run}=await fixture(t);
 const before=io.x.Комментарий;
 await schedule({payment:'custom_r_0123456789abcdef',paymentLabel:'Терминал курьера',onecPaymentForm:'Наличная'});
 const done=await run();
 assert.equal(done.state,'synced',done.error);
 assert.deepEqual(io.patches,[{Комментарий:before.replace('QR или наличные при получении','Терминал курьера')}]);
 assert.equal(io.invoice.patches,0);
 assert.equal(done.job.doc.ФормаОплаты,'Наличная');
 assert.equal(done.details.paymentLabel,'Терминал курьера');
});

test('Параллельная правка заказа в 1С до обработки не затирается',async t=>{
 const {io,schedule,run}=await fixture(t);
 await schedule({payment:'online'});
 Object.assign(io.x,{Комментарий:'Новое уточнение',DataVersion:uuid()});
 const done=await run();
 assert.equal(done.state,'error');
 assert.equal(done.payment_choice,null);
 assert.equal(io.x.Комментарий,'Новое уточнение');
 assert.equal(io.patches.length+io.invoice.patches,0);
});

for(const previous of [1024,1024+3521])test('Доставка · смена способа оплаты с сохранением пометок курьера при прежней сумме '+previous+' ₽',async t=>{
 const {io,query,run,card,schedule,id,actor}=await fixture(t);
 const info='ДополнительнаяИнформацияПоДоставке';
 const label='Оплата: QR или наличные при получении';
 const warning='Перед выдачей проверьте оплату у менеджера. Деньги при доставке не принимайте.';
 const latest='Получатель: Тест\r\n'+label+'\r\nКомментарий: позвонить заранее';
 const courier='Курьером · дом 3\r\n'+label+'\r\nК получению: '+require('../src/html').rub(previous)+
  '\r\nВход со двора\r\nДля курьера: не звонить в домофон\r\nК получению: 100 ₽';
 Object.assign(io.x,{ТребуетсяДоставка:true,Комментарий:latest,[info]:courier});
 const {job}=await card();
 Object.assign(job.doc,{ТребуетсяДоставка:true,Комментарий:latest,[info]:courier});
 const details={method:'courier',delivery_price:0,...receipt,
   onecNotes:{order:'Устаревший комментарий',delivery:'Устаревшая инструкция'}};
 const saved=await query('UPDATE orders SET details=$2,created_by=$3 WHERE id=$1 RETURNING *',id,details,actor);
 job.hash=require('../src/onec/exchange').fingerprint(saved);
 await query('UPDATE ut_orders SET job=$2 WHERE order_id=$1',id,job);
 await schedule({payment:'online'});
 const done=await run();
 if(previous!==io.x.СуммаДокумента){
  assert.equal(done.state,'error');
  assert.match(done.error,/курьером отличается/);
  assert.equal(done.details.payment,receipt.payment);
  assert.equal(done.payment_choice,null);
  assert.equal(io.patches.length+io.invoice.patches,0);
  assert.equal(io.x[info],courier);
  return;
 }
 assert.equal(done.state,'synced',done.error);
 const order=latest.replace(label,'Оплата: По ссылке');
 const delivery=courier.replace(label+'\r\nК получению: '+require('../src/html').rub(previous),'Оплата: По ссылке\r\n'+warning);
 assert.deepEqual(io.patches,[{ФормаОплаты:'',Комментарий:order,[info]:delivery}]);
 assert.deepEqual(done.details.onecNotes,{order,delivery});
 assert.equal(done.comment,saved.comment);
 await schedule(receipt);
 const back=await run();
 assert.equal(back.state,'synced',back.error);
 assert.deepEqual(back.details.onecNotes,{order:latest,delivery:delivery.replace('Оплата: По ссылке\r\n'+warning,label)});
 assert.equal(io.x[info],back.details.onecNotes.delivery);
 assert.equal(io.x.Комментарий,latest);
 assert.equal(back.comment,saved.comment);
});
