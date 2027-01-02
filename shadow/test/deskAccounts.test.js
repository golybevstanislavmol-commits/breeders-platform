'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {openMemory}=require('../v2Memory.cts');
const {reconcile}=require('../deskAccounts.mts');
const {validateBuyer}=require('../liveAccess.cts');
const {install}=require('../v2Ledger.cts');
const phone=id=>'+7900000'+String(id).padStart(4,'0');

test('Кабинеты прежних покупателей. Сохранение владельца, адресата, роли и истории при повторном запуске',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await install(db);
  const rows=[];
  for(const [id,kind,status] of [[120,null,'new'],[121,'owner','shipped'],[122,null,'cancelled'],[123,null,'confirmed'],[124,null,'confirmed']]){
    const buyer={id,name:'Покупатель '+id,phone:phone(id).slice(1),desk_guest:true};
    const details={kind,recipientPhone:phone(129)};
    await db.query(`INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES($1,$2,$3,'customer')`,[id,phone(id),buyer.name]);
    await db.query(`INSERT INTO public.users(id,phone,name,role,desk_guest,desk_contact_id,password_hash,referral_code)
      VALUES($1,$2,$3,'breeder',true,$1,'!',$4)`,[id,buyer.phone,buyer.name,'c'+id]);
    await db.query(`INSERT INTO public.orders(id,user_id,details,status,total,address,items) VALUES($1,$1,$2,$3,100,'','[]')`,[id,details,status]);
    rows.push({id,order:{user_id:id,details,status,items:[],total:100},related:{buyer}});
  }
  await db.exec(`INSERT INTO archive_contacts(id,phone,display_name,disposition) VALUES
      (125,'${phone(125)}','Контакт','customer'),(129,'${phone(129)}','Получатель','pending'),
      (127,'${phone(127)}','Нулевой заказ','customer');
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES(125,gen_random_uuid(),'501',now(),true,'Закрыт',20,'RUB',ARRAY['${phone(125)}'],'{}'),
        (127,gen_random_uuid(),'503',now(),false,'Отменён',0,'RUB',ARRAY['${phone(127)}'],'{}'),
        (151,gen_random_uuid(),'504',now(),true,'Закрыт',20,'RUB',ARRAY['${phone(120)}'],'{"note":"Получатель: ${phone(120)}"}');
    INSERT INTO public.analytics_actions(subject,result,note) VALUES('u123','stop','');
    INSERT INTO public.verified_phones(uid,phone) VALUES(123,'${phone(124)}');
    INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
      VALUES (130,'+74950000130','Городской','Москва','','owner',2,2,gen_random_uuid())`);
  await db.exec("UPDATE archive_contacts SET kennel='Питомник из архива' WHERE id=120");
  // One ambiguous document must neither merge the two real buyers nor
  // hide their independent purchases. The recipient alone gets no account.
  await db.exec(`WITH grp AS (
      INSERT INTO archive_groups(phones,roles) VALUES(ARRAY['${phone(120)}','${phone(125)}','${phone(129)}'],'{}')
      RETURNING id,phones)
    INSERT INTO archive_orders(id,ref,num,ordered,posted,status,total,currency,phones,group_id,data)
    SELECT 150,gen_random_uuid(),'502',now(),true,'Закрыт',50,'RUB',phones,id,'{}' FROM grp`);
  const store={profiles:new Map(),currentOrders:()=>rows};
  const read=async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    try{return await work(db)}finally{await db.exec('ROLLBACK')}
  };
  const history=require('../historySync.cts').create(store,{},{read,direct:{refresh:async data=>data}});
  await history.refresh();
  const run=()=>reconcile(work=>work(db),history);
  const result=await run();
  assert.equal(result.visible,6);
  assert.equal(result.breeder,4);
  assert.equal(result.owner,2);
  const accounts=async()=>(await db.query(`SELECT a.user_id,a.kind,a.match_subject FROM v2.client_applications a
    JOIN v2.client_accounts c ON c.id=a.user_id WHERE a.verified_at IS NULL AND c.password_hash='!'
      AND a.reviewer='desk_account' ORDER BY a.user_id`)).rows;
  const before=await accounts();
  assert.deepEqual(before.map(a=>a.match_subject).sort(),['c125','c127','u120','u121','u122','u130']);
  const verify=async()=>{
    const current=history.current();
    for(const row of before){
      const {user_id:id,kind}=row;
      assert.equal(current.users.get(id).role,kind);
      assert.equal((await validateBuyer(db,id,kind))?.id,id);
      assert.deepEqual(current.forUser(id).map(e=>e.ref),id===130?[]:[id>130?'a'+row.match_subject.slice(1):String(id)]);
    }
    assert.equal(current.users.get(120).role,'breeder');
    assert.equal(current.users.get(120).contactId,120);
    assert.equal(current.users.get(120).kennel,'Питомник из архива');
    assert.equal(current.users.get(121).role,'owner');
    for(const ref of ['a150','a151']){
      const disputed=current.visible.find(e=>e.ref===ref);
      assert.equal(disputed.needsReview,true);
      assert.equal(disputed.uid,null);
    }
  };
  await verify();
  await history.refresh();
  await verify();
  assert.equal((await run()).visible,0);
  assert.deepEqual(await accounts(),before);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM public.users WHERE desk_guest')).rows[0].n,5);
});
