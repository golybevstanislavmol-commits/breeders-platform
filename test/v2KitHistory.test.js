'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {fixture,member,staff,admin}=require('./v2KitFixture');
const {moscowDay}=require('../src/delivery/runs');
const path=staff+'/history';

test('C08 · фактическая выдача прежнего набора только по проверенному документу',async t=>{
  const {buyer,manager,other,root,owner,account,one,add,ask,confirm}=await fixture(t);
  const outsider=await account('breeder','breeder');
  const old=async (breed,order=null,who=buyer.id)=>(await one(`INSERT INTO litters
     (user_id,breed,puppies,birth_date,handover_date,status,order_id)
     VALUES($1,$2,3,$3,$4,'confirmed',$5) RETURNING id`,who,breed,moscowDay(-90),moscowDay(-20),order)).id;
  const {id:order}=await one(`INSERT INTO orders (user_id,items,address,total,status) VALUES
    ($1,'[]','Тест',100,'delivered') RETURNING id`,buyer.id);
  const first=await old('Первый помёт',order),second=await old('Другой помёт'),duplicate=await old('Тот же заказ',order);
  const hidden=await old('Чужой помёт',null,outsider.id);
  const third=await old('Поздний перенос');
  const version=(html,id)=>html.match(new RegExp('name="litter" value="'+id+'"\\s*>\\s*<input type="hidden" name="version" value="([^"]+)"'))?.[1];
  const page=await manager.visit(path);
  const request=id=>({litter:id,version:version(page,id),qty:2,handed:moscowDay(-2),document:'АКТ-150',checked:1,evidence:'warehouse'});
  const form=request(first);
  const before=await buyer.visit(member);
  assert.match(before,/Плановая передача/);
  assert.match(before,/Выдача покупателю · неизвестно/);
  assert.match(before,/Отгрузка наборов со склада · нет подтверждения/);
  assert.doesNotMatch(before,/Чужой помёт/);
  assert.ok(form.version);
  assert.doesNotMatch(page,/Чужой помёт/);
  assert.doesNotMatch(await other.visit(path),/Первый помёт/);
  await other.visit(path,form,403);
  await manager.visit(path,{...form,litter:hidden},403);
  await buyer.visit(path,form,403);
  await owner.visit(member,null,403);
  for(const invalid of [{evidence:''},{evidence:'order'},{qty:4},{checked:0},{handed:moscowDay(1)},{handed:moscowDay(-91)},{document:'79000000000'}])
    await manager.visit(path,{...form,...invalid},422);
  const snapshot=()=>one(`SELECT (SELECT to_jsonb(o) FROM orders o WHERE id=$1) AS trade,
    (SELECT count(*) FROM kit_bookings) AS bookings,(SELECT count(*) FROM kit_shipments) AS shipments,
    (SELECT count(*) FROM points) AS legacy_points,(SELECT count(*) FROM level_lots) AS credits,
    (SELECT count(*) FROM ut_queue) AS queue`,order);
  const original=await snapshot();
  const concurrent=await Promise.all([manager.visit(path,form,null),manager.visit(path,form,null)]);
  assert.deepEqual(concurrent.sort(),[303,409]);
  await manager.visit(path,{...form,document:'АКТ-151'},409);
  await manager.visit(path,{...request(second),document:'акт / 150'},409);
  await manager.visit(path,{...request(duplicate),document:'АКТ-152'},409);
  const accountPage=await buyer.visit(member);
  assert.match(accountPage,/Выдача покупателю · по документу 2 шт/);
  assert.doesNotMatch(accountPage,/АКТ-150|Внёс сотрудник/);
  assert.doesNotMatch(await outsider.visit(member),/Первый помёт|по документу 2 шт/);
  assert.match(await root.visit(path),/Внёс сотрудник №/);
  const proof=await one('SELECT * FROM kit_legacy_records WHERE litter_id=$1',first);
  assert.equal(proof.actor,manager.id);
  assert.equal(proof.quantity,2);
  assert.equal(proof.document_digest.length,64);
  assert.equal(proof.document_number,'АКТ-150');
  assert.match(await manager.visit(path),/документ № АКТ-150/);
  assert.doesNotMatch(await other.visit(path),/АКТ-150/);
  assert.equal((await one("SELECT count(*)::int n FROM crm_events WHERE action='kit_handover'")).n,1);
  assert.equal(proof.evidence_type,'warehouse');
  await manager.visit(path,{...request(second),document:'ОТВ-310',evidence:'employee'},303);
  const report=await one('SELECT * FROM kit_legacy_records WHERE litter_id=$1',second);
  assert.equal(report.evidence_type,'employee');
  assert.equal(report.actor,manager.id);
  assert.match(await manager.visit(path),/Запись ответственного сотрудника\. Внёс сотрудник №/);
  assert.doesNotMatch(await buyer.visit(member),/ОТВ-310/);
  assert.deepEqual(await snapshot(),original);
  const site=await add();
  await assert.rejects(one('INSERT INTO kit_litters(litter_id,legacy_id) VALUES($1,$2)',site,first),e=>e.code==='23514');
  await one('INSERT INTO kit_litters(litter_id,legacy_id) VALUES($1,$2)',site,third);
  await manager.visit(path,{...request(third),document:'АКТ-198'},403);
  assert.doesNotMatch(await buyer.visit(member),/Поздний перенос/);
  const migrated=await add();
  await ask(migrated);
  await confirm(migrated);
  const {legacy_id:linked}=await one('SELECT legacy_id FROM kit_litters WHERE litter_id=$1',migrated);
  assert.equal(version(await manager.visit(path),linked),undefined);
  await manager.visit(path,{...request(second),litter:linked},403);
});

test('C08 · при довозе учитывается последняя накопительная отгрузка, вручение остаётся неизвестным',async t=>{
  const {buyer,manager,one,root,form,add,ask,confirm,order,reserve,tx}=await fixture(t);
  await root.visit(admin,form);
  const id=await add(),oid=await order();
  await ask(id);await confirm(id);await reserve(id,oid);
  await one("UPDATE orders SET status='confirmed' WHERE id=$1",oid);
  const {id:kitId}=await one('SELECT id FROM kit_bookings WHERE order_id=$1',oid);
  const ship=(revision,qty)=>tx(db=>require('../src/services/v2/kit').ship(db,oid,{revision,
    lines:['PACK','TOY'].map(sku=>({kitId,sku,qty}))}));
  await ship(1,2);
  await ship(2,5);
  await ship(2,5);
  const page=await buyer.visit(member);
  assert.match(page,/Отгрузка со склада ·\s*Выдано 5/);
  assert.match(page,/Выдача покупателю · неизвестно/);
  assert.doesNotMatch(page,/Выдано 7|Прежние заявки на наборы/);
  assert.doesNotMatch(await manager.visit(path),/Зафиксировать прежнюю выдачу/);
  await one('UPDATE kit_bookings SET shipped=6 WHERE id=$1',kitId);
  assert.match(await buyer.visit(member),/нет подтверждённого количества/);
});
