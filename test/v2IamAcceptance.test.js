'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {startLocal}=require('../scripts/local-test');

test('IAM · проверка пути участника в собранном кабинете',async t=>{
 const {db,base,password,close}=await startLocal({iam:true,onBlocked(){assert.fail('Внешний запрос');}});
 t.after(close);
 const one=async(sql,...args)=>(await db.query(sql,args)).rows[0];
 let next=0;
 const person=async(role='breeder')=>{
   const phone='+7900799'+String(++next).padStart(4,'0');
   const {id}=await one("INSERT INTO users(name,phone,role,password_hash,referral_code) SELECT 'Участник',$1,$2,password_hash,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id",phone,role,randomUUID());
   await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',id,phone);
   let cookie='';
   const visit=async(path,data)=>{
     const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},...(data&&{method:'POST',body:new URLSearchParams(data)})});
     if(r.headers.has('set-cookie'))cookie=r.headers.get('set-cookie').split(';')[0];
     return {status:r.status,html:await r.text(),to:r.headers.get('location')};
   };
   const login=async()=>visit('/login',{phone,password});
   const code=async path=>{
     const token=(await visit(path)).html.match(/name="token" value="([^"]+)"/)?.[1];
     assert.ok(token);
     assert.equal((await visit(path,{token,phone,action:'send',consent:'yes'})).status,303);
     const challenge=(await visit(path)).html.match(/name="challenge" value="([^"]+)"/)[1];
     const {code}=await one('SELECT code FROM iam_sms_outbox WHERE challenge_id=$1',challenge);
     return visit(path,{token,challenge,action:'verify',code});
   };
   return {phone,id,login,visit,code};
 };
 const retail=async(u,disposition='customer')=>{
   await one('INSERT INTO archive_contacts(phone,disposition) VALUES($1,$2)',u.phone,disposition);
   await one("INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data) VALUES($1,'Тест',now(),true,'Закрыт',123,'RUB',ARRAY[$2],$3)",randomUUID(),u.phone,{lines:[{qty:1}],note:'Закрытый адрес'});
 };
 const closed=u=>one('UPDATE users SET home_closed_at=now(),access_epoch=access_epoch+1 WHERE id=$1',u.id);
 const member=u=>one("SELECT status,basis FROM iam_memberships WHERE user_id=$1 AND kind='breeder'",u.id);
 const owner={name:'Анна',city:'Казань',kennel:'Север',species:'dog',breed:'Колли',age:'5 месяцев'};
 const breeder={name:'Анна',city:'Казань',kennel:'Клевер',breeds:'Колли'};
 const staff=await person('manager');
 await staff.login();
 const apply=async(u,kind='owner')=>{
   await u.login();
   assert.equal((await u.visit('/app/application/'+kind,kind==='owner'?owner:breeder)).status,302);
   return (await one('SELECT id FROM iam_applications WHERE user_id=$1 AND kind=$2',u.id,kind)).id;
 };
 const decide=(id,action,revision,extra={})=>staff.visit('/manager/applications/'+id,{action,revision,...extra});

 await t.test('IAM-01 IAM-03 HOME-01 AC-16-02 · вход по ссылке к своему заказу текущей группы один раз',async()=>{
   const u=await person(),other=await person();
   await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','application'),($2,'breeder','approved','application')",u.id,other.id);
   const order=async(kind,version=2)=>'/app/orders/'+(await one("INSERT INTO orders(user_id,items,total,address,details) VALUES($1,'[]',100,'Только получатель',$2) RETURNING id",u.id,{version,kind})).id;
   const path=await order('breeder');
   async function enter(who,go){
     const response=await who.visit(go);
     assert.equal(response.to,'/');
     await who.login();
     return (await who.visit('/app')).to;
   }
   assert.equal(await enter(u,path+'?returnTo=https://example.invalid'),path);
   assert.notEqual((await u.visit('/app')).to,path);
   assert.notEqual(await enter(other,path),path);
   assert.equal((await other.visit(path)).status,403);
   for(const target of [await order('owner'),await order('breeder',1),'/app/orders/2147483648','/app/orders/1/edit']){
     await u.visit('/logout',{});
     assert.notEqual(await enter(u,target),target);
   }
 });

 await t.test('IAM-04 AC-03-03 · проверенный основной покупатель с паролем и покупкой только в розничном архиве',async()=>{
   const u=await person();
   await retail(u);
   await u.login();
   assert.deepEqual(await member(u),{status:'approved',basis:'archive'});
   const shop=await u.visit('/app/shop');
   assert.equal(shop.status,200);
   assert.doesNotMatch(shop.html,/Закрытый адрес/);
   assert.equal(await one('SELECT id FROM iam_applications WHERE user_id=$1',u.id),undefined);
   assert.equal(await one('SELECT id FROM points WHERE user_id=$1',u.id),undefined);
   assert.equal((await one('SELECT count(*)::int n FROM users WHERE phone=$1',u.phone)).n,1);
   await one("UPDATE iam_memberships SET status='denied' WHERE user_id=$1",u.id);
   await u.login();
   assert.equal((await member(u)).status,'denied');
 });

 await t.test('IAM-03 IAM-04 AC-03-03 AC-43-05 · получатель, дополнительный номер и заказ владельца не дают права заводчика',async()=>{
   const recipient=await person(),extra=await person(),personal=await person();
   await retail(recipient,'recipient');await retail(extra);
   await one('UPDATE verified_phones SET main=false WHERE uid=$1',extra.id);
   await one("INSERT INTO orders(user_id,items,total,status,address,details) VALUES($1,'[]',100,'delivered','Демо',$2)",personal.id,{version:2,kind:'owner'});
   for(const u of [recipient,extra,personal]){
     await u.login();
     assert.equal(await member(u),undefined);
     assert.equal((await u.visit('/app/shop')).status,403);
   }
 });

 await t.test('IAM-02 AC-03-05 · закрытый профиль не получает форму смены пароля после СМС',async()=>{
   const u=await person();
   await closed(u);
   assert.equal((await u.code('/recover')).to,'/recover/help');
   assert.doesNotMatch((await u.visit('/recover')).html,/Новый пароль|Повторите пароль/);
 });

 await t.test('IAM-05 IAM-06 AC-02-04 AC-02-05 AC-05-01 AC-05-04 · время проверки и тестовый Telegram только текущей заявки',async()=>{
   const u=await person(),id=await apply(u),kind='owner';
   const app='/app/application/'+kind;
   const path=app+'/telegram';
   const status=await u.visit('/app/shop');
   assert.match(status.html,/Ответ до /);
   assert.match(status.html,/Подключить тестовый Telegram/);
   const form={application:id,epoch:1,revision:1,returnTo:'/app/product/1'};
   const other=await person();
   await apply(other);
   assert.equal((await other.visit(path,form)).status,409);
   assert.equal(await one('SELECT FROM msg_contacts WHERE user_id=$1',other.id),undefined);
   assert.equal((await u.visit(path,form)).to,'/app/product/1');
   assert.equal((await one('SELECT sandbox_tg FROM msg_contacts WHERE user_id=$1',u.id)).sandbox_tg,true);
   assert.equal((await one('SELECT tg_chat_id FROM users WHERE id=$1',u.id)).tg_chat_id,null);
   assert.equal((await u.visit('/app/orders/notifications')).status,403);
   assert.equal((await decide(id,'take',1)).status,302);
   assert.equal((await decide(id,'ask',2,{reason:'Уточните питомник'})).status,302);
   assert.equal((await u.visit(path,form)).status,409);
   assert.match((await u.visit(app)).html,/Уточните питомник/);
   assert.equal((await u.visit(app,{...owner,revision:3,answer:'Новый питомник'})).status,302);
   assert.equal((await decide(id,'approve',4)).status,302);
   assert.equal((await one('SELECT channel FROM iam_approval_notices WHERE user_id=$1',u.id)).channel,'telegram');
   assert.equal((await u.visit(path,{...form,revision:5})).status,409);
 });

 await t.test('IAM-05 AC-43-04 · закрытая анкета недоступна в очереди и для решения из прежней вкладки',async()=>{
   const u=await person(),id=await apply(u);
   assert.equal((await decide(id,'take',1)).status,302);
   await closed(u);
   assert.equal((await decide(id,'approve',2)).status,409);
   assert.ok(!(await staff.visit('/manager/applications')).html.includes('id="application-'+id+'"'));
   assert.equal(await one('SELECT FROM iam_approval_notices WHERE user_id=$1',u.id),undefined);
   assert.equal(await one('SELECT FROM iam_pets WHERE owner_id=$1',u.id),undefined);
 });

 await t.test('IAM-07 IAM-08 AC-04-03 AC-44-03 · отключённого заводчика нельзя назначить через заявку или старую ссылку',async()=>{
   const b=await person(),u=await person(),id=await apply(u);
   await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','legacy')",b.id);
   await b.login();
   assert.equal((await b.visit('/app/invitations',{species:'dog'})).status,303);
   const path=(await b.visit('/app/invitations')).html.match(/\/invite\/[a-zA-Z0-9_-]{43}/)[0];
   assert.equal((await u.visit(path)).status,200);
   await u.code('/join/invite');
   const intent=(await u.visit('/app/invitation')).html.match(/name="intent" value="([^"]+)"/)[1];
   await closed(b);
   assert.equal((await decide(id,'take',1)).status,302);
   assert.equal((await decide(id,'approve',2,{breederId:b.id})).status,422);
   assert.equal((await u.visit('/app/invitation',{intent,confirm:'yes'})).status,422);
   assert.equal((await u.visit(path)).status,404);
   assert.equal(await one('SELECT FROM iam_attribution WHERE owner_id=$1',u.id),undefined);
   assert.equal(await one('SELECT FROM iam_invitations WHERE accepted_by=$1',u.id),undefined);
 });
});
