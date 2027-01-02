'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const access=require('../liveAccess.cts');
const ledger=require('../v2Ledger.cts');
const {submit}=require('../v2Orders.cts');
const phone=id=>'+7900000'+String(id).padStart(4,'0');
const hash=require('bcryptjs').hashSync('local-fixture',4);
const warehouse=randomUUID(),managerRef=randomUUID();
const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
const env={SHADOW_PHONE:phone(1),SHADOW_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:warehouse}),
  SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_MODE:'mirror'};
const point={point:'Варшавка',city:'Москва',address:'Тестовая 1',hours:'9–18',note:''};
const activation={confirmedStopped:true,finalNumber:'KM-000100'};
const error=(fn,pattern)=>assert.rejects(fn,e=>e.public===true&&pattern.test(e.message));

test('Отдельная БД V2. Нумерация, доступы и атомарная очередь',async t=>{
  const local=await openMemory();
  t.after(()=>local.close());
  const queries=[];
  const db={query(sql,values){
    assert.doesNotMatch(sql,/\b(?:INSERT INTO|DELETE FROM|UPDATE|DROP TABLE|ALTER TABLE|CREATE TABLE)\s+public\./i);
    queries.push(sql);
    return local.query(sql,values);
  }};
  const one=async(sql,params)=>(await local.query(sql,params)).rows[0];
  await local.query('CREATE SCHEMA v2');
  await ledger.install(db);
  assert.equal((await ledger.status(db)).enabled,false);
  await error(()=>ledger.activate(db,{...activation,finalNumber:'KM-000000'}),/номер KM/);
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[3,'lead_manager'],[4,'breeder'],[5,'breeder'],[6,'manager']]){
    await local.query(`INSERT INTO users(id,phone,name,is_admin,role,password_hash,referral_code)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,phone(id),'Покупатель '+id,id===1,role,hash,'ref'+id]);
  }
  await local.query("INSERT INTO ut_managers(uid,manager_ref,label) VALUES(2,$1,'А'),(6,$2,'Б')",[managerRef,randomUUID()]);
  await local.query('INSERT INTO settings(key,value) VALUES(\'checkout\',$1)',[JSON.stringify({
    courier:true,pickup:true,pickup_locations:[{...point,enabled:true}]})]);
  await local.exec(`INSERT INTO orders(id,user_id,items,address,total,status,details) VALUES
    (100,4,'[]','',750,'new','{"kind":"breeder"}'),(95,5,'[]','',450,'new','{"kind":"owner"}');
    INSERT INTO ut_orders(order_id,state,job) VALUES(95,'synced','{"number":"00УТ-019766"}')`);
  const packages=[];
  for(const [id,sku,cents] of [[31,'34100028',0],[32,'22111111',30015]]){
    const item=randomUUID(),unit=randomUUID();
    await local.query(`INSERT INTO products(id,brand,name,sku,pack,active,price,onec_ref,onec_pack,onec_units)
      VALUES($1,'Корм','Тест',$2,'17 кг',$3,$4,$5,$6,1)`,[id,sku,cents>0,cents/100,item,unit]);
    packages.push({id,item,sku,unit,variant:null,factor:1,cents});
  }
  const auth=access.create(env,{read:fn=>fn(db)});
  const login=id=>auth.login(phone(id),'local-fixture');
  const manager=await login(2),lead=await login(3),client=await login(4),owner=await login(5);
  const admin={role:'admin',id:'1',epoch:'0'};
  const switched=role=>({role,admin,identity:{id:'shadow.'+role,role,owner:{id:admin.id,epoch:admin.epoch}}});
  const session=identity=>({role:identity.role,identity});
  function order(staff=false){
    const p=packages[staff?0:1],qty=staff?5:2,unit=staff?801700:p.cents;
    const details={version:2,kind:'breeder',method:'pickup',point:point.point,pickup_location:{...point},
      payment:staff?'qr_cash':'online',feeCents:0,recipientName:'Проверка',recipientPhone:'+70000000003',
      buyer_phone:'+70000000003',warehouse:randomUUID(),secret:'do-not-copy'};
    const item={id:p.id,sku:p.sku,pack:'17 кг',packKey:[p.item,p.variant,p.unit,1].join('/'),
      unit,price:unit/100,cash:unit*qty,qty,token:'do-not-copy'};
    if(staff){
      Object.assign(item,{manual:true,manualPrice:true,base_price:0,shortage:3,
        seriesChoice:[{key:'e'.repeat(32),packs:2,label:'Серия'}]});
      Object.assign(details,{orderWarehouse:'Варшавка',onec_manager_id:2,managerRevision:1,
        onecNotes:{order:'Комментарий к {номер}'}});
    }
    const buyer={id:4,kind:'breeder',...(staff&&{phone:phone(4),name:'Покупатель 4'})};
    return {channel:staff?'desk':'shop',key:randomUUID(),session:session(staff?manager:client),buyer,packages,
      record:{buyerSubject:'u4',total:unit*qty/100,items:[item],details,points_used:0,buyer:'Проверка'}};
  }
  const save=ctx=>submit(db,ctx,env);
  await t.test('Остановка, точное совпадение KM и две готовые службы обязательны',async()=>{
    await error(()=>save(order()),/Оформление временно недоступно\. Заказ не отправлен\./);
    await error(()=>ledger.activate(db,{...activation,confirmedStopped:'true'}),/остановку/);
    await error(()=>ledger.activate(db,{...activation,finalNumber:'KM-000095'}),/номер KM/);
    await error(()=>ledger.activate(db,{...activation,finalNumber:'KM-100'}),/номер KM/);
    await error(()=>ledger.activate(db,activation),/готовности/);
    await ledger.heartbeat(db,'onec',true);
    await error(()=>ledger.activate(db,activation),/готовности/);
    await ledger.heartbeat(db,'bank',true);
    await error(()=>save(order()),/Оформление временно недоступно\. Заказ не отправлен\./);
    assert.ok(!queries.some(q=>q.includes('ALTER TABLE v2.orders')));
    const interrupted={query(sql,values){
      if(sql.includes('UPDATE v2.order_cutover SET confirmed_at'))throw Error('interrupted');
      return db.query(sql,values);
    }};
    await assert.rejects(ledger.activate(interrupted,activation),/interrupted/);
    assert.equal((await one(`SELECT is_nullable FROM information_schema.columns
      WHERE table_schema='v2' AND table_name='orders' AND column_name='user_id'`)).is_nullable,'NO');
    const state=await ledger.activate(db,activation);
    assert.equal(state.enabled,true);
    assert.equal(state.lastNumber,'KM-000100');
    assert.equal((await one('SELECT count(*)::int n FROM v2.orders')).n,0);
  });
  await t.test('Одновременные повторы одной формы создают один заказ и одну пару заданий',async()=>{
    const ctx=order();
    ctx.record.details.orderNote='Позвонить заранее';
    const results=await Promise.all(Array.from({length:8},()=>save(structuredClone(ctx))));
    assert.equal(results.filter(r=>!r.duplicate).length,1);
    assert.deepEqual(results[0],{id:101,number:'KM-000101',total_cents:60030,duplicate:false});
    assert.ok(results.every(r=>r.id===101));
    const jobs=await local.query('SELECT target,state,reason,attempts FROM v2.queue WHERE order_id=101 ORDER BY target');
    assert.deepEqual(jobs.rows,[{target:'bank',state:'held',reason:'awaiting_reconciliation',attempts:0},
      {target:'onec',state:'held',reason:'manager_confirmation',attempts:0}]);
    const saved=await one('SELECT * FROM v2.orders WHERE id=101');
    assert.equal(saved.details.orderNote,ctx.record.details.orderNote);
    assert.equal(saved.details.recipientName,'Покупатель 4');
    assert.equal(saved.details.buyer_phone,phone(4));
    assert.equal(saved.details.warehouseRef,warehouse);
    assert.doesNotMatch(JSON.stringify(saved),/do-not-copy|Проверка|70000000003/);
    ctx.record.details.payment='qr_cash';
    await error(()=>save(ctx),/другого заказа/);
  });
  await t.test('Сбой второго задания отменяет заказ, первое задание и выдачу номера',async()=>{
    const failing={query(sql,values){
      if(sql.includes('INSERT INTO v2.queue')&&sql.includes("'bank'"))throw Error('simulated');
      return db.query(sql,values);
    }};
    const ctx=order();
    await assert.rejects(submit(failing,ctx,env),/simulated/);
    assert.equal((await ledger.status(db)).lastId,101);
    assert.equal((await one('SELECT count(*)::int n FROM v2.queue')).n,2);
    assert.equal((await save(ctx)).id,102);
  });
  await t.test('Менеджер, ручная цена без прайса, часть серии и остаток под обеспечение',async()=>{
    const ctx=order(true);
    const result=await save(ctx);
    assert.equal(result.total_cents,4008500);
    const saved=await one('SELECT * FROM v2.orders WHERE id=$1',[result.id]);
    assert.equal(saved.details.managerRef,managerRef);
    assert.equal(saved.items[0].supply,3);
    assert.equal(saved.items[0].base_price,0);
    assert.deepEqual((await local.query('SELECT target,state,reason FROM v2.queue WHERE order_id=$1',[result.id])).rows,
      [{target:'onec',state:'queued',reason:null}]);
    assert.equal((await one('SELECT price FROM products WHERE id=31')).price,0);
    assert.equal((await one('SELECT count(*)::int n FROM orders')).n,2);
    ctx.key=randomUUID();ctx.record.details.onec_manager_id=6;
    await error(()=>save(ctx),/менеджера/);
    ctx.session=session(lead);
    assert.equal((await save(ctx)).duplicate,false);
    ctx.key=randomUUID();ctx.record.details.managerRevision=2;
    await error(()=>save(ctx),/менеджера/);
  });
  await t.test('Выбранный сотрудник сохраняет обычные полномочия по заказу, автором остаётся администратор',async()=>{
    const ctx=order(true),acting=employee=>access.orderScope({...switched(employee.role),employee});
    ctx.session=acting(manager);
    const {id}=await save(ctx);
    assert.ok((await save(ctx)).duplicate);
    assert.deepEqual(await one('SELECT actor_id,actor_role,acting,details->>\'onec_manager_id\' AS manager FROM v2.orders WHERE id=$1',[id]),
      {actor_id:1,actor_role:'manager',acting:true,manager:'2'});
    const another=await login(6);
    ctx.session=acting(another);
    await error(()=>save(ctx),/другого заказа/);
    ctx.key=randomUUID();
    await error(()=>save(ctx),/менеджера/);
    ctx.session=acting({...manager,staffEpoch:'9'});
    await error(()=>save(ctx),/учётной/);
    ctx.session=acting(lead);
    assert.equal((await save(ctx)).duplicate,false);
  });
  await t.test('Смена роли администратором сохраняет настоящего автора. shadow.* отдельно не допускается',async()=>{
    const ctx=order(true);
    ctx.session=switched('manager');
    const r=await save(ctx);
    const saved=await one('SELECT actor_id,acting,actor_role FROM v2.orders WHERE id=$1',[r.id]);
    assert.deepEqual(saved,{actor_id:1,acting:true,actor_role:'manager'});
    delete ctx.session.admin;
    await error(()=>save(ctx),/учётной/);
    ctx.session=switched('manager');ctx.session.identity.owner.id='2';
    await error(()=>save(ctx),/учётной/);
    const buyer=order();
    buyer.session=switched('breeder');
    await error(()=>save(buyer),/покупателя/);
    buyer.session.customer={subject:'u4',role:'breeder',phone:phone(4),
      stamp:require('../history.cts').stamp({id:4,role:'breeder',epoch:0,phone:phone(4)})};
    buyer.record.details.orderWarehouse='Варшавка';
    const delegated=await save(buyer);
    const row=await one('SELECT actor_id,acting,details FROM v2.orders WHERE id=$1',[delegated.id]);
    assert.ok(row.acting);
    assert.equal(row.actor_id,1);
    assert.equal(row.details.orderWarehouse,'Варшавка');
    assert.equal(row.details.warehouseRef,warehouse);
    buyer.record.details.orderWarehouse='СПБ';
    await error(()=>save(buyer),/другого заказа/);
    buyer.record.details.orderWarehouse='Варшавка';
    buyer.key=randomUUID();buyer.session.customer.phone=phone(5);
    await error(()=>save(buyer),/покупателя/);
  });
  await t.test('Склад покупателя проверяется отдельно от пункта выдачи и адреса',async()=>{
    const ctx=order();
    ctx.record.details.orderWarehouse='Москва';
    await error(()=>save(ctx),/склад заказа/);
    ctx.record.details.orderWarehouse='СПБ';
    await error(()=>save(ctx),/пункт самовывоза/);
    Object.assign(ctx.record.details,{method:'delivery',city:'Казань',street:'Пример, 1',feeCents:null});
    await error(()=>save(ctx),/склад не связан/);
  });
  await t.test('Клиент оформляет только на себя. Подмена цены, фасовки или суммы запрещена',async()=>{
    const ctx=order();
    ctx.session=session(owner);ctx.buyer.kind=ctx.record.details.kind='owner';
    await error(()=>save(ctx),/покупателя/);
    ctx.buyer.id=5;
    assert.ok((await save(ctx)).id);
    for(const change of [
      c=>c.record.details.orderNote='я'.repeat(501),
      c=>c.record.items[0].packKey='wrong',
      c=>c.record.items[0].manual=true,
      c=>c.record.items[0].qty++,
      c=>c.record.total++,
      c=>c.record.details.pickup_location.address='Другой адрес',
      c=>c.record.details.point='shadow-pickup',
      c=>c.record.points_used=10,
      c=>c.record.draft=true,
      c=>c.record.items[0].discount=100,
      c=>c.packages[1].cents++
    ]){
      const invalid=structuredClone(order());
      change(invalid);
      await error(()=>save(invalid),/./);
    }
  });
  await t.test('Неизвестная стоимость доставки сохраняется для согласования, банк не запускается',async()=>{
    const ctx=order();
    Object.assign(ctx.record.details,{method:'delivery',city:'Казань',street:'Улица 5',feeCents:null});
    const {id}=await save(ctx);
    assert.equal((await one('SELECT fee_cents FROM v2.orders WHERE id=$1',[id])).fee_cents,null);
    assert.deepEqual((await local.query('SELECT target,state,reason FROM v2.queue WHERE order_id=$1 ORDER BY target',[id])).rows,
      [{target:'bank',state:'held',reason:'awaiting_reconciliation'},{target:'onec',state:'held',reason:'manager_confirmation'}]);
    const desk=order(true);
    Object.assign(desk.record.details,{method:'delivery',city:'Казань',street:'Улица 5',feeCents:null});
    const placed=await save(desk);
    assert.deepEqual(await one("SELECT state,reason FROM v2.queue WHERE order_id=$1 AND target='onec'",[placed.id]),
      {state:'held',reason:'delivery_review'});
  });
  await t.test('Дата вне расписания требует согласования даже при бесплатной доставке',async()=>{
    const zone={id:'kzn',active:true,name:'Казань',warehouse:'Москва',include:['Казань'],
      min:0,price:0,freeFrom:0,days:[1,4]};
    await local.query("INSERT INTO settings(key,value) VALUES('delivery_zones',$1)",[JSON.stringify({enabled:true,zones:[zone]})]);
    const ctx=order();
    const date=require('../../src/delivery/runs').moscowDay(45);
    Object.assign(ctx.record.details,{method:'delivery',city:'Казань',street:'Мира, 1',orderWarehouse:'Варшавка',date});
    const {id}=await save(ctx);
    const stored=await one('SELECT details FROM v2.orders WHERE id=$1',[id]);
    assert.equal(stored.details.requestedDate,true);
    assert.equal(stored.details.date,date);
    assert.deepEqual(await one("SELECT state,reason FROM v2.queue WHERE order_id=$1 AND target='onec'",[id]),
      {state:'held',reason:'manager_confirmation'});
    await local.query("DELETE FROM settings WHERE key='delivery_zones'");
  });
  await t.test('Повторный покупатель без регистрации. Только сотрудник, повторная проверка при изменении и повторе',async()=>{
    await require('../v2Bank.cts').install(db);
    await require('../v2Onec.cts').install(db);
    const changes=require('../v2Changes.cts');
    const c={id:31,phone:phone(31),name:'Покупатель 31',disposition:'customer'};
    await local.query('INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES($1,$2,$3,$4)',
      [c.id,c.phone,c.name,c.disposition]);
    const entry={origin:'archive',sale:true,order:{num:'00УТ-019467',primary:c.phone}};
    const index={contacts:new Map([[c.phone,c]]),cards:new Map(),forUser:()=>[],visible:[entry]};
    let current=index;
    const ctx=order(true);
    ctx.record.buyerSubject='c31';
    ctx.buyer={id:null,contactId:c.id,kind:'breeder',name:c.name,phone:c.phone};
    ctx.archiveService={current:()=>current};
    const {key,buyer,session,archiveService}=ctx;
    for(const invalid of [{channel:'shop',session:order().session},{archiveService:null},
      {buyer:{...buyer,contactId:32}},{buyer:{...buyer,phone:phone(4)}},
      {record:{...ctx.record,buyerSubject:'u31'}}]){
      await error(()=>save({...ctx,...invalid}),/покупателя/);
    }
    await local.query('INSERT INTO verified_phones(uid,phone) VALUES (4,$1)',[c.phone]);
    await error(()=>save(ctx),/покупателя/);
    await local.query('DELETE FROM verified_phones WHERE uid=4 AND phone=$1',[c.phone]);
    current={...index,visible:[{...entry,sale:false}]};
    await error(()=>save(ctx),/покупателя/);
    current=index;
    const {id,total_cents}=await save(ctx);
    assert.equal(total_cents,4008500);
    assert.equal((await save(ctx)).duplicate,true);
    const row=await one('SELECT user_id,details FROM v2.orders WHERE id=$1',[id]);
    assert.equal(row.user_id,null);
    assert.equal(row.details.buyerSubject,'c31');
    assert.equal(row.details.buyer_phone,c.phone);
    assert.equal((await one('SELECT count(*)::int n FROM users')).n,6);
    for(const field of ["channel='shop'","actor_role='breeder'","details=details-'buyerSubject'",
      "details=details-'buyer_phone'","details=jsonb_set(details,'{buyerSubject}','\"u31\"')"]){
      await assert.rejects(local.query('UPDATE v2.orders SET '+field+' WHERE id=$1',[id]),/orders_staff_contact/);
    }
    const update=patch=>changes.save(db,{key,session,archiveService,...patch},env);
    const payment={payment:'online',version:1};
    current={...index,visible:[{...entry,needsReview:true}]};
    await error(()=>save(ctx),/покупателя/);
    await error(()=>update(payment),/покупателя/);
    current=index;
    await update(payment);
    const edit={buyer,packages,version:2,record:{...ctx.record,id:key,total:40080,
      items:[{...ctx.record.items[0],unit:801600,cash:4008000,price:8016}],
      details:{...ctx.record.details,payment:'online'}}};
    await update(edit);
    assert.equal(Number((await one('SELECT total_cents FROM v2.orders WHERE id=$1',[id])).total_cents),4008000);
    await local.query(`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
      VALUES(39,$1,'!',$2,'','','breeder')`,[c.phone,c.name]);
    await local.query(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,
        breeds,pet,email,status,subject,match_subject,reviewer,decided_at)
      SELECT gen_random_uuid(),id,epoch,'signup/'||id||'/'||epoch,phone,name,city,kennel,kind,
        '','','','approved','u39','c31','desk_account',now() FROM v2.client_accounts WHERE id=39`);
    const converted=await changes.load(db,session,key,env);
    assert.equal(converted.buyerId,39);
    assert.equal(converted.record.buyerSubject,'u39');
    await error(()=>update({...edit,version:3}),/покупателя/);
    await update({payment:'qr_cash',version:3});
    const restored=await one('SELECT user_id, details FROM v2.orders WHERE id=$1',[id]);
    assert.equal(restored.user_id,null);
    assert.equal(restored.details.buyerSubject,'c31');
    await local.query('UPDATE archive_contacts SET phone=$1 WHERE id=31',[phone(32)]);
    await error(()=>save(ctx),/покупателя/);
    await error(()=>update({...edit,version:4}),/покупателя/);
    await error(()=>update({payment:'online',version:4}),/покупателя/);
  });
  await t.test('Сотрудник может изменить только название адреса без записи его значения в журнал',async()=>{
    const ctx=order(true);
    Object.assign(ctx.record.details,{method:'delivery',city:'Казань',street:'Улица 5',addr_label:'Квартира'});
    const {id}=await save(ctx);
    const details=async()=> (await one('SELECT details FROM v2.orders WHERE id=$1',[id])).details;
    assert.equal((await details()).addr_label,'Квартира');
    const changes=require('../v2Changes.cts');
    const {key,session,buyer}=ctx;
    const record={...ctx.record,id:key,details:{...ctx.record.details,addr_label:'Мастерская'}};
    await changes.save(db,{key,session,buyer,packages,record,version:1},env);
    assert.equal((await details()).addr_label,'Мастерская');
    const {label}=await one('SELECT label FROM v2.order_changes WHERE order_id=$1',[id]);
    assert.equal(label,'Название адреса · изменено');
  });
  await t.test('Главный сохраняет права автора при выборе другого менеджера 1С. Клиент видит только данные заказа',async()=>{
    const ctx=order(true),{key,buyer}=ctx;
    const changes=require('../v2Changes.cts');
    ctx.session=access.orderScope({...switched('lead'),employee:lead});
    Object.assign(ctx.record.details,{deskEmployee:6,method:'delivery',city:'Казань',street:'Улица 5'});
    const {id}=await save(ctx);
    const load=who=>changes.load(db,who,key,env);
    assert.equal((await load(ctx.session)).canEdit,true);
    assert.equal((await load(session(manager))).canEdit,true);
    assert.equal(await load(session(await login(6))),null);
    const record={...ctx.record,id:key,details:{...ctx.record.details,addr_label:'Офис'}};
    await changes.save(db,{key,session:ctx.session,buyer,packages,record,version:1},env);
    assert.equal((await load(session(lead))).canEdit,true);
    assert.equal(await load(session(await login(6))),null);
    assert.deepEqual(await one(`SELECT o.actor_id,c.actor_id AS editor,o.details->>'deskEmployee' AS employee
      FROM v2.orders o JOIN v2.order_changes c ON c.order_id=o.id WHERE o.id=$1`,[id]),{actor_id:1,editor:1,employee:'3'});
    const receipt=await require('../v2Receipts.cts').receipt(db,session(client),key,env);
    assert.doesNotMatch(JSON.stringify(receipt),/deskEmployee|Покупатель [123]|actor_id|Комментарий к \{номер\}/);
  });
  await t.test('Первый заказ и кабинет создаются вместе. Откат не меняет справочник, повтор сохраняет роль и номер',async()=>{
    const ctx=order(true),published=[];
    const buyer={fresh:true,id:null,kind:'owner',phone:phone(80),name:'Новый владелец'};
    ctx.buyer=buyer;
    Object.assign(ctx.record,{buyerSubject:'new',buyer:buyer.name});
    Object.assign(ctx.record.details,{kind:buyer.kind,buyer_phone:buyer.phone});
    ctx.archiveService={current:()=>null,clientAdded:()=>assert.fail('Кабинет должен быть доступен сразу'),
      applicationApproved:decision=>{
        assert.equal(queries.at(-1),'COMMIT');
        published.push(decision);
      }};
    const failing={query(sql,values){
      if(sql.includes('INSERT INTO v2.queue'))throw Error('simulated');
      return db.query(sql,values);
    }};
    await assert.rejects(submit(failing,ctx,env),/simulated/);
    assert.deepEqual(published,[]);
    for(const table of ['desk_clients','client_accounts','client_applications'])
      assert.equal(await one('SELECT 1 FROM v2.'+table+' WHERE phone=$1',[buyer.phone]),undefined);
    const {id}=await save(ctx);
    const {user_id:uid,details}=await one('SELECT user_id,details FROM v2.orders WHERE id=$1',[id]);
    assert.equal(details.buyerSubject,'u'+uid);
    assert.equal(published[0].user_id,uid);
    assert.equal(published[0].kind,buyer.kind);
    assert.equal(published[0].verified_at,null);
    assert.equal((await save(ctx)).duplicate,true);
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.client_applications WHERE user_id=$1',[uid])).n,1);
    assert.equal((await access.validateBuyer(db,uid,buyer.kind)).phone,buyer.phone);
    assert.equal(await access.validateBuyer(db,uid,'breeder'),null);
  });
  await t.test('Перезапуск не сбрасывает счётчик. Просроченный heartbeat, отзыв прав и поздний импорт блокируют новые заказы',async()=>{
    const previous=(await ledger.status(db)).lastId;
    await ledger.install(db);
    assert.equal((await ledger.activate(db,activation)).lastId,previous);
    await local.query("UPDATE v2.order_consumers SET checked_at=now()-interval '91 seconds' WHERE target='bank'");
    assert.equal((await ledger.status(db)).enabled,false);
    await error(()=>save(order()),/Оформление временно недоступно\. Заказ не отправлен\./);
    await ledger.heartbeat(db,'bank',true);
    const ids=(await Promise.all([save(order()),save(order()),save(order())])).map(r=>r.id);
    assert.deepEqual(ids,[previous+1,previous+2,previous+3]);
    await local.query("UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=2");
    await error(()=>save(order(true)),/учётной/);
    await local.query("INSERT INTO orders(id,user_id,items,address,total) VALUES(101,4,'[]','',300)");
    await error(()=>save(order()),/Оформление временно недоступно\. Заказ не отправлен\./);
    await error(()=>ledger.activate(db,{...activation,finalNumber:'KM-000101'}),/номер KM/);
    assert.equal((await ledger.status(db)).lastId,previous+3);
  });
  assert.ok(queries.some(q=>q.includes('order_cutover WHERE singleton FOR UPDATE')));
});
