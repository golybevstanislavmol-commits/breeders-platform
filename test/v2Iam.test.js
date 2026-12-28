const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');

const start = async t => {
  const ctx = await startLocal({iam:true, onBlocked(){assert.fail('external request')}});
  t.after(() => ctx.close());
  return ctx;
};

test('IAM-01 AC-01-01 AC-01-02 AC-01-03 AC-01-04 · клуб и закрытые входные маршруты', async t => {
  const {base,db} = await start(t);
  const home = await fetch(base).then(r=>r.text());
  for (const label of ['Подать заявку заводчика','Я уже покупал у вас','Я взял щенка или котёнка','Войти','Задать вопрос']) assert.ok(home.includes(label),label);
  assert.equal((await require('../src/services/v2/iam').landing({}, {signedIn:false,target:'product'})).showPrice,false);
  assert.ok((await db.query('SELECT FROM iam_memberships')).rowCount===0);
  for(const path of ['/app/shop','/app/product/1','/app/promo/7','/app/shop/suggest?q=klatz','/app/shop/count']){
    const r = await fetch(base+path,{redirect:'manual'});
    assert.ok([302,403].includes(r.status),path);
    assert.doesNotMatch(await r.text(),/KLATZ|₽|price|discount/i);
  }
  const registration=await fetch(base+'/register',{redirect:'manual'});
  assert.equal(registration.status,302);
  assert.equal(registration.headers.get('location'),'/join/breeder');
  assert.equal((await fetch(base+'/register',{method:'POST',redirect:'manual'})).status,403);
  const info=await fetch(base+'/family').then(r=>r.text());
  assert.match(info,/Нет приглашения/);
  assert.match(info,/питомник/);
  assert.match(info,/заявк/);
  assert.equal((await db.query('SELECT FROM iam_applications')).rowCount,0);
});
const bcrypt = require('bcryptjs');
async function account(ctx,n,role='breeder',verified=true) {
  const phone = '+7900000'+String(n).padStart(4,'0');
  const q = await ctx.db.query(`INSERT INTO users(phone,password_hash,name,role,referral_code)
    VALUES($1,$2,'Ирина',$3,$4) RETURNING id`,[phone,await bcrypt.hash(ctx.password,4),role,'IAM'+n]);
  const id = q.rows[0].id;
  if (verified) await ctx.db.query('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',[id,phone]);
  let cookie='';
  async function visit(path, data) {
    const r=await fetch(ctx.base+path,{redirect:'manual',headers:{cookie},...(data && {method:'POST',body:new URLSearchParams(data)})});
    if (r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
    return {status:r.status,to:r.headers.get('location'),html:await r.text()};
  }
  async function login(){return visit('/login',{phone,password:ctx.password})}
  return {id,visit,login,phone};
}

test('IAM-03 AC-43-05 · независимые основания и устаревшее переключение',async t=>{
  const ctx=await start(t), a=await account(ctx,11);
  await a.login();
  assert.equal((await a.visit('/app/cart')).status,403);
  assert.equal((await a.visit('/app/membership',{kind:'owner',epoch:1})).status,403);
  assert.deepEqual((await require('../src/services/v2/iam').upgradeRoles({}, {staff:true,ownerGranted:false})).canActAsOwner,false);
  await ctx.db.query(`insert into iam_memberships(user_id,kind,status,basis) values($1,'owner','approved','invite'),($1,'breeder','pending','application')`,[a.id]);
  await a.visit('/app');
  const {rows:[active]}=await ctx.db.query('SELECT * FROM iam_active WHERE user_id=$1',[a.id]);
  const other=active.kind==='owner'?'breeder':'owner';
  assert.equal((await a.visit('/app/membership',{kind:other,epoch:active.epoch})).status,302);
  assert.equal((await a.visit('/app/membership',{kind:active.kind,epoch:active.epoch})).status,409);
  await a.visit('/app/application/'+active.kind,active.kind==='owner'?owner:breeder);
  assert.equal((await ctx.db.query('SELECT kind FROM iam_active WHERE user_id=$1',[a.id])).rows[0].kind,other);
});

const breeder={name:'Ирина',city:'Тула',breeds:'Колли',kennel:'Клевер'};
const owner={name:'Ирина',city:'Тула',kennel:'Имя питомника',species:'dog',breed:'Колли',age:'3 месяца'};

test('IAM-05 AC-02-02 AC-02-03 AC-02-04 AC-04-04 AC-43-04 · проверка телефона, полей, гонка заявок и сохранение цели',async t=>{
  const ctx=await start(t), a=await account(ctx,1), b=await account(ctx,2,'breeder',false);
  await a.visit('/app/product/14');
  await a.login(); await b.login();
  const apply='/app/application/breeder';
  assert.equal((await b.visit(apply,breeder)).status,403);
  assert.equal((await a.visit(apply,{...breeder,kennel:'',url:'javascript:bad'})).status,422);
  assert.equal((await a.visit('/app/application/owner',breeder)).status,422);
  assert.equal((await a.visit('/app/application/owner',{...owner,species:'invalid'})).status,422);
  const results = await Promise.all([a.visit(apply,breeder),a.visit(apply,breeder)]);
  assert.ok(results.every(r=>r.status===302 && r.to==='/app/product/14'));
  const {rows}=await ctx.db.query('SELECT * FROM iam_applications');
  assert.equal(rows.length,1);
  assert.equal(rows[0].assigned_to,null);
  assert.equal(rows[0].target,'/app/product/14');
  assert.equal((await a.visit('/app/application/owner',owner)).status,302);
  assert.equal((await a.visit('/app/application/owner')).html.includes('Имя питомника'),true);
  assert.equal((await require('../src/services/v2/iam').application({},{group:'owner',duplicate:true})).newApplications,0);
});

test('IAM-05 AC-02-05 AC-02-06 · очередь, уточнение и отказ с повторной подачей',async t=>{
  const ctx=await start(t), a=await account(ctx,3), m=await account(ctx,4,'manager'), n=await account(ctx,5,'manager');
  await a.login();await m.login();await n.login();
  const apply='/app/application/breeder';
  await a.visit(apply,breeder);
  const list='/manager/applications';
  assert.equal((await a.visit(list)).status,403);
  const admin=await account(ctx,6);
  await admin.visit('/login',{phone:ctx.adminPhone,password:ctx.password});
  assert.equal((await admin.visit(list)).status,403);
  const entry=list+'/1';
  const takes=await Promise.all([m.visit(entry,{action:'take',revision:1}),n.visit(entry,{action:'take',revision:1})]);
  assert.equal(takes.filter(x=>x.status===302).length,1);
  const [taken,other]=takes[0].status===302?[m,n]:[n,m];
  assert.equal((await other.visit(entry,{action:'approve',revision:2})).status,403);
  assert.doesNotMatch((await other.visit(list)).html,/Клевер/);
  assert.equal((await taken.visit(entry,{action:'ask',revision:2,reason:'Уточните город'})).status,302);
  assert.match((await a.visit(apply)).html,/Уточните город/);
  assert.match((await a.visit('/app/product/1')).html,/returnTo=/);
  assert.equal((await a.visit(apply,{...breeder,city:'Москва',revision:3,returnTo:'/app/product/1'})).to,'/app/product/1');
  assert.match((await taken.visit(list)).html,/Москва/);
  assert.equal((await taken.visit(entry,{action:'deny',revision:4,reason:'Укажите питомник',internal:'Только сотруднику'})).status,302);
  const text=(await a.visit(apply)).html;
  assert.match(text,/Укажите питомник/);assert.doesNotMatch(text,/Только сотруднику/);
  assert.equal((await a.visit(apply,{...breeder,revision:5})).status,302);
  const {rows:[app]}=await ctx.db.query('SELECT * FROM iam_applications');
  assert.equal(app.assigned_to,taken.id);
  assert.equal((await ctx.db.query("select from iam_application_events where action='deny'")).rowCount,1);
});

test('IAM-06 AC-02-07 AC-02-08 AC-05-04 AC-05-05 AC-33-01 · решение и уведомление ровно один раз',async t=>{
  const ctx=await start(t), m=await account(ctx,9,'manager');
  await m.login();
  for(const i of [1,2]){
    const a=await account(ctx,20+i);
    if(i===2) await ctx.db.query('update users set tg_chat_id=12 where id=$1',[a.id]);
    await a.login(); await a.visit('/app/application/breeder',breeder);
    assert.equal((await a.visit('/app/checkout')).status,403);
    assert.equal((await a.visit('/app/orders')).status,403);
    assert.equal((await a.visit('/app/order',{group:'owner'})).status,403);
    const path='/manager/applications/'+i;
    assert.equal((await m.visit(path,{action:'take',revision:1})).status,302);
    const result=await Promise.all([1,2].map(()=>m.visit(path,{action:'approve',revision:2})));
    assert.deepEqual(result.map(r=>r.status).sort(),[302,409]);
    assert.equal((await a.visit('/app')).to,'/app/shop');
  }
  const {rows}=await ctx.db.query('SELECT channel FROM iam_approval_notices ORDER BY user_id');
  assert.deepEqual(rows.map(r=>r.channel),['sms','telegram']);
  assert.equal((await require('../src/services/v2/iam').access({},{membership:'pending',path:'checkout'})).allowed,false);
});
test('IAM-01 AC-01-03 · одобренный клиент возвращается к актуальной акции своей группы один раз',async t=>{
  const ctx=await start(t), u=await account(ctx,31);
  await ctx.db.query(`insert into iam_memberships(user_id,kind,status,basis) values ($1,'breeder','approved','archive')`,[u.id]);
  const {rows:[p]}=await ctx.db.query("insert into promotions(title,body) values ('Акция клуба','Только в этом месяце') returning id");
  const url='/app/promo/'+p.id;
  await u.visit(url); await u.login();
  assert.equal((await u.visit('/app')).to,url);
  assert.match((await u.visit(url)).html,/Только в этом месяце/);
  await ctx.db.query('update promotions set ends_on=current_date-1 where id=$1',[p.id]);
  const expired=await u.visit(url);
  assert.doesNotMatch(expired.html,/Только в этом месяце/);
  assert.match(expired.html,/недоступн|завершил/);
  assert.equal((await u.visit('/app')).to,'/app/shop');
});

test('IAM-03 IAM-04 · при переносе учитываем только основного подтверждённого покупателя и не перетираем отказ',async t=>{
  const ctx=await start(t), old=await account(ctx,32), plain=await account(ctx,33), other=await account(ctx,34,'manager');
  for(const user of [old,plain,other]) await ctx.db.query(`INSERT INTO orders(user_id,items,address,total,status)
    VALUES($1,'[]','Тест',50,'delivered')`,[user.id]);
  await ctx.db.query('delete from verified_phones where uid=$1',[plain.id]);
  for(const u of [old,plain,other]) await u.login();
  assert.deepEqual((await ctx.db.query('SELECT user_id,kind FROM iam_memberships')).rows,[{user_id:old.id,kind:'breeder'}]);
  await ctx.db.query("UPDATE iam_memberships SET status='denied' WHERE user_id=$1",[old.id]);
  await old.login();
  assert.equal((await old.visit('/app/shop')).status,403);
  assert.equal((await ctx.db.query('SELECT FROM points')).rowCount,0);
  await ctx.db.query("INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,false),($1,'+79000000099',true)",[plain.id,plain.phone]);
  await plain.login();
  assert.equal((await plain.visit('/app/shop')).status,403);
  assert.equal((await plain.visit('/app/application/breeder',breeder)).status,302);
  assert.equal((await ctx.db.query('SELECT status FROM iam_memberships WHERE user_id=$1',[plain.id])).rows[0].status,'pending');
});

test('IAM-05 AC-02-06 · срок по рабочим часам и подмена на время отсутствия',async t=>{
  const ctx=await start(t), a=await account(ctx,35), lead=await account(ctx,36,'lead_manager'), m=await account(ctx,37,'manager');
  await a.login();await lead.login();await m.login();
  const base='/manager/applications';
  const policy={hours:'2',from:'9',to:'18',days:['1','2','3','4','5'].join(',')};
  assert.equal((await m.visit(base+'/settings',policy)).status,403);
  assert.equal((await lead.visit(base+'/settings',policy)).status,302);
  const {deadline}=require('../src/services/v2/applications');
  assert.equal(deadline(new Date('2026-12-25T14:00:00Z'),policy).toISOString(),'2026-12-28T07:00:00.000Z');
  await a.visit('/app/application/owner',owner);
  assert.ok((await ctx.db.query('SELECT due_at FROM iam_applications')).rows[0].due_at);
  await ctx.db.query("update iam_applications set due_at=now()-interval '1 minute'");
  assert.match((await lead.visit(base)).html,/Превышен срок/);
  assert.equal((await m.visit(base+'/1',{action:'take',revision:1})).status,302);
  await ctx.db.query("insert into iam_absences values ($1,now()+interval '1 day')",[m.id]);
  assert.equal((await m.visit(base+'/1',{action:'approve',revision:2})).status,403);
  assert.equal((await lead.visit(base+'/1',{action:'take',revision:2})).status,302);
  assert.equal((await lead.visit(base+'/1',{action:'approve',revision:3})).status,302);
  assert.equal((await ctx.db.query('SELECT FROM iam_attribution')).rowCount,0);
  assert.equal((await ctx.db.query('SELECT FROM iam_pets')).rowCount,1);
});
test('IAM-08 · телефон входа не становится публичным контактом питомника',async t=>{
  const ctx=await start(t),u=await account(ctx,38);
  await ctx.db.query("insert into iam_memberships(user_id,kind,status,basis) values ($1,'breeder','approved','archive')",[u.id]);
  await u.login();
  await u.visit('/app/site',{slug:'quiet',title:'Питомник',species:'dog'});
  assert.deepEqual((await ctx.db.query('SELECT phone,email from kennel_sites WHERE user_id=$1',[u.id])).rows,[{phone:null,email:null}]);
  await ctx.db.query("INSERT INTO photos(user_id,kennel_id,key,album,data,thumb) SELECT user_id,id,'iamprivate12','dog','test','test' FROM kennel_sites WHERE user_id=$1",[u.id]);
  const urls=['/k/quiet','/p/iamprivate12.webp'];
  for(const path of urls) assert.equal((await u.visit(path)).status,200,path);
  await ctx.db.query("UPDATE iam_memberships SET status='denied' WHERE user_id=$1",[u.id]);
  for(const path of urls) assert.equal((await u.visit(path)).status,404,path);
  await ctx.db.query("UPDATE kennel_sites SET published=true WHERE user_id=$1",[u.id]);
  for(const path of urls) assert.equal((await u.visit(path)).status,200,path);

});
