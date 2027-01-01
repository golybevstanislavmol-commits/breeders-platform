'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const access=require('../liveAccess.cts');
const {compile}=require('../history.cts');
const {readHistory,applicationApproved}=require('../historySource.cts');
const {buyerHistory,staffHistory,receipt}=require('../v2Receipts.cts');

test('Заказы контакта V2 переходят в историю только после подтверждения связи с аккаунтом',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
  const phone='+79000000031',other='+79000000032',staff='+79000000003';
  const url='postgres://local:fixture@postgres-gegq.railway.internal/ligalap_v2';
  const env={SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_MODE:'mirror'};
  const auth=access.create(env,{read:fn=>fn(db)});
  const store={currentOrders:()=>[],profiles:new Map()};
  const read=()=>readHistory(async fn=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await fn(db)}finally{await db.exec('ROLLBACK')}
  });
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  await db.query(`INSERT INTO users(id,phone,name,role,password_hash,referral_code)
    VALUES(3,$1,'Менеджер','manager',$3,'m3'),(4,$2,'Другой','breeder',$3,'u4')`,[staff,other,hash]);
  await db.exec(`INSERT INTO orders(id,user_id,items,address,total,details) VALUES(100,4,'[]','',100,'{"kind":"breeder"}');
    INSERT INTO archive_contacts(id,phone,display_name,disposition,suspect)
      VALUES(31,'${phone}','Покупатель','customer',false)`);
  await ledger.heartbeat(db,'onec',true);
  await ledger.heartbeat(db,'bank',true);
  await ledger.activate(db,{confirmedStopped:true,finalNumber:'KM-000100'});
  const keys=new Map();
  const insert=async(id,patch={},uid=null)=>{
    const details={buyerName:'Покупатель',buyer_phone:phone,buyerSubject:'c31',kind:'breeder',
      method:'delivery',street:'Тестовая 7',payment:'online',...patch};
    const key=randomUUID();keys.set(id,key);
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,
        acting,user_id,kind,items,details,goods_cents,fee_cents,total_cents,status)
      VALUES($1,$2,$3,repeat('a',64),'desk',3,'manager',false,$4,'breeder',
        '[{"name":"Корм","sku":"123","qty":1,"unit":10000}]',$5,10000,0,10000,'confirmed')`,
      [id,ledger.number(id),key,uid,details]);
  };
  await insert(101);
  await insert(102,{buyerSubject:'c32'});
  await insert(103,{buyer_phone:other,recipientPhone:phone});
  await insert(104,{kind:'owner'});
  await insert(105,{},4);
  const login=async number=>{
    const identity=await auth.login(number,password);
    return access.orderScope({role:identity.role,identity},{id:identity.customerId,phone:number,role:identity.role,epoch:0});
  };
  const manager=await login(staff);
  const before=await read();
  const staffBefore=await staffHistory(db,manager,compile(before,store),env);
  assert.equal(staffBefore.byId.get('v101').contact.subject,'c31');
  assert.equal(staffBefore.byId.get('v101').uid,null);
  await db.query(`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
    VALUES(140,$1,$2,'Покупатель','Тула','','breeder')`,[phone,hash]);
  const {rows:[approval]}=await db.query(`INSERT INTO v2.client_applications
    (id,user_id,phone,name,kind,city,kennel,breeds,pet,email,epoch,identity_version,status,verified_at,subject,match_subject)
    VALUES(gen_random_uuid(),140,$1,'Покупатель','breeder','Тула','','','','',0,'signup/140/0',
      'approved',clock_timestamp(),'u140','c31') RETURNING *`,[phone]);
  assert.ok(applicationApproved(before,approval));
  const buyer=await login(phone);
  const index=compile(await read(),store);
  const ids=history=>history.forUser(140).map(e=>e.ref);
  const detail=(key,who=buyer,view=index)=>receipt(db,who,keys.get(key),env,'token',null,null,false,{index:view});

  await t.test('Один профиль и один заказ после решения и после перечитывания, без изменения заказа',async()=>{
    for(const current of [compile(before,store),index]){
      const staffIndex=await staffHistory(db,manager,current,env);
      assert.deepEqual(ids(staffIndex),['v101']);
      const cards=require('../clients.cts').directory(staffIndex).filter(u=>u.phone===phone);
      assert.equal(cards.length,1);
      assert.equal(cards[0].subject,'u140');
      assert.deepEqual(cards[0].orders.map(e=>e.ref),['v101']);
      assert.deepEqual(ids(await buyerHistory(db,buyer,current,env)),['v101']);
      assert.match((await detail(101,buyer,current)).rendered,/Тестовая 7/);
      assert.match((await detail(101,manager,current)).rendered,/href="\/history\/u140"/);
    }
    assert.equal((await db.query('SELECT user_id FROM v2.orders WHERE id=101')).rows[0].user_id,null);
  });
  await t.test('Другой контакт, роль, получатель и заказ с явным владельцем не открываются',async()=>{
    for(const id of [102,103,104,105])assert.equal(await detail(id),null);
    assert.equal(await detail(101,await login(other)),null);
    const data=await read();
    data.customers.push({id:141,phone,role:'breeder'});
    const disputed=compile(data,store);
    assert.deepEqual(ids(await buyerHistory(db,buyer,disputed,env)),[]);
    assert.deepEqual(ids(await staffHistory(db,manager,disputed,env)),[]);
    assert.equal(await detail(101,buyer,disputed),null);
  });
  await t.test('Подтверждённая связь с тем же телефоном не выдаёт покупки другой роли',async()=>{
    await db.exec("UPDATE v2.client_accounts SET kind='owner'; UPDATE v2.client_applications SET kind='owner'");
    const owner=await login(phone),current=compile(await read(),store);
    assert.equal(owner.role,'owner');
    assert.deepEqual(ids(await buyerHistory(db,owner,current,env)),[]);
    assert.deepEqual(ids(await staffHistory(db,manager,current,env)),[]);
    assert.equal(await detail(101,owner,current),null);
    assert.equal(await detail(101),null);
    await db.exec("UPDATE v2.client_accounts SET kind='breeder'; UPDATE v2.client_applications SET kind='breeder'");
  });
  await t.test('Прямая ссылка и старый индекс не обходят отзыв связи или запрет контакта',async()=>{
    const deny=async()=>{
      assert.deepEqual(ids(await buyerHistory(db,buyer,index,env)),[]);
      assert.equal(await detail(101),null);
      assert.equal(await detail(101,buyer,null),null);
      assert.deepEqual(ids(await staffHistory(db,manager,compile(await read(),store),env)),[]);
    };
    await db.exec('UPDATE v2.client_applications SET verified_at=NULL');
    await deny();
    await db.exec('UPDATE v2.client_applications SET verified_at=clock_timestamp(),match_subject=NULL');
    await deny();
    await db.exec("UPDATE v2.client_applications SET match_subject='c31'; UPDATE archive_contacts SET suspect=true");
    await deny();
    await db.exec("UPDATE archive_contacts SET suspect=false; INSERT INTO analytics_actions(subject,result,note) VALUES('c31','stop','test')");
    await deny();
  });
});
