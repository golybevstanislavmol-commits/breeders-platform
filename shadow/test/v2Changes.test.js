'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const changes=require('../v2Changes.cts');
const {submit}=require('../v2Orders.cts');
const {create,orderScope}=require('../liveAccess.cts');

test('Журнал отражает суммы и серии без телефонов, адреса, заметок и ключей серий',()=>{
  const old={items:[{id:3,unit:1500,qty:1,sku:'A',seriesChoice:[{key:'e'.repeat(32),packs:1}]}],
    details:{method:'delivery',city:'Тула',recipientOther:true,recipientPhone:'Исключить',feeCents:10},total:15.10};
  const next={items:[{id:3,unit:1500,qty:2,sku:'A'}],details:{...old.details,flat:'Исключить',
    recipientPhone:'Исключить2',onecNotes:{order:'Исключить'}},total:30.10};
  const label=changes.changeLabel(old,next);
  assert.match(label,/1 шт.*2 шт/);
  assert.match(label,/Серии/);
  assert.match(label,/Адрес доставки/);
  assert.match(label,/Итого/);
  assert.doesNotMatch(label,/Исключить|eeeeeeeeeeee/);
  assert.equal(changes.changeLabel(old,old),'');
});

test('Смена способа обновляет служебные строки для курьера и сохраняет свободный текст',()=>{
  const instruction='Оплата: QR или наличные при получении';
  const tail='Для курьера: уточнить\r\n'+instruction;
  const order={details:{payment:'qr_cash',onecNotes:{order:instruction,delivery:instruction+'\r\nК получению: 250 ₽\r\n'+tail}}};
  const updated=changes.changePayment(order,{key:'online',label:'Оплата по ссылке',form:'Безналичная'});
  assert.match(updated.details.onecNotes.delivery,/Деньги при доставке не принимайте/);
  assert.ok(updated.details.onecNotes.delivery.endsWith(tail));
  assert.equal(updated.details.onecNotes.order,'Оплата: По ссылке');
  assert.doesNotMatch(updated.details.onecNotes.delivery,/250 ₽/);
  assert.equal(order.details.onecNotes.order,instruction);
});

test('V2 до отправки. Редактор и способ оплаты работают только в рамках исходной карточки',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
  await db.query('CREATE SCHEMA v2');
  await ledger.install(db);
  await require('../v2Bank.cts').install(db);
  await require('../v2Onec.cts').install(db);
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const phone=id=>'+7900000000'+id;
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const env={SHADOW_PHONE:phone(1),SHADOW_PICKUP_WAREHOUSES:JSON.stringify({Варшавка:randomUUID()}),
    SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_MODE:'mirror'};
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[3,'manager'],[4,'breeder']]){
    await db.query(`INSERT INTO users(id,phone,name,is_admin,role,password_hash,referral_code)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,phone(id),'Тест '+id,id===1,role,hash,'ref'+id]);
  }
  const point={point:'Варшавка',city:'Москва',address:'Тестовая 1',hours:'9–18',note:''};
  await db.query("INSERT INTO ut_managers(uid,manager_ref,label) VALUES(2,$1,'А')",[randomUUID()]);
  await db.query("INSERT INTO settings(key,value) VALUES('checkout',$1)",[JSON.stringify({
    courier:true,pickup:true,pickup_locations:[{...point,enabled:true}]})]);
  await db.query(`INSERT INTO orders(id,user_id,items,address,total,status,details)
    VALUES(100,4,'[]','',750,'new','{"kind":"breeder"}')`);
  const p={id:31,item:randomUUID(),unit:randomUUID(),variant:null,factor:1,sku:'34100028',cents:0};
  await db.query(`INSERT INTO products(id,brand,name,sku,pack,active,price,onec_ref,onec_pack,onec_units)
    VALUES(31,'Корм','Тест',$1,'17 кг',false,0,$2,$3,1)`,[p.sku,p.item,p.unit]);
  const auth=create(env,{read:fn=>fn(db)});
  const scope=async id=>{
    const identity=await auth.login(phone(id),password);
    return orderScope({role:identity.role,identity},{id,phone:phone(id),role:identity.role,epoch:0});
  };
  const session=await scope(2),another=await scope(3),client=await scope(4);
  await ledger.heartbeat(db,'onec',true);
  await ledger.heartbeat(db,'bank',true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:'KM-000100'});
  const buyer={id:4,kind:'breeder',name:'Тест 4',phone:phone(4)};
  const key=randomUUID(),packages=[p];
  const initial={session,channel:'desk',key,buyer,packages,record:{
    buyerSubject:'u4',total:16034,details:{version:2,kind:'breeder',method:'pickup',
      point:point.point,pickup_location:point,payment:'qr_cash',feeCents:0,orderWarehouse:point.point,
      onec_manager_id:2,managerRevision:1,onecNotes:{order:'Исключить'}},
    items:[{id:p.id,qty:2,sku:p.sku,pack:'17 кг',packKey:[p.item,null,p.unit,1].join('/'),unit:801700,
      manual:true,manualPrice:true,base_price:0,shortage:1,seriesChoice:[{key:'e'.repeat(32),packs:1}]}]}};
  const {id,number}=await submit(db,initial,env);
  const load=(s=session)=>changes.load(db,s,key,env);
  const save=params=>changes.save(db,{session,key,...params},env);
  const denied=params=>assert.rejects(save(params),{public:true});
  const bank=()=>one("SELECT state,reason,attempts FROM v2.queue WHERE order_id=$1 AND target='bank'",id);
  const pending=async id=>assert.deepEqual(await one("SELECT state,reason,attempts FROM v2.queue WHERE order_id=$1 AND target='onec'",id),
    {state:'held',reason:'manager_confirmation',attempts:0});
  const first=await load();
  assert.equal(first.canRepeat,true);
  assert.equal(first.canEdit,true);
  assert.equal(first.canPay,true);
  assert.equal(first.due,1603400);
  assert.equal(first.record.items[0].shortage,1);
  assert.equal(first.record.items[0].seriesChoice[0].packs,1);
  assert.equal(first.record.items[0].base_price,0);
  await t.test('При входе за менеджера доступны те же действия по его заказу',async()=>{
    const admin={id:'1',epoch:'0',role:'admin'},role='manager';
    const acting=employee=>orderScope({role,admin,employee,identity:{role,id:'acting.manager',owner:admin}});
    const own=acting(session.identity);
    assert.deepEqual(await load(own),first);
    assert.equal(await load(acting(another.identity)),null);
    assert.equal(await load(acting({...session.identity,staffEpoch:'8'})),null);
    await denied({session:acting(another.identity),version:1,payment:'online'});
  });
  await t.test('Нет разрешения у покупателя, постороннего менеджера и фиктивной роли',async()=>{
    for(const s of [null,another,client,{role:'manager',identity:{id:'shadow.manager',role:'manager'}}]){
      assert.equal(await load(s),null);
      await denied({session:s,version:1,payment:'online'});
    }
  });
  await t.test('Одна карточка сотрудника выводит действия единожды, покупатель не видит редактор',async()=>{
    const card=async who=>(await require('../v2Receipts.cts').receipt(db,who,key,env,'csrf',null,null,true)).rendered;
    const staff=await card(session);
    for(const action of ['Изменить заказ','Изменить оплату','Повторить заказ'])assert.equal(staff.split(action).length,2);
    assert.ok(staff.includes('?edit=v2-'+key));
    assert.ok(staff.includes('?repeat=v2-'+key));
    assert.doesNotMatch(await card(client),/Изменить заказ|Изменить оплату|История изменений|payment-method/);
  });
  await t.test('Повтор через v2-UUID. Общая история, права клиента, актуальные цены и неизменность исходного заказа',async()=>{
    const repeats=require('../deskRepeat.cts');
    const before=await one('SELECT * FROM v2.orders WHERE id=$1',id);
    const product={id:p.id,sku:p.sku,name:'Тест',brand:'Корм',pack:'17 кг',cents:750000,active:true,linked:true,
      onec_ref:p.item,onec_pack:p.unit,onec_units:p.factor};
    const snapshot=require('../catalog.cts').build({expected:1,rows:[product],source:'test',readOnly:true},'test',Date.now());
    const card={...buyer,role:'breeder',subject:'u4'};
    const index=require('../history.cts').compile({orders:[],managers:[],contacts:[],customers:[card]},
      {profiles:new Map(),currentOrders:()=>[]});
    const ctx={session,orderAccess:session,id:'v2-'+key,key:'u4',snapshot,archiveService:{current:()=>index},
      desk:{stocks:async()=>new Map(),buyers:{client:async()=>card}},
      orders:{loadChange:(who,uuid)=>changes.load(db,who,uuid,env,false),
        staffHistory:(who,index)=>require('../v2Receipts.cts').staffHistory(db,who,index,env)}};
    const run=params=>repeats.load({...ctx,...params});
    const list=()=>repeats.history({},ctx.desk,'u4',ctx.archiveService,ctx);
    const state=await ctx.orders.loadChange(session,key);
    assert.ok(state.canRepeat&&!state.canEdit&&!state.canPay);
    const copy=await run();
    assert.equal(copy.client.subject,'u4');
    assert.equal(copy.repeat.label,'№ 101');
    assert.equal(copy.repeat.href,'/v2/orders/'+key);
    assert.equal(copy.repeat.id,'v2-'+key);
    const [line]=copy.repeat.lines;
    assert.equal(line.p.id,p.id);
    assert.equal(line.p.price,7500);
    assert.equal(line.qty,2);
    assert.doesNotMatch(JSON.stringify(copy.repeat),/Исключить|seriesChoice|customPrice|onecNotes|manualPrice":true/);
    for(const patch of [{session:client},{orderAccess:client},{orderAccess:null},{orderAccess:another},
      {key:'u9'},{id:'v2-'+randomUUID()},{id:'v2-101'},{id:'v2-'+key+'?'},{id:'v101'}])
      assert.equal(await run(patch),null);
    card.phone=phone(3);
    assert.equal(await run(),null);
    card.phone=phone(4);
    card.stopped=true;
    assert.equal(await run(),null);
    card.stopped=false;
    assert.equal((await list())[0].ref,'v2-'+key);
    await db.query("UPDATE v2.orders SET status='delivered' WHERE id=$1",[id]);
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,ref,number,stage)
      SELECT id,number,request_hash,$2,'00УТ-000123','done' FROM v2.orders WHERE id=$1`,[id,randomUUID()]);
    const delivered=await load();
    assert.ok(delivered.canRepeat&&!delivered.canEdit&&!delivered.canPay);
    const completed=await run();
    assert.equal(completed.repeat.label,'№ 101 — 123');
    assert.equal((await list())[0].label,completed.repeat.label);
    const receipt=await require('../v2Receipts.cts').receipt(db,session,key,env,'csrf',null,null,true);
    assert.match(receipt.rendered,/<h1[^>]*>Заказ № 101 — 123<\/h1>/);
    assert.doesNotMatch(receipt.rendered,/Изменить заказ|Изменить оплату/);
    assert.ok(receipt.rendered.includes('?repeat=v2-'+key));
    assert.equal(index.visible.length,0);
    await db.query('DELETE FROM v2.onec_documents WHERE order_id=$1',[id]);
    await db.query("UPDATE v2.orders SET status='new' WHERE id=$1",[id]);
    await db.query('ALTER TABLE v2.onec_documents RENAME TO no_documents');
    try{
      const legacy=await load();
      assert.ok(legacy.canRepeat&&!legacy.canPay&&!legacy.canEdit);
      assert.equal((await run()).repeat.label,'№ 101');
    }finally{
      await db.query('ALTER TABLE v2.no_documents RENAME TO onec_documents');
    }
    assert.deepEqual(await one('SELECT * FROM v2.orders WHERE id=$1',id),before);
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.orders')).n,1);
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.order_changes')).n,0);
  });
  await t.test('Параллельные правки, история и неизменность номера, исходной формы и менеджера',async()=>{
    const params={version:1,buyer,packages,record:structuredClone(first.record)};
    const {items,details}=params.record;
    items[0].qty=3;items[0].shortage=2;
    params.record.total=24051;
    await denied({...params,buyer:{...buyer,id:3}});
    details.onec_manager_id=3;
    await denied(params);
    details.onec_manager_id=2;
    details.payment='online';
    await denied(params);
    details.payment='qr_cash';
    const [edit,rejected]=await Promise.allSettled([save(params),save({version:1,payment:'online'})]);
    assert.deepEqual(edit.value,{id,number});
    assert.equal(rejected.status,'rejected');
    assert.equal(await bank(),undefined);
    const updated=await load();
    assert.equal(updated.version,2);
    assert.equal(updated.record.total,24051);
    assert.equal(updated.history[0].actor,'Тест 2');
    assert.match(updated.history[0].label,/2 шт.*3 шт/);
    assert.doesNotMatch(updated.history[0].label,/Исключить/);
    const replay=await submit(db,initial,env);
    assert.ok(replay.duplicate);
    assert.equal(replay.id,id);
    assert.equal(replay.total_cents,2405100);
    assert.equal((await ledger.status(db)).lastId,id);
  });
  await t.test('В очередь банка входит только ожидание. До первого запуска можно сменить способ',async()=>{
    await denied({version:2,payment:'cash'});
    await denied({version:2,payment:'online',record:first.record});
    await save({version:2,payment:'online'});
    const next=await load();
    assert.equal(next.record.details.payment,'online');
    assert.equal(next.due,2405100);
    assert.equal(next.history.length,2);
    assert.match(next.history[0].label,/Оплата.*QR.*ссылке/);
    assert.deepEqual(await bank(),{state:'held',reason:'awaiting_reconciliation',attempts:0});
    await db.query("UPDATE v2.queue SET attempts=1 WHERE order_id=$1 AND target='bank'",[id]);
    assert.equal((await load()).canEdit,false);
    await denied({version:3,payment:'qr_cash'});
    await db.query("UPDATE v2.queue SET attempts=0 WHERE order_id=$1 AND target='bank'",[id]);
    await save({version:3,payment:'qr_cash'});
    assert.equal(await bank(),undefined);
  });
  await t.test('Покупательский заказ доступен для смены оплаты только сотруднику с правом на этот заказ',async()=>{
    const owner={id:'1',epoch:'0'},admin={...owner,role:'admin'};
    const role='breeder',card={role,id:4,phone:phone(4),epoch:0};
    const customer={role,subject:'u4',phone:card.phone,stamp:require('../history.cts').stamp(card)};
    const acting=orderScope({role,admin,customer,identity:{role,id:'acting.breeder',owner}},card);
    const staff=orderScope({role:'admin',identity:admin});
    const order=structuredClone(initial);
    order.session=acting;
    order.key=randomUUID();
    order.channel='shop';
    await db.query('UPDATE products SET active=true,price=8017 WHERE id=31');
    order.packages[0].cents=801700;
    const line=order.record.items[0];
    for(const k of ['seriesChoice','manual','manualPrice','base_price','shortage'])delete line[k];
    const accepted=await submit(db,order,env);
    const command={key:order.key,version:1,payment:'online'};
    await pending(accepted.id);
    await denied(command);
    await denied({...command,session:acting});
    const model=await changes.load(db,staff,order.key,env);
    assert.equal(model.canPay,true);
    assert.equal(model.canEdit,true);
    assert.equal((await save({...command,session:staff})).id,accepted.id);
    const current=await one('SELECT channel,details FROM v2.orders WHERE id=$1',accepted.id);
    assert.equal(current.channel,'shop');
    assert.equal(current.details.payment,'online');
    await pending(accepted.id);
    assert.deepEqual(await one("SELECT state,reason FROM v2.queue WHERE order_id=$1 AND target='bank'",accepted.id),
      {state:'held',reason:'awaiting_reconciliation'});
    await save({...command,session:staff,version:2,payment:'qr_cash'});
    await pending(accepted.id);
    assert.equal(await one("SELECT 1 FROM v2.queue WHERE order_id=$1 AND target='bank'",accepted.id),undefined);
    assert.equal(await changes.load(db,client,order.key,env),null);
  });
  await t.test('Личный заказ из магазина. Смену ответственного проверяем при сохранении и сохраняем автора',async()=>{
    const order=structuredClone(initial);
    order.record.details.orderNote='Запакуйте отдельно';
    order.session=client;
    order.channel='shop';
    order.key=randomUUID();
    order.packages[0].cents=801700;
    const item=order.record.items[0];
    for(const k of ['seriesChoice','manual','manualPrice','base_price','shortage'])delete item[k];
    const accepted=await submit(db,order,env);
    const get=s=>changes.load(db,s,order.key,env);
    assert.equal(await get(session),null);
    const assign=async uid=>db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES('u4',$1,'contact','')",[uid]);
    await assign(2);
    const model=await get(session);
    assert.equal(model.canEdit,true);
    assert.equal(model.canPay,true);
    assert.equal(await get(another),null);
    const record=structuredClone(order.record);
    record.details.orderNote='Не заменять исходный комментарий';
    record.id=order.key;
    record.total=8017;
    record.items[0].qty=1;
    const params={key:order.key,record,buyer,version:1,packages:order.packages};
    await assign(3);
    await denied(params);
    await assign(2);
    assert.deepEqual(await save(params),{id:accepted.id,number:accepted.number});
    const stored=await one('SELECT * FROM v2.orders WHERE id=$1',accepted.id);
    assert.equal(stored.actor_id,4);
    assert.equal(stored.channel,'shop');
    assert.equal(stored.details.onec_manager_id,2);
    assert.equal(stored.details.deskEditor,2);
    assert.equal(stored.details.orderNote,order.record.details.orderNote);
    assert.equal(Number(stored.total_cents),801700);
    await pending(accepted.id);
    assert.equal((await get(session)).version,2);
    assert.equal(await get(client),null);
    const view=await require('../v2Receipts.cts').receipt(db,client,order.key,env,'token',null,null,true);
    assert.ok(view.rendered.includes('Заказ № '+accepted.id));
    assert.doesNotMatch(view.rendered,/Исключить|deskEditor|Изменить заказ|Изменить оплату/);
    // Initial review, an unresolved delivery, then fully resolved pickup.
    // The order is not released by a valid delivery method or a retry.
    const delivery=structuredClone(record);
    Object.assign(delivery.details,{method:'delivery',city:'Казань',street:'Улица 5',feeCents:null});
    await save({...params,record:delivery,version:2});
    await pending(accepted.id);
    await save({...params,version:3});
    await pending(accepted.id);
    assert.ok((await submit(db,order,env)).duplicate);
    await pending(accepted.id);
    // A previously released order retains the ordinary delivery checks.
    await db.query("UPDATE v2.queue SET state='queued',reason=NULL WHERE target='onec' AND order_id=$1",[accepted.id]);
    await save({...params,record:delivery,version:4});
    assert.deepEqual(await one("SELECT state,reason FROM v2.queue WHERE order_id=$1 AND target='onec'",accepted.id),
      {state:'held',reason:'delivery_review'});
    await save({...params,version:5});
    assert.deepEqual(await one("SELECT state,reason FROM v2.queue WHERE order_id=$1 AND target='onec'",accepted.id),
      {state:'queued',reason:null});
  });
  await t.test('QR после передачи в 1С. Задание правки хранится на исходной очереди 1С',async()=>{
    const order=structuredClone(initial);
    order.key=randomUUID();
    order.packages[0].cents=801700;
    for(const k of ['seriesChoice','manual','manualPrice','base_price','shortage'])delete order.record.items[0][k];
    const {id}=await submit(db,order,env);
    await db.query("UPDATE v2.orders SET status='warehouse' WHERE id=$1",[id]);
    await db.query("UPDATE v2.queue SET state='done',attempts=1,warehouse_clear=false WHERE order_id=$1",[id]);
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,ref,invoice_ref,number,stage)
      SELECT id,number,request_hash,$2,$3,'00УТ-000188','done' FROM v2.orders WHERE id=$1`,[id,randomUUID(),randomUUID()]);
    const state=()=>changes.load(db,session,order.key,env);
    const model=await state();
    assert.ok(model.linked&&!model.canEdit);
    const record=structuredClone(model.record);
    record.items[0].qty=3;record.items[0].shortage=2;record.total=24051;
    const params={key:order.key,linked:true,version:1,buyer,record,packages:order.packages};
    await denied(params);
    await db.query("UPDATE v2.queue SET warehouse_clear=true WHERE order_id=$1",[id]);
    assert.ok((await state()).canEdit);
    await save(params);
    await denied(params);
    const jobs=await db.query('SELECT target,edit_request FROM v2.queue WHERE order_id=$1',[id]);
    assert.equal(jobs.rows.length,1);
    assert.equal(jobs.rows[0].target,'onec');
    assert.equal(jobs.rows[0].edit_request.stage,'queued');
  });
  await t.test('После проведения меняется только состав по заявке. Отбор и параллельная правка блокируют отправку',async()=>{
    const order=structuredClone(initial);
    order.key=randomUUID();
    order.record.details.payment='online';
    order.packages[0].cents=801700;
    const line=order.record.items[0];
    for(const k of ['seriesChoice','manual','manualPrice','base_price','shortage'])delete line[k];
    const accepted=await submit(db,order,env);
    const oid=accepted.id;
    const state=()=>changes.load(db,session,order.key,env);
    const stored=()=>one('SELECT * FROM v2.orders WHERE id=$1',oid);
    const job=()=>one("SELECT * FROM v2.queue WHERE target='bank' AND order_id=$1",oid);
    const patch=(table,expr)=>db.query('UPDATE v2.queue SET '+expr+' WHERE target=$1 AND order_id=$2',[table,oid]);
    const status=value=>db.query('UPDATE v2.orders SET status=$2 WHERE id=$1',[oid,value]);
    await status('confirmed');
    await patch('onec',"state='done',attempts=1");
    assert.equal((await state()).canEdit,false);
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,ref,invoice_ref,number,stage)
      SELECT id,number,request_hash,$2,$3,'00УТ-000125','done' FROM v2.orders WHERE id=$1`,[oid,randomUUID(),randomUUID()]);
    const model=await state();
    assert.ok(model.linked&&model.canEdit&&!model.canPay&&model.orderId===oid);
    const record=structuredClone(model.record);
    record.items[0].qty=1;
    record.total=8017;
    const params={key:order.key,linked:true,version:1,buyer,record,packages:order.packages};
    await denied({...params,session:another});
    await denied({...params,session:client});
    // The held, never registered attempt is actionable without a bank row.
    await save(params);
    assert.equal((await job()).edit_request.stage,'queued');
    await patch('bank',`state='done',reason='bank_paid',attempts=1,revision_due_at=NULL,
      edit_request=NULL,payment_snapshot='{"source":"bank"}'::jsonb`);
    const unavailable=async()=>{
      const model=await state();
      assert.ok(!model.canEdit&&!model.linked&&!model.canPay);
      assert.equal(model.block,'payment_reconciliation');
      assert.match(model.reason,/сверка оплаты/);
      await denied(params);
      assert.equal((await job()).edit_request,null);
    };
    await unavailable();
    await db.query(`INSERT INTO v2.bank_payments(order_id,bank_number,bank_id,state,order_hash,terminal_hash,
      document_ref,document_number,document_version,invoice_ref,total_cents,credit_cents,amount_cents,
      page_hash,callback_hash,expires_at,verified_at,request_hash)
      SELECT id,'LL2-'||number||'-1234567890abcdef',$2,'review','order','terminal',
        $3,'UT-125','1',$4,total_cents,0,total_cents,'page','callback',now(),now(),request_hash
        FROM v2.orders WHERE id=$1`,[oid,randomUUID(),randomUUID(),randomUUID()]);
    await unavailable();
    const setBank=async(state,observed)=>{
      await db.query('UPDATE v2.bank_payments SET state=$2 WHERE order_id=$1',[oid,state]);
      await db.query("UPDATE v2.queue SET bank_observation=$2::jsonb WHERE order_id=$1 AND target='bank'",[oid,JSON.stringify({state:observed})]);
    };
    await setBank('expired','declined');
    await unavailable();
    await setBank('expired','expired');
    assert.equal((await state()).canEdit,true);
    await setBank('pending','held');
    await unavailable();
    await setBank('paid','paid');
    assert.equal((await state()).canEdit,true);
    await denied({...params,version:2});
    await denied({...params,linked:false});
    await denied({...params,record:model.record});
    await denied({...params,payment:'qr_cash'});
    for(const change of [{onecNotes:{order:'Не менять'}},{point:'Новое место'},{orderWarehouse:'СПБ'},
      {payment:'qr_cash'},{kennel:'Изменён'},{recipientOther:true,recipientName:'Другой',recipientPhone:phone(2)}])
      await denied({...params,record:{...record,details:{...record.details,...change}}});
    for(const statusName of ['warehouse','to_ship','prepared']){
      await status(statusName);
      const blocked=await state();
      assert.ok(blocked.linked&&!blocked.canEdit);
      await denied(params);
    }
    await patch('onec','warehouse_clear=true');
    await status('shipped');
    await denied(params);
    await status('prepared');
    assert.equal((await state()).canEdit,true);
    await patch('onec','warehouse_clear=false');
    await denied(params);
    await patch('onec','warehouse_clear=true');
    await patch('bank','revision_due_at=now()');
    await denied(params);
    await patch('bank',"reason='bank_repricing'");
    const before=await stored();
    const attempts=await Promise.allSettled([save(params),save(params)]);
    assert.deepEqual(attempts.map(p=>p.status),['fulfilled','rejected']);
    const posted=await job();
    assert.equal(posted.state,'done');
    assert.equal(posted.reason,'bank_repricing');
    assert.ok(posted.revision_due_at);
    assert.equal(posted.edit_request.stage,'queued');
    assert.equal(posted.edit_request.before,before.request_hash);
    assert.equal(posted.edit_request.total,801700);
    assert.equal(posted.edit_request.goods,801700);
    assert.equal(posted.edit_request.items[0].qty,1);
    assert.deepEqual(posted.edit_request.author,{id:2,name:'Тест 2',role:'manager',acting:false});
    assert.equal(posted.edit_request.details,undefined);
    assert.equal((await state()).canEdit,false);
    await patch('bank',`edit_request='{"stage":"review"}'::jsonb,revision_due_at=NULL`);
    await denied(params);
    await patch('bank',`edit_request='{"stage":"rejected"}'::jsonb`);
    assert.equal((await state()).canEdit,true);
    await save(params);
    assert.deepEqual(await stored(),before);
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.order_changes WHERE order_id=$1',oid)).n,0);
  });
  await t.test('Сборка, запуск очереди, внешний документ и отзыв доступа блокируют старую форму',async()=>{
    const command={version:4,payment:'online'};
    await db.query("UPDATE v2.orders SET status='warehouse' WHERE id=$1",[id]);
    await denied(command);
    await db.query("UPDATE v2.orders SET status='new' WHERE id=$1",[id]);
    await db.query("UPDATE v2.queue SET attempts=1,state='processing' WHERE order_id=$1",[id]);
    await denied(command);
    await db.query("UPDATE v2.queue SET attempts=0,state='queued' WHERE order_id=$1",[id]);
    await db.query(`INSERT INTO v2.onec_documents(order_id,external,request_hash,stage)
      SELECT id,number,request_hash,'checking' FROM v2.orders WHERE id=$1`,[id]);
    await denied(command);
    await db.query("DELETE FROM v2.onec_documents WHERE order_id=$1",[id]);
    await db.query("UPDATE users SET access_epoch=access_epoch+1 WHERE id=2");
    assert.equal(await load(),null);
    await denied(command);
    assert.equal((await one('SELECT count(*)::int AS n FROM v2.order_changes WHERE order_id=$1',id)).n,3);
    assert.equal(await bank(),undefined);
  });
});
