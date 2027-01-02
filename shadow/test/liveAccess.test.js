'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const {create,validate,validateBuyer,orderScope,validateEmployee}=require('../liveAccess.cts');

const phone=id=>'+7900000'+String(id).padStart(4,'0');
// Only the configuration check sees this synthetic URL. All reads are injected
// and run inside the temporary PGlite database below.
const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
const env={SHADOW_MODE:'mirror',SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_PHONE:phone(1)};
const password=randomUUID();
const hash=bcrypt.hashSync(password,4);

test('Без отдельной базы рабочих аккаунтов адаптер не обращается к зеркалу',()=>{
  for(const invalid of [undefined,'',url.replace('postgres-gegq','postgres'),
    url.replace('ligalap_v2','railway'),url.replace('5432','5433'),url.replace('postgres-gegq','wrong')])
    assert.throws(()=>create({...env,SHADOW_LIVE_URL:invalid}),/LIVE_DATABASE_CONFIG/);
  assert.throws(()=>create({...env,SHADOW_SOURCE_URL:url.replace('postgres-gegq','postgres')}),/LIVE_DATABASE_CONFIG/);
});

test('Доступ к рабочей учётной записи в изолированной БД',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const insert=async(id,role='breeder',login=null,{guest=false,owner=false,password=hash,source=null}={})=>
    db.query(`INSERT INTO users(id,name,phone,staff_login,role,desk_guest,is_admin,password_hash,referral_code,source)
      VALUES($1,'Тест',$2,$3,$4,$5,$6,$7,$8,$9)`,
      [id,login?null:phone(id),login,role,guest,owner,password,'ref'+id,source]);
  await insert(1,'breeder',null,{owner:true});
  await insert(2,'lead_manager','chief.200');
  await insert(3,'manager');
  await insert(4);
  await insert(5);
  await insert(6,'staff_disabled','disabled');
  await insert(7,'manager','shadow.manager');
  await insert(8,'lead_manager','customer.8');
  await insert(9,'breeder',null,{guest:true});
  await insert(10,'manager','first.login',{password:'!'});
  await insert(11,'breeder',null,{source:'iam'});
  await insert(12,'breeder',null,{owner:true});
  await insert(13,'breeder',null,{password:'!'});
  await insert(14,'manager','employee');
  await db.exec(`INSERT INTO orders(user_id,items,total,address,details) VALUES(5,'[]',100,'','{"kind":"owner"}');
    INSERT INTO verified_phones(phone,uid,main) VALUES('${phone(20)}',4,false);`);
  let now=1,afterRead;
  const sql=[];
  const inspected={async query(query,args){sql.push(query);return db.query(query,args)}};
  const read=async work=>{
    await db.exec('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path=pg_catalog');
    let result;
    try{result=await work(inspected)}finally{await db.query('ROLLBACK')}
    if(afterRead){const run=afterRead;afterRead=null;await run()}
    return result;
  };
  const access=create(env,{read,clock:()=>now});
  assert.ok(access.isOwner('8 (900) 000-00-01'));
  assert.ok(!access.isOwner('chief.200'));
  const login=(name,pw=password,ip)=>access.login(name,pw,ip);
  const lock=async fn=>{
    await db.query('BEGIN');
    try{return await fn(inspected)}finally{await db.query('ROLLBACK')}
  };
  await t.test('Рабочий логин и телефон различаются. В сеансе нет пароля, контактов и имени',async()=>{
    const lead=await login('  CHIEF.200  ');
    assert.equal(lead.role,'lead');
    assert.equal(lead.id,'2');
    assert.equal(lead.live,true);
    assert.deepEqual(Object.keys(lead).sort(),['epoch','id','live','role','staffEpoch','version']);
    assert.equal((await login('8 (900) 000-00-03')).role,'manager');
    assert.equal((await login('9000000004')).role,'breeder');
    const buyer=await login(phone(5));
    assert.equal(buyer.role,'owner');assert.equal(buyer.customerId,5);
    await db.query("UPDATE users SET email='owner@example.invalid' WHERE id=5");
    assert.equal(await access.email(buyer),'owner@example.invalid');
    assert.equal(await access.email({...buyer,epoch:'42'}),'');
    assert.equal(await access.email(lead),'');
    assert.ok(!JSON.stringify(buyer).includes(phone(5)));
    assert.ok(!JSON.stringify(buyer).includes(hash));
    assert.equal(await login('not-a-phone'+phone(3)),null);
    assert.equal(await login(phone(20)),null);
    assert.equal(await login(phone(4),'неверный'),null);
    assert.equal(await login('CHIEF.200',''),null);
    assert.equal(await login(null),null);
  });
  await t.test('«Войти как» выбирает только действующих сотрудников своей роли и проверяет их повторно',async()=>{
    assert.deepEqual(await access.employees('manager'),[3,14].map(id=>({id,name:'Тест',role:'manager'})));
    assert.deepEqual(await access.employees('lead'),[{id:2,name:'Тест',role:'lead'}]);
    assert.deepEqual(await access.employees('admin'),[]);
    for(const id of [1,2,4,6,7,9,10,'shadow.manager'])assert.equal(await access.employeeIdentity(id,'manager'),null);
    const employee=await access.employeeIdentity('14','manager');
    assert.deepEqual(employee,{...await login('employee'),name:'Тест'});
    assert.ok(await access.current(employee));
    const admin={id:'1',epoch:'0',role:'admin'},role='manager';
    const delegated={admin,role,identity:{role,id:'acting.manager',owner:admin},employee};
    const scope=orderScope(delegated);
    assert.equal((await lock(db=>validateEmployee(db,scope))).id,14);
    for(const invalid of [{admin:null},{customer:{}},{employee:{...employee,role:'lead'}},
      {identity:{...delegated.identity,owner:{id:'5',epoch:'0'}}}])assert.equal(orderScope({...delegated,...invalid}),null);
    await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=14');
    assert.equal(await access.current(employee),false);
    assert.equal(await lock(db=>validateEmployee(db,scope)),null);
  });
  await t.test('Зарезервированные логины, гости, отключённые, закрытые и чужие администраторы недоступны',async()=>{
    const start=sql.length;
    for(const loginName of ['shadow.manager',' SHADOW.manager ','Customer.8',phone(1)])assert.equal(await login(loginName),null);
    assert.equal(sql.length,start);
    for(const name of ['disabled',phone(9),'first.login',phone(12),phone(13)])assert.equal(await login(name),null);
    await db.query('UPDATE users SET home_closed_at=now() WHERE id=4');
    assert.equal(await login(phone(4)),null);
    await db.query('UPDATE users SET home_closed_at=NULL WHERE id=4');
    await db.query(`INSERT INTO iam_identity_cases(reason,phone) VALUES ('dispute',$1)`,[phone(4)]);
    assert.equal(await login(phone(4)),null);
    await db.query(`UPDATE iam_identity_cases SET decision='retain' WHERE phone=$1`,[phone(4)]);
    const user=await login(phone(4));
    await db.query('INSERT INTO iam_retired_phones(phone) VALUES ($1)',[phone(4)]);
    assert.equal(await access.current(user),false);
    await db.query('DELETE FROM iam_retired_phones WHERE phone=$1',[phone(4)]);
  });
  await t.test('Действующая роль IAM и решение по анкете определяют права',async()=>{
    let current=await login(phone(11));
    assert.equal(current.role,'applicant');
    assert.equal(current.customerId,undefined);
    await db.exec(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES
      (11,'owner','pending','application'),(11,'breeder','approved','application');
      INSERT INTO iam_active(user_id,kind) VALUES(11,'owner')`);
    assert.equal(await access.current(current),false);
    for(const status of ['pending','clarify','denied']){
      await db.query('UPDATE iam_memberships SET status=$1,revision=revision+1 WHERE user_id=11 AND kind=\'owner\'',[status]);
      current=await login(phone(11));
      assert.equal(current.role,'applicant');
      assert.equal(current.customerId,undefined);
      assert.equal(await lock(db=>validateBuyer(db,11,'breeder')),null);
    }
    await db.query("UPDATE iam_memberships SET status='approved',revision=revision+1 WHERE user_id=11 AND kind='owner'");
    assert.equal(await access.current(current),false);
    const owner=await login(phone(11));
    assert.equal(owner.role,'owner');assert.equal(owner.customerId,11);
    assert.equal(await lock(db=>validateBuyer(db,11,'breeder')),null);
    assert.equal((await lock(db=>validateBuyer(db,11,'owner'))).id,11);
    await db.query("UPDATE iam_active SET kind='breeder',epoch=epoch+1 WHERE user_id=11");
    assert.equal(await access.current(owner),false);
    assert.equal(await lock(db=>validate(db,owner,env)),null);
    assert.equal((await login(phone(11))).role,'breeder');
  });
  await t.test('Транзакция проверяет действующего владельца и участников с блокировкой, без выдачи хэша',async()=>{
    const lead=await login('chief.200'),owner={id:'1',role:'admin',epoch:'0'};
    const start=sql.length;
    const actor=await lock(db=>validate(db,lead,env));
    assert.equal(actor.id,2);assert.equal(actor.role,'lead_manager');
    assert.equal(actor.home_closed_at,null);assert.equal(actor.is_admin,false);
    assert.equal((await lock(db=>validate(db,owner,env))).id,1);
    assert.equal(await lock(db=>validate(db,{...owner,id:'12'},env)),null);
    assert.equal(await lock(db=>validate(db,{...owner,epoch:'1'},env)),null);
    assert.equal(await lock(db=>validate(db,{...lead,live:false},env)),null);
    assert.equal(await lock(db=>validate(db,{...lead,role:'admin'},env)),null);
    assert.equal(await lock(db=>validate(db,{...lead,id:'shadow.lead'},env)),null);
    assert.equal(await lock(db=>validate(db,{...lead,id:'customer.2'},env)),null);
    assert.equal(await lock(db=>validateBuyer(db,9,'breeder')),null);
    assert.equal(await lock(db=>validateBuyer(db,13,'breeder')),null);
    assert.equal(await lock(db=>validateBuyer(db,5,'breeder')),null);
    assert.equal(await lock(db=>validateBuyer(db,5,'lead')),null);
    assert.equal((await lock(db=>validateBuyer(db,5,'owner'))).id,5);
    for(const statement of sql.slice(start).filter(q=>q.includes('FROM public.users u'))){
      assert.match(statement,/FOR SHARE OF u/);
      assert.doesNotMatch(statement.split('FROM public.users u')[0],/password_hash|\*/);
    }
    assert.equal(Object.hasOwn(actor,'hash'),false);
    assert.equal(Object.hasOwn(actor,'password_hash'),false);
    assert.ok(await access.current(lead));
    await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=2');
    assert.equal(await access.current(lead),false);
    assert.equal(await lock(db=>validate(db,lead,env)),null);
  });
  await t.test('Смена пароля или прав прерывает незавершённый вход и отзывает сеанс',async()=>{
    const actor=await login('employee');
    afterRead=()=>db.query('UPDATE users SET password_hash=$1 WHERE id=14',[bcrypt.hashSync(randomUUID(),4)]);
    assert.equal(await login('employee'),null);
    assert.equal(await access.current(actor),false);
    const shopper=await login(phone(4));
    assert.equal(await access.current({...shopper,customerId:5}),false);
    await db.query("UPDATE users SET role='manager' WHERE id=4");
    assert.equal(await access.current(shopper),false);
    assert.equal((await login(phone(4))).role,'manager');
  });
  await t.test('Лимит по аккаунту учитывает один номер в разных форматах и истекает через 15 минут',async()=>{
    now+=900001;
    for(let i=0;i<10;i++)assert.equal(await login(i%2?'8 (900) 000-00-05':phone(5),'wrong'),null);
    const start=sql.length;
    assert.equal(await login(phone(5)),null);
    assert.equal(sql.length,start);
    now+=900001;
    assert.equal((await login(phone(5))).role,'owner');
  });
  await t.test('Таблицы IAM и закрытие учётной записи могут отсутствовать в старом формате',async()=>{
    await db.exec(`ALTER TABLE public.iam_active RENAME TO legacy_active;
      ALTER TABLE public.iam_memberships RENAME TO legacy_memberships;
      ALTER TABLE public.iam_identity_cases RENAME TO legacy_cases;
      ALTER TABLE public.iam_retired_phones RENAME TO legacy_retired;
      ALTER TABLE public.users RENAME COLUMN home_closed_at TO legacy_closed`);
    const owner=await login(phone(5));
    assert.equal(owner.role,'owner');
    assert.equal((await lock(db=>validateBuyer(db,5,'owner'))).home_closed_at,null);
    assert.equal((await login(phone(11))).role,'applicant');
  });
});
