const test = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { MemoryStore } = require('express-session');
const { startLocal } = require('../scripts/local-test');

test('Пользователи и роли в админке', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  function session(origin = base) {
    let cookie = '';
    return async (url, data) => {
      const r = await fetch(origin + url, {
        method: data ? 'POST' : 'GET', redirect: 'manual', headers: { cookie, origin },
        body: data && new URLSearchParams(data),
      });
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status: r.status, body: await r.text(), to: r.headers.get('location') };
    };
  }
  const admin = session(), staff = session(), create = '/admin/users/new';
  const tokenOf = r => r.body.match(/name="token" value="([^"]+)"/)[1];
  assert.equal((await admin('/login', { phone: adminPhone, password })).to, '/admin');
  const token = tokenOf(await admin(create));
  const initial = randomBytes(14).toString('hex'), phone = '+79000000011';
  const form = { name:'Тест <Сотрудник>', phone:'8 (900) 000-00-11', role:'manager',
    password:initial, password2:initial, confirm:'yes', token };
  const submit = fields => admin(create, { ...form, ...fields });
  const employee = () => one('SELECT * FROM users WHERE phone=$1', [phone]);

  await t.test('Только администратор с токеном и подтверждением. Нельзя создать администратора', async () => {
    assert.equal((await staff(create)).status,403);
    assert.equal((await staff(create,form)).status,403);
    assert.equal((await submit({ token:'' })).status,403);
    for (const fields of [{ confirm:'' },{ role:'admin' },{ is_admin:1 },{ role:'guest' },
      { password:'bad' },{ password2:'different' },{ name:' ' },{ phone:'799' }]) {
      const rejected = await submit(fields);
      assert.equal(rejected.status,400);
      assert.ok(!rejected.body.includes(initial));
    }
    assert.equal(await employee(),undefined);
  });

  await t.test('Повторная отправка создаёт один кабинет. Без пароля входа и автоматической привязки архива нет', async () => {
    await db.query("INSERT INTO archive_contacts(phone,disposition) VALUES($1,'customer')",[phone]);
    const responses = await Promise.all([submit({}), submit({})]);
    assert.deepEqual(responses.map(r=>r.status).sort(),[303,409]);
    const user = await employee();
    assert.equal(user.is_admin,false);
    assert.equal(user.desk_guest,false);
    assert.equal(user.desk_contact_id,null);
    assert.equal(user.role,'manager');
    assert.match(user.password_hash,/^\$2/);
    assert.equal(await one('SELECT FROM verified_phones WHERE phone=$1',[phone]),undefined);
    assert.equal(await one('SELECT FROM phone_challenges WHERE phone=$1',[phone]),undefined);
    assert.equal((await staff('/login',{phone})).to,'/login');
    assert.equal((await staff('/login',{phone,password:initial})).to,'/manager/orders');
    assert.equal((await staff(create,form)).status,403);
    const list = await admin('/admin/users?role=manager&q=8(900)000-00-11');
    assert.equal(list.status,200);
    assert.match(list.body,/Тест &lt;Сотрудник&gt;/);
    assert.match(list.body,/Изменить роль/);
    assert.doesNotMatch((await admin('/admin/users?role=breeder')).body,/Сотрудник/);
    assert.match((await admin('/admin/users/'+user.id+'?access=1')).body,/id="access" open/);
    assert.equal((await submit({role:'breeder',password,password2:password})).status,409);
    assert.equal((await employee()).password_hash,user.password_hash);
    assert.equal((await employee()).role,'manager');
  });

  await t.test('Нельзя занять дополнительный номер и номер гостя, дать гостю роль или тронуть администратора', async () => {
    const uid = (await employee()).id;
    const {id:aid} = await one('SELECT id FROM users WHERE is_admin');
    await db.query("INSERT INTO verified_phones(uid,phone) VALUES ($1,'+79000000012')",[uid]);
    const guest = await one(`INSERT INTO users(phone,name,password_hash,referral_code,desk_guest)
      VALUES('79000000013','Гость','!','GUEST',true) RETURNING id`);
    for (const phone of ['+79000000012','89000000013']) assert.equal((await submit({phone})).status,409);
    for (const id of [aid,guest.id]) {
      const path='/admin/users/'+id;
      assert.doesNotMatch((await admin(path)).body,/Назначить менеджером/);
      assert.equal((await admin(path+'/staff',{token,role:'manager',confirm:'yes'})).status,409);
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM users')).n,3);
  });

  await t.test('Созданный заводчик подтверждает номер по СМС и меняет пароль с отзывом других сеансов',async () => {
    const number = '+79000000014';
    const result = await submit({name:'Новый участник',role:'breeder',phone:number});
    assert.equal(result.status,303);
    const user = await one('SELECT * FROM users WHERE phone=$1',[number]);
    assert.equal(user.role,'breeder');
    const old = session();
    assert.equal((await old('/login',{phone:number,password:initial})).to,'/app');
    assert.equal((await old(create)).status,403);
    assert.equal((await old('/manager/orders')).status,403);
    // Изолированный процесс теста. Телефоны подтверждаем подменой транспорта.
    Object.assign(process.env,{NODE_ENV:'test',SMSC_LOGIN:'fake',SMSC_PASSWORD:'fake',
      SESSION_SECRET:randomBytes(32).toString('hex')});
    const {pool} = require('../src/db');
    t.mock.method(pool,'query',(...args)=>db.query(...args));
    t.mock.method(pool,'connect',async()=>({query:(...args)=>db.query(...args),release(){}}));
    const server = require('../src/app').createApp({store:new MemoryStore()}).listen(0,'127.0.0.1');
    t.after(()=>server.close());
    await once(server,'listening');
    const origin='http://127.0.0.1:'+server.address().port;
    const nativeFetch=global.fetch;
    let code;
    t.mock.method(global,'fetch',(url, opts)=>{
      if(String(url).startsWith('https://smsc.ru/')) {
        assert.equal(opts.body.get('phones'),number.slice(1));
        code=opts.body.get('mes').match(/\d{6}/)[0];
        return Promise.resolve(Response.json({cnt:1,id:1}));
      }
      assert.ok([origin,base].includes(new URL(url).origin));
      return nativeFetch(url,opts);
    });
    const owner=session(origin);
    const authToken=tokenOf(await owner('/login'));
    await owner('/login',{token:authToken,phone:number,password:initial});
    const verifyToken=tokenOf(await owner('/app/phones'));
    await owner('/app/phones/send',{token:verifyToken});
    assert.ok(code);
    assert.equal(await one('SELECT FROM verified_phones WHERE uid=$1',[user.id]),undefined);
    await owner('/app/phones/verify',{token:verifyToken,code});
    assert.equal((await one('SELECT uid FROM verified_phones WHERE phone=$1',[number])).uid,user.id);
    const next=initial+'new';
    assert.equal((await owner('/app/password',{current:initial,password:next,password2:next})).to,'/app/profile');
    assert.equal((await old('/app/profile')).to,'/login');
    assert.equal((await owner('/app/profile')).status,200);
    const change=role=>admin(result.to+'/staff',{token,role,confirm:'yes'});
    assert.equal((await change('manager')).status,303);
    assert.equal((await owner('/app/profile')).to,'/login');
    assert.equal((await old('/login',{phone:number,password:next})).to,'/manager/orders');
    assert.equal((await change('breeder')).status,303);
    assert.equal((await old('/manager/orders')).status,403);
  });
});
