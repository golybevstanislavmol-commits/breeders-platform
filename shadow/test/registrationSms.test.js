'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes}=require('node:crypto');
const {create,install}=require('../registrationSms.cts');
const {openMemory}=require('../v2Memory.cts');

const env={SHADOW_KEY:randomBytes(32).toString('base64url'),V2_SMSC_LOGIN:'fixture-login',
  V2_SMSC_PASSWORD:'fixture-pass',V2_SMSC_SENDER:'fixture-sender'};
const phone='+79000000009',binding='secret-browser-binding',ip='192.0.2.11';
const form={consent:{version:require('../privacy.cts').versions.club,acceptedAt:Date.now()},name:'Тестовый клиент',passwordHash:'bcrypt-placeholder'};
const issue={phone,binding,ip,identity:null,form};
const error=status=>({public:true,status});
const success={ok:true,json:async()=>({cnt:1,id:42})};

test('Real registration transport requires the independent Shadow service and explicit V2 credentials',async()=>{
  const domain='ll-shadow-production.up.railway.app';
  const db='postgres://test:test@postgres-gegq.railway.internal/ligalap_v2';
  const target={...env,SHADOW_SOURCE_URL:db,SHADOW_LIVE_URL:db,SHADOW_MODE:'mirror',
    RAILWAY_PUBLIC_DOMAIN:domain,SHADOW_PUBLIC_HOST:domain,RAILWAY_PROJECT_NAME:'breeders-platform',
    RAILWAY_ENVIRONMENT_NAME:'production',RAILWAY_SERVICE_NAME:'ll-shadow',RAILWAY_GIT_BRANCH:'integration/ll-v2'};
  assert.equal(create({env:target}).enabled,true);
  for(const override of [{RAILWAY_SERVICE_NAME:'web'},{RAILWAY_ENVIRONMENT_NAME:'staging'},
    {RAILWAY_PUBLIC_DOMAIN:'other.example'},{SHADOW_PUBLIC_HOST:'other.example'},{RAILWAY_GIT_BRANCH:'main'},
    {SHADOW_SOURCE_URL:'postgres://test:test@postgres.railway.internal/site'},
    {V2_SMSC_LOGIN:'',SMSC_LOGIN:'legacy'},{V2_SMSC_PASSWORD:'',SMSC_PASSWORD:'legacy'},
    {V2_SMSC_PASSWORD:'${{web.SMSC_PASSWORD}}'}]){
    const svc=create({env:{...target,...override}});
    assert.equal(svc.enabled,false);
    await assert.rejects(svc.issue(issue),error(503));
  }
});

test('Registration challenges in V2 with a simulated SMSC',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  await db.exec('CREATE SCHEMA v2; CREATE TABLE v2.consumed(phone text)');
  await install(db);
  await install(db);
  let now=Date.UTC(2026,11,30),response;
  const sent=[];
  const request=async(url,options)=>{
    sent.push({url,...options});
    return response();
  };
  const service=create({env,connect:work=>work(db),request,clock:()=>now});
  const code=()=>sent.at(-1).body.get('mes').match(/\d{6}/)[0];
  const row=async()=> (await db.query('SELECT * FROM v2.registration_sms ORDER BY created DESC LIMIT 1')).rows[0];
  t.beforeEach(async()=>{
    sent.length=0;
    response=()=>success;
    await db.exec("TRUNCATE v2.registration_sms; DELETE FROM public.settings WHERE key='sms_templates'");
  });

  await t.test('SMSC request, register template and encrypted state bound to browser and identity',async()=>{
    await db.query("INSERT INTO public.settings(key,value) VALUES('sms_templates',$1)",[JSON.stringify({register:'Вход {code}'})]);
    await assert.rejects(service.issue({...issue,phone:'+74800000000'}),error(400));
    const challenge=await service.issue(issue);
    const input={id:challenge.id,binding};
    assert.deepEqual(challenge,{id:challenge.id,phone,resendAt:now+60_000,expiresAt:now+300_000});
    assert.equal(sent.length,1);
    const {url,method,redirect,body,signal}=sent[0];
    assert.equal(url,'https://smsc.ru/sys/send.php');
    assert.equal(method,'POST');
    assert.equal(redirect,'error');
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(Object.fromEntries(body),{login:env.V2_SMSC_LOGIN,psw:env.V2_SMSC_PASSWORD,
      sender:env.V2_SMSC_SENDER,phones:phone.slice(1),mes:'Вход '+code(),fmt:'3',charset:'utf-8'});
    const state=await row();
    assert.match(state.digest,/^[0-9a-f]{64}$/);
    for(const sensitive of [phone,ip,binding,form.name,form.passwordHash,env.V2_SMSC_PASSWORD]){
      assert.ok(!JSON.stringify(state).includes(sensitive));
      assert.ok(!Buffer.from(state.payload).includes(Buffer.from(sensitive)));
    }
    assert.deepEqual(await service.read(input),challenge);
    await assert.rejects(service.read({...input,binding:'elsewhere'}),error(409));
    await assert.rejects(service.resend({...input,identity:'wrong'}),error(409));
    await assert.rejects(service.verify({...input,identity:'wrong',code:code()},assert.fail),error(409));
    await assert.rejects(service.verify({...input,code:code()},async client=>{
      await client.query('INSERT INTO v2.consumed VALUES($1)',[phone]);
      throw Error('rollback');
    }),/rollback/);
    assert.equal((await db.query('SELECT * FROM v2.consumed')).rows.length,0);
    const consume=()=>service.verify({...input,code:code()},async(client,data)=>{
      assert.equal(client,db);
      assert.deepEqual(data,{phone,identity:null,form});
      return 'created';
    });
    const [first,second]=await Promise.allSettled([consume(),consume()]);
    assert.equal(first.value,'created');
    assert.equal(second.reason?.status,409);
    assert.equal((await row()).payload,null);
    assert.equal((await row()).digest,null);
  });

  await t.test('Access and registration stay isolated on the same phone and browser',async()=>{
    await db.query("INSERT INTO public.settings(key,value) VALUES('sms_templates',$1)",
      [JSON.stringify({register:'Регистрация {code}',recover:'Доступ {code}'})]);
    const access={binding,ip,purpose:'access'};
    const proof={account:'opaque-account-binding'};
    const send={...access,phone,form:proof};
    await assert.rejects(service.issue({...send,purpose:'unknown'}),error(409));
    const registration=await service.issue(issue);
    const registrationCode=code(),reg={id:registration.id,binding,ip};
    assert.equal(sent.at(-1).body.get('mes'),'Регистрация '+registrationCode);
    await assert.rejects(service.issue({...send,binding:'other'}),error(429));
    await assert.rejects(service.issue({...send,phone:'+79000000008'}),error(429));
    now+=60_000;
    const challenge=await service.issue(send),accessCode=code();
    const input={...access,id:challenge.id};
    assert.equal(sent.at(-1).body.get('mes'),'Доступ '+accessCode);
    assert.notEqual(accessCode,registrationCode);
    assert.ok(!Buffer.from((await row()).payload).includes(Buffer.from(proof.account)));
    assert.deepEqual(await service.read(input),challenge);
    for(const wrong of [{...reg,purpose:'access'},{...input,purpose:undefined},
        {...input,binding:'other'},{...input,identity:'other'}]){
      await assert.rejects(service.read(wrong),error(409));
      await assert.rejects(service.resend(wrong),error(409));
      await assert.rejects(service.verify({...wrong,code:wrong.id===reg.id?registrationCode:accessCode},assert.fail),error(409));
      await service.cancel(wrong);
    }
    await assert.rejects(service.verify({...input,code:registrationCode},assert.fail),error(400));
    await assert.rejects(service.verify({...reg,code:accessCode},assert.fail),error(400));
    now+=60_000;
    const next=await service.resend({...input,phone:'+79000000008',form:{account:'changed'}});
    assert.notEqual(code(),accessCode);
    assert.equal(sent.at(-1).body.get('mes'),'Доступ '+code());
    assert.equal(sent.at(-1).body.get('phones'),phone.slice(1));
    await assert.rejects(service.read(input),error(409));
    const verify=()=>service.verify({...access,id:next.id,code:code()},async(_,data)=>data);
    assert.deepEqual(await verify(),{phone,identity:null,form:proof});
    await assert.rejects(verify(),error(409));
    assert.deepEqual(await service.verify({...reg,code:registrationCode},async(_,data)=>data.form),form);
  });

  await t.test('Access supports an optional account, independent cancellation and shared attempt limits',async()=>{
    const access={binding,ip,purpose:'access'};
    const reg={binding,id:(await service.issue(issue)).id};
    for(let i=0;i<3;i++)await assert.rejects(service.verify({...reg,code:'000000'},assert.fail),error(400));
    now+=60_000;
    const cancel={...access,id:(await service.issue({...access,phone})).id};
    await service.cancel(cancel);
    await assert.rejects(service.read(cancel),error(409));
    assert.equal((await service.read(reg)).id,reg.id);
    now+=60_000;
    const input={...access,id:(await service.issue({...access,phone})).id,code:'000000'};
    await assert.rejects(service.verify(input,assert.fail),error(400));
    await assert.rejects(service.verify(input,assert.fail),error(429));
    now+=60_000;
    await assert.rejects(service.issue(issue),error(429));
    await assert.rejects(service.issue({...access,phone}),error(429));
  });

  await t.test('Rate limits and failed attempts survive code changes and new browsers',async()=>{
    const first=await service.issue(issue);
    const old=code();
    const input={id:first.id,binding,ip};
    await assert.rejects(service.resend(input),error(429));
    for(let i=0;i<3;i++)await assert.rejects(service.verify({...input,code:'000000'},assert.fail),error(400));
    now+=60_000;
    const next=await service.resend(input);
    assert.notEqual(next.id,first.id);
    assert.notEqual(code(),old);
    await assert.rejects(service.verify({...input,code:old},assert.fail),error(409));
    await assert.rejects(service.verify({...input,id:next.id,code:old},assert.fail),error(400));
    await assert.rejects(service.verify({...input,id:next.id,code:'bad'},assert.fail),error(429));
    await assert.rejects(service.verify({...input,id:next.id,code:code()},assert.fail),error(409));
    now+=60_000;
    await assert.rejects(service.issue({...issue,binding:'new-browser'}),error(429));
    assert.equal(sent.length,2);
    now+=15*60_000;
    await service.issue(issue);
    assert.equal(sent.length,3);
  });

  await t.test('Session-bound pending users, cancellation, expiry and pruning',async()=>{
    const pending={...issue,identity:'identity-v1',form:{legacyId:'old',consent:form.consent}};
    const {id}=await service.issue(pending);
    assert.match(sent[0].body.get('mes'),/^Кот Матрос\. Код \d{6}\./);
    await assert.rejects(service.read({id,binding,identity:'identity-v2'}),error(409));
    const result=await service.verify({...pending,id,code:code()},async(_,data)=>data);
    assert.deepEqual(result,{phone,identity:pending.identity,form:pending.form});
    now+=60_000;
    const second=await service.issue(issue);
    await service.cancel({id:second.id,binding:'wrong-browser'});
    assert.deepEqual(await service.read({...second,binding}),second);
    await service.cancel({...second,binding});
    await assert.rejects(service.verify({...second,binding,code:code()},assert.fail),error(409));
    now+=60_000;
    const third=await service.issue(issue);
    now=third.expiresAt;
    await assert.rejects(service.read({...third,binding}),error(409));
    assert.equal((await row()).payload,null);
    now+=86_400_000;
    await assert.rejects(service.resend({...third,binding,ip}),error(409));
    assert.equal(await row(),undefined);
  });

  await t.test('Daily SMSC limits apply per phone, per IP and service-wide',async()=>{
    await service.issue(issue);
    now+=60_000;
    // Fill the remaining budgets in the database without sending 199 requests.
    const seed=(count,recipient,address)=>db.query(`INSERT INTO v2.registration_sms
      (id,phone,browser,network,created,pending)
      SELECT gen_random_uuid(),coalesce($2,phone),'different-browser',coalesce($3,network),created,false
      FROM (SELECT * FROM v2.registration_sms ORDER BY created LIMIT 1) sample,
        generate_series(1,$1::int)`,[count,recipient,address]);
    await seed(9,null,null);
    await assert.rejects(service.issue({...issue,binding:'other'}),error(429));
    await seed(20,'different-recipient',null);
    const other={...issue,phone:'+79000000008',binding:'other'};
    await assert.rejects(service.issue(other),error(429));
    await seed(170,'different-recipient','another-network');
    await assert.rejects(service.issue({...other,ip:'192.0.2.12'}),error(429));
    assert.equal(sent.length,1);
    now+=86_400_000;
    await service.issue(issue);
    assert.equal(sent.length,2);
  });

  await t.test('Reject failed and ambiguous provider responses, preserve previous valid code',async()=>{
    for(const reply of [()=>({ok:false}),()=>({ok:true,json:async()=>({error:'denied'})}),
      ()=>{throw Error('sensitive-provider-details')}]){
      response=reply;
      await assert.rejects(service.issue(issue),error(503));
      assert.equal((await row()).payload,null);
      assert.equal((await row()).digest,null);
      await assert.rejects(service.issue(issue),error(429));
      now+=60_000;
    }
    response=()=>success;
    const {id}=await service.issue(issue);
    const valid=code();
    now+=60_000;
    response=()=>({ok:false});
    await assert.rejects(service.resend({id,binding,ip}),error(503));
    assert.equal((await service.read({id,binding})).resendAt,now+60_000);
    await service.verify({id,binding,code:valid},async()=>true);
  });

  await t.test('A resend in flight cannot reactivate a consumed application',async()=>{
    const {id}=await service.issue(issue);
    const valid=code();
    now+=60_000;
    const started=Promise.withResolvers(),finish=Promise.withResolvers();
    response=()=>{started.resolve();return finish.promise};
    const resend=service.resend({id,binding,ip});
    await started.promise;
    await assert.rejects(service.resend({id,binding,ip}),error(429));
    await service.verify({id,binding,code:valid},async()=>true);
    finish.resolve(success);
    await assert.rejects(resend,error(409));
    assert.equal((await row()).payload,null);
  });
});

test('Private SMSC check verifies credentials without sending or exposing balance',async()=>{
  let count=0,now=0;
  const probe=create({env,clock:()=>now,request:async(url,{method,body,redirect})=>{
    assert.equal(url,'https://smsc.ru/sys/balance.php');
    assert.equal(redirect,'error');
    assert.equal(method,'POST');
    assert.deepEqual([...body.keys()],['login','psw','fmt']);
    count++;
    return Response.json(count===1?{balance:'0.00'}:{error_code:2,error:'rejected'});
  }});
  assert.deepEqual(await Promise.all([probe.checkAccess(),probe.checkAccess()]),[true,true]);
  assert.equal(count,1);
  now+=60000;
  assert.equal(await probe.checkAccess(),false);
  assert.equal(count,2);
});
