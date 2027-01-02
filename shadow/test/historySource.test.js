'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openMemory}=require('../v2Memory.cts');
const {readHistory}=require('../historySource.cts');

const phone=n=>'+7900000'+String(n).padStart(4,'0');
const ref=n=>'aaaaaaaa-bbbb-cccc-dddd-'+String(n).padStart(12,'0');
const user=(id,role='breeder',guest=false,cid=null)=>`(${id},'Имя ${id}','${guest?phone(id).slice(1):phone(id)}',
  '${role}','private','ref${id}',${guest},${cid})`;
function order(id,phones=[],group=null,fields={},status='Закрыт',posted=true){
  const data={note:'private',delivery:'private',extra:'private',address:'private',warehouse:'Варшавка',
    name:'Мария Зимина',kennel:'Север',service:[],lines:[{qty:6,pack:2,price:50.24,
      amount:100.48,vatTotal:100.48,ref:ref(10),variantRef:ref(11),packRef:ref(12),
      name:'Корм',sku:'0010',manual:0,auto:0,private:'private'},
      {qty:1,pack:0.125,cancelled:true}],...fields};
  return `(${id},'${ref(id)}','00УТ-${id}','2024-04-10 01:01:02',${posted},'${status}',
    100.48,'RUB',ARRAY[${phones.map(i=>"'"+phone(i)+"'")}]::text[],${group},'${JSON.stringify(data)}')`;
}
async function seed(db){
  await db.exec(`INSERT INTO archive_contacts (id,phone,display_name,disposition,suspect) VALUES
      (1,'${phone(1)}','Мария','customer',false),(2,'${phone(2)}','Жанна','pending',false),
      (3,'${phone(3)}','private','service',false),(4,'${phone(4)}','private','customer',true),
      (5,'${phone(5)}','private','disputed',false),(6,'${phone(6)}','private','customer',false),
      (7,'${phone(7)}','private','customer',false),(8,'${phone(8)}','Гость','customer',false),
      (9,'${phone(9)}','private','customer',false),(11,'${phone(11)}','private','customer',false),
      (12,'${phone(12)}','private','customer',false),(15,'${phone(15)}','private','customer',false);
    INSERT INTO users(id,name,phone,role,password_hash,referral_code,desk_guest,desk_contact_id) VALUES
      ${[user(1),user(2),user(7),user(8,'breeder',true,8),user(9,'manager'),
        user(10,'lead_manager'),user(11),user(12),user(13),user(14),user(15),user(16)].join(',')};
    UPDATE users SET home_closed_at=now() WHERE id=11;
    UPDATE users SET is_admin=true WHERE id=12;
    UPDATE users SET source='iam' WHERE id=16;
    INSERT INTO ut_managers(uid,manager_ref,label) VALUES(9,'${ref(9)}','private');
    INSERT INTO analytics_actions(subject,result,note) VALUES ('c1','stop','private'),('c1','done','private'),
      ('c6','stop','private'),('u7','stop','private');
    INSERT INTO analytics_actions(subject,result,note,manager) VALUES
      ('c1','assigned','private',9),('u1','assigned','private',9),('u1','done','private',10),
      ('c8','assigned','private',10),('u8','assigned','private',9),('u2','assigned','private',9),
      ('u2','assigned','private',NULL),('c2','assigned','private',12),('c6','stop','private',9);
    INSERT INTO verified_phones(uid,phone,main) VALUES(1,'${phone(1)}',true),(1,'${phone(22)}',false),
      (1,'${phone(3)}',false),(7,'${phone(17)}',false);
    INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES
      (2,'owner','approved','test'),(13,'breeder','denied','test'),(14,'owner','pending','test');
    INSERT INTO iam_retired_phones(phone) VALUES('${phone(15)}');
    INSERT INTO orders(id,user_id,items,address,total,status,details)
      VALUES(100,1,'[]','private',100,'new','{"kind":"breeder"}');
    INSERT INTO ut_orders(order_id,state,job) VALUES(100,'done','{"ref":"${ref(30).toUpperCase()}","token":"private"}');
    INSERT INTO order_payment_links(code,order_id,bank_number,edit_revision,amount_kopecks,actor,expires_at,ut_ref)
      VALUES('private',100,'private',0,10000,9,now(),'${ref(31)}');
    INSERT INTO order_payment_pages(order_id,code,ut_ref) VALUES(100,'private','${ref(32)}');
    INSERT INTO archive_groups(id,phones,roles,reviewed_at) VALUES
      (1,ARRAY['${phone(1)}','${phone(2)}'],'{"${phone(1)}":"primary","${phone(2)}":"delivery"}',now()),
      (2,ARRAY['${phone(1)}','${phone(3)}'],'{}',NULL),
      (3,ARRAY['${phone(1)}','${phone(8)}'],'{"${phone(1)}":"primary","${phone(8)}":"primary"}',now());
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,group_id,data) VALUES
      ${[order(1,[1]),order(2,[1,2],1),order(3,[1,3],2),order(4,[1,8],3),order(5),
        order(6,[2],null,{},'Отменён'),order(7,[2],null,{},'КОтгрузке',false),
        order(8,[1],null,{},'Отгружен частично'),order(9,[8]),order(10,[1]),
        order(11,[1],null,{delivery:'ПОЛУЧАТЕЛЬ — тел. +7 (900) 000-00-01, private'}),
        order(12,[1],null,{note:'Покупатель: '+phone(1),extra:'контакт при доставке: 8 900 000 00 01'}),
        order(13,[1],null,{address:'контакт доставки: '+phone(1),note:'Покупатель: '+phone(2)}),
        order(14,[1],null,{extra:'Для связи: 900.000.00.01'}),
        order(20,[1],null,{redacted:true}),order(21,[1],null,{service:[phone(1)]}),
        ...[3,4,5,6,7,9,11,12,15].map(i=>order(i+100,[i])),
        ...[30,31,32].map(i=>order(i,[1]))].join(',')};
    INSERT INTO archive_contact_addresses(contact_id,source_order_id,source_hash,city,street,flat)
      SELECT 1,id,md5(jsonb_build_array(data->>'address',data->>'note',data->>'delivery',data->>'extra')::text),
        'Москва','ул. Садовая, 15','private' FROM archive_orders WHERE id=1;
    INSERT INTO archive_contact_addresses(contact_id,source_order_id,source_hash,city,street)
      VALUES (1,8,'expired','private','private');
    INSERT INTO ut_payment_snapshots(ref,state,total,paid,due,checked_at,next_check,source_version)
      SELECT ref,CASE WHEN id=1 THEN 'partial' ELSE 'paid' END,
        CASE WHEN id=9 THEN 8500 ELSE 10048 END,
        CASE WHEN id=1 THEN 2021 WHEN id=9 THEN 8500 ELSE 10048 END,CASE WHEN id=1 THEN 8027 ELSE 0 END,
        now(),now()+interval '1 hour',
        concat_ws(':','a',extract(epoch FROM imported_at),status,total) FROM archive_orders WHERE id IN (1,2,6,7,9,10);
    UPDATE ut_payment_snapshots SET stale=true WHERE ref='${ref(10)}';
    INSERT INTO archive_exclusions(digest) VALUES('private');`);
}
test('Одна согласованная проекция архива, профилей, запретов и расчётов в read-only транзакции',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await seed(db);
  await assert.rejects(readHistory(work=>work(db)),/source_mode/);
  let calls=0;
  const read=async work=>{
    calls++;
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await work({query:sql=>{
      assert.match(sql,/^(?:SELECT |DECLARE |FETCH |CLOSE )/);
      assert.doesNotMatch(sql,/password_hash|form_url|archive_filter_key|bank_number/i);
      return db.query(sql);
    }})}finally{await db.exec('ROLLBACK')}
  };
  const data=await readHistory(read);
  assert.equal(calls,1);
  const {orders,customers,contacts,managers,blockedRefs,blockedPhones,excludedCount}=data;
  assert.deepEqual([...data.siteRefs],[ref(30)]);
  assert.doesNotMatch(JSON.stringify(data),/private/);
  assert.equal(excludedCount,1);
  for(const n of [3,4,5,6,7,9,11,12,15,17])assert.ok(blockedPhones.has(phone(n)),String(n));
  for(const n of [20,21,30,31,32,103,104,105,106,107,109,111,112,115])assert.ok(blockedRefs.has(ref(n)),String(n));
  assert.deepEqual(managers.sort((a,b)=>a.id-b.id),[{id:9,name:'Имя 9',ref:ref(9),revision:1},{id:10,name:'Имя 10',ref:null}]);
  assert.equal(data.owners.get('u1').id,10);
  assert.equal(data.owners.get('c1').id,9);
  assert.equal(data.owners.get('c8').id,10);
  assert.equal(data.owners.get('c2').admin,true);
  assert.ok(!data.owners.has('c6')&&!data.owners.has('u2'));
  assert.deepEqual(contacts.map(x=>x.id).sort(),[1,2,8]);
  const byUser=id=>customers.find(u=>u.id===id);
  assert.deepEqual(customers.map(x=>x.id).sort((a,b)=>a-b),[1,2,8,13,14,16]);
  assert.deepEqual(byUser(1).verified,[phone(1),phone(22)]);
  assert.equal(byUser(1).role,'breeder');
  assert.equal(byUser(1).approved,false);
  assert.equal(byUser(1).blocked,false);
  assert.equal(byUser(2).approved,true);
  assert.equal(byUser(2).role,'owner');
  assert.equal(byUser(8).contactId,8);
  for(const n of [8,13,14,16])assert.equal(byUser(n).blocked,true);
  assert.equal(orders.length,14);
  const doc=id=>orders.find(x=>x.id===id);
  assert.equal(doc(1).date,'2024-04-10T01:01:02+03:00');
  assert.equal(doc(1).total,100.48);
  assert.equal(doc(1).street,'ул. Садовая, 15');
  assert.equal(doc(1).warehouse,'Москва');
  assert.equal(doc(1).managerId,null);
  assert.equal(doc(8).street,'');
  assert.deepEqual(doc(1).lines[0],{name:'Корм',sku:'0010',ref:ref(10),variantRef:ref(11),packRef:ref(12),
    qty:6,pack:2,price:50.24,amount:100.48,vatTotal:100.48,manual:0,auto:0,cancelled:false});
  assert.equal(doc(1).lines[1].pack,0.125);
  assert.equal(doc(1).lines[1].cancelled,true);
  assert.equal(doc(1).lines[1].amount,null);
  assert.equal(doc(1).primary,phone(1));
  for(const id of [11,13,14]){
    assert.deepEqual(doc(id).phones,[phone(1)]);
    assert.equal(doc(id).shared,false);
    assert.equal(doc(id).primary,null);
  }
  assert.equal(doc(12).primary,phone(1));
  assert.doesNotMatch(JSON.stringify(orders),/ПОЛУЧАТЕЛЬ|контакт доставки|Покупатель|Для связи/);
  assert.equal(doc(2).primary,phone(1));
  assert.equal(doc(2).shared,true);
  assert.deepEqual(doc(2).phones,[phone(1)]);
  assert.equal(doc(3).primary,null);
  assert.deepEqual(doc(3).phones,[phone(1)]);
  assert.equal(doc(4).primary,null);
  assert.deepEqual(doc(4).phones,[phone(1),phone(8)]);
  assert.deepEqual(doc(5).phones,[]);
  assert.equal(doc(5).payment,null);
  assert.equal(doc(6).status,'Отменён');
  assert.equal(doc(7).posted,false);
  assert.equal(doc(8).status,'Отгружен частично');
  assert.equal(doc(1).payment.state,'partial');
  assert.equal(doc(1).payment.paid,20.21);
  assert.equal(doc(1).payment.due,80.27);
  assert.equal(doc(2).payment.state,'paid');
  for(const n of [6,7,9,10])assert.equal(doc(n).payment.state,'review');
  await db.exec(`INSERT INTO analytics_actions(subject,result,note) VALUES ('c1','stop','private');
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      SELECT 1000+i,gen_random_uuid(),'Тест-'||i,now(),false,'',0,'',ARRAY[]::text[],'{}'
      FROM generate_series(1,260) i`);
  const next=await readHistory(read);
  assert.equal(calls,2);
  assert.equal(next.orders.filter(x=>x.num.startsWith('Тест-')).length,260);
  assert.equal(next.orders.some(x=>x.phones.includes(phone(1))),false);
  assert.ok(next.blockedRefs.has(ref(1)));

  // An isolated role can check contact restrictions but cannot read owners.
  await db.exec(`CREATE ROLE limited_staff;
    GRANT USAGE ON SCHEMA public TO limited_staff;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO limited_staff;
    REVOKE SELECT ON public.analytics_actions FROM limited_staff;
    GRANT SELECT (id,subject,result) ON public.analytics_actions TO limited_staff;
    SET ROLE limited_staff`);
  const limited=await readHistory(read);
  assert.equal(limited.owners,null);
  assert.ok(limited.blockedPhones.has(phone(1)));
  assert.equal(limited.orders.length,next.orders.length);
  await db.exec('RESET ROLE');

  // Simulate V1 before IAM migrations in this isolated PGlite database.
  await db.exec(`ALTER TABLE iam_memberships RENAME TO test_memberships;
    ALTER TABLE iam_active RENAME TO test_active;
    ALTER TABLE iam_identity_cases RENAME TO test_identity_cases;
    ALTER TABLE iam_retired_phones RENAME TO test_retired_phones;
    ALTER TABLE users RENAME COLUMN home_closed_at TO test_closed_at;
    ALTER TABLE analytics_actions RENAME COLUMN manager TO test_manager`);
  const legacy=await readHistory(read);
  assert.equal(legacy.owners,null);
  assert.ok(legacy.blockedPhones.has(phone(1)));
  const member=legacy.customers.find(u=>u.id===2);
  assert.equal(member.role,'breeder');
  assert.equal(member.roleConflict,false);
  assert.equal(require('../history.cts').stamp(member),require('../history.cts').stamp({...member,role:null,legacyFallback:false}));
  assert.equal(member.membership,null);
  assert.equal(member.blocked,false);
  assert.equal(member.approved,false);
  assert.equal(member.epoch,0);
  assert.equal(legacy.customers.find(u=>u.id===16).blocked,true);
  await db.query('UPDATE public.users SET password_hash=$1 WHERE id=2',[require('bcryptjs').hashSync('local-only',4)]);
  for(const [kind,expected,mixed] of [['owner','owner',false],['breeder','breeder',true]]){
    await db.query(`INSERT INTO public.orders(user_id,items,total,address,details)
      VALUES(2,'[]',100,'',$1)`,[{kind}]);
    const profile=(await readHistory(read)).customers.find(u=>u.id===2);
    const user=await require('../liveAccess.cts').lookup(db,{id:2});
    assert.equal(user.identity.role,expected);
    assert.equal(profile.role,user.identity.role);
    assert.equal(!!profile.roleConflict,mixed);
    const history={current:()=>({cards:new Map([[profile.id,profile]])})};
    const session={identity:{role:'admin',id:'1',epoch:'0'},role:'admin',token:'local'};
    const enter=role=>require('../acting.cts').handle({session,history,post:true,b:{action:'start',subject:'u2',role},
      send:()=>null,redirect:path=>path,replace:next=>assert.equal(next.customer.role,expected)});
    assert.equal(enter(expected),'/catalog');
    assert.equal(enter(expected==='owner'?'breeder':'owner'),null);
  }
});

test('Создание гостя и одобрение заявки сразу обновляют справочник, включая уже начатую синхронизацию',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await seed(db);
  await db.exec(`CREATE SCHEMA v2;
    INSERT INTO archive_contacts(id,phone,display_name,disposition,suspect)
      VALUES(14,'${phone(14)}','Покупатель','customer',false);
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,group_id,data)
      VALUES ${order(91,[14])};
    INSERT INTO analytics_actions(subject,result,note,manager) VALUES
      ('u26','assigned','test',NULL),('u27','assigned','test',10),('u28','stop','test',9)`);
  await require('../clientIntake.cts').install(db);
  const read=async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await work(db)}finally{await db.exec('ROLLBACK')}
  };
  const store={profiles:new Map(),currentOrders:()=>[]};
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  let reads=0;
  const service=require('../historySync.cts').create(store,{},{
    read,direct:{async refresh(report){
      if(++reads===2){started.resolve();await resume.promise}
      return report;
    }}
  });
  await service.refresh();
  const before=service.current();
  assert.equal(before.cards.has(14),false);
  const stale=service.refresh();
  await started.promise;
  const add=async(id,n=id)=>(await db.query(`INSERT INTO v2.desk_clients
      (id,phone,name,kind,city,kennel,manager,actor,creation_key)
      VALUES ($1,$2,'Новый клиент','breeder','Казань','Котята',9,10,gen_random_uuid()) RETURNING *`,
    [id,phone(n)])).rows[0];
  const approve=async(id,n=id,kind='owner')=>(await db.query(`INSERT INTO v2.client_applications
      (id,user_id,phone,name,kind,city,kennel,breeds,pet,email,epoch,identity_version,status,reviewer_id)
      VALUES (gen_random_uuid(),$1,$2,'Новое имя',$3,'Тула','','','','private',
        CASE WHEN $1::int IS NULL THEN NULL ELSE 0 END,'v1/'||$1::int||'/0/0/applicant/'||
        CASE WHEN $1::int=14 THEN 'owner/pending/1/' ELSE 'new' END,
        'approved',10) RETURNING *`,[id,phone(n),kind])).rows[0];
  const guest=await add(25);
  const application=await approve(14);
  assert.equal(service.clientAdded(guest),true);
  assert.equal(service.clientAdded(guest),false);
  assert.equal(service.clientAdded(await add(28)),false);
  assert.equal(service.clientAdded(await add(29,6)),false);
  assert.equal(service.applicationApproved(await approve(null,16)),false);
  for(const patch of [{epoch:1},{kind:'breeder'},{phone:phone(16)},{status:'pending'},{status:'rejected'},{identity_version:'old'}])
    assert.equal(service.applicationApproved({...application,...patch}),false);
  for(const id of [1,2,7,8,13])
    assert.equal(service.applicationApproved(await approve(id,id,id===13?'breeder':'owner')),false);
  assert.equal(service.applicationApproved(application),true);
  assert.equal(service.applicationApproved(application),false);
  assert.equal(before.cards.has(25),false);
  assert.equal(before.owners.has('u25'),false);
  function verify(){
    const index=service.current(),card=index.cards.get(25);
    assert.equal(card.deskCreated&&card.blocked&&card.guest&&card.staffOnly,true);
    assert.equal(index.users.has(25),false);
    assert.equal(index.owners.get('u25').id,9);
    assert.deepEqual(index.search(phone(25)),[card]);
    assert.equal(require('../clients.cts').directory(index,phone(25))[0].subject,'u25');
    assert.equal(index.cards.has(28)||index.cards.has(29),false);
    assert.equal(index.users.get(14).name,'Новое имя');
    assert.equal(index.users.get(14).role,'owner');
    assert.equal(index.users.get(14).approved,true);
    assert.equal(index.owners.get('u14').id,10);
    assert.equal(index.byId.get('a91').needsReview,true);
    assert.equal(index.forUser(14).length,0);
    assert.equal(index.users.has(16),false);
    assert.equal(index.users.has(8)||index.users.has(7)||index.users.has(13),false);
    assert.equal(index.users.get(1).name,'Имя 1');
    assert.equal(index.users.get(2).name,'Имя 2');
    assert.doesNotMatch(JSON.stringify([...index.cards.values()]),/private|creation_key/);
  }
  verify();
  assert.equal(reads,2);
  resume.resolve();
  await stale;
  verify();
  await add(26);
  await add(27);
  await service.refresh();
  verify();
  assert.equal(service.current().owners.has('u26'),false);
  assert.equal(service.current().owners.get('u27').id,10);
  assert.equal(service.probe().blockedPhones.has(phone(28)),true);
  await db.exec(`INSERT INTO analytics_actions(subject,result,note) VALUES ('u25','stop','test');
    UPDATE iam_memberships SET status='clarify' WHERE user_id=14;
    INSERT INTO iam_active(user_id,kind) VALUES (14,'owner')`);
  await service.refresh();
  assert.equal(service.current().cards.has(25),false);
  assert.equal(service.current().users.has(14),false);
  await db.exec("UPDATE v2.client_applications SET identity_version='v1/14/0/0/applicant/owner/clarify/1/1' WHERE user_id=14");
  await service.refresh();
  assert.equal(service.current().users.get(14).approved,true);
  await db.exec(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES(14,'breeder','approved','test')`);
  assert.equal(service.applicationApproved(await approve(16)),true);
  await service.refresh();
  assert.equal(service.current().users.has(14),false);
  assert.equal(service.current().users.get(16).approved,true);
  await db.exec('UPDATE users SET access_epoch=1 WHERE id=16');
  await service.refresh();
  assert.equal(service.current().users.has(16),false);
});

test('Адрес и отгрузка из своего документа повторяются и не зависят от адресной книги',async t=>{
  const db=await openMemory();t.after(()=>db.close());
  await seed(db);
  await db.exec('CREATE SCHEMA v2');
  const {save,stamp}=require('../archiveSnapshot.cts');
  const {rows}=await db.query('SELECT id,ref,'+stamp+' AS signature FROM archive_orders a WHERE id IN (1,2,8,10,11)');
  await save(db,rows.map(row=>({...row,city:row.id===1?'':'Москва',street:row.id===1?'':'ул. Новая, 20',form:'',method:'',carrier:'НашимиСилами',
    required:true,ship:'2024-04-12',details:{paymentLabel:'Наличными',method:'courier'},shipDate:'2024-04-12'})));
  const read=async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await work(db)}finally{await db.exec('ROLLBACK')}
  };
  const data=await readHistory(read);
  for(const id of [8,10]){
    const entry=data.orders.find(x=>x.id===id);
    assert.equal(entry.street,'ул. Новая, 20');
    assert.equal(entry.shipDate,'2024-04-12');
    assert.deepEqual(entry.details,{paymentLabel:'Наличными',method:'courier'});
  }
  for(const id of [1,2,11])assert.equal(data.orders.find(x=>x.id===id).street,'');
  await db.exec("UPDATE archive_orders SET data=data||'{\"note\":\"changed\"}'::jsonb WHERE id=10");
  const updated=await readHistory(read);
  assert.equal(updated.orders.find(x=>x.id===10).street,'');
  assert.equal(updated.orders.find(x=>x.id===8).street,'ул. Новая, 20');
});
