'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startLocal } = require('../scripts/local-test');

const password = 'testing-password';
const profile = { name:'Анна', password, password2:password };
const phone = n => '+7999011' + String(n).padStart(4, '0');

function browser(base) {
  let cookie = '';
  const call = async (url, fields) => {
    const response = await fetch(base + url, {
      headers:{ cookie, origin:base }, redirect:'manual',
      ...(fields && { method:'POST', body:new URLSearchParams(fields) })
    });
    if (response.headers.has('set-cookie')) cookie = response.headers.get('set-cookie').split(';')[0];
    return { status:response.status, location:response.headers.get('location'),
      cache:response.headers.get('cache-control'), body:await response.text() };
  };
  const submit = async (url, action, fields = {}) => {
    const form = await call(url);
    assert.equal(form.status, 200, url);
    assert.match(form.cache, /no-store/);
    const token = form.body.match(/name="token" value="([^"]+)"/)?.[1];
    const challenge = form.body.match(/name="challenge" value="(\d+)"/)?.[1];
    return call(url, { action, token, ...(challenge && {challenge}), ...fields });
  };
  return { call, submit, cookie:()=>cookie, login:(phone, password) => submit('/login','login',{phone,password}) };
}

test('IAM-02 · a disputed number never discloses an archive', async () => {
  const {identity} = require('../src/services/v2/identity');
  assert.deepStrictEqual((await identity({}, {verified:true,phoneReused:true})).showArchive, false);
});
test('IAM-04 · unique retail buyer requires no second application', async () => {
  const {archive} = require('../src/services/v2/identity');
  assert.deepStrictEqual((await archive({}, {verified:true,uniqueBuyer:true,retail:true})).requiresReview, false);
  assert.equal((await archive({}, {verified:true,uniqueBuyer:false,retail:true})).requiresReview, true);
});

test('IAM-02 IAM-04 · SMS, accounts and purchase records over HTTP', async t => {
  let blocked = 0;
  const { base, db, adminPhone, password:secret, close } = await startLocal({ iam:true, onBlocked() { blocked++; } });
  t.after(async () => { await close(); assert.equal(blocked, 0); });
  const row = async (...args) => (await db.query(...args)).rows[0];
  const sms = async n => (await row('SELECT code FROM iam_sms_outbox WHERE phone=$1 ORDER BY challenge_id DESC', [n]))?.code;
  const older = async (n, minutes = 2) => db.query("UPDATE phone_challenges SET created=created-$2*interval '1 minute' WHERE phone=$1", [n, minutes]);
  const send = async (b, url, n, fields) => {
    const reply = await b.submit(url,'send',{ phone:n, consent:'yes', ...fields });
    assert.equal(reply.location, url, reply.body.slice(-500));
    const code = await sms(n);
    assert.match(code, /^\d{6}$/);
    return code;
  };
  const confirm = async (b, url, n, fields) => b.submit(url,'verify',{code:await send(b,url,n,fields)});
  const account = async (n, role='breeder', guest=false) => row(`INSERT INTO users
    (phone,role,name,password_hash,referral_code,desk_guest) VALUES($1,$2,'Скрытое имя',$3,$4,$5) RETURNING id`,
    [guest?n.slice(1):n,role,guest?'!':await bcrypt.hash(password,4),randomUUID(),guest]);
  const user = async n => row('SELECT * FROM users WHERE phone=$1',[n]);
  const member = async id => row('SELECT * FROM iam_memberships WHERE user_id=$1',[id]);
  const join = '/join/owner', buyer = '/join/returning';
  const a = browser(base), old = browser(base);
  const admin = browser(base);
  const customer = phone(1);

  await t.test('IAM-02 AC-02-01 · consent, masked OTP, protected outbox, one account', async () => {
    assert.equal((await a.call(join,{action:'send',phone:customer})).status,403);
    assert.equal((await a.submit(join,'send',{phone:customer})).status,422);
    assert.equal(await sms(customer),undefined);
    const code = await send(a,join,customer);
    const form = (await a.call(join)).body;
    assert.match(form,/0001/);
    assert.ok(!form.includes(customer) && !form.includes(code));
    assert.equal((await a.call('/admin/iam-sms')).status,403);
    await admin.login(adminPhone,secret);
    assert.ok((await admin.call('/admin/iam-sms')).body.includes(code));
    assert.equal((await a.submit(join,'verify',{code})).location,join);
    assert.equal(await sms(customer),undefined);
    assert.equal((await a.submit(join,'verify',{code})).status,409);
    assert.equal((await a.submit(join,'complete',profile)).location,'/app/application/owner');
    const u = await user(customer);
    assert.equal((await row('SELECT uid FROM verified_phones WHERE phone=$1',[customer])).uid,u.id);
    assert.equal(await member(u.id),undefined);
    assert.equal((await a.call('/admin/iam-sms')).status,403);
  });

  await t.test('IAM-02 AC-03-02 · login required after SMS on an existing password account', async () => {
    await older(customer);
    const reply = await confirm(old,join,customer);
    assert.equal(reply.location,'/login');
    assert.notEqual((await old.call('/app/change-phone')).status,200);
    assert.equal((await row('SELECT count(*)::int n FROM users WHERE phone=$1',[customer])).n,1);
    await old.login(customer,password);
    assert.equal((await old.call('/app/change-phone')).status,200);
  });

  await t.test('IAM-02 AC-43-01 · OTP replacement, five minutes, lock after five failures, correction', async () => {
    const b = browser(base), n = phone(2);
    const original = await send(b,join,n);
    assert.equal((await b.submit(join,'resend')).status,429);
    await older(n);
    assert.equal((await b.submit(join,'resend')).location,join);
    const code = await sms(n);
    assert.notEqual(original,code);
    assert.equal((await b.submit(join,'verify',{code:original})).status,422);
    await older(n,6);
    assert.equal((await b.submit(join,'verify',{code})).status,422);
    assert.equal((await b.submit(join,'resend')).location,join);
    for (let i=1; i<=4; i++) assert.equal((await b.submit(join,'verify',{code:'000000'})).status,i===4?429:422);
    await older(n);
    assert.equal((await b.submit(join,'resend')).status,429);
    assert.equal((await b.submit(join,'change')).location,join);
    assert.ok(!(await b.call(join)).body.includes('one-time-code'));
    await send(b,join,phone(3));
    assert.equal((await b.submit(join,'support')).status,200);
    assert.ok(await row("SELECT id FROM iam_identity_cases WHERE reason='sms' AND phone=$1",[phone(3)]));
    assert.equal(await user(phone(3)),undefined);
    await db.query("UPDATE iam_otp_failures SET last_failure=now()-interval '16 minutes' WHERE phone=$1",[n]);
    await send(b,join,n);
    assert.equal(await user(n),undefined);
  });

  await t.test('IAM-02 AC-43-02 · prove both phones and revoke other sessions', async () => {
    const path = '/app/change-phone';
    await older(customer);
    const next = phone(4);
    const code = await send(a,path,customer,{newPhone:next});
    assert.equal(await sms(next),undefined);
    assert.equal((await a.submit(path,'verify',{code})).location,path);
    assert.equal((await user(customer)).phone,customer);
    const second = await sms(next);
    assert.ok(second);
    assert.equal((await a.submit(path,'verify',{code:second})).location,'/app');
    assert.equal(await user(customer),undefined);
    assert.equal((await user(next)).access_epoch,1);
    assert.equal((await a.call(path)).status,200);
    assert.notEqual((await old.call(path)).status,200);
  });

  await t.test('IAM-02 AC-03-05 · only verified login can reset and previous sessions expire', async () => {
    const reset = browser(base), path = '/recover', n = phone(4);
    const extra = phone(5);
    await db.query('INSERT INTO verified_phones(phone,uid) VALUES($1,$2)',[extra,(await user(n)).id]);
    assert.equal((await confirm(reset,path,extra)).location,'/recover/help');
    await older(n);
    assert.equal((await confirm(reset,path,n)).location,path);
    assert.equal((await reset.submit(path,'complete',{password:'short'})).status,422);
    assert.equal((await reset.submit(path,'complete',{password:'secure123',password2:'secure123'})).location,'/login');
    assert.ok(await bcrypt.compare('secure123',(await user(n)).password_hash));
    assert.notEqual((await a.call('/app/change-phone')).status,200);
  });

  await t.test('IAM-02 AC-43-03 · disputed login is blocked and lead review preserves old data', async () => {
    const b = browser(base), n = phone(4), path = '/recover/dispute';
    await older(n);
    const previous = await user(n);
    assert.match((await confirm(b,path,n)).body,/Нужно уточнить данные/);
    assert.equal((await b.login(n,'secure123')).location,'/login');
    assert.notEqual((await b.call('/app/change-phone')).status,200);
    const ticket = await row("SELECT * FROM iam_identity_cases WHERE phone=$1 AND reason='dispute'",[n]);
    assert.equal((await admin.call('/manager/identity')).status,403);
    const lead = browser(base);
    await account(phone(9),'lead_manager');
    await lead.login(phone(9),password);
    assert.equal((await lead.submit('/manager/identity','release',{id:ticket.id,evidence:'Личность проверена по документам'})).status,303);
    await older(n);
    await confirm(b,join,n);
    assert.equal((await b.submit(join,'complete',profile)).location,'/app/application/owner');
    assert.notEqual((await user(n)).id,previous.id);
    assert.equal((await row('SELECT name FROM users WHERE id=$1',[previous.id])).name,previous.name);
  });

  async function retail(n,status='Закрыт',disposition='customer') {
    const {id} = await row('INSERT INTO archive_contacts(phone,disposition) VALUES($1,$2) RETURNING id',[n,disposition]);
    await db.query(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES($1,'retail',now(),true,$2,123,'RUB',ARRAY[$3],$4)`,
      [randomUUID(),status,n,{lines:[{qty:1}],note:'секретный адрес'}]);
    return id;
  }

  await t.test('IAM-04 AC-03-03 · only confirmed retail buyer receives breeder rights', async () => {
    const b = browser(base), n = phone(11);
    await retail(n);
    assert.equal((await confirm(b,buyer,n)).location,buyer);
    assert.equal((await b.submit(buyer,'complete',profile)).location,'/app/shop');
    const membership = await member((await user(n)).id);
    assert.equal(membership.status,'approved');
    assert.equal(membership.kind,'breeder');
    assert.equal(membership.basis,'archive');
    for (const [i,status,contact] of [[12,'Отменён','customer'],[13,'Закрыт','recipient'],[14,'Закрыт','pending']]) {
      const client = browser(base), disputed = phone(i);
      await retail(disputed,status,contact);
      const response = await confirm(client,buyer,disputed);
      assert.match(response.body,/Нужно уточнить данные/);
      assert.doesNotMatch(response.body,/секретный адрес/);
      assert.equal(await user(disputed),undefined);
      assert.ok(await row("SELECT id FROM iam_identity_cases WHERE reason='archive' AND phone=$1",[disputed]));
    }
  });

  await t.test('IAM-04 AC-03-04 · independent order proof keeps a single guest and responsible manager', async () => {
    const b = browser(base), n = phone(15);
    const guest = await account(n,'breeder',true);
    const manager = await account(phone(16),'manager');
    const order = await row(`INSERT INTO orders(user_id,created_by,status,items,address,total)
      VALUES($1,$2,'delivered','[]','Скрытый адрес',900) RETURNING id`,[guest.id,manager.id]);
    await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES($1,$2,'owner','назначен')",['u'+guest.id,manager.id]);
    await confirm(b,buyer,n);
    assert.doesNotMatch((await b.call(buyer)).body,/Скрыт/);
    assert.equal((await b.submit(buyer,'complete',{...profile,name:'Скрытое имя',order:order.id})).location,'/app/shop');
    const u = await user(n);
    assert.equal(u.id,guest.id);
    assert.equal(u.desk_guest,false);
    assert.equal((await member(u.id)).status,'approved');
    assert.equal((await row('SELECT manager FROM analytics_actions WHERE subject=$1',['u'+u.id])).manager,manager.id);
    const collision = phone(17), other = browser(base);
    await account(collision,'breeder',true);
    await retail(collision);
    const blocked = await confirm(other,buyer,collision);
    assert.match(blocked.body,/Нужно уточнить данные/);
    assert.doesNotMatch(blocked.body,/Скрыт|секретный адрес/);
    assert.equal(await user(collision),undefined);
  });

  await t.test('IAM-02 AC-43-02 · lost number changes only after lead checks a prior verified channel', async () => {
    const b = browser(base), lead = browser(base), path = '/recover/help';
    const from = phone(18), to = phone(19), channel = phone(20);
    const original = await account(from);
    await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES($1,$2,true),($3,$2,false)',[from,original.id,channel]);
    await b.login(from,password);
    assert.match((await confirm(b,path,to,{oldPhone:from})).body,/Нужно уточнить данные/);
    const ticket = await row("SELECT * FROM iam_identity_cases WHERE phone=$1 AND reason='lost'",[to]);
    assert.equal((await b.call('/manager/identity')).status,403);
    await lead.login(phone(9),password);
    const fields = {id:ticket.id,evidence:'Проверено через дополнительный канал'};
    assert.equal((await lead.submit('/manager/identity','change',{...fields,channel:to})).status,409);
    assert.equal((await user(from)).id,original.id);
    assert.equal((await lead.submit('/manager/identity','change',{...fields,channel})).status,303);
    assert.equal((await user(to)).id,original.id);
    assert.notEqual((await b.call('/app/change-phone')).status,200);
    await retail(from);
    await confirm(b,join,from);
    assert.equal((await b.submit(join,'complete',profile)).location,'/app/application/owner');
    assert.equal(await member((await user(from)).id),undefined);
  });

  await t.test('IAM-02 AC-03-02 · invitation proof belongs to the logged-in account', async () => {
    const b = browser(base), n = phone(21), url = '/join/invite';
    const u = await account(n);
    await b.login(n,password);
    assert.equal((await confirm(b,url,n,{phone:phone(22)})).location,'/app/invitation');
    assert.equal(await sms(phone(22)),undefined);
    const session = await row("SELECT sess FROM session WHERE sess->>'uid'=$1 AND sess->'iamProof' IS NOT NULL",[String(u.id)]);
    assert.equal(session.sess.iamProof.uid,u.id);
    assert.equal(session.sess.iamProof.phone,n);
    assert.equal(session.sess.iamProof.epoch,0);
    assert.ok(session.sess.iamProof.until>Date.now());
  });

  await t.test('IAM-04 AC-03-03 · unresolved group and service contact stay private', async () => {
    for (const i of [23,24,28]) {
      const n = phone(i);
      await retail(n);
      if(i===28) {
        await assert.rejects(db.query('UPDATE archive_orders SET phones=ARRAY[$1,$2],group_id=NULL WHERE $1=ANY(phones)',[n,phone(29)]),{code:'23514'});
        const {id} = await row('INSERT INTO archive_groups(phones,roles) VALUES($1,$2) RETURNING id',[[n,phone(29)],{[n]:'delivery',[phone(29)]:'primary'}]);
        await db.query('UPDATE archive_orders SET phones=ARRAY[$1,$2],group_id=$3 WHERE $1=ANY(phones)',[n,phone(29),id]);
      } else if (i===23) {
        const {id} = await row('INSERT INTO archive_groups(phones,roles) VALUES($1,$2) RETURNING id',[[n,phone(25)],{[n]:'primary'}]);
        await db.query('UPDATE archive_orders SET phones=ARRAY[$1,$2],group_id=$3 WHERE $1=ANY(phones)',[n,phone(25),id]);
      } else {
        await db.query("UPDATE archive_orders SET data=data||$2::jsonb WHERE $1=ANY(phones)",[n,{service:[n]}]);
      }
      const response = await confirm(browser(base),buyer,n);
      assert.ok(response.body.includes('Нужно уточнить данные'));
      assert.equal(await user(n),undefined);
    }
  });

  await t.test('IAM-02 · SMS plus password confirms a legacy member, old proof cannot follow a number change',async ()=>{
    const b=browser(base), n=phone(34), u=await account(n);
    await confirm(b,join,n);
    assert.equal(await row('select * from verified_phones where uid=$1',[u.id]),undefined);
    await b.login(n,password);
    assert.equal((await row('select phone from verified_phones where uid=$1 and main',[u.id]))?.phone,n);
    assert.equal(await member(u.id),undefined);
    const {sess} = await row("SELECT sess FROM session WHERE sess->>'uid'=$1 AND sess->'iamProof' IS NOT NULL",[String(u.id)]);
    assert.equal(sess.iamProof.epoch,0);
    assert.equal(sess.iamProof.phone,n);
    const c=browser(base), oldPhone=phone(35), v=await account(oldPhone);
    await confirm(c,join,oldPhone);
    await db.query('update users set phone=$1 where id=$2',[phone(36),v.id]);
    await c.login(phone(36),password);
    assert.equal(await row("select from session where sess->>'uid'=$1 and sess->'iamProof' is not null",[String(v.id)]),undefined);
  });
  await t.test('IAM-04 · lead can allow a new application unrelated to a recipient record',async ()=>{
    const n=phone(37), b=browser(base), lead=browser(base);
    await retail(n,'Закрыт','recipient');
    await confirm(b,join,n);
    const ticket=await row("select id from iam_identity_cases where phone=$1 and reason='archive'",[n]);
    await lead.login(phone(9),password);
    const blocked = await row("SELECT id FROM iam_identity_cases WHERE phone=$1 AND reason='archive'",[phone(17)]);
    assert.equal((await lead.submit('/manager/identity','release',{id:blocked.id,evidence:'Есть гостевая карточка'})).status,409);
    assert.equal((await lead.submit('/manager/identity','release',{id:ticket.id,evidence:' '})).status,422);
    assert.equal((await lead.submit('/manager/identity','release',{id:ticket.id,evidence:'Подтверждено отсутствие связи'})).status,303);
    await older(n); await confirm(b,join,n);
    assert.equal((await b.submit(join,'complete',profile)).location,'/app/application/owner');
    const u=await user(n);
    assert.equal(u.desk_contact_id,null);
    assert.equal(await member(u.id),undefined);
  });

  await t.test('IAM-02 · reject expired, mismatched and revoked login proofs', async () => {
    const {afterPassword} = require('../src/services/v2/identity');
    const n = phone(40);
    await account(n);
    const u = await user(n);
    const proof = {uid:u.id,phone:n,epoch:u.access_epoch,until:Date.now()+300000};
    for (const override of [{uid:u.id+1},{phone:phone(41)},{epoch:1},{until:Date.now()-1},{until:null}]) {
      assert.equal(await afterPassword(db,u,{...proof,...override}),false);
    }
    await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=$1',[u.id]);
    assert.equal(await afterPassword(db,u,proof),false);
    assert.equal(await row('SELECT FROM verified_phones WHERE uid=$1',[u.id]),undefined);
  });

  await t.test('IAM-02 AC-02-01 · competing completions consume only one registration proof', async () => {
    const b = browser(base), n = phone(26);
    await confirm(b,join,n);
    const html = (await b.call(join)).body;
    const token = html.match(/name="token" value="([^"]+)"/)[1];
    const challenge = html.match(/name="challenge" value="([0-9]+)"/)[1];
    const fields = {token,challenge,action:'complete',...profile};
    const oldCookie=b.cookie();
    assert.equal((await b.call(join,{...fields,token:'f'.repeat(48)})).status,403);
    const results = await Promise.all([b.call(join,fields),b.call(join,fields)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
    // Replay the other possible interleaving: the duplicate arrives after
    // the winner has rotated the session. It must not replace the new cookie.
    const late=await fetch(base+join,{method:'POST',redirect:'manual',
      headers:{cookie:oldCookie,origin:base},body:new URLSearchParams(fields)});
    assert.equal(late.status,409);
    assert.equal(late.headers.has('set-cookie'),false);
    assert.equal((await b.call('/app/application/owner')).status,200);
    assert.equal((await row('SELECT count(*)::int AS n FROM users WHERE phone=$1',[n])).n,1);
    assert.equal((await row('SELECT count(*)::int AS n FROM verified_phones WHERE phone=$1',[n])).n,1);
    const proof=await row('SELECT digest,registration_verified_at FROM phone_challenges WHERE id=$1',[challenge]);
    assert.equal(proof.digest,null);
    assert.equal(proof.registration_verified_at,null);
  });
});
