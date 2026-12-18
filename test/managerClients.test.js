const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { day, iso } = require('../src/analytics');
const { dueCount } = require('../src/manager');

test('Клиенты менеджера, сроки и общая история заказов', async t => {
  const { base,db,password,close } = await startLocal();
  t.after(close);
  const one = async (sql,args) => (await db.query(sql,args)).rows[0];
  const user = (phone,name,role='breeder') => one(`INSERT INTO users(phone,name,role,password_hash,referral_code)
    SELECT $1,$2,$3,password_hash,$4 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone`,[phone,name,role,randomUUID()]);
  const manager = await user('+79000000011','Менеджер','manager');
  const other = await user('+79000000012','Другой менеджер','manager');
  const buyer = await user('+79000000013','Алёна');
  const uid = 'u'+buyer.id;
  const foreign = await user('+79000000014','Не мой клиент');
  const today = day(Date.now());
  const assign = (subject,mgr,due=null,note='',result='assigned') => db.query(`INSERT INTO analytics_actions
    (subject,manager,result,due,note) VALUES ($1,$2,$3,$4,$5)`,[subject,mgr.id,result,due,note]);
  const archived = (phone,name) => one(`INSERT INTO archive_contacts(phone,display_name,disposition)
    VALUES ($1,$2,'customer') RETURNING id,phone`,[phone,name]);
  const legacy = await archived('+79000000015','Архив');
  const pending = await archived('+79000000016','Без срока');
  await assign(uid,manager,iso(today),'Перезвонить');
  await assign('u'+foreign.id,other,iso(today-1));
  await assign('c'+legacy.id,manager,iso(today-1),'Задача из архива');
  await assign('c'+pending.id,manager);
  await db.query("UPDATE users SET kennel='Майский Ветер' WHERE id=$1",[buyer.id]);
  let cookie='';
  const get = async (path,body) => {
    const r=await fetch(base+path,{method:body?'POST':'GET',headers:{cookie},redirect:'manual',body:body&&new URLSearchParams(body)});
    cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
    return { status:r.status, to:r.headers.get('location'), html:await r.text() };
  };
  const page = async path => {
    const r=await get(path);
    assert.equal(r.status,200,r.html.slice(0,200));
    return r.html;
  };
  const form = html => ({
    token:html.match(/name="token" value="([^"]+)"/)[1],last:html.match(/name="last" value="(\d+)"/)[1],
    result:'call',due:'',note:'Итог <звонка>',
  });
  assert.equal((await get('/login',{phone:manager.phone,password})).status,302);

  await t.test('Поиск и сроки учитывают только действующие назначения',async()=>{
    assert.equal(await dueCount(db,manager.id),2);
    const tasks = await page('/manager?view=today');
    assert.match(tasks,/Перезвонить/);
    assert.match(tasks,/Просрочено/);
    assert.doesNotMatch(tasks,/Не мой клиент|Без срока/);
    assert.match(await page('/manager?view=undated'),/Без срока/);
    for(const q of ['МАЙСКИЙ','алена','8 (900) 000-00-13']){
      const rows=await page('/manager?q='+encodeURIComponent(q));
      assert.match(rows,/Алёна/);
      assert.doesNotMatch(rows,/Задача из архива|Не мой клиент/);
    }
    assert.equal((await get('/manager/u'+foreign.id)).status,404);
  });

  await t.test('Сохранение контакта сохраняет фильтр, завершение снимает напоминание',async()=>{
    const path='/manager/'+uid+'?view=today&q=900';
    const body=form(await page(path));
    assert.equal((await get(path,{...body,due:iso(today+2)})).to,path);
    assert.equal((await get(path,body)).status,409);
    assert.equal(await dueCount(db,manager.id),1);
    assert.match(await page('/manager?view=later'),/Итог &lt;звонка&gt;/);
    assert.equal((await get(path,form(await page(path)))).status,303);
    assert.doesNotMatch(await page('/manager?view=tasks'),/Алёна/);
    const stopPath='/manager/c'+legacy.id;
    assert.equal((await get(stopPath,{...form(await page(stopPath)),result:'stop',due:iso(today+1)})).status,303);
    assert.doesNotMatch(await page(stopPath),/href="tel:|name="result"/);
    assert.doesNotMatch(await page('/manager?view=tasks'),/Задача из архива/);
    assert.equal(await dueCount(db,manager.id),0);
  });

  await t.test('Заказы сайта и 1С идут по дате, совпавший документ один, чужой скрыт',async()=>{
    const contact=await archived(buyer.phone,'Старое имя');
    const order=(user,created,name)=>one(`INSERT INTO orders(user_id,items,address,total,created_at)
      VALUES ($1,$2,'Тест',250.55,$3) RETURNING id`,[user.id,JSON.stringify([{name,qty:1}]),created]);
    const old=(num,ordered,ref=randomUUID())=>one(`INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES ($1,$2,$3,true,'Закрыт',150,'RUB',$4,$5) RETURNING id`,
      [ref,num,ordered,[buyer.phone],{address:'Личный адрес',note:'Чужая заметка',lines:[{qty:2,name:'Корм из архива'}]}]);
    const site=await order(buyer,'2026-03-03 00:00+03','Покупка сайта');
    const outsider=await order(foreign,'2026-03-01 20:00+03','Чужая покупка');
    const archivedOrder=await old('УТ-112','2026-03-02 23:59');
    const profile='/manager/'+uid;
    assert.doesNotMatch(await page(profile),/УТ-112/);
    await db.query('INSERT INTO verified_phones(phone,uid,main) VALUES ($1,$2,true)',[buyer.phone,buyer.id]);
    for(const [id,number] of [[site.id,'УТ-555'],[outsider.id,'УТ-777']]){
      const ref=randomUUID();
      await old(number,'2026-03-02',ref);
      await db.query("INSERT INTO ut_orders(order_id,state,job) VALUES ($1,'synced',$2)",[id,{ref,number}]);
    }
    const card=await page(profile);
    assert.match(card,/Покупка сайта[\s\S]*УТ-112/);
    assert.equal(card.match(/УТ-555/g).length,1);
    assert.doesNotMatch(card,/Чужая покупка|Чужая заметка|Личный адрес|УТ-777/);
    assert.ok(card.includes('new?repeat=a'+archivedOrder.id+'&subject='+uid));
    assert.ok(card.includes('new?repeat='+site.id+'&subject='+uid));
    await db.query('INSERT INTO analytics_daily(day,summary) VALUES (current_date,$1) ON CONFLICT(day) DO UPDATE SET summary=excluded.summary',
      [{clients:[{key:uid,last:today,rub:150,kg:1,brands:[['Архивная марка',1]]}]}]);
    assert.match(await page(profile),/Архивная марка/);
    await assign('c'+contact.id,other);
    assert.doesNotMatch(await page(profile),/Корм из архива|УТ-112|Архивная марка/);
    const stale=form(await page(profile));
    await assign(uid,other);
    assert.equal((await get(profile)).status,404);
    assert.equal((await get(profile,stale)).status,409);
  });
});
