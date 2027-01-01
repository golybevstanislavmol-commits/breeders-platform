'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID,randomBytes}=require('node:crypto');
const {openMemory}=require('../v2Memory.cts');
const {versions}=require('../privacy.cts');
const intake=require('../clientIntake.cts');
const registration=require('../registrationSms.cts');

test('Подтверждение ранее поданной анкеты требует нового согласия на текущую редакцию',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const connect=work=>work(db),one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  await db.exec('CREATE SCHEMA v2');
  await intake.install(db);
  await registration.install(db);
  const env={SHADOW_PHONE:'+79000000001',SHADOW_KEY:randomBytes(32).toString('base64url'),
    V2_SMSC_LOGIN:'mock',V2_SMSC_PASSWORD:'mock'};
  const admin={role:'admin',identity:{role:'admin',id:'1',epoch:'0'}};
  const session={role:'applicant',identity:require('../liveAccess.cts').applicantIdentity(2,0)};
  const phone='+79000000002',id=randomUUID(),hash=require('bcryptjs').hashSync(randomUUID(),4);
  await db.query(`INSERT INTO public.users(id,phone,name,role,password_hash,referral_code,is_admin)
    VALUES(1,$1,'Админ','breeder',$2,'ref1',true)`,[env.SHADOW_PHONE,hash]);
  await db.query(`INSERT INTO v2.client_accounts(id,phone,name,city,kennel,kind,password_hash)
    VALUES(2,$1,'Тест','Москва','','owner',$2)`,[phone,hash]);
  await db.query(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,
    kind,breeds,pet,email) VALUES($1,2,0,$2,$3,'Тест','Москва','','owner','Бигль','dog','')`,
    [id,session.identity.version,phone]);
  await intake.install(db);
  const entry=()=>one('SELECT * FROM v2.application_consents');
  assert.equal(await entry(),undefined);
  let code,now=Date.now();
  const sms=registration.create({env,connect,clock:()=>now,request:async(url,{body})=>{
    code=body.get('mes').match(/\d{6}/)[0];
    return Response.json({id:1,cnt:1});
  }});
  const service=intake.create({connect,env,sms});
  const ctx={binding:randomUUID(),ip:'127.0.0.1',consent:'yes',consentVersion:versions.club};
  const proof=challenge=>({id:challenge.id,binding:ctx.binding,code});
  assert.equal(await service.count(admin),0);
  assert.deepEqual(await service.list(admin),{total:0,pages:0,rows:[]});
  await assert.rejects(service.decide(admin,{id,action:'approve',manager:1}),{public:true});
  await assert.rejects(service.requestSms(session,{...ctx,consent:undefined}),{status:422});
  await assert.rejects(service.requestSms(session,{...ctx,consentVersion:'old'}),{status:409});
  await assert.rejects(service.submit({...ctx,correction:id,phone,name:'Тест',city:'Москва',
    kind:'owner',breeds:'Бигль',pet:'dog',email:''},session),/подтвердите номер/);
  assert.equal(code,undefined);
  // Simulate challenges issued before a deployment changed the document.
  for(const consent of [undefined,{version:'old',acceptedAt:Date.now()},{version:versions.club}]){
    const old=await sms.issue({...ctx,identity:session.identity.version,phone,form:{legacyId:id,consent}});
    const stale={...ctx,id:old.id,identity:session.identity.version};
    now+=61000;
    await assert.rejects(sms.resend(stale),{status:409});
    await assert.rejects(sms.read(stale),{status:409});
    await assert.rejects(service.verifySms(proof(old),session),{status:409});
  }
  const {challenge}=await service.requestSms(session,ctx);
  const confirm=proof(challenge);
  await assert.rejects(service.verifySms(confirm,null),{status:409});
  await db.query('UPDATE v2.client_applications SET id=$1',[randomUUID()]);
  await assert.rejects(service.verifySms(confirm,session),{public:true});
  await db.query('UPDATE v2.client_applications SET id=$1',[id]);
  await db.exec('UPDATE v2.client_accounts SET epoch=1');
  await assert.rejects(service.verifySms(confirm,session),{public:true});
  await db.exec('UPDATE v2.client_accounts SET epoch=0');
  // If evidence cannot be written, neither the SMS nor the application is consumed.
  await db.exec('ALTER TABLE v2.application_consents ADD CONSTRAINT test_reject CHECK(false)');
  await assert.rejects(service.verifySms(confirm,session),{code:'23514'});
  assert.equal(await entry(),undefined);
  assert.equal((await service.profile(session)).application.verified_at,null);
  await db.exec('ALTER TABLE v2.application_consents DROP CONSTRAINT test_reject');
  await service.verifySms(confirm,session);
  assert.equal(await service.count(admin),1);
  const previous=(await service.profile(session)).application;
  const consent=await entry();
  assert.equal(consent.application_id,id);
  assert.equal(consent.event,'legacy');
  assert.equal(consent.consent_version,versions.club);
  assert.deepEqual(consent.verified_at,previous.verified_at);
  await assert.rejects(service.requestSms(session,ctx),{public:true});
});
