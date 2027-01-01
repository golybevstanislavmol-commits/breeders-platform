'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const {claim,inspect}=require('../returningAccess.cts');
const {validateBuyer}=require('../liveAccess.cts');
const phone=n=>'+7900000'+String(n).padStart(4,'0');
const one=async(db,sql,params)=>(await db.query(sql,params)).rows[0];

test('Первый вход по подтверждённому СМС с существующими покупками',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  const read=async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await work(db)}finally{await db.exec('ROLLBACK')}
  };
  const legacy={id:11,phone:phone(11).slice(1),name:'Гость',desk_guest:true};
  const existing={id:111,order:{user_id:11,details:{kind:'owner'},status:'delivered',items:[],total:50},
    related:{buyer:legacy}};
  const unknown={id:114,order:{...existing.order,user_id:14,details:{}},
    related:{buyer:{...legacy,id:14,phone:phone(14).slice(1),name:'Гость без роли'}}};
  const store={profiles:new Map(),currentOrders:()=>[existing,unknown]};
  const archive=require('../historySync.cts').create(store,{},{read,direct:{refresh:async data=>data}});
  const run=(n,approval)=>ledger.transaction(db,()=>claim(db,phone(n),archive,approval));
  const check=n=>read(db=>inspect(db,phone(n),archive));
  const candidate={name:'Контакт без роли',subject:'c13',orders:1};
  const reject=async n=>assert.deepEqual(await run(n),{state:'review'},'client #'+n);
  await db.exec(`INSERT INTO users(id,phone,name,role,desk_guest,password_hash,referral_code) VALUES
    (2,'${phone(2)}','Менеджер','manager',false,'!','manager'),
    (4,'${phone(4)}','Покупатель','breeder',false,'!','account'),
    (11,'${legacy.phone}','Гость','breeder',true,'!','legacy'),
    (14,'${unknown.related.buyer.phone}','Гость без роли','breeder',true,'!','guest');
    INSERT INTO orders(id,user_id,details,status,total,address,items)
      VALUES (111,11,'{"kind":"owner"}','delivered',50,'','[]'),(114,14,'{}','delivered',50,'','[]');
    INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES
      (12,'${phone(12)}','Контакт','customer'),(13,'${phone(13)}','Контакт без роли','customer'),
      (15,'${phone(15)}','По обращению','customer');
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      SELECT id,gen_random_uuid(),id::text,now(),true,'Закрыт',200,'RUB',ARRAY[phone],
        '{"service":[],"lines":[{"qty":1,"amount":200}]}'
      FROM archive_contacts;
    INSERT INTO analytics_actions(subject,result,note,manager) VALUES
      ('u11','assigned','',2),('c12','assigned','',2),('c13','assigned','',2);
    INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
      SELECT n,'+7900000'||lpad(n::text,4,'0'),'Покупатель','Орёл','','owner',2,2,gen_random_uuid()
      FROM generate_series(20,34) n`);
  for(const target of ['onec','bank'])await ledger.heartbeat(db,target,true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:ledger.number(114)});
  const order=async(n,kind='owner',status='confirmed',subject='u'+n)=>
    db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,
        user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
      VALUES ($1,$2,gen_random_uuid(),repeat('a',64),'desk',2,'manager',false,$3,$4,'[{"qty":1}]',$5,
        100,0,100,$6)`,[200+n,ledger.number(200+n),subject.startsWith('c')?null:n,kind,
      {buyerSubject:subject,buyer_phone:phone(n)},status]);
  await order(12,'breeder','shipped','c12');
  for(let n=20;n<=33;n++)await order(n,n===23?'breeder':'owner',n===21?'new':n===22?'cancelled':'confirmed');
  await archive.refresh();
  assert.equal(archive.state(),'ready');

  await t.test('Новый номер, сотрудники и существующие логины не создают аккаунтов',async()=>{
    assert.deepEqual(await run(90),{state:'new'});
    assert.deepEqual(await ledger.transaction(db,()=>claim(db,phone(90),{current:()=>null})),{state:'review'});
    await reject(2);
    await reject(4);
    assert.deepEqual(await run(13),{state:'review',candidate});
    assert.deepEqual(await check(13),candidate);
    for(const n of [2,4,11,12,20,21,22,23,34,90])assert.equal(await check(n),null);
    for(const n of [21,22,23,34])await reject(n);
  });

  await t.test('Номер без карточки с заказом, контактом получателя или спором не считается новым',async()=>{
    await db.exec(`INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
        VALUES (91,gen_random_uuid(),'91',now(),true,'Закрыт',200,'RUB',ARRAY['${phone(91)}'],'{}');
      INSERT INTO orders(id,user_id,details,status,total,address,items)
        VALUES (112,4,'{"recipientPhone":"${phone(92)}"}','delivered',50,'','[]');
      INSERT INTO v2.access_reviews(id,phone) VALUES(gen_random_uuid(),'${phone(93)}')`);
    await order(94,'breeder','confirmed','c94');
    for(const n of [91,92,93,94])await reject(n);
  });

  await t.test('Привязка перепроверяется после обновления или блокировки, даже при старом индексе',async()=>{
    await db.exec(`INSERT INTO verified_phones(uid,phone,main) VALUES(4,'${phone(24)}',false);
      INSERT INTO analytics_actions(subject,result,note) VALUES('u25','stop','');
      INSERT INTO iam_retired_phones(phone) VALUES('${phone(26)}');
      INSERT INTO iam_identity_cases(reason,phone,old_phone) VALUES('dispute','${phone(27)}','${phone(28)}');
      INSERT INTO archive_contacts(id,phone,suspect,disposition) VALUES
        (29,'${phone(29)}',true,'pending'),(30,'${phone(30)}',false,'customer');
      INSERT INTO archive_groups(phones,roles,reviewed_at)
        VALUES(ARRAY['${phone(31)}','${phone(4)}'],'{"${phone(31)}":"additional","${phone(4)}":"primary"}',now());
      INSERT INTO v2.staff_contact_numbers(manager,phone) VALUES(2,'${phone(32)}');
      INSERT INTO v2.client_applications(id,phone,name,city,kennel,kind,breeds,pet,email,status)
        VALUES(gen_random_uuid(),'${phone(33)}','','','','owner','','','','rejected')`);
    for(let n=24;n<=33;n++)await reject(n);
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM v2.client_accounts')).n,0);
  });

  await t.test('Откат подтверждения СМС отменяет и доступ, и решение',async()=>{
    await assert.rejects(ledger.transaction(db,async()=>{
      assert.equal((await claim(db,phone(11),archive)).state,'active');
      throw Error('rollback');
    }),/rollback/);
    assert.equal(await one(db,'SELECT FROM v2.client_accounts WHERE id=11'),undefined);
    assert.equal(await one(db,'SELECT FROM v2.client_applications WHERE user_id=11'),undefined);
    assert.equal(await one(db,"SELECT FROM v2.client_assignments WHERE subject='u11'"),undefined);
  });

  await t.test('Активация гостя старого сайта, гостя V2 и контакта архива сохраняет роль и менеджера',async()=>{
    for(const [n,subject,role] of [[11,'u11','owner'],[20,'u20','owner'],[12,'c12','breeder']]){
      const result=await run(n);
      assert.equal(result.state,'active',subject);
      const {userId,decision}=result;
      if(subject.startsWith('u'))assert.equal(userId,n);
      else assert.ok(userId>34);
      assert.equal(decision.reviewer,'returning_sms');
      assert.equal(decision.reviewer_id,null);
      assert.equal(decision.manager,2);
      assert.equal(decision.match_subject,subject);
      assert.equal(decision.subject,'u'+userId);
      assert.equal(decision.kind,role);
      assert.equal((await one(db,'SELECT password_hash FROM v2.client_accounts WHERE id=$1',[userId])).password_hash,'!');
      assert.equal((await one(db,'SELECT manager FROM v2.client_assignments WHERE subject=$1',[decision.subject])).manager,2);
      assert.ok(await ledger.transaction(db,()=>validateBuyer(db,userId,role)));
      assert.equal(archive.applicationApproved(decision),true);
      assert.equal(archive.current().users.get(userId).role,role);
      await reject(n);
    }
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM v2.application_consents')).n,0);
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM v2.first_contacts')).n,0);
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM v2.client_accounts')).n,3);
    assert.equal((await one(db,'SELECT desk_guest FROM public.users WHERE id=11')).desk_guest,true);
    await archive.refresh();
    assert.equal(archive.current().forUser(11)[0].ref,'111');
    const contact=await one(db,"SELECT user_id FROM v2.client_applications WHERE match_subject='c12'");
    assert.equal(archive.current().forUser(contact.user_id)[0].ref,'a12');
  });

  const approval={kind:'owner',adminId:'1',subject:'c13'};
  const denied=async(n=13,changes={})=>
    assert.deepEqual(await run(n,{...approval,...changes}),{state:'review'});
  await t.test('Только админ с обращением по этому номеру может указать недостающую роль',async()=>{
    await db.query(`INSERT INTO public.users(id,name,phone,role,is_admin,password_hash,referral_code)
      VALUES(1,'Админ',$1,'breeder',true,$2,'admin')`,[phone(1),require('bcryptjs').hashSync('synthetic',4)]);
    await denied(); // No SMS-confirmed request for this phone yet.
    for(const n of [13,23,25,34,90])await db.query(
      'INSERT INTO v2.access_reviews(id,phone) VALUES(gen_random_uuid(),$1)',[phone(n)]);
    assert.deepEqual(await check(13),candidate);
    assert.deepEqual(await run(13),{state:'review',candidate});
    for(const changes of [{subject:'c12'},{subject:'u13'},{subject:undefined},{adminId:2},{adminId:4},
      {adminId:0},{adminId:undefined},{kind:'admin'},{kind:'manager'},{kind:'applicant'}])await denied(13,changes);
    for(const n of [23,25,34,90])await denied(n,{subject:'u'+n});
    assert.equal(await one(db,'SELECT FROM v2.client_accounts WHERE phone=$1',[phone(13)]),undefined);
  });
  await t.test('Перед решением перепроверяются заказ, телефон, стоп-лист и принадлежность номера',async()=>{
    for(const change of [
      'DELETE FROM public.archive_orders WHERE id=13',
      'UPDATE public.archive_orders SET posted=false WHERE id=13',
      "UPDATE public.archive_orders SET status='Отменён' WHERE id=13",
      `UPDATE public.archive_orders SET phones=ARRAY['${phone(14)}'] WHERE id=13`,
      `UPDATE public.archive_orders SET data='{"note":"Получатель: ${phone(13)}"}' WHERE id=13`,
      `UPDATE public.archive_contacts SET phone='${phone(14)}' WHERE id=13`,
      'UPDATE public.archive_contacts SET suspect=true WHERE id=13',
      "INSERT INTO public.analytics_actions(subject,result,note) VALUES('c13','stop','')",
      `INSERT INTO public.verified_phones(uid,phone,main) VALUES(4,'${phone(13)}',false)`,
      `INSERT INTO public.iam_identity_cases(reason,phone) VALUES('dispute','${phone(13)}')`
    ]){
      await db.exec('BEGIN');
      try{
        await db.exec(change);
        assert.equal(await inspect(db,phone(13),archive),null,change);
        assert.deepEqual(await claim(db,phone(13),archive,approval),{state:'review'},change);
      }finally{await db.exec('ROLLBACK')}
    }
  });
  await t.test('Роль указана админом, назначение сохранено, история доступна одному аккаунту',async()=>{
    const {state,userId,decision}=await run(13,approval);
    assert.equal(state,'active');
    assert.equal(decision.kind,approval.kind);
    assert.equal(decision.match_subject,approval.subject);
    assert.equal(decision.reviewer,'admin');
    assert.equal(decision.reviewer_id,1);
    assert.equal(decision.manager,2);
    assert.deepEqual(decision.verified_at,(await one(db,
      'SELECT requested_at FROM v2.access_reviews WHERE phone=$1',[phone(13)])).requested_at);
    assert.deepEqual(await one(db,'SELECT actor,manager FROM v2.client_assignments WHERE subject=$1',
      [decision.subject]),{actor:1,manager:2});
    assert.ok(await ledger.transaction(db,()=>validateBuyer(db,userId,approval.kind)));
    assert.equal(archive.applicationApproved(decision),true);
    assert.equal(archive.current().forUser(userId)[0].ref,'a13');
    assert.equal(await check(13),null);
    await denied(13,{kind:'breeder'});
    await archive.refresh();
    assert.equal(archive.current().forUser(userId)[0].ref,'a13');
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM v2.application_consents')).n,0);
    assert.equal((await one(db,'SELECT count(*)::int AS n FROM v2.first_contacts')).n,0);
  });
  await t.test('Гость без менеджера сохраняет свой ID, админ не становится менеджером',async()=>{
    assert.deepEqual(await check(14),{name:'Гость без роли',subject:'u14',orders:1});
    await db.query('INSERT INTO v2.access_reviews(id,phone) VALUES(gen_random_uuid(),$1)',[phone(14)]);
    const manual={...approval,subject:'u14',kind:'breeder'};
    await db.exec(`UPDATE public.orders SET details='{"kind":"owner"}' WHERE id=114`);
    await denied(14,manual);
    await reject(14);
    await db.exec("UPDATE public.orders SET details='{}' WHERE id=114");
    const {state,userId,decision}=await run(14,manual);
    assert.equal(state,'active');
    assert.equal(userId,14);
    assert.equal(decision.kind,'breeder');
    assert.equal(decision.manager,null);
    assert.equal(archive.applicationApproved(decision),true);
    assert.equal(archive.current().forUser(14)[0].ref,'114');
    assert.equal(await one(db,"SELECT FROM v2.client_assignments WHERE subject='u14'"),undefined);
  });
  await t.test('Очередь СМС принимает только свежее обращение для подтверждённой пары телефон и профиль',async()=>{
    // Simulate only the SMS provider. Access checks, transactions, the queue
    // and the post-commit history update all use the normal implementation.
    const service=require('../smsAccess.cts').create({
      connect:work=>work(db),env:{SHADOW_PHONE:phone(1)},archiveService:archive,
      sms:{issue:async input=>input,verify:(input,consume)=>ledger.transaction(db,()=>consume(db,input))}
    });
    const owner={role:'admin',id:'1',epoch:(await one(db,
      'SELECT access_epoch::text AS epoch FROM public.users WHERE id=1')).epoch};
    const login=async()=>service.verify(await service.issue({phone:phone(15)}));
    const review=async()=>(await service.reviews()).find(r=>r.phone===phone(15));
    const refuse=(id,kind='owner',who=owner)=>assert.rejects(service.approve(id,kind,who),{status:409,public:true});
    const initial=await service.count();
    const verified=await login();
    assert.deepEqual(verified,{state:'review',phone:phone(15),subject:'c15'});
    for(const subject of [null,'c13']){
      await service.request(verified.phone,subject);
      const mismatch=await review();
      assert.equal(mismatch.candidate,undefined);
      await refuse(mismatch.id);
    }
    await service.request(verified.phone,verified.subject);
    assert.equal(await service.count(),initial+1);
    const first=await review();
    assert.deepEqual(first.candidate,{name:'По обращению',subject:'c15',orders:1});
    await db.query("UPDATE v2.access_reviews SET requested_at=now()-interval '24 hours' WHERE id=$1",[first.id]);
    assert.equal((await review()).candidate,undefined);
    await refuse(first.id);
    assert.equal(await one(db,'SELECT FROM v2.client_accounts WHERE phone=$1',[verified.phone]),undefined);
    const renewed=await login();
    await service.request(renewed.phone,renewed.subject);
    const current=await review();
    assert.notEqual(first.id,current.id);
    assert.deepEqual(current.candidate,first.candidate);
    await refuse(first.id);
    await refuse(current.id,'manager');
    await refuse(current.id,'owner',{...owner,role:'lead'});
    await refuse(current.id,'owner',{...owner,epoch:'obsolete'});
    assert.equal(await service.count(),initial+1);
    await service.approve(current.id,'owner',owner);
    assert.equal(await service.count(),initial);
    assert.equal(await review(),undefined);
    await refuse(current.id,'breeder');
    const active=await login();
    assert.equal(active.state,'active');
    assert.equal(active.identity.role,'owner');
    const uid=Number(active.identity.id);
    assert.deepEqual(await one(db,`SELECT phone,match_subject,reviewer_id FROM v2.client_applications
      WHERE user_id=$1`,[uid]),{phone:verified.phone,match_subject:verified.subject,reviewer_id:1});
    assert.deepEqual(archive.current().forUser(uid).map(e=>e.ref),['a15']);
  });
});
