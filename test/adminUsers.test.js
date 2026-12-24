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
      assert.doesNotMatch((await admin(path)).body,/id="access"/);
      assert.equal((await admin(path+'/staff',{token,role:'manager',confirm:'yes'})).status,409);
      assert.equal((await admin(path+'/staff',{token,from:'breeder',role:'lead_manager',confirm:'yes'})).status,409);
    }
    assert.equal((await one('SELECT count(*)::int AS n FROM users')).n,3);
  });

  await t.test('Главного менеджера создаёт и назначает только администратор',async () => {
    const number = '+79000000018';
    const entry = { phone:number, name:'Руководитель отдела', role:'lead_manager' };
    const bad = await submit({ ...entry, name:'' });
    assert.equal(bad.status,400);
    assert.match(bad.body,/value="lead_manager" checked/);
    assert.doesNotMatch(bad.body,/value="breeder" checked/);
    const made = await submit(entry);
    assert.equal(made.status,303);
    const user = await one('SELECT * FROM users WHERE phone=$1',[number]);
    assert.equal(user.role,'lead_manager');
    assert.equal(user.is_admin,false);
    const list = await admin('/admin/users?role=lead_manager');
    assert.match(list.body,/Главный менеджер/);
    assert.match(list.body,/Руководитель отдела/);
    assert.doesNotMatch(list.body,/Тест &lt;Сотрудник/);
    assert.doesNotMatch((await admin('/admin/users?role=manager')).body,/Руководитель отдела/);
    const lead = session();
    assert.equal((await lead('/login',{phone:number,password:initial})).to,'/manager/orders');
    for (const url of ['/admin','/admin/users',create,'/admin/payments']) assert.equal((await lead(url)).status,403);
    assert.equal((await lead(create,form)).status,403);
    const grant = {token,from:'manager',role:'lead_manager',confirm:'yes'};
    const target = '/admin/users/'+(await employee()).id+'/staff';
    assert.equal((await lead(target,grant)).status,403);
    assert.equal((await staff(target,grant)).status,403);
    assert.equal((await employee()).role,'manager');
    const change = (from,role) => admin(made.to+'/staff',{ token,from,role,confirm:'yes' });
    assert.equal((await change('lead_manager','breeder')).status,303);
    assert.equal((await lead('/app/profile')).to,'/login');
    assert.equal((await change('breeder','lead_manager')).status,303);
  });

  await t.test('При повышении и понижении сохраняются клиенты и задачи, прежние сеансы теряют права',async () => {
    const original = await employee();
    const target = '/admin/users/'+original.id;
    const contact = await one("INSERT INTO archive_contacts(phone,disposition) VALUES ('+79000000019','customer') RETURNING id");
    const key = 'c'+contact.id;
    await db.query(`INSERT INTO analytics_actions(subject,manager,result,note,due)
      VALUES ($1,$2,'assigned','Обсудить доставку','2030-01-03')`,[key,original.id]);
    const assignment = () => one("SELECT manager,note,due::text FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1",[key]);
    const before = await assignment();
    const panel = await admin(target+'?access=1');
    assert.match(panel.body,/value="lead_manager"/);
    assert.match(panel.body,/Закреплено клиентов · 1/);
    const change = fields => admin(target+'/staff',{ token, from:'manager', role:'lead_manager', confirm:'yes', ...fields });
    for (const fields of [{role:'admin'},{is_admin:1},{confirm:''},{from:'guest'}]) assert.equal((await change(fields)).status,400);
    assert.equal((await change({token:''})).status,403);
    assert.equal((await change({epoch:original.access_epoch})).status,303);
    assert.equal((await change({})).status,409);
    assert.equal((await staff('/app/profile')).to,'/login');
    const promoted = await employee();
    assert.equal(promoted.role,'lead_manager');
    assert.ok(promoted.staff_epoch > original.staff_epoch);
    assert.deepEqual(await assignment(),before);
    assert.equal((await staff('/login',{phone,password:initial})).to,'/manager/orders');
    assert.equal((await change({from:'lead_manager',role:'manager'})).status,303);
    assert.equal((await staff('/app/profile')).to,'/login');
    assert.equal((await change({epoch:original.access_epoch})).status,409);
    assert.deepEqual(await assignment(),before);
    assert.equal((await change({})).status,303);
    assert.equal((await change({from:'lead_manager',role:'breeder'})).status,303);
    const transferred=await assignment();
    assert.equal(transferred.manager,(await one('SELECT id FROM users WHERE is_admin')).id);
    assert.equal(transferred.due,before.due);
  });

  await t.test('Служебный логин доступен только сотрудникам. Номер телефона и СМС для него не нужны',async()=>{
    const employeeForm={name:'Дежурный сотрудник',staff_login:'Orders.Test-03',phone:''};
    for (const fields of [{role:'breeder'},{role:'staff_disabled'},{staff_login:'a-'},
      {staff_login:'1orders'},{staff_login:'вася'},{staff_login:'a'.repeat(41)},{phone:'+79000000028'}]) {
      assert.equal((await submit({...employeeForm,...fields})).status,400);
    }
    const created=await submit(employeeForm);
    assert.equal(created.status,303);
    assert.equal((await submit({...employeeForm,staff_login:'orders.test-03',role:'lead_manager'})).status,409);
    const u=await one("SELECT * FROM users WHERE staff_login='orders.test-03'");
    assert.equal(u.phone,null);
    assert.equal(u.role,'manager');
    assert.equal((await admin('/admin/users?q=ORDERS.TEST-03')).body.includes(u.name),true);
    assert.doesNotMatch((await admin(created.to)).body,/Задать пароль|value="breeder"/);
    const employee=session();
    assert.equal((await employee('/login',{phone:employeeForm.staff_login,password:initial})).to,'/manager/orders');
    const change=(from,role)=>admin(created.to+'/staff',{token,from,role,confirm:'yes'});
    assert.equal((await change('manager','staff_disabled')).status,303);
    assert.equal((await one('SELECT role FROM users WHERE id=$1',[u.id])).role,'staff_disabled');
    assert.equal((await employee('/app/profile')).to,'/login');
    assert.equal((await employee('/login',{phone:u.staff_login,password:initial})).to,'/login');
    assert.match((await admin('/admin/users?role=staff_disabled')).body,/Дежурный сотрудник/);
    assert.equal((await change('staff_disabled','lead_manager')).status,303);
    assert.equal((await employee('/login',{phone:u.staff_login,password:initial})).to,'/manager/orders');
    assert.equal((await change('lead_manager','breeder')).status,303);
    assert.equal((await one('SELECT role FROM users WHERE id=$1',[u.id])).role,'staff_disabled');
  });

  await t.test('Администратор задаёт первый пароль ровно один раз, с защитой от подмены и устаревшей формы', async()=>{
    const {id}=await one(`INSERT INTO users(staff_login,name,password_hash,role,referral_code)
      VALUES ('initial.user','Новый сотрудник','!','lead_manager','FIRST') RETURNING id`);
    const card='/admin/users/'+id;
    const url=card+'/first-password';
    const prompt=await admin(card);
    const body={token:tokenOf(prompt),epoch:prompt.body.match(/name="epoch" value="(\d+)"/)[1],password:initial,password2:initial};
    const employee=session(),login=()=>employee('/login',{phone:'initial.user',password:initial});
    assert.match((await admin('/admin/users?q=initial.user')).body,/Задать пароль/);
    assert.match(prompt.body,/Задать пароль/);
    assert.equal((await login()).to,'/login');
    assert.equal((await employee(url,body)).status,403);
    assert.equal((await admin(url,{...body,token:''})).status,403);
    for (const fields of [{epoch:''},{password2:'other'},{password:'tiny',password2:'tiny'}]) {
      const bad=await admin(url,{...body,...fields});
      assert.equal(bad.status,400);
      assert.ok(!bad.body.includes(initial));
    }
    assert.equal((await admin(url,{...body,epoch:'1000'})).status,409);
    assert.equal((await admin('/admin/users/'+(await one('SELECT id FROM users WHERE is_admin')).id+'/first-password',body)).status,409);
    assert.equal((await admin('/admin/users/'+(await one('SELECT id FROM users WHERE desk_guest')).id+'/first-password',body)).status,409);
    const results=await Promise.all([admin(url,body),admin(url,body)]);
    assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
    const changed=await one('SELECT * FROM users WHERE id=$1',[id]);
    assert.match(changed.password_hash,/^\$2/);
    assert.equal(changed.access_epoch,Number(body.epoch)+1);
    assert.equal((await login()).to,'/manager/orders');
    assert.equal((await employee(url,body)).status,403);
    assert.equal((await admin(url,{...body,epoch:changed.access_epoch})).status,409);
    assert.doesNotMatch((await admin('/admin/users?q=initial.user')).body,/Задать пароль/);
    const after=await admin(card);
    assert.doesNotMatch(after.body,/Задать пароль/);
    assert.ok(!after.body.includes(changed.password_hash));
    assert.equal((await one('SELECT count(*)::int AS n FROM phone_challenges')).n,0);
  });

  await t.test('Смена пароля по телефону и рабочему логину завершает сеансы, отзывает Telegram и сохраняет роль',async()=>{
    for (const fields of [{role:'breeder',phone:'+79000000041'}, {role:'manager',phone:'+79000000042'},
      {role:'lead_manager',phone:'',staff_login:'change.lead'}]) {
      const login=fields.phone || fields.staff_login;
      const {to:card}=await submit({...fields,name:'Смена пароля'});
      const url=card+'/password', owner=session();
      const home=fields.role==='breeder'?'/app':'/manager/orders';
      assert.equal((await owner('/login',{phone:login,password:initial})).to,home);
      assert.match((await admin('/admin/users?q='+encodeURIComponent(login))).body,/Сменить пароль/);
      const panel=(await admin(card)).body.match(/id="change-password"[\s\S]*?<\/details>/)[0];
      assert.match(panel,/Сменить пароль/);
      assert.ok(panel.includes('action="'+url+'"'));
      const next=randomBytes(14).toString('hex');
      const body={token:tokenOf({body:panel}),epoch:panel.match(/name="epoch" value="(\d+)"/)[1],
        current:password,password:next,password2:next};
      const id=Number(card.split('/').pop());
      await db.query('UPDATE users SET tg_user_id=id,tg_chat_id=id,tg_auto=true,tg_login_epoch=access_epoch WHERE id=$1',[id]);
      assert.equal((await owner(url,body)).status,403);
      if (fields.role==='manager') {
        for (const [invalid,status] of [[{token:''},403],[{current:''},403],[{current:initial},403],[{epoch:''},400],
          [{password2:'other'},400],[{password:'tiny',password2:'tiny'},400],[{password,password2:password},400]]) {
          const denied=await admin(url,{...body,...invalid});
          assert.equal(denied.status,status);
          assert.ok(!denied.body.includes(next) && !denied.body.includes(password));
        }
        assert.equal((await owner('/app/profile')).status,200);
      }
      // Ошибки входа до смены пароля не блокируют новый пароль. Лимиты остальных сохраняются.
      const attempts=async()=> (await one('SELECT count(*)::int AS n FROM login_attempts')).n;
      const before=await attempts();
      assert.equal((await session()('/login',{phone:login,password:'incorrect'})).to,'/login');
      assert.equal(await attempts(),before+1);
      const changed=await admin(url,body);
      assert.equal(changed.status,303);
      assert.equal(changed.to,card);
      assert.equal(await attempts(),before);
      const user=await one('SELECT * FROM users WHERE id=$1',[id]);
      assert.equal(user.access_epoch,Number(body.epoch)+1);
      assert.equal(user.role,fields.role);
      assert.deepEqual([user.tg_user_id,user.tg_chat_id,user.tg_auto,user.tg_login_epoch],[null,null,false,null]);
      const saved=await admin(card);
      for (const secret of [password,next,user.password_hash]) assert.ok(!saved.body.includes(secret));
      assert.equal((await admin(url,body)).status,409);
      assert.equal((await owner('/app/profile')).to,'/login');
      assert.equal((await owner('/login',{phone:login,password:initial})).to,'/login');
      assert.equal((await owner('/login',{phone:login,password:next})).to,home);
    }
  });

  await t.test('Смена пароля недоступна для администратора, гостя, отключённого и ещё не активированного логина',async()=>{
    const actor=await one('SELECT id,access_epoch,password_hash FROM users WHERE is_admin');
    const {rows}=await db.query(`INSERT INTO users(name,staff_login,phone,role,desk_guest,password_hash,referral_code) VALUES
      ('Без пароля','change.pending',NULL,'manager',false,'!','PENDING'),
      ('Гость',NULL,'79000000043','breeder',true,$1,'CHANGEG'),
      ('Отключён','change.off',NULL,'staff_disabled',false,$1,'CHANGEO')
      RETURNING id,access_epoch`,[actor.password_hash]);
    for (const user of [actor,...rows]) {
      const card='/admin/users/'+user.id;
      assert.doesNotMatch((await admin(card)).body,/id="change-password"/);
      const body={token,current:password,epoch:user.access_epoch,password:initial,password2:initial};
      assert.equal((await admin(card+'/password',body)).status,409);
      assert.equal((await one('SELECT access_epoch FROM users WHERE id=$1',[user.id])).access_epoch,user.access_epoch);
    }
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
