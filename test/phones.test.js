const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {startLocal}=require('../scripts/local-test');
const {routes,send}=require('../src/phones');

test('Подтверждение двух телефонов и фильтрация архива',async t=>{
 process.env.TEST_PORT='35442';
 const {db,close}=await startLocal();
 t.after(close);
 Object.assign(process.env,{SMSC_LOGIN:'fake',SMSC_PASSWORD:'fake',SESSION_SECRET:'test'});
 const a='+79000000001',b='+79000000002';
 await db.query('UPDATE users SET phone=$1 WHERE is_admin',[a]);
 const uid=(await db.query('SELECT id FROM users WHERE is_admin')).rows[0].id;
 await db.query("INSERT INTO archive_contacts(phone,disposition) VALUES ($1,'customer'),($2,'customer')",[a,b]);
 const gid=(await db.query('INSERT INTO archive_groups(phones) VALUES($1) RETURNING id',[[a,b]])).rows[0].id;
 await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,group_id,data)
 VALUES(gen_random_uuid(),'TESTORDER',now(),true,'',100,'RUB',$1,$2,'{"lines":[],"note":"SECRETNOTE"}')`,[[a,b],gid]);
 let code;
 const app=express(),session={};
 app.use(express.urlencoded({extended:false}));
 routes(app,{auth:(q,r,next)=>{q.user={id:uid,phone:a};q.sessionID='s';q.session=session;next()},
  wrap:f=>f,page:(q,r,title,v)=>r.send(String(v)),flash:()=>{},normPhone:p=>p,pool:db,inTx:f=>f(db),
  deliver:async(p,c,purpose)=>{code=c;return send(p,c,purpose,async(url,{body})=>{
   assert.equal(url,'https://smsc.ru/sys/send.php');assert.equal(body.get('phones'),p.slice(1));
   assert.equal(body.get('mes'),'Подтверждение телефона '+c);return {ok:true,json:async()=>({cnt:1,id:1})};
  },db)}});
 await db.query("INSERT INTO settings (key,value) VALUES ('sms_templates',$1)",
   [JSON.stringify({archive:'Подтверждение телефона {code}'})]);
 const srv=app.listen(0,'127.0.0.1');
 t.after(()=>srv.close());
 await require('node:events').once(srv,'listening');
 const url='http://127.0.0.1:'+srv.address().port+'/app/phones';
 const get=async()=>await (await fetch(url)).text();
 const post=async(path,data={})=>assert.equal((await fetch(url+'/'+path,{method:'POST',redirect:'manual',
  body:new URLSearchParams({token:session.phoneToken,...data})})).status,302);
 assert.doesNotMatch(await get(),/TESTORDER|0002/);
 await post('send');const old=session.challenge;
 await post('verify',{code:'000000'});assert.equal(session.phoneProof,undefined);
 await post('verify',{code});assert.equal(session.phoneProof,uid);
 assert.match(await get(),/•• 0002/);assert.doesNotMatch(await get(),/TESTORDER/);
 assert.equal((await db.query('SELECT digest FROM phone_challenges WHERE id=$1',[old.id])).rows[0].digest,null);
 await db.query("UPDATE phone_challenges SET created=now()-interval '2 minutes'");
 await post('send',{phone:b});await post('verify',{code});
 await post('main',{phone:b});
 assert.deepEqual((await db.query('SELECT phone FROM verified_phones WHERE main')).rows,[{phone:b}]);
 await db.query('UPDATE archive_groups SET roles=$1',[{[b]:'primary'}]);
 assert.match(await get(),/TESTORDER/);assert.doesNotMatch(await get(),/SECRETNOTE/);
 session.phoneUntil=0;assert.doesNotMatch(await get(),/TESTORDER/);
});
