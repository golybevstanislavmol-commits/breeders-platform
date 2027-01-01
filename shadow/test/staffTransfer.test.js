'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const {install,transaction}=require('../v2Ledger.cts');
const {summary,disable,links}=require('../staffTransfer.cts');
const tasks=require('../staffTasks.cts');
const admin={role:'admin',token:'test',identity:{role:'admin',epoch:'0',id:'1'}};

test('Передача клиентов при отключении сохраняет историю, срок и попытки связи',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await install(db);
  const phone=n=>'+7900000'+String(n).padStart(4,'0');
  const auth=require('../liveAccess.cts').create({SHADOW_MODE:'mirror',
    SHADOW_SOURCE_URL:'postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2',
    SHADOW_LIVE_URL:'postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2',
    SHADOW_PHONE:phone(1)},{read:work=>work(db)});
  const hash=require('bcryptjs').hashSync('testtest',4);
  for(const [id,role] of [[1,'breeder'],[2,'manager'],[3,'lead_manager'],[4,'manager'],[5,'breeder'],[6,'breeder']])
    await db.query(`INSERT INTO public.users(id,phone,name,role,is_admin,password_hash,referral_code)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,phone(id),'Имя '+id,role,id===1,hash,'ref'+id]);
  const service=tasks.create({connect:work=>work(db),env:{SHADOW_PHONE:phone(1)}});
  const show=(employee,session=admin)=>service.handle({session,employee,send:(status,page)=>({status,page})});
  const one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const transfer=(to,id=2)=>transaction(db,()=>disable(db,{id,actor:1,to}));
  for(const [id,manager] of [[5,2],[6,3]]){
    const key=randomUUID();
    await db.query(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,
      breeds,pet,email,status,manager,subject,decided_at)
      VALUES($1,$2,0,'one',$3,$4,'','','owner','','','','approved',$5,$6,now())`,
    [key,id,phone(id),'Клиент '+id,manager,'u'+id]);
    await transaction(db,()=>tasks.activated(db,{subject:'u'+id,applicationId:key,manager,actor:1}));
  }
  await db.exec(`INSERT INTO public.analytics_actions(subject,manager,result,note) VALUES
      ('c50',2,'owner',''),('c51',2,'owner',''),('c51',3,'owner',''),
      ('c52',2,'stop',''),('c53',2,'owner',''),('c53',NULL,'owner',''),
      ('u6',2,'owner',''),('u5',3,'owner','');
    INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
      VALUES(90,'+79000000090','Гость','','','owner',2,1,gen_random_uuid());
    UPDATE v2.first_contacts SET missed=1,revision=1 WHERE subject='u5';
    INSERT INTO v2.staff_absences(manager,substitute,starts_at,until_at,actor) VALUES
      (2,3,now()-interval '1 day',now()+interval '1 day',1),
      (4,2,now()+interval '2 days',now()+interval '3 days',1),
      (2,3,now()-interval '5 days',now()-interval '2 days',1),
      (4,3,now()+interval '5 days',now()+interval '7 days',1)`);
  const before={clients:3,tasks:1,covers:2},empty={clients:0,tasks:0,covers:0};
  assert.deepEqual(await summary(db,2),before);
  const markup=links(2,before).content;
  assert.match(markup,/\/clients\?employee=2/);
  assert.match(markup,/\/tasks\?employee=2#coverage/);
  const filtered=await show('2');
  assert.equal(filtered.status,200);
  assert.match(filtered.page,/Задачи · Имя 2/);
  assert.match(filtered.page,/Клиент 5/);
  assert.doesNotMatch(filtered.page,/Клиент 6/);
  assert.match(filtered.page,/Замещение менеджеров · 2/);
  assert.match(filtered.page,/<details id="coverage" class="panel st-cover" open="">/);
  assert.match(filtered.page,/<select name="manager"[^>]*>.*?<option value="2" selected="">Имя 2/);
  assert.match(filtered.page,/<select name="substitute"[^>]*><option value="" selected="">Выберите менеджера/);
  assert.doesNotMatch(filtered.page,/Конверсия в заказ/);
  assert.equal((await show('2',{role:'manager',identity:await auth.login(phone(2),'testtest')})).status,403);
  const original=await one("SELECT * FROM v2.first_contacts WHERE subject='u5'");
  for(const to of [null,2,1,5,999])await assert.rejects(transfer(to),err=>[409,422].includes(err.iamStatus));
  await assert.rejects(transaction(db,async()=>{
    assert.deepEqual(await disable(db,{id:2,actor:1,to:4}),before);
    throw Error('rollback');
  }),/rollback/);
  assert.deepEqual(await summary(db,2),before);
  assert.deepEqual(await transfer(4),before);
  assert.deepEqual(await summary(db,2),empty);
  assert.deepEqual(await transfer(null),empty);
  assert.deepEqual((await db.query('SELECT subject,manager FROM v2.client_assignments ORDER BY subject')).rows,
    [{subject:'c50',manager:4},{subject:'u5',manager:4},{subject:'u6',manager:3},{subject:'u90',manager:4}]);
  assert.deepEqual(await one("SELECT * FROM v2.first_contacts WHERE subject='u5'"),{...original,revision:2});
  assert.deepEqual(await one('SELECT actor,action,revision FROM v2.contact_events'),{actor:1,action:'reassign',revision:2});
  assert.equal((await one('SELECT count(*)::int AS n FROM v2.staff_absences WHERE ended_by=1')).n,2);
  assert.equal((await one("SELECT manager FROM public.analytics_actions WHERE subject='c50'")).manager,2);
  assert.equal((await service.contact('u90')).name,'Имя 4');
  assert.match((await show('4')).page,/Клиент 5/);
});

test('Ссылка сотрудника использует действующий фильтр раздела клиентов',async()=>{
  const index=require('../history.cts').compile({customers:[5,6].map(id=>({id,name:'Клиент '+id,phone:'+7900000000'+id})),
    orders:[],contacts:[],managers:[{id:2,name:'Имя 2'},{id:3,name:'Имя 3'}],
    owners:new Map([['u5',{id:2}],['u6',{id:3}]])},{profiles:new Map(),currentOrders:()=>[]});
  const show=session=>require('../staffList.cts').handle({index,session,kind:'clients',employee:'2',
    send:(status,page)=>({status,page})});
  const {status,page}=await show(admin);
  assert.equal(status,200);
  assert.match(page,/Снять фильтр Имя 2/);
  assert.match(page,/Клиент 5/);
  assert.doesNotMatch(page,/Клиент 6/);
  assert.equal((await show({role:'manager'})).status,403);
});
