'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {Client}=require('pg');
const {ignorePrelaunch}=require('../disabledTrials.cts');
const access=require('../liveAccess.cts');
const {authorize}=require('../v2Orders.cts');
const password=randomUUID(),hash=require('bcryptjs').hashSync(password,4);
const phone=id=>'+7900000'+String(id).padStart(4,'0');
// The role adapter validates the URL shape. All database and SMS I/O is injected.
const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
const env={SHADOW_MODE:'mirror',SHADOW_LIVE_URL:url,SHADOW_SOURCE_URL:url,SHADOW_PHONE:phone(1)};
if(process.env.NODE_ENV==='test'&&process.env.TEST_DATABASE_URL)test('Pre-launch client isolation preserves new and imported clients',async t=>{
  const u=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(u.protocol==='postgres:'&&u.hostname==='127.0.0.1'&&u.pathname==='/postgres'&&!u.search&&!u.hash);
  const setup=new Client({connectionString:u.href}),name='ll_block_'+randomBytes(10).toString('hex');
  await setup.connect();
  await setup.query('CREATE DATABASE '+name);
  u.pathname='/'+name;
  const db=new Client({connectionString:u.href});
  t.after(async()=>{await db.end();await setup.query('DROP DATABASE '+name+' WITH (FORCE)');await setup.end()});
  await db.connect();
  await require('../../src/db').applySchema(db,true);
  await db.query('CREATE SCHEMA v2');
  await require('../v2Ledger.cts').install(db);
  const read=fn=>fn(db);
  const auth=access.create(env,{read});
  let sent=0;
  const sms=require('../smsAccess.cts').create({env,connect:read,sms:{
    issue:async form=>{sent++;return form},
    verify:async(input,finish)=>finish(db,input)
  }});
  const desk=require('../deskBuyers.cts').create(read,null,true);
  const account=async(id,approved=true)=>{
    await db.query(`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
      VALUES($1,$2,$3,'Тестовый клиент','Москва','','breeder')`,[id,phone(id),hash]);
    await db.query(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,
      kind,breeds,pet,email,status,verified_at,subject)
      SELECT gen_random_uuid(),id,0,'signup/'||id||'/0',phone,name,city,kennel,kind,'','','',
        CASE WHEN $2 THEN 'approved' ELSE 'pending' END,CASE WHEN $2 THEN now() END,'u'||id
      FROM v2.client_accounts WHERE id=$1`,[id,approved]);
  };
  await account(10);
  await account(11,false);
  await db.query(`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
    SELECT id,phone,name,city,kennel,kind,5,5,gen_random_uuid() FROM v2.client_accounts WHERE id=10`);
  for(const [id,role] of [[5,'manager'],[6,'breeder']])await db.query(`INSERT INTO public.users(id,phone,password_hash,name,role,referral_code)
    VALUES($1,$2,$3,'Тестовый клиент',$4,$5)`,[id,phone(id),hash,role,randomUUID()]);
  const login=n=>auth.login(phone(n),password);
  const buyer=await login(10),applicant=await login(11),manager=await login(5),legacy=await login(6);
  assert.equal(buyer.role,'breeder');
  assert.equal(applicant.role,'applicant');
  const tasks=require('../staffTasks.cts');
  const service=tasks.create({connect:read,env});
  const pending=()=>service.count({identity:manager,role:manager.role});
  const applicationId=(await db.query('UPDATE v2.client_applications SET manager=5 WHERE user_id=10 RETURNING id')).rows[0].id;
  await tasks.activated(db,{subject:'u10',manager:5,actor:5,applicationId});
  assert.equal(await pending(),1);
  const attempt=await sms.issue({phone:phone(10)});
  assert.equal(sent,1);
  const order=(identity,channel)=>authorize(db,{session:{identity,role:identity.role},channel,
    buyer:{id:10,phone:phone(10),name:'Тестовый клиент',kind:'breeder'},
    record:{buyerSubject:'u10',details:{kind:'breeder'}}},env);
  assert.equal((await order(manager,'desk')).customer.id,10);
  assert.equal((await order(buyer,'shop')).customer.id,10);
  await db.query('BEGIN');
  await db.query("UPDATE v2.client_accounts SET name='Иван Тестов' WHERE id=11");
  await assert.rejects(ignorePrelaunch(db),/V2_PRELAUNCH/);
  await db.query('ROLLBACK');
  await db.query('BEGIN');
  await db.query("INSERT INTO public.archive_contacts(phone) VALUES($1)",[phone(10)]);
  await assert.rejects(ignorePrelaunch(db),/V2_PRELAUNCH/);
  await db.query('ROLLBACK');
  await db.query('BEGIN');
  assert.equal(await ignorePrelaunch(db),2);
  await db.query('ROLLBACK');
  assert.ok(await auth.current(buyer));
  await db.query('BEGIN');
  assert.equal(await ignorePrelaunch(db),2);
  assert.equal(await ignorePrelaunch(db),2);
  await db.query('COMMIT');
  for(const [id,session] of [[10,buyer],[11,applicant]]){
    assert.equal(await auth.current(session),false);
    assert.equal(await access.validate(db,session,env),null);
    assert.equal(await login(id),null);
    await assert.rejects(sms.issue({phone:phone(id)}));
  }
  await assert.rejects(sms.verify(attempt));
  assert.equal(sent,1);
  assert.equal(await pending(),0);
  assert.deepEqual(await desk.orderCards(['u10','u11']),[]);
  await assert.rejects(order(manager,'desk'));
  await assert.rejects(order(buyer,'shop'));
  assert.ok(await auth.current(legacy));
  assert.ok(await auth.current(manager));
  await account(12);
  assert.equal((await login(12)).role,'breeder');
  assert.equal((await sms.issue({phone:phone(12)})).form.state,'active');
  assert.equal((await desk.orderCards(['u12'])).length,1);
  assert.equal((await db.query('SELECT count(*) FROM v2.client_accounts')).rows[0].count,'3');
  assert.equal((await db.query('SELECT count(*) FROM v2.disabled_trial_clients')).rows[0].count,'2');
  await db.query('BEGIN');
  await db.query('UPDATE v2.order_cutover SET confirmed_at=now(),imported_through=1,last_id=1');
  await assert.rejects(ignorePrelaunch(db),/V2_PRELAUNCH/);
  await db.query('ROLLBACK');
});
