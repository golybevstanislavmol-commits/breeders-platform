const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { startLocal } = require('../scripts/local-test');
const { day, iso } = require('../src/analytics');

test('Клиенты менеджера, контакты и общая история заказов', async t => {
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
  const credentials = html => ({
    token:html.match(/name="token" value="([^"]+)"/)[1],last:html.match(/name="last" value="(\d+)"/)[1],
  });
  const form = html => ({...credentials(html),intent:'contact',result:'call',note:'Итог <звонка>'});
  const owner = (html,id) => ({...credentials(html),intent:'owner',manager:id});
  const noTasks = html => assert.doesNotMatch(html,
    /Задачи|Просрочено|Срок контакта|Следующий контакт|view=(?:tasks|today|later|undated)|name="due"|value="task"|value="assigned"/iu);
  const oldViews=['tasks','today','later','undated'];
  assert.equal((await get('/login',{phone:manager.phone,password})).status,302);

  await t.test('Поиск по своим клиентам и старые ссылки на задачи открывают обычный список',async()=>{
    for (const v of oldViews) {
      const clients=await page('/manager?view='+v);
      noTasks(clients);
      assert.match(clients,/Алёна/);
      assert.ok(clients.includes(buyer.phone) && !clients.includes(foreign.phone));
      assert.match(clients,/Архив/);
      assert.match(clients,/Без срока/);
      assert.doesNotMatch(clients,/Перезвонить|Задача из архива|Не мой клиент/);
    }
    noTasks(await page('/manager/orders'));
    for(const q of ['МАЙСКИЙ','алена','8 (900) 000-00-13','+7 (900) 000‑00‑13','8 900 000–00–13']){
      const rows=await page('/manager?q='+encodeURIComponent(q));
      assert.match(rows,/Алёна/);
      assert.doesNotMatch(rows,/Задача из архива|Не мой клиент/);
    }
    assert.equal((await get('/manager/u'+foreign.id)).status,200);
  });

  await t.test('Сохраняются результат разговора, история, фильтр и запрет связи. Задачи недоступны',async()=>{
    const path='/manager/'+uid+'?view=today&q=900';
    const card=await page(path);
    noTasks(card);
    assert.match(card,/name="intent" value="contact"/);
    const body=form(card);
    const oldForm={...body};
    delete oldForm.intent;
    for (const forbidden of [oldForm,{...body,intent:'task'},{...body,result:'assigned'},
      {...body,due:''},{...body,due:iso(today+2)}]) {
      assert.equal((await get(path,forbidden)).status,403);
    }
    assert.equal((await get(path,body)).to,'/manager/'+uid+'?q=900');
    assert.equal((await get(path,body)).status,409);
    assert.match(await page(path),/Итог &lt;звонка&gt;/);
    assert.deepEqual(await one('SELECT note,due::text FROM analytics_actions WHERE id=$1',[body.last]),
      {note:'Перезвонить',due:iso(today)});
    assert.deepEqual(await one('SELECT result,note,due FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',[uid]),
      {result:'call',note:body.note,due:null});
    assert.match(await page('/manager?view=tasks'),/Алёна/);
    const stopPath='/manager/c'+legacy.id;
    assert.equal((await get(stopPath,{...form(await page(stopPath)),result:'stop'})).status,303);
    assert.doesNotMatch(await page(stopPath),/href="tel:|name="result"/);
    assert.doesNotMatch(await page('/manager?view=tasks'),/Задача из архива/);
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
    const archiveLink='/manager/orders/archive/'+archivedOrder.id;
    assert.ok(card.includes(archiveLink+'?subject='+uid));
    const full=await page(archiveLink+'?subject='+uid);
    assert.match(full,/Личный адрес/);
    assert.match(full,/Чужая заметка/);
    assert.ok(full.includes(buyer.phone));
    assert.match(await page('/manager/orders/archive'),/УТ-777/);
    assert.match(card,/Покупка сайта[\s\S]*УТ-112/);
    assert.equal(card.match(/УТ-555/g).length,1);
    assert.doesNotMatch(card,/Чужая покупка|Чужая заметка|Личный адрес|УТ-777/);
    assert.ok(card.includes('new?repeat=a'+archivedOrder.id+'&subject='+uid));
    assert.ok(card.includes('new?repeat='+site.id+'&subject='+uid));
    await db.query('INSERT INTO analytics_daily(day,summary) VALUES (current_date,$1) ON CONFLICT(day) DO UPDATE SET summary=excluded.summary',
      [{clients:[{key:uid,last:today,rub:150,kg:1,brands:[['Архивная марка',1]]}]}]);
    assert.doesNotMatch(await page(profile),/Архивная марка/);
    await assign('c'+contact.id,other);
    assert.equal((await get(archiveLink)).status,200);
    assert.equal((await get(archiveLink+'?subject='+uid)).status,200);
    assert.match(await page(profile),/Корм из архива/);
    assert.match(await page(profile),/Архивная марка/);
    const stale=form(await page(profile));
    await assign(uid,other);
    assert.equal((await get(profile)).status,200);
    assert.equal((await get(profile,stale)).status,409);
  });

  await t.test('Главный менеджер видит клиентов отдела и отдельно меняет ответственного и записывает контакт',async()=>{
    const lead = await one(`INSERT INTO users(staff_login,name,role,password_hash,referral_code)
      SELECT 'team.lead','Руководитель','lead_manager',password_hash,$1 FROM users WHERE is_admin LIMIT 1
      RETURNING id,staff_login,role`,[randomUUID()]);
    const admin = await one('SELECT id FROM users WHERE is_admin LIMIT 1');
    const own = await user('+79000000019','Клиент руководителя');
    const free = await user('+79000000020','Покупатель без назначения');
    const privateBuyer = await user('+79000000021','Закреплён за администратором');
    const excluded = await archived('+79000000022','Исключённый контакт');
    const noOrder = await user('+79000000023','Нет заказов');
    const outside = await archived('+79000000024','Свободный архив');
    await assign('u'+own.id,lead,iso(today));
    await assign('u'+privateBuyer.id,admin);
    await assign('c'+excluded.id,manager);
    await db.query("UPDATE archive_contacts SET disposition='service' WHERE id=$1",[excluded.id]);
    await db.query("INSERT INTO orders(user_id,items,address,total) VALUES ($1,'[]','',20),($2,'[]','',21)",[free.id,privateBuyer.id]);
    const freePath='/manager/u'+free.id+'?team=1&owner=free';
    const ownerPath='/manager?team=1&owner='+other.id;
    const forbid=/Сменить ответственного|Назначить ответственного/;
    assert.match(await page('/manager?team=1'),/Клиент руководителя/);
    assert.doesNotMatch(await page(freePath),forbid);
    assert.equal((await get(freePath)).status,200);
    const pendingPath='/manager/c'+pending.id;
    const ordinary=form(await page(pendingPath));
    assert.equal((await get(pendingPath,{...ordinary,manager:other.id})).status,403);
    cookie='';
    assert.equal((await get('/login',{phone:lead.staff_login,password})).to,'/manager/orders');
    const self=await page('/manager');
    noTasks(self);
    noTasks(await page('/manager/orders?team=1'));
    assert.match(self,/Клиент руководителя/);
    assert.doesNotMatch(self,/Не мой клиент|Покупатель без назначения/);
    const team=await page('/manager?team=1');
    noTasks(team);
    assert.match(team,/Весь отдел/);
    assert.match(team,/Ответственный · Другой менеджер/);
    assert.match(team,/Покупатель без назначения/);
    assert.match(team,/Закреплён за администратором/);
    assert.equal((await get('/manager/u'+privateBuyer.id+'?team=1')).status,200);
    assert.doesNotMatch(team,/Исключённый контакт|Свободный архив|Нет заказов/);
    for (const key of ['u'+noOrder.id,'c'+excluded.id,'c'+outside.id]){
      assert.equal((await get('/manager/'+key+'?team=1')).status,404);
    }
    for (const v of oldViews) {
      const staffList=await page(ownerPath+'&view='+v);
      noTasks(staffList);
      assert.match(staffList,/Не мой клиент/);
      assert.match(staffList,/Алёна/);
      assert.doesNotMatch(staffList,/Клиент руководителя|Покупатель без назначения/);
    }
    const profile=await page('/manager/u'+foreign.id);
    noTasks(profile);
    assert.match(profile,new RegExp('value="'+other.id+'" selected'));
    assert.match(profile,/view=all&subject=u\d+&amp;team=1/);
    const stoppedPath='/manager/c'+legacy.id+'?team=1';
    const stopped=await page(stoppedPath);
    assert.doesNotMatch(stopped,/name="result"|name="note"|name="due"|href="tel:/);
    assert.match(stopped,/Запрет на связь сохранится/);
    assert.equal((await get(stoppedPath,{...form(stopped),manager:manager.id})).status,409);
    assert.equal((await get(stoppedPath,{...form(stopped),manager:other.id})).status,409);
    const freeCard=await page(freePath);
    noTasks(freeCard);
    assert.match(freeCard,/Назначить ответственного/);
    const assignForm=freeCard.match(/<details[^>]*id="responsible"[^>]*>[\s\S]*?<\/form>/)[0];
    assert.match(assignForm,/name="intent" value="owner"/);
    assert.doesNotMatch(assignForm,/name="result"|name="note"|name="due"/);
    assert.doesNotMatch(freeCard,/name="intent" value="contact"/);
    const body=owner(freeCard,manager.id);
    assert.equal(body.last,'0');
    assert.equal((await get(freePath,{...form(freeCard),manager:manager.id})).status,409);
    for(const key of ['u'+noOrder.id,'c'+outside.id]){
      assert.equal((await get('/manager/'+key,body)).status,409);
    }
    assert.equal((await get(freePath,{...body,manager:admin.id})).status,409);
    assert.equal((await get(freePath,body)).to,freePath);
    assert.equal((await get(freePath,body)).status,409);
    assert.doesNotMatch(await page('/manager?team=1&owner=free'),/Покупатель без назначения/);
    assert.match(await page('/manager?team=1&owner='+manager.id+'&view=today'),/Покупатель без назначения/);
    const named=await page(freePath);
    noTasks(named);
    assert.match(named,/name="intent" value="contact"/);
    const call={...form(named),manager:manager.id,note:'Согласован адрес'};
    assert.equal((await get(freePath,{...call,manager:other.id})).status,409);
    for (const forbidden of [{...call,intent:'task'},{...call,result:'assigned'},{...call,due:iso(today)}]) {
      assert.equal((await get(freePath,forbidden)).status,403);
    }
    assert.equal((await get(freePath,call)).status,303);
    const updated=await page(freePath);
    assert.match(updated,/Согласован адрес/);
    const transfer=owner(updated,other.id);
    assert.equal((await get(freePath,transfer)).status,303);
    assert.deepEqual(await one('SELECT manager,actor FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',['u'+free.id]),
      {manager:other.id,actor:lead.id});
    assert.match(await page(ownerPath),/Покупатель без назначения/);
    cookie='';
    await get('/login',{phone:manager.phone,password});
    assert.equal((await get(freePath)).status,200);
  });

  await t.test('Архив подсказывает одно имя и несколько питомников только при однозначной связи',async()=>{
    const contact=await archived('+79000000042','');
    const subject='c'+contact.id;
    await assign(subject,manager);
    const old=(name,kennel,note,extra={},status='Закрыт')=>db.query(
      `INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
        VALUES ($1,'УТ-55',now(),true,$2,200,'руб',$3,$4)`,
      [randomUUID(),status,[contact.phone],{name,kennel,note,lines:[{qty:1,name:'Корм'}],...extra}]);
    const list=q=>page('/manager?q='+encodeURIComponent(q));
    const card=()=>page('/manager/'+subject);
    const desk=require('../src/deskData');
    const employee={...manager,role:'manager'};
    await old('Иванова Анна','Чужие','Получатель: Иванова Анна');
    await old('Тестова Вера','Другие','Менеджер Тестова Вера');
    await old('Смирнова Катя','Закрытые','',{redacted:true});
    await old('Волкова Ева','Служебные','',{service:[contact.phone]});
    await old('Сидорова Инна','Отменённые','',{},'Отменён');
    await old('Московская Область','','Московская Область');
    assert.ok((await list(contact.phone)).includes('Контакт № '+contact.id));
    await old('Семёнова Алёна','Белый Лотос','Заводчик Семёнова Алёна\nПитомник «Белый Лотос»');
    await old('Семенова Алена Юрьевна','','Питомник Горная Заря\nСеменова Алена Юрьевна');
    for(const q of ['семёнова','ГОРНАЯ ЗАРЯ','лотос',contact.phone]){
      const result=await list(q);
      assert.match(result,/Семенова Алена Юрьевна →/);
      assert.match(result,/Белый Лотос/);
      assert.match(result,/Горная Заря/);
      assert.doesNotMatch(result,/Чужие|Другие|Закрытые|Служебные|Отменённые/);
    }
    assert.match(await card(),/<h1>Семенова Алена Юрьевна<\/h1>/);
    assert.match(await card(),/Имя из архива 1С/);
    const found=await desk.clients(db,employee,'горная заря');
    assert.equal(found.length,1);
    assert.equal(found[0].name,'');
    assert.equal(found[0].hint,'Семенова Алена Юрьевна');
    assert.deepEqual(found[0].kennelNames.sort(),['Белый Лотос','Горная Заря']);
    assert.deepEqual(await one('SELECT display_name,kennel FROM archive_contacts WHERE id=$1',[contact.id]),{display_name:'',kennel:''});
    await old('Семенова Инна','Другая семья','');
    assert.ok((await list(contact.phone)).includes('Контакт № '+contact.id));
    assert.ok(!(await list('горная заря')).includes('mc-'+subject+'"'));
    await db.query("UPDATE archive_contacts SET display_name='Проверенное имя',kennel='Своя запись' WHERE id=$1",[contact.id]);
    const result=await list('своя запись');
    assert.match(result,/Проверенное имя →/);
    assert.doesNotMatch(result,/Чужие|Горная Заря|Другая семья/);
  });
});
