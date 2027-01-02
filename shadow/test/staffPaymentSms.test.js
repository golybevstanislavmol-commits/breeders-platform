'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomBytes,randomUUID}=require('node:crypto');
const {install,contacts,eligibleBuyer,send,enabled}=require('../staffPaymentSms.cts');
const env={SHADOW_KEY:randomBytes(32).toString('base64url'),V2_SMSC_LOGIN:'fixture-login',
  V2_SMSC_PASSWORD:'fixture-pass',V2_SMSC_SENDER:'fixture-sender'};
const buyer='+79000000121',recipient='+79000000122',base='https://www.ligalap.ru';
const token=randomBytes(32).toString('base64url');
const details={kind:'breeder',recipientOther:true,buyer_phone:buyer,recipientPhone:recipient};
const v2={uid:4,order:'ledger:'+randomUUID(),number:'43',actor:7,details,recipient:'buyer',valid:()=>true,
  expiresAt:Date.now()+3600000,url:base+'/v2/pay/'+token};
const legacy={...v2,order:'site:42',number:'42',url:base+'/p/42',recipient:'recipient',
  details:{for_other:true,buyer:{phone:buyer},phone:recipient}};
const error=status=>({public:true,status});

test('СМС с оплатой доступно только по основному телефону покупателя',()=>{
  const a={key:'buyer',label:'Покупатель · …0121',phone:buyer};
  assert.deepEqual(contacts(details),[a]);
  assert.deepEqual(contacts(legacy.details),[]);
  assert.deepEqual(contacts({phone:'8 (900) 000-01-21'}),[]);
  assert.deepEqual(contacts({...details,recipientPhone:'89000000121'}),[a]);
  assert.deepEqual(contacts({recipientOther:true,recipientPhone:recipient}),[]);
  assert.deepEqual(contacts({buyer_phone:'+74950000000'}),[]);
  assert.deepEqual(contacts({buyer_phone:buyer+' доб. 14'}),[]);
});

test('До записи проверяются настройки, адрес, остаток времени, сотрудник и выбранный контакт',async()=>{
  assert.equal(enabled(env),true);
  for(const change of [{SHADOW_KEY:'bad'},{V2_SMSC_LOGIN:'',SMSC_LOGIN:'legacy'},
    {V2_SMSC_PASSWORD:'${{service.PASSWORD}}'},{V2_SMSC_SENDER:' '}]){
    assert.equal(enabled({...env,...change}),false);
    await assert.rejects(send(null,{...env,...change},v2,assert.fail),error(503));
  }
  await assert.rejects(send(null,env,v2),error(503));
  for(const url of [base+'/p/43',v2.url+'?x',v2.url+'#',v2.url+'x',v2.url.slice(0,-1),
    v2.url.replace('www.',''),v2.url.replace('https:','http:'),v2.url.replace('.ru/','.ru.example/')])
    await assert.rejects(send(null,env,{...v2,url},assert.fail),error(409));
  for(const input of [legacy,{...legacy,url:base+'/p/43'},{...legacy,url:v2.url},{...legacy,order:'site:43'},
    {...v2,number:'043'},{...v2,number:'43\n'}, {...v2,order:'ledger:broken'},
    {...v2,expiresAt:Date.now()+60000},{...v2,expiresAt:NaN}])
    await assert.rejects(send(null,env,input,assert.fail),error(409));
  await assert.rejects(send(null,env,{...v2,valid:()=>false},assert.fail),error(403));
  await assert.rejects(send(null,env,{...v2,actor:0},assert.fail),error(403));
  await assert.rejects(send(null,env,{...v2,recipient:buyer},assert.fail),error(400));
  await assert.rejects(send(null,env,{...v2,details:{for_other:true,phone:recipient}},assert.fail),error(400));
});

async function clients(t){
  if(process.env.NODE_ENV!=='test'||!process.env.TEST_DATABASE_URL){
    const db=await require('../v2Memory.cts').openMemory();
    t.after(()=>db.close());
    return [db,db];
  }
  const {Client}=require('pg');
  const url=new URL(process.env.TEST_DATABASE_URL);
  assert.ok(url.protocol==='postgres:'&&url.hostname==='127.0.0.1'&&url.pathname==='/postgres'&&!url.search&&!url.hash);
  const owner=new Client({connectionString:url.href});
  await owner.connect();
  const name='ll_staff_sms_'+randomBytes(10).toString('hex');
  await owner.query('CREATE DATABASE '+name);
  url.pathname='/'+name;
  const connections=[1,2].map(()=>new Client({connectionString:url.href}));
  t.after(async()=>{
    await Promise.all(connections.map(db=>db.end()));
    await owner.query('DROP DATABASE '+name);
    await owner.end();
  });
  await Promise.all(connections.map(db=>db.connect()));
  await require('../../src/db').applySchema(connections[0],true);
  return connections;
}

test('СМС по запросу сотрудника. СМСЦ имитируется, банку запросы не нужны',async t=>{
  const [db,second]=await clients(t);
  await db.query('CREATE SCHEMA v2');
  await require('../clientIntake.cts').install(db);
  await require('../smsAccess.cts').install(db);
  await install(db);
  await install(db);
  const pass=require('bcryptjs').hashSync(randomUUID(),4);
  await db.query(`INSERT INTO public.users(id,name,password_hash,phone,referral_code,is_admin,role)
    VALUES(4,'Тест',$1,$2,'buyer4',false,'breeder')`,[pass,buyer]);
  await db.query(`INSERT INTO public.verified_phones(phone,uid,main) VALUES($1,4,true)`,[buyer]);
  const sent=[];
  const request=async(url,options)=>{
    sent.push({url,...options});
    return {ok:true,json:async()=>({cnt:1,id:35})};
  };
  const rows=async()=>(await db.query('SELECT * FROM v2.staff_payment_sms ORDER BY id')).rows;
  const eligible=()=>eligibleBuyer(db,v2.uid,details);
  assert.equal(await eligible(),true);
  assert.equal(await eligibleBuyer(db,null,details),false);
  assert.equal(await eligibleBuyer(db,4,{...details,kind:'owner'}),false);
  assert.equal(await eligibleBuyer(db,4,{...details,buyer_phone:recipient}),false);
  await db.query('UPDATE public.verified_phones SET main=false WHERE uid=4');
  assert.equal(await eligible(),false);
  await db.query('UPDATE public.verified_phones SET main=true WHERE uid=4');
  await db.query("INSERT INTO public.iam_identity_cases(phone,reason) VALUES($1,'dispute')",[buyer]);
  assert.equal(await eligible(),false);
  await db.query("UPDATE public.iam_identity_cases SET decision='retain' WHERE phone=$1",[buyer]);
  await db.query("INSERT INTO v2.access_reviews(id,phone) VALUES($1,$2)",[randomUUID(),buyer]);
  assert.equal(await eligible(),false);
  await assert.rejects(send(db,env,v2,request),error(409));
  assert.equal(sent.length,0);
  assert.deepEqual(await rows(),[]);
  await db.query('DELETE FROM v2.access_reviews WHERE phone=$1',[buyer]);
  await db.query(`INSERT INTO v2.client_accounts(id,phone,password_hash,name,city,kennel,kind)
    VALUES(5,$1,$2,'Тест','Город','','owner')`,[recipient,pass]);
  const account={buyer_phone:recipient,kind:'owner'};
  assert.equal(await eligibleBuyer(db,5,account),false);
  await db.query(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,kind,
      breeds,pet,email,status,subject,verified_at)
    VALUES($1,5,0,'signup/5/0',$2,'Тест','Город','','owner','','','','approved','u5',now())`,[randomUUID(),recipient]);
  assert.equal(await eligibleBuyer(db,5,account),true);
  await db.query('UPDATE v2.client_applications SET verified_at=NULL WHERE user_id=5');
  assert.equal(await eligibleBuyer(db,5,account),false);
  const posted=await Promise.allSettled([db,second].map(c=>send(c,env,v2,request)));
  assert.equal(posted.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(posted.find(x=>x.status==='rejected').reason.status,429);
  assert.equal(sent.length,1);
  assert.equal(sent[0].url,'https://smsc.ru/sys/send.php');
  assert.equal(sent[0].method,'POST');
  assert.deepEqual(Object.fromEntries(sent[0].body),{login:env.V2_SMSC_LOGIN,psw:env.V2_SMSC_PASSWORD,
    sender:env.V2_SMSC_SENDER,phones:buyer.slice(1),mes:'№43 '+v2.url,fmt:'3',charset:'utf-8'});
  await assert.rejects(send(db,env,{...v2,actor:9,recipient:'recipient'},request),error(400));
  await assert.rejects(send(db,env,{...v2,order:'ledger:'+randomUUID(),actor:9},request),error(429));
  assert.equal(sent.length,1);
  const audit=await rows();
  assert.deepEqual(audit.map(r=>[r.recipient,r.outcome]),[['buyer','accepted']]);
  for(const secret of [buyer.slice(1),recipient.slice(1),token,legacy.url,v2.order,env.V2_SMSC_PASSWORD])
    assert.ok(!JSON.stringify(audit).includes(secret));
  const age=()=>db.query("UPDATE v2.staff_payment_sms SET requested_at=now()-interval '2 minutes'");
  await age();
  const valid=()=>!closed;
  let closed=false;
  const revoked={query:async(...args)=>{
    const result=await db.query(...args);
    if(args[0]==='COMMIT')closed=true;
    return result;
  }};
  await assert.rejects(send(revoked,env,{...v2,valid},request),error(403));
  assert.equal((await rows()).at(-1).outcome,'cancelled');
  assert.equal(sent.length,1);
  await assert.rejects(send(db,env,v2,async()=>{throw Error('timeout')}),error(502));
  assert.equal((await rows()).at(-1).outcome,'unconfirmed');
  await assert.rejects(send(db,env,v2,request),error(429));
  for(let i=0;i<3;i++){await age();await send(db,env,v2,request)}
  await age();
  await assert.rejects(send(db,env,{...v2,actor:9},request),error(429));
  await db.query("UPDATE v2.staff_payment_sms SET requested_at=now()-interval '25 hours'");
  await db.query(`INSERT INTO v2.staff_payment_sms(actor,order_hash,phone_hash,recipient)
    SELECT 7,'other','other','buyer' FROM generate_series(1,200)`);
  await assert.rejects(send(db,env,v2,request),error(429));
  await send(db,env,{...v2,actor:8},request);
});
