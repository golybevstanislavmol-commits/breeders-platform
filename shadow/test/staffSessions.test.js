'use strict';
// No listener, external DB or SMS transport. Exercise the real HTTP handler,
// encrypted session storage and staff sign-in against an inert V2 projection.
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const {ServerResponse}=require('node:http');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const {tables}=require('../v2Tables.cts');
const {openStore}=require('../store.cts');
const {web}=require('../http.cts');
const {ownerAccess}=require('../access.mts');
const {create,validate}=require('../liveAccess.cts');

test('Рабочие сотрудники V2 — смена пароля, роли и отключение отзывают все старые сеансы',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  // The imported table has neither V1 triggers nor defaults. In particular,
  // no legacy trigger may silently invalidate sessions for this test.
  await db.exec(`ALTER TABLE public.users RENAME TO original_users;
    CREATE TABLE public.users AS SELECT ${tables.users.columns.join(',')} FROM public.original_users;
    CREATE SCHEMA v2; SET search_path=pg_catalog`);
  await require('../v2Ledger.cts').install(db);
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const phone='+79000000002',env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:'+79000000001'};
  const password=randomUUID(),next=randomUUID();
  await db.query(`INSERT INTO public.users(id,name,phone,staff_login,role,password_hash,is_admin,desk_guest,staff_epoch,access_epoch)
    VALUES (1,'Администратор',$1,NULL,'breeder',$3,true,false,0,0),
      (2,'Менеджер',$2,NULL,'manager',$3,false,false,0,0),
      (3,'Главный',NULL,'chief.one','lead_manager',$3,false,false,0,0)`,
    [env.SHADOW_PHONE,phone,bcrypt.hashSync(password,4)]);
  const connect=fn=>fn(db);
  const liveAccess=create(env,{read:connect});
  const access=ownerAccess(env,async(url,phone)=>(await db.query(`SELECT id::text,access_epoch::text AS epoch,password_hash AS hash
    FROM public.users WHERE phone=$1 AND is_admin`,[phone])).rows[0]);
  const store=openStore(':memory:',randomBytes(32).toString('base64url'));
  t.after(()=>store.close());
  const start=()=>web({store,access,liveAccess,status:store.status,
    orders:{employees:{handle:({send})=>send(200,'staff-only')}}});
  let server=start();
  t.after(()=>server.close());
  async function visit(path,expected,user,fields){
    const req=Readable.from(fields?[Buffer.from(new URLSearchParams({token:user?.token||'',...fields}).toString())]:[]);
    Object.assign(req,{url:path,method:fields?'POST':'GET',socket:{remoteAddress:'127.0.0.1'},
      headers:{host:'localhost',origin:'http://localhost',cookie:user?.cookie||'','content-type':'application/x-www-form-urlencoded'}});
    const res=new ServerResponse(req);
    const body=await new Promise(resolve=>{res.end=resolve;server.emit('request',req,res)});
    assert.equal(res.statusCode,expected,path);
    const setCookie=String(res.getHeader('set-cookie')||'');
    return {body,setCookie,location:res.getHeader('location'),cookie:setCookie.split(';')[0]||user?.cookie,token:body?.match(/name="token" value="([^"]+)"/)?.[1]};
  }
  const login=(phone,passwordValue=password,status=303)=>visit('/login',status,null,{phone,password:passwordValue,start:'account'});
  const revoked=async session=>{
    assert.match((await visit('/account',303,session)).setCookie,/Max-Age=0/);
    await visit('/account',403,session);
  };
  const sms=require('../smsAccess.cts').create({connect,env,
    archiveService:{current:()=>assert.fail('Номер сотрудника не должен открывать поиск клиента в архиве')},
    sms:{issue:payload=>payload,verify:(payload,done)=>done(db,payload)}
  });
  const smsBlocked=async()=>{
    const proof=await sms.issue({phone});
    const result=await sms.verify(proof);
    assert.equal(result.state,'review');
    assert.equal(result.identity,undefined);
  };

  const browser=await login(phone),second=await login(phone);
  const identity=await liveAccess.login(phone,password);
  assert.equal(identity.role,'manager');
  await visit('/account',200,browser);
  await smsBlocked();
  await db.query('UPDATE public.users SET password_hash=$1,access_epoch=access_epoch+1 WHERE id=2',[bcrypt.hashSync(next,4)]);
  assert.equal(await validate(db,identity,env),null);
  await revoked(browser);
  server.close();
  server=start();
  await revoked(second);
  await login(phone,password,401);
  const current=await login(phone,next);
  await db.query("UPDATE public.users SET role='lead_manager',staff_epoch=staff_epoch+1,access_epoch=access_epoch+1 WHERE id=2");
  await revoked(current);
  assert.equal((await liveAccess.login(phone,next)).role,'lead');
  const promoted=await login(phone,next),stale=await login(phone,next);
  await db.query("UPDATE public.users SET role='staff_disabled',staff_epoch=staff_epoch+1,access_epoch=access_epoch+1 WHERE id=2");
  await revoked(promoted);
  await login(phone,next,401);
  await smsBlocked();
  await db.query("UPDATE public.users SET role='manager',staff_epoch=staff_epoch+1,access_epoch=access_epoch+1 WHERE id=2");
  await revoked(stale);
  assert.equal(await liveAccess.current(identity),false);

  const path='/admin/staff';
  await visit(path,403,null,{action:'disable'});
  assert.match((await visit(path,200)).body,/name="resume" value="\/admin\/staff"/);
  const resume=phone=>({phone,password,resume:path,role:'admin'});
  await visit('/login',401,null,resume('chief.one'));
  const root=await visit('/login',303,null,resume(env.SHADOW_PHONE));
  assert.equal(root.location,path);
  const admin=await visit('/account',200,root);
  assert.ok(admin.body.includes('href="/admin/staff"'));
  assert.equal((await visit(path,200,admin)).body,'staff-only');
  await visit(path,403,admin,{action:'disable',token:'stale'});
  for(const who of [await login(phone,next),await login('CHIEF.One')]){
    const page=await visit('/account',200,who);
    assert.ok(!page.body.includes('href="/admin/staff"'));
    for(const endpoint of [path,path+'/new',path+'/2']){
      await visit(endpoint,403,page);
      await visit(endpoint,403,page,{action:'disable'});
    }
  }
  await visit('/preview',303,admin,{action:'start',role:'manager'});
  const acting=await visit('/account',200,admin);
  assert.ok(!acting.body.includes('href="/admin/staff"'));
  await visit(path,403,acting);
  await visit(path,403,acting,{action:'disable'});
  await visit('/preview',303,acting,{action:'exit'});
  assert.equal((await visit(path,200,admin)).body,'staff-only');
});
