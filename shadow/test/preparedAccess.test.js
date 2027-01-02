'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const access=require('../liveAccess.cts');
const {eligibleBuyer}=require('../staffPaymentSms.cts');
const {prepareDeskAccount}=require('../returningAccess.cts');

const phone=n=>'+7900000'+String(n).padStart(4,'0');
const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
const env={SHADOW_MODE:'mirror',SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_PHONE:phone(1),
  SHADOW_KEY:randomBytes(32).toString('base64url'),V2_SMSC_LOGIN:'test',V2_SMSC_PASSWORD:'test'};
const one=async(db,sql,params)=>(await db.query(sql,params)).rows[0];

test('Подготовленный кабинет и первое подтверждение номера',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  const connect=work=>work(db);
  const live=access.create(env,{read:connect});
  let code,now=Date.now();
  const sms=require('../registrationSms.cts').create({env,connect,clock:()=>now,request:async(_url,{body})=>{
    code=body.get('mes').match(/\d{6}/)[0];
    return {ok:true,json:async()=>({cnt:1,id:42})};
  }});
  const login=require('../smsAccess.cts').create({env,sms,connect,archiveService:{applicationApproved:assert.fail}});
  const issue=async n=>{
    const binding=randomUUID();
    const {id}=await login.issue({binding,phone:phone(n),ip:'192.0.2.1'});
    return {binding,id,code};
  };
  const proof=n=>one(db,'SELECT id,verified_at FROM v2.client_applications WHERE user_id=$1',[n]);
  const as=(id,role)=>live.customerIdentity({id,role,epoch:0,phone:phone(id)});
  const pay=(id,kind,buyerSubject,number=id)=>eligibleBuyer(db,id,{kind,buyerSubject,buyer_phone:phone(number)});
  const row=await one(db,`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
    VALUES(20,$1,'Клиент','Москва','','owner',2,2,gen_random_uuid()) RETURNING *`,[phone(20)]);
  const decision=await ledger.transaction(db,()=>prepareDeskAccount(db,row));
  await db.exec(`INSERT INTO public.users(id,phone,name,role,desk_guest,password_hash,referral_code)
      VALUES(11,'${phone(11).slice(1)}','Покупатель','breeder',true,'!','legacy');
    INSERT INTO public.archive_contacts(id,phone,display_name,disposition)
      VALUES(13,'${phone(30)}','Архив','customer');
    INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind) VALUES
      (11,'${phone(11)}','!','Покупатель','Москва','','breeder'),
      (30,'${phone(30)}','!','Архив','Омск','','owner');
    INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,breeds,pet,
        email,status,subject,match_subject,reviewer,decided_at)
      SELECT gen_random_uuid(),id,epoch,'signup/'||id||'/'||epoch,phone,name,city,kennel,kind,'','','','approved',
        'u'||id,CASE WHEN id=30 THEN 'c13' ELSE 'u'||id END,'desk_account',now()
      FROM v2.client_accounts WHERE id IN (11,30)`);
  await t.test('Войти как открывает тот же кабинет. Пароль и номер ещё не подтверждены',async()=>{
    const identity=await as(20,'owner');
    assert.equal(identity.customerId,20);
    assert.equal(await as(20,'breeder'),null);
    assert.equal((await as(11,'breeder')).customerId,11);
    assert.equal(await live.login(phone(20),'!'),null);
    await assert.rejects(login.change(identity,randomUUID()),{status:409});
    assert.equal((await proof(20)).verified_at,null);
    assert.equal(await pay(20,'owner','u20'),true);
    assert.equal(await pay(20,'owner','u11'),false);
    assert.equal(await pay(20,'owner','u20',11),false);
    assert.equal(await pay(11,'breeder','u11'),true);
  });
  await t.test('Для платёжной СМС действуют проверки единственности и блокировок',async()=>{
    assert.equal(await pay(null,'owner','c13',30),true);
    assert.equal(await pay(null,'owner','c14',30),false);
    await db.exec("INSERT INTO public.analytics_actions(subject,result,note) VALUES('c13','stop','')");
    assert.equal(await pay(null,'owner','c13',30),false);
    assert.equal(await as(30,'owner'),null);
    await db.exec("INSERT INTO public.analytics_actions(subject,result,note) VALUES('c13','call','')");
    assert.equal((await as(30,'owner')).customerId,30);
    await db.query("INSERT INTO public.archive_contacts(id,phone,disposition) VALUES(14,$1,'customer')",[phone(20)]);
    assert.equal(await pay(20,'owner','u20'),false);
    await db.exec('DELETE FROM public.archive_contacts WHERE id=14');
    assert.equal((await proof(20)).verified_at,null);
  });
  await t.test('Код СМС проверяет номер и закрепляет существующий кабинет. Смена пароля разрешена после входа',async()=>{
    const identity=await as(20,'owner');
    const input=await issue(20);
    assert.equal((await proof(20)).verified_at,null);
    await assert.rejects(login.verify({...input,code:'000000'}),{status:400});
    assert.equal((await proof(20)).verified_at,null);
    const result=await login.verify(input);
    assert.equal(result.state,'active');
    assert.deepEqual(result.identity,identity);
    assert.equal((await proof(20)).id,decision.id);
    assert.ok((await proof(20)).verified_at);
    await assert.rejects(login.verify(input),{status:409});
    const password=randomUUID();
    const saved=await login.change(result.identity,password);
    assert.deepEqual(await live.login(phone(20),password),saved.identity);
    assert.equal(await pay(20,'owner','u20'),true);
    assert.equal(await live.current(identity),false);
  });
  await t.test('Если до ввода кода изменилось решение или телефон оспорен, подтверждение не записывается',async()=>{
    const stale=await issue(11);
    await db.exec('UPDATE v2.client_applications SET id=gen_random_uuid() WHERE user_id=11');
    await assert.rejects(login.verify(stale),{status:409});
    assert.equal((await proof(11)).verified_at,null);
    const conflict=await issue(30);
    await db.query("INSERT INTO v2.access_reviews(id,phone,subject) VALUES(gen_random_uuid(),$1,'c13')",[phone(30)]);
    await assert.rejects(login.verify(conflict),{status:409});
    assert.equal((await proof(30)).verified_at,null);
    await db.query("DELETE FROM v2.access_reviews WHERE subject='c13'");
  });
  await t.test('При входе с архивным контактом его старые заказы остаются за тем же покупателем',async()=>{
    now+=120000;
    const result=await login.verify(await issue(30));
    assert.equal(result.identity.customerId,30);
    assert.equal(await pay(null,'owner','c13',30),true);
    await db.exec("INSERT INTO public.analytics_actions(subject,result,note) VALUES('c13','stop','')");
    assert.equal(await pay(null,'owner','c13',30),false);
  });
});
