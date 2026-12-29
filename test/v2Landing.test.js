'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');

test('IAM-01 AC-01-01 AC-01-02 AC-01-03 · полный лендинг до и после входа',async t=>{
  const {base,db,close,adminPhone,password}=await startLocal({iam:true,onBlocked(){assert.fail('external call')}});
  t.after(close);
  let cookie='';
  async function visit(path,fields){
    const r=await fetch(base+path,{redirect:'manual',headers:{origin:base,cookie},
      ...(fields&&{method:'POST',body:new URLSearchParams(fields)})});
    if(r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
    return {status:r.status,to:r.headers.get('location'),cache:r.headers.get('cache-control'),body:await r.text()};
  }
  const guest=await visit('/');
  assert.equal(guest.status,200);
  assert.match(guest.cache,/no-store/);
  for(const value of ['Всё для питомника','demo-card','id="how"','id="tools"','Сайт питомника',
    'Календарь питомника','id="points"','Для кого клуб','final-cat','Подать заявку заводчика',
    'Я взял щенка или котёнка','Я уже покупал у вас'])assert.ok(guest.body.includes(value),value);
  for(const dest of ['/join/breeder','/family','/join/returning','/login','/rules','/help']){
    assert.ok(guest.body.includes('href="'+dest+'"'),dest);
    assert.equal((await visit(dest)).status,200,dest);
  }
  assert.doesNotMatch(guest.body,/href="\/(?:register|app)|Баллы не сгорают|Регистрация за минуту|https?:\/\/(?:fonts|telegram)/);
  const {rows:[{policy}]}=await db.query("SELECT policy FROM level_versions WHERE kind='breeder' ORDER BY starts_at DESC LIMIT 1");
  policy.tiers[0].rateBps=275;
  policy.tiers[0].offers=['Скрытая акция'];
  await db.query("INSERT INTO level_versions(kind,starts_at,policy) VALUES('breeder',now(),$1)",[policy]);
  const front=await visit('/');
  assert.ok(front.body.includes('2,75%'));
  assert.ok(!front.body.includes('Скрытая акция'));
  const customer='+79008008537';
  const {rows:[{id}]}=await db.query(`INSERT INTO users(name,phone,role,password_hash,referral_code)
    SELECT 'Имя клиента',$1,'breeder',password_hash,'LANDING' FROM users WHERE is_admin LIMIT 1 RETURNING id`,[customer]);
  await db.query('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',[id,customer]);
  await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'owner','approved','application')",[id]);
  await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,'owner')",[id]);
  for(const phone of [customer,adminPhone]){
    cookie='';
    assert.equal((await visit('/app/product/3')).to,'/');
    assert.equal((await visit('/')).status,200);
    assert.equal((await visit('/login',{phone,password})).status,302);
    const page=await visit('/');
    assert.equal(page.status,200);
    assert.ok(page.body.includes('id="tools"')&&page.body.includes('href="/app"'));
    assert.ok(!page.body.includes(phone)&&!page.body.includes('Имя клиента'));
    assert.doesNotMatch(page.body,/href="\/(?:login|join\/)/);
    assert.equal((await visit('/app')).to,phone===customer?'/app/product/3':'/admin/iam-sms');
    assert.equal((await visit('/logout',{})).to,'/');
    assert.ok((await visit('/')).body.includes('href="/login"'));
  }
});
