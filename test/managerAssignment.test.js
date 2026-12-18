const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { list } = require('../src/managerClients');
const { day, iso } = require('../src/analytics');

test('Смена ответственного и сохранность истории клиента', async t => {
  const { base, db, adminPhone, password, close } = await startLocal();
  t.after(close);
  const one = async (sql,args) => (await db.query(sql,args)).rows[0];
  const user = (n,role='breeder') => one(`INSERT INTO users(phone,name,role,password_hash,referral_code)
    SELECT $1,$2,$3,password_hash,$4 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone,role,'u'||id AS subject`,
    ['+790000000'+n, 'Тест '+n, role, randomUUID()]);
  const lead = await user(81,'lead_manager'), first = await user(82,'manager'), second = await user(83,'manager');
  const buyer = await user(84), key = buyer.subject;
  await db.query("INSERT INTO orders(user_id,items,address,total) VALUES ($1,'[]','',20)",[buyer.id]);
  const admin = await one('SELECT id FROM users WHERE is_admin');
  const archive = async n => (await one(`INSERT INTO archive_contacts(phone,display_name)
    VALUES ($1,$2) RETURNING 'c'||id AS subject`,['+790000000'+n, 'Архив '+n])).subject;
  const last = subject => one(`SELECT id,manager,actor,result,note,due::text,owner_change
    FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1`,[subject]);
  const team = async () => {
    const data=await list(db,lead,{team:'1',view:'tasks'});
    for (const row of [data,...data.staff]) {
      for (const k of ['tasks','today','later','undated']) assert.equal(Object.hasOwn(row,k),false);
    }
    return data;
  };
  const profile = subject => '/manager/'+subject+'?team=1';
  const session = async (phone,page) => {
    let cookie='';
    const request = async (path,body) => {
      const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie,origin:base},
        redirect:'manual',body:body && new URLSearchParams(body)});
      cookie=r.headers.get('set-cookie')?.split(';')[0] || cookie;
      return { status:r.status, html:await r.text() };
    };
    assert.equal((await request('/login',{phone,password})).status,302);
    const token=(await request(page)).html.match(/name="token" value="([^"]+)"/)[1];
    return async (path,body) => (await request(path,body && {token,...body})).status;
  };
  const chief = await session(lead.phone,profile(key));
  const root = await session(adminPhone,'/admin/users/'+buyer.id);
  const change = async (subject,to) => ({intent:'owner',manager:to.id,last:(await last(subject))?.id||0});
  const transfer = async (subject,to) => chief(profile(subject),await change(subject,to));
  const assign = async (subject,to) => root('/admin/staff/assign',{subject,...await change(subject,to)});

  await t.test('Назначение без задачи, защита от устаревшей формы и подмены сотрудника',async()=>{
    const form=await change(key,first);
    assert.equal(await chief(profile(key),{...form,token:''}),403);
    assert.equal(await chief(profile(key),{...form,note:'Подмена'}),400);
    for (const to of [admin,buyer]) assert.equal(await transfer(key,to),409);
    assert.equal(await last(key),undefined);
    assert.equal(await chief(profile(key),form),303);
    const record=await last(key);
    assert.deepEqual([record.manager,record.actor,record.result,record.due,record.owner_change],
      [first.id,lead.id,'owner',null,true]);
    assert.equal(await chief(profile(key),{...form,manager:second.id}),409);
    assert.equal(await transfer(key,first),303);
    assert.equal(await chief(profile(key),{...form,intent:'task',last:record.id,manager:second.id,
      result:'assigned',note:'Подмена',due:''}),403);
    const staff=await session(first.phone,profile(key));
    assert.equal(await staff(profile(key),await change(key,second)),403);
    assert.deepEqual(await last(key),record);
    assert.equal(await assign(key,second),303);
    assert.equal(await staff(profile(key)),404);
    assert.equal((await team()).all,1);
    assert.equal((await list(db,second,{})).all,1);
  });

  await t.test('Старые служебные назначения сохраняют доступ к клиентам и исходную историю',async()=>{
    const pending=await archive(85);
    assert.equal(await chief(profile(pending)),404);
    assert.equal(await transfer(pending,first),409);
    assert.equal(await assign(pending,first),303);
    for (const [n,note] of [[86,'Закреплён по истории 1С · один заказ'],[87,'На распределение по истории 1С']]) {
      const subject=await archive(n);
      await db.query("INSERT INTO analytics_actions(subject,manager,result,note) VALUES ($1,$2,'assigned',$3)",
        [subject,lead.id,note]);
      assert.ok((await team()).rows.some(r=>r.subject===subject));
      assert.equal(await transfer(subject,first),303);
      assert.deepEqual(await one('SELECT result,note FROM analytics_actions WHERE subject=$1 AND actor IS NULL',[subject]),
        {result:'assigned',note});
    }
    const summary=await team();
    assert.equal(summary.all,4);
    assert.equal(summary.staff.find(m=>m.id===first.id).clients,3);
    assert.equal((await list(db,first,{})).all,3);
  });

  const task = async (result,due,note) => root('/admin/staff/assign',{
    subject:key,last:(await last(key)).id,manager:second.id,result,due,note,
  });
  await t.test('Смена ответственного сохраняет записи администратора, включая заметку и прошлую дату',async()=>{
    const due=iso(day(Date.now())-3), note='Связаться с клиентом';
    // У явно поставленной задачи тот же префикс, что у старой служебной записи.
    assert.equal(await task('assigned','','На распределение свободных образцов'),303);
    const assigned=await last(key);
    assert.equal(await transfer(key,first),303);
    const transferred=await last(key);
    assert.deepEqual([transferred.manager,transferred.result,transferred.note,transferred.due],
      [first.id,assigned.result,assigned.note,null]);
    assert.equal((await list(db,first,{})).all,4);
    assert.equal((await list(db,second,{})).all,0);
    assert.equal(await task('retry',due,note),303);
    const prior=await last(key);
    const form=await change(key,first);
    const results=await Promise.all([chief(profile(key),form),chief(profile(key),{...form,manager:lead.id})]);
    assert.deepEqual(results.sort(),[303,409]);
    const current=await last(key);
    assert.deepEqual([current.result,current.note,current.due,current.actor,current.owner_change],
      ['retry',note,due,lead.id,true]);
    assert.equal((await team()).all,4);
    assert.equal((await one('SELECT count(*)::int AS n FROM analytics_actions WHERE subject=$1 AND id>$2',[key,prior.id])).n,1);
  });

  await t.test('Передача сохраняет закрытый результат и запрет на контакт',async()=>{
    assert.equal(await task('closed','','Завершено'),303);
    assert.equal(await transfer(key,first),303);
    assert.equal((await last(key)).result,'closed');
    assert.equal((await team()).all,4);
    assert.equal(await task('stop','','Только по запросу'),303);
    assert.equal(await transfer(key,first),303);
    assert.equal((await last(key)).result,'stop');
    assert.equal((await team()).all,4);
  });
});
