'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startLocal } = require('../scripts/local-test');

test('IAM-07 AC-44-01 previews and repeated accepts spend one invitation', async () => {
  const { invitation } = require('../src/services/v2/invitation');
  const ctx = {};
  assert.deepStrictEqual((await invitation(ctx, {sms:true,visits:2,accepts:2})).consumed, 1);
  assert.equal((await invitation(ctx, {sms:false,visits:2,accepts:2})).consumed, 0);
  assert.equal((await invitation(ctx, {sms:true,visits:2,accepts:0})).consumed, 0);
});

test('IAM-08 AC-15-01 only one recipient for the family', async () => {
  const { attribution } = require('../src/services/v2/invitation');
  const ctx = {};
  assert.deepStrictEqual((await attribution(ctx, {verifiedLinks:2,manualOverride:false})).rewardRecipients, 1);
  assert.equal((await attribution(ctx, {verifiedLinks:0,manualOverride:false})).rewardRecipients, 0);
});

async function setup(t) {
  const { base, db, close, password } = await startLocal({ iam:true, onBlocked:() => assert.fail('external request') });
  t.after(close);
  const one = async (sql, ...params) => (await db.query(sql,params)).rows[0];
  let n = 1000;
  async function account(kind, role='breeder') {
    const phone = '+7900000' + (++n);
    const {id} = await one(`INSERT INTO users(phone,role,name,kennel,referral_code,password_hash)
      SELECT $1,$2,$3,$4,$5,password_hash FROM users WHERE is_admin LIMIT 1 RETURNING id`,
    phone,role,'Участник'+n,'Питомник'+n,'R'+n);
    if (kind) await db.query(`INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','legacy')`,[id,kind]);
    let cookie = '';
    async function request(path, body) {
      const res = await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(body && {method:'POST',body:new URLSearchParams(body)})});
      if (res.headers.has('set-cookie')) cookie=res.headers.get('set-cookie').split(';')[0];
      return {status:res.status,location:res.headers.get('location'),body:await res.text(),headers:res.headers};
    }
    const login = await request('/login',{phone,password});
    assert.ok([302,303].includes(login.status),login.status);
    // The SMS handler owns proof creation. Seed only its server-side result on this session.
    async function proof(uid=id,until=Date.now()+300000) {
      const sid=decodeURIComponent(cookie.split('=')[1]).split('.')[0].slice(2);
      const updated=await one(`UPDATE session SET sess = jsonb_set(sess::jsonb,'{iamProof}', $2::jsonb)
        WHERE sid=$1 RETURNING sess->>'uid' AS uid`, sid,JSON.stringify({uid,phone,epoch:0,until}));
      assert.equal(updated?.uid,String(id));
    }
    async function acceptForm(path) {
      if (path) assert.equal((await request(path)).status,200);
      await proof();
      const form=await request('/app/invitation');
      assert.equal(form.status,200);
      assert.match(form.body,/Принять приглашение/);
      return {intent:form.body.match(/name="intent" value="([^"]+)"/)[1],confirm:'yes'};
    }
    return {id, phone, request, proof, acceptForm};
  }
  async function issue(b, body={species:'dog'}) {
    const result = await b.request('/app/invitations',body);
    assert.equal(result.status,303);
    const issued = await b.request(result.location);
    assert.match(issued.body,/14 дней/);
    assert.match(issued.headers.get('cache-control'),/no-store/);
    return issued.body.match(/\/invite\/[A-Za-z0-9_-]{43}/)[0];
  }
  return {db,one,issue,account};
}

test('IAM-07 AC-04-01 AC-04-02 AC-44-01 AC-44-02 transfer, masked preview, SMS and concurrent confirmation',async t=>{
  const {one,account,issue}=await setup(t);
  const breeder=await account('breeder'), second=await account('breeder');
  const a=await account('owner'), b=await account('owner');
  const {id:k}=await one("INSERT INTO kennel_sites(user_id,slug,title,species,published) VALUES($1,'luna','Луна','cat',true) RETURNING id",breeder.id);
  const {id:l}=await one("INSERT INTO site_litters(user_id,kennel_id,breed) VALUES($1,$2,'Британец') RETURNING id",breeder.id,k);
  const {id:kid}=await one("INSERT INTO offspring(user_id,kennel_id,litter_id,name,note) VALUES($1,$2,$3,'Пушок','Секрет') RETURNING id",breeder.id,k,l);
  assert.equal((await second.request('/app/invitations?kid='+kid)).status,404);
  assert.equal((await second.request('/app/invitations',{kid})).status,404);
  assert.match((await breeder.request('/app/invitations?kid='+kid)).body,/Пушок/);
  const path=await issue(breeder,{kid,feed:'Корм <кот>',species:'dog'});
  assert.equal((await breeder.request('/app/invitations',{kid})).status,409);
  const row=await one('SELECT *, expires_at-created_at = interval \'336 hours\' AS valid FROM iam_invitations');
  assert.ok(row.valid);
  assert.equal(row.species,'cat');
  assert.equal(JSON.stringify(row).includes(path.split('/').pop()),false);
  for(let i=0;i<2;i++){
    const opened=await a.request(path);
    assert.match(opened.body,/Сменить аккаунт/);
    assert.match(opened.body,new RegExp(a.phone.slice(-4)));
    assert.doesNotMatch(opened.body,/Луна|Корм|Пушок|Секрет|Принять приглашение/);
    assert.equal(opened.headers.get('referrer-policy'),'strict-origin');
  }
  assert.equal((await a.request('/app/invitation',{confirm:'yes',sms:true})).status,403);
  await a.proof(b.id);
  assert.doesNotMatch((await a.request('/app/invitation')).body,/Принять приглашение/);
  await a.proof(a.id,Date.now()-10);
  assert.doesNotMatch((await a.request('/app/invitation')).body,/Принять приглашение/);
  assert.equal((await one('SELECT accepted_by FROM iam_invitations')).accepted_by,null);
  const authA=await a.acceptForm(path), authB=await b.acceptForm(path);
  const results=await Promise.all([a.request('/app/invitation',authA),b.request('/app/invitation',authB)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
  const [winner,loser]=results[0].status===303?[a,b]:[b,a];
  assert.equal((await one('SELECT accepted_by FROM iam_invitations')).accepted_by,winner.id);
  const resume=await winner.request(path);
  assert.match(resume.location,/^\/app\/pets\?pet=/);
  const pets=(await winner.request(resume.location)).body;
  assert.match(pets,/Пушок/);
  assert.match(pets,/Корм &lt;кот&gt;/);
  assert.match(pets,/\/k\/luna/);
  assert.doesNotMatch(pets,/Секрет/);
  assert.doesNotMatch((await loser.request(path)).body,/Пушок|Луна|Корм|Участник/);
  assert.equal((await loser.request(resume.location)).status,404);
  assert.equal((await breeder.request('/app/invitations/'+row.id+'/revoke',{})).status,409);
});

test('IAM-07 AC-04-03 AC-44-02 expired, revoked, swapped and self links',async t=>{
  const {db,account,issue,one}=await setup(t);
  const breeder=await account('breeder'), other=await account('breeder');
  const path=await issue(breeder);
  const id=(await one('SELECT id FROM iam_invitations')).id;
  const form=await other.acceptForm(path);
  assert.equal((await other.request('/app/invitations/'+id+'/revoke',{})).status,404);
  assert.equal((await breeder.request('/app/invitations/'+id+'/revoke',{})).status,303);
  assert.equal((await other.request('/app/invitation',form)).status,409);
  const next=await issue(breeder);
  const newForm=await other.acceptForm(next);
  assert.equal((await breeder.request('/app/invitation',await breeder.acceptForm(next))).status,403);
  const third=await issue(breeder);
  await other.request(third);
  assert.equal((await other.request('/app/invitation',newForm)).status,403);
  await db.query("UPDATE iam_invitations SET created_at=now()-interval '16 days',expires_at=now()-interval '2 days'");
  for (const p of [next,path,'/invite/missing']) assert.match((await other.request(p)).body,/новую ссылку/);
  const fresh=await issue(breeder);
  await other.request(fresh);
  const switched=await other.request('/invite/switch',{});
  assert.equal(switched.location,'/join/invite');
  assert.doesNotMatch((await other.request(fresh)).body,/Сменить аккаунт|Принять приглашение/);
  assert.equal((await one('SELECT COUNT(*)::int AS n FROM iam_pets')).n,0);
});

test('IAM-08 AC-04-06 AC-15-01 AC-44-03 AC-44-04 AC-44-05 owner, separate links and lead correction',async t=>{
  const {db,account,issue,one}=await setup(t);
  const breeder=await account('breeder'), other=await account('breeder'), owner=await account('breeder');
  const lead=await account(null,'lead_manager'), manager=await account(null,'manager');
  const {linkApplication}=require('../src/services/v2/invitation');
  const applicant=await account('owner');
  await linkApplication(db,applicant.id,null,{kennel:'Заявленный',species:'cat',pet:'Том'});
  assert.match((await applicant.request('/app/pets')).body,/Заявленный/);
  assert.equal(await one('SELECT * FROM iam_attribution'),undefined);
  const verified=await account('owner');
  await linkApplication(db,verified.id,other.id,{kennel:'Питомник1002',species:'cat',pet:'Фея'});
  assert.equal((await one('SELECT breeder_id FROM iam_attribution WHERE owner_id=$1',verified.id)).breeder_id,other.id);
  const petIds=[];
  for (const [b,feed] of [[breeder,'Север'],[other,'Юг']]){
    const path=await issue(b,{species:'cat',feed});
    const result=await owner.request('/app/invitation',await owner.acceptForm(path));
    assert.equal(result.status,303);
    if(!petIds.length) assert.equal(result.location,'/app/shop');
    const {id}=await one('SELECT id FROM iam_pets WHERE owner_id=$1 ORDER BY id DESC LIMIT 1',owner.id);
    if(petIds.length) assert.equal(result.location,'/app/pets?pet='+id);
    petIds.push(id);
  }
  const {n}=await one("SELECT count(*)::int n FROM iam_memberships WHERE user_id=$1 AND status='approved'",owner.id);
  assert.equal(n,2);
  const pets=(await owner.request('/app/pets')).body;
  assert.match(pets,/Север/);
  assert.match(pets,/Юг/);
  const current=()=>one('SELECT * FROM iam_attribution WHERE owner_id=$1',owner.id);
  assert.equal((await current()).breeder_id,breeder.id);
  const history=(await other.request('/app/invitations')).body;
  assert.match(history,/Принято/);
  assert.doesNotMatch(history,/Север|Питомник1001|Участник1003/);
  const report='/app/pets/'+petIds[0]+'/report';
  assert.equal((await applicant.request(report,{reason:'Ошибка'})).status,404);
  assert.equal((await owner.request(report,{reason:'Указан другой питомник'})).status,303);
  assert.match((await lead.request('/manager/attribution')).body,/Указан другой питомник/);
  const {id}=await one('SELECT id FROM iam_attribution_cases');
  const resolve='/manager/attribution/'+id;
  const decision={breeder:other.id,reason:'Проверено по документам'};
  assert.equal((await manager.request(resolve,decision)).status,403);
  assert.equal((await lead.request(resolve,{...decision,reason:''})).status,422);
  assert.equal((await lead.request(resolve,{...decision,breeder:owner.id})).status,422);
  const results=await Promise.all([lead.request(resolve,decision),lead.request(resolve,decision)]);
  assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
  assert.equal((await current()).breeder_id,other.id);
  const after=(await owner.request('/app/pets')).body;
  assert.doesNotMatch(after,/Питомник1001|Проверено по документам/);
  const audit=await one('SELECT * FROM iam_attribution_cases WHERE id=$1',id);
  assert.equal(audit.resolved_by,lead.id);
  assert.equal(audit.decision,decision.reason);
  assert.equal(audit.previous_breeder,breeder.id);
  assert.equal(audit.new_breeder,other.id);
  assert.equal((await owner.request(report,{reason:'Удалить связь'})).status,303);
  const next=await one('SELECT id FROM iam_attribution_cases WHERE resolved_at IS NULL');
  assert.equal((await lead.request('/manager/attribution/'+next.id,{breeder:'none',reason:'Ошибочная запись'})).status,303);
  assert.equal((await current()).pet_id,petIds[1]);
  assert.equal((await one('SELECT count(*)::int n FROM points')).n,0);
});

test('IAM-07 AC-04-02 AC-04-04 pending application, inactive breeder and confirmed product',async t=>{
  const {db,one,account,issue}=await setup(t);
  const breeder=await account('breeder'), owner=await account('owner');
  await db.query("UPDATE iam_memberships SET status='clarify' WHERE user_id=$1",[owner.id]);
  await db.query(`INSERT INTO iam_applications(user_id,kind,details,reason)
    VALUES ($1,'owner','{}','Нужна секретная справка')`,[owner.id]);
  const {id}=await one(`INSERT INTO products(brand,name,pack,price)
    VALUES('Тест','Котята','1 кг',1999) RETURNING id`);
  assert.match((await breeder.request('/app/invitations?q='+encodeURIComponent('Котята'))).body,/Котята/);
  assert.equal((await owner.request('/app/invitations',{species:'dog'})).status,403);
  const path=await issue(breeder,{species:'cat',product:id});
  const form=await owner.acceptForm(path);
  await db.query("UPDATE iam_memberships SET status='denied' WHERE user_id=$1",[breeder.id]);
  assert.equal((await owner.request('/app/invitation',form)).status,422);
  assert.equal((await one('SELECT accepted_by FROM iam_invitations')).accepted_by,null);
  assert.equal((await one('SELECT status FROM iam_memberships WHERE user_id=$1',owner.id)).status,'clarify');
  await db.query("UPDATE iam_memberships SET status='approved' WHERE user_id=$1",[breeder.id]);
  const opened=await owner.request(path);
  assert.doesNotMatch(opened.body,/справка|Котята|1999/);
  const confirmed=await owner.request('/app/invitation',await owner.acceptForm(path));
  assert.equal(confirmed.status,303);
  assert.equal(confirmed.location,'/app/shop?recommended='+id);
  assert.match((await owner.request('/app/pets')).body,new RegExp('/app/shop\\?recommended='+id));
  assert.deepEqual(await one(`SELECT m.status,m.basis,a.reason FROM iam_memberships m JOIN iam_applications a
    USING(user_id,kind) WHERE m.user_id=$1`,owner.id),{status:'approved',basis:'invite',reason:null});
  await db.query('UPDATE products SET active=false WHERE id=$1',[id]);
  assert.doesNotMatch((await owner.request("/app/pets")).body,/Котята/);
  assert.equal((await breeder.request('/app/invitations',{species:'cat',product:id})).status,422);
});

test('IAM-07 IAM-08 HOME-02 AC-04-01 AC-17-04 AC-17-07 AC-31-05 AC-31-06 · дата, питомник и рекомендации после уточнения связи',async t=>{
  const {db,one,account,issue}=await setup(t);
  const breeder=await account('breeder'),replacement=await account('breeder'),owner=await account('owner');
  const lead=await account(null,'lead_manager');
  const {id:k}=await one("INSERT INTO kennel_sites(user_id,slug,title,species,published) VALUES($1,'sun','Солнце','cat',false) RETURNING id",breeder.id);
  const {id:l}=await one("INSERT INTO site_litters(user_id,kennel_id,breed,birth_date) VALUES($1,$2,'Британец','2025-03-04') RETURNING id",breeder.id,k);
  const {id:kid}=await one("INSERT INTO offspring(user_id,kennel_id,litter_id,name) VALUES($1,$2,$3,'Пушок') RETURNING id",breeder.id,k,l);
  const publish={action:'publish',kennelId:k,confirm:'1',sharePhone:'1',phone:'+79000009991'};
  assert.equal((await breeder.request('/app/home/kennels',publish)).status,303);
  const {id:product}=await one("INSERT INTO products(brand,name,pack,price) VALUES('Тест','Для британцев','2 кг',1500) RETURNING id");
  const path=await issue(breeder,{kid,feed:'Привычная индейка',product});
  const result=await owner.request('/app/invitation',await owner.acceptForm(path));
  assert.equal(result.status,303);
  const pet=await one('SELECT id,born::text FROM iam_pets WHERE owner_id=$1',owner.id);
  assert.equal(pet.born,'2025-03-04');
  const profile='/app/home/pets?id='+pet.id,card='/app/pets?pet='+pet.id;
  const desk='/manager/repeat/u'+owner.id+'?kind=owner&target='+pet.id;
  const pages=async()=>{
    const responses=await Promise.all([owner.request(card),owner.request(profile),lead.request(desk)]);
    for(const r of responses)assert.equal(r.status,200);
    return responses.map(r=>r.body);
  };
  const before=await pages();
  assert.match(before[2],/Рекомендация заводчика · Привычная индейка · Для британцев · 2 кг/);
  for(const html of before){
    assert.match(html,/04\.03\.2025 · \d+ (?:год|лет|мес\.|дн\.)/);
    assert.match(html,/Солнце/);
    assert.match(html,/Привычная индейка/);
    assert.ok(!html.includes(breeder.phone));
  }
  for(const html of before.slice(0,2)){
    assert.match(html,/href="\/nurseries\/sun"/);
    assert.match(html,/tel:\+79000009991/);
  }
  await breeder.request('/app/home/kennels',{...publish,sharePhone:'0'});
  assert.equal((await owner.request('/app/home/pets',{action:'pet',petId:pet.id,pet:'Пушок',breed:'Британец',species:'cat',born:'2025-03-07'})).status,303);
  for(const html of await pages()){
    assert.doesNotMatch(html,/79000009991|04\.03\.2025/);
    assert.match(html,/07\.03\.2025/);
  }
  await owner.request('/app/pets/'+pet.id+'/report',{reason:'Уточнить питомник'});
  for(const html of await pages())assert.doesNotMatch(html,/Солнце|Привычная индейка|\/nurseries\/sun/);
  const {id}=await one('SELECT id FROM iam_attribution_cases WHERE pet_id=$1',pet.id);
  assert.equal((await lead.request('/manager/attribution/'+id,{reason:'Проверка',breeder:replacement.id})).status,303);
  const after=await pages();
  for(const html of after){
    assert.doesNotMatch(html,/Солнце|Привычная индейка|\/nurseries\/sun/);
    assert.ok(!html.includes(replacement.phone));
    assert.match(html,/07\.03\.2025/);
  }
  assert.match(after[2],/Участник1002/);
  assert.match(after[2],/Питомник1002/);
  const attribution=await one('SELECT breeder_id FROM iam_attribution WHERE owner_id=$1',owner.id);
  assert.equal(attribution.breeder_id,replacement.id);
  const migrate=require('node:fs').readFileSync(require.resolve('../src/db/v2-home.sql'),'utf8');
  await db.query("DELETE FROM settings WHERE key='v2_pet_birth_from_invitation'");
  await db.query(migrate);
  assert.equal((await one('SELECT born::text FROM iam_pets WHERE id=$1',pet.id)).born,'2025-03-07');
  await db.query("UPDATE iam_pets SET born=NULL WHERE id=$1",[pet.id]);
  await db.query("DELETE FROM settings WHERE key='v2_pet_birth_from_invitation'");
  await db.query(migrate);
  assert.equal((await one('SELECT born::text FROM iam_pets WHERE id=$1',pet.id)).born,'2025-03-04');
  await db.query("UPDATE iam_pets SET born=NULL WHERE id=$1",[pet.id]);
  await db.query(migrate);
  assert.equal((await one('SELECT born FROM iam_pets WHERE id=$1',pet.id)).born,null);
});
