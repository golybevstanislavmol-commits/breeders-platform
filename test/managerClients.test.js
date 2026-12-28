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
    await db.query("INSERT INTO verified_phones(phone,uid) VALUES('+79000000971',$1)",[buyer.id]);
    assert.doesNotMatch(await page('/manager?q=0971'),/Алёна/);
    for(const q of ['МАЙСКИЙ','алена','8 (900) 000-00-13','+7 (900) 000‑00‑13','8 900 000–00–13','‎8 900 000–09–71‎']){
      const rows=await page('/manager?q='+encodeURIComponent(q));
      assert.match(rows,/Алёна/);
      assert.doesNotMatch(rows,/Задача из архива|Не мой клиент/);
    }
    await db.query("DELETE FROM verified_phones WHERE phone='+79000000971'");
    assert.equal((await get('/manager/u'+foreign.id)).status,200);
  });

  await t.test('Менеджер видит своих клиентов сразу, а клиентов отдела находит только через поиск',async()=>{
    const team='/manager?team=1';
    const direct='/manager/u'+foreign.id+'?team=1';
    const {list}=require('../src/managerClients');
    const data=await list(db,{...manager,role:'manager'},{team:'1',owner:String(other.id)});
    assert.deepEqual(data.rows,[]);
    assert.equal(data.all,0);
    for (const suffix of ['', '&owner='+other.id, '&page=2', '&q=а', '&q=%2B7', '&q=900', '&q=---', '&q=Ал&q=Не']) {
      const empty=await page(team+suffix);
      assert.match(empty,/минимум 2 буквы или 4 цифры/);
      assert.doesNotMatch(empty,/class="mc-row"|Показать всех клиентов|Загрузка менеджеров|Не мой клиент|Алёна/);
    }
    const card=await page(direct);
    assert.match(card,/<h1>Не мой клиент<\/h1>/);
    assert.doesNotMatch(card,/class="mc-row"|Алёна|Майский Ветер/);
    assert.match(await page(team+'&q=Ал'),/Алёна →/);
    assert.match(await page(team+'&q=майский'),/Алёна →/);
    assert.match(await page(team+'&q=00-14'),/Не мой клиент →/);
    assert.match(await page(team+'&q='+encodeURIComponent(foreign.phone)),/Не мой клиент →/);
    assert.match(await page(team+'&owner='+other.id+'&q=клиент'),/Не мой клиент →/);
    assert.doesNotMatch(await page(team+'&owner='+manager.id+'&q=клиент'),/Не мой клиент →/);
    assert.doesNotMatch(await page(direct+'&q=клиент'),/Алёна|Майский Ветер/);
    assert.match(await page('/manager'),/Алёна →/);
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
    assert.doesNotMatch(await page('/manager?team=1&owner=free'),/Покупатель без назначения/);
    assert.match(await page('/manager?team=1&owner=free&q=Покупатель'),/Покупатель без назначения →/);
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
    assert.match(team,/Клиент руководителя →/);
    assert.match(team,/Загрузка менеджеров/);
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

  async function clientForm(path,kind){
    const card=await page(path);
    const fields=card.match(/<form\b[^>]*>[\s\S]*?<\/form>/g)?.find(f=>f.includes('class="mc-'+kind+'"'));
    assert.ok(fields,'В карточке есть форма mc-'+kind);
    const names={rename:['name'],kennels:['kennel_names'],profile:['city','address','breeds','email']};
    for (const field of names[kind])assert.ok(fields.includes('name="'+field+'"'),field);
    const action=fields.match(/action="([^"]+)"/)[1].replaceAll('&amp;','&');
    const token=fields.match(/name="token" value="([^"]+)"/)[1];
    const version=fields.match(/name="version" value="([^"]+)"/)[1];
    return {action,body:{token,version}};
  }
  const renameForm=path=>clientForm(path,'rename');
  const kennelForm=path=>clientForm(path,'kennels');
  const profileForm=path=>clientForm(path,'profile');
  const person=id=>one('SELECT phone,name FROM users WHERE id=$1',[id]);
  const assignment=subject=>one('SELECT manager,result FROM analytics_actions WHERE subject=$1 ORDER BY id DESC LIMIT 1',[subject]);

  await t.test('Менеджер исправляет имя клиента коллеги. Сохраняются фильтры, назначение и защита от устаревшей формы',async()=>{
    const profile=await user('+79000000064','Первое имя');
    const duplicate=await archived(profile.phone,'Другой человек');
    const subject='u'+profile.id;
    await assign(subject,other);
    await assign('c'+duplicate.id,manager);
    const query='?team=1&owner='+other.id+'&q=0064&page=2';
    const path='/manager/'+subject;
    const {action,body}=await renameForm(path+query);
    assert.equal(action,path+'/name'+query);
    assert.equal((await get(action,{...body,name:'Нина',token:'invalid'})).status,403);
    for (const name of ['  ','Я'.repeat(101),'Ира\nИванова','Анна\x01']){
      assert.equal((await get(action,{...body,name})).status,400);
    }
    const repeated=new URLSearchParams({...body,name:'Нина'});
    repeated.append('name','Ева');
    assert.equal((await get(action,repeated)).status,400);
    const outside=await archived('+79000000065','Вне отдела');
    assert.equal((await get('/manager/c'+outside.id+'/name',{...body,name:'Новое имя'})).status,404);
    assert.deepEqual(await person(profile.id),{phone:profile.phone,name:'Первое имя'});
    const names=['Миронова Нина','Майорова Ева'];
    const results=await Promise.all(names.map(name=>get(action,{...body,name})));
    assert.deepEqual(results.map(r=>r.status).sort(),[303,409]);
    const winner=results.findIndex(r=>r.status===303);
    assert.equal(results[winner].to,path+query);
    assert.deepEqual(await person(profile.id),{phone:profile.phone,name:names[winner]});
    assert.deepEqual(await assignment(subject),{manager:other.id,result:'assigned'});
    assert.deepEqual(await assignment('c'+duplicate.id),{manager:manager.id,result:'assigned'});
    assert.equal((await one('SELECT display_name FROM archive_contacts WHERE id=$1',[duplicate.id])).display_name,'Другой человек');
    const found=await require('../src/deskData').clients(db,{...manager,role:'manager'},names[winner]);
    assert.deepEqual(found.map(r=>r.subject),[subject]);
    assert.ok((await page(path)).includes('<h1>'+names[winner]+'</h1>'));
  });

  await t.test('Главный менеджер меняет имя архивного клиента и связанного гостя с сохранением запрета на связь',async()=>{
    const lead=await user('+79000000066','Руководитель смены','lead_manager');
    const contact=await archived('+79000000067','Прежнее имя');
    const profile=await user(contact.phone,'Другой профиль');
    const guest=await one('INSERT INTO users(phone,name,password_hash,referral_code,desk_guest,desk_contact_id) '+
      "SELECT $1,'Старое имя',password_hash,$2,true,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone",
      [contact.phone.slice(1),randomUUID(),contact.id]);
    const subject='c'+contact.id;
    await assign(subject,other,null,'Без звонков','stop');
    await assign('u'+profile.id,manager);
    const before=cookie;
    cookie='';
    try {
      assert.equal((await get('/login',{phone:lead.phone,password})).status,302);
      const path='/manager/'+subject+'?team=1';
      const {action,body}=await renameForm(path);
      const saved=await get(action,{...body,name:'Лапина Ольга'});
      assert.equal(saved.status,303);
      assert.equal(saved.to,path);
      assert.equal((await get(action,{...body,name:'Чужое имя'})).status,409);
      assert.equal((await one('SELECT display_name FROM archive_contacts WHERE id=$1',[contact.id])).display_name,'Лапина Ольга');
      assert.deepEqual(await person(guest.id),{phone:guest.phone,name:'Лапина Ольга'});
      assert.deepEqual(await person(profile.id),{phone:profile.phone,name:'Другой профиль'});
      assert.deepEqual(await assignment(subject),{manager:other.id,result:'stop'});
      assert.deepEqual(await assignment('u'+profile.id),{manager:manager.id,result:'assigned'});
      const card=await page(path);
      assert.match(card,/<h1>Лапина Ольга<\/h1>/);
      assert.doesNotMatch(card,/href="tel:/);
      const found=await require('../src/deskData').clients(db,{...lead,role:'lead_manager'},'Лапина');
      assert.deepEqual(found.map(r=>[r.subject,r.name,r.stopped]),[[subject,'Лапина Ольга',true]]);
    } finally {cookie=before}
  });

  const {fillOnce}=require('../src/services/clientLabels');
  const desk=require('../src/deskData');
  const employee={...manager,role:'manager'};
  const list=q=>page('/manager?q='+encodeURIComponent(q));
  const resetFill=()=>db.query("DELETE FROM settings WHERE key='archive_client_labels_v1'");
  const saved=c=>one('SELECT display_name,kennel FROM archive_contacts WHERE id=$1',[c.id]);
  const old=(c,name,kennel='',note='',extra={},status='Закрыт')=>db.query(
    `INSERT INTO archive_orders(ref,num,ordered,posted,status,total,currency,phones,data)
      VALUES ($1,'УТ-55',now(),true,$2,200,'руб',$3,$4)`,
    [randomUUID(),status,[c.phone],{name,kennel,note,lines:[{qty:1,name:'Корм'}],...extra}]);

  await t.test('Поиск по каждому питомнику из кабинета показывает клиента коллеги один раз и сохраняет раздельное редактирование',async()=>{
    const breeder=await user('+79000000381','Покупатель с двумя сайтами');
    const subject='u'+breeder.id;
    await assign(subject,other);
    const contact=await archived(breeder.phone,'Однофамилец из архива');
    await assign('c'+contact.id,manager);
    await db.query("UPDATE users SET kennel='Роща; Старый маяк' WHERE id=$1",[breeder.id]);
    await db.query(`INSERT INTO kennel_sites(user_id,slug,title,published,about) VALUES
      ($1,'north-1','Северный   Мёд',false,'Скрытое описание'),
      ($1,'north-2','Северный берег',true,NULL),
      ($1,'north-3','РОЩА',true,NULL)`,[breeder.id]);
    const team=q=>page('/manager?team=1&q='+encodeURIComponent(q));
    const data=await require('../src/managerClients').list(db,employee,{team:'1',q:'северный'});
    assert.equal(data.all,1);
    assert.deepEqual(data.rows.map(r=>r.subject),[subject]);
    for (const q of ['северный','ЕРНЫЙ  меД','ый   БЕР','роща','старый маяк']) {
      const html=await team(q);
      assert.match(html,/Покупатель с двумя сайтами →/);
      assert.match(html,/Роща · Старый маяк · Северный Мёд · Северный берег/);
      assert.doesNotMatch(html,/Однофамилец из архива|Скрытое описание|РОЩА/);
    }
    assert.doesNotMatch(await list('Северный'),/Покупатель с двумя сайтами →/);
    assert.doesNotMatch(await page('/manager?team=1&owner='+manager.id+'&q=Северный'),/Покупатель с двумя сайтами →/);
    assert.doesNotMatch(await team('Скрытое описание'),/class="mc-row"/);
    const path='/manager/'+subject;
    const card=await page(path);
    assert.match(card,/Северный Мёд/);
    assert.match(card,/name="kennel_names" value="Роща; Старый маяк"/);
    const {action,body}=await kennelForm(path);
    assert.equal((await get(action,{...body,kennel_names:'Новый маяк'})).status,303);
    assert.match(await team('Северный мед'),/Новый маяк · Северный Мёд/);
    assert.equal((await one('SELECT kennel FROM users WHERE id=$1',[breeder.id])).kennel,'Новый маяк');
    assert.deepEqual(await assignment(subject),{manager:other.id,result:'assigned'});
  });

  await t.test('Менеджер меняет питомники клиента коллеги. Поиск учитывает все новые названия, назначение не меняется',async()=>{
    const profile=await user('+79000000071','Богданова Мария');
    const duplicate=await archived(profile.phone,'Другой контакт');
    const subject='u'+profile.id;
    await assign(subject,other);
    await assign('c'+duplicate.id,manager);
    await db.query("UPDATE users SET kennel='Старый двор' WHERE id=$1",[profile.id]);
    const query='?team=1&owner='+other.id+'&q=0071&page=2&history=3';
    const path='/manager/'+subject;
    const {action,body}=await kennelForm(path+query);
    assert.equal(action,path+'/kennels'+query);
    const name=await renameForm(path);
    assert.notEqual(body.version,name.body.version);
    const valid={...body,kennel_names:'  Белый   Клён ; Северная звезда; белый клен  '};
    assert.equal((await get(action,{...valid,token:'invalid'})).status,403);
    assert.equal((await get(action,{...valid,version:name.body.version})).status,409);
    for (const kennel_names of ['','  ',' ; ; ','Я'.repeat(151),'Двор\nСад','Север\x01']){
      assert.equal((await get(action,{...body,kennel_names})).status,400);
    }
    const repeated=new URLSearchParams(valid);
    repeated.append('kennel_names','Подмена');
    assert.equal((await get(action,repeated)).status,400);
    const outside=await archived('+79000000072','Вне отдела');
    assert.equal((await get('/manager/c'+outside.id+'/kennels',valid)).status,404);
    const read=()=>one('SELECT phone,name,kennel FROM users WHERE id=$1',[profile.id]);
    assert.equal((await read()).kennel,'Старый двор');
    const changed=await get(action,valid);
    assert.equal(changed.status,303);
    assert.equal(changed.to,path+query);
    assert.equal((await get(action,{...body,kennel_names:'Из другой вкладки'})).status,409);
    assert.deepEqual(await read(),{phone:profile.phone,name:'Богданова Мария',kennel:'Белый Клён; Северная звезда'});
    assert.deepEqual(await saved(duplicate),{display_name:'Другой контакт',kennel:''});
    assert.deepEqual(await assignment(subject),{manager:other.id,result:'assigned'});
    assert.equal((await renameForm(path)).body.version,name.body.version);
    for (const q of ['БЕЛЫЙ КЛЕН','северная звезда']){
      assert.match(await page('/manager?team=1&q='+encodeURIComponent(q)),/Богданова Мария →/);
      const found=await desk.clients(db,employee,q);
      assert.deepEqual(found.map(r=>r.subject),[subject]);
      assert.deepEqual(found[0].kennelNames,['Белый Клён','Северная звезда']);
    }
    assert.deepEqual(await desk.clients(db,employee,'Старый двор'),[]);
  });

  await t.test('Главный менеджер сохраняет питомники архивного клиента и связанного гостя. Запрет связи остаётся',async()=>{
    const lead=await user('+79000000073','Руководитель отдела','lead_manager');
    const c=await archived('+79000000074','Романова Вера');
    const profile=await user(c.phone,'Отдельный профиль');
    const guest=await one('INSERT INTO users(phone,name,kennel,password_hash,referral_code,desk_guest,desk_contact_id) '+
      "SELECT $1,'Романова Вера','Старое название',password_hash,$2,true,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone",
      [c.phone.slice(1),randomUUID(),c.id]);
    const subject='c'+c.id;
    await assign(subject,other,null,'Без звонков','stop');
    await assign('u'+profile.id,manager);
    const before=cookie;
    cookie='';
    try {
      assert.equal((await get('/login',{phone:lead.phone,password})).status,302);
      const path='/manager/'+subject+'?team=1';
      const {action,body}=await kennelForm(path);
      assert.equal(action,'/manager/'+subject+'/kennels?team=1');
      const kennel_names='Морской ветер; Ясная долина';
      const result=await get(action,{...body,kennel_names});
      assert.equal(result.status,303);
      assert.equal(result.to,path);
      assert.equal((await get(action,{...body,kennel_names:'Другой питомник'})).status,409);
      assert.deepEqual(await saved(c),{display_name:'Романова Вера',kennel:kennel_names});
      const read=id=>one("SELECT phone,name,coalesce(kennel,'') AS kennel FROM users WHERE id=$1",[id]);
      assert.deepEqual(await read(guest.id),{phone:guest.phone,name:'Романова Вера',kennel:kennel_names});
      assert.deepEqual(await read(profile.id),{phone:c.phone,name:'Отдельный профиль',kennel:''});
      assert.deepEqual(await assignment(subject),{manager:other.id,result:'stop'});
      assert.deepEqual(await assignment('u'+profile.id),{manager:manager.id,result:'assigned'});
      const card=await page(path);
      assert.match(card,/Ясная долина/);
      assert.doesNotMatch(card,/href="tel:|Старое название/);
      const found=await desk.clients(db,{...lead,role:'lead_manager'},'ясная долина');
      assert.deepEqual(found.map(r=>[r.subject,r.name,r.stopped]),[[subject,'Романова Вера',true]]);
    } finally {cookie=before}
  });

  const profileFields="coalesce(city,'') AS city,coalesce(address,'') AS address,coalesce(breeds,'') AS breeds,coalesce(email,'') AS email";
  const userProfile=id=>one('SELECT '+profileFields+' FROM users WHERE id=$1',[id]);
  const archiveProfile=id=>one('SELECT '+profileFields+' FROM archive_contacts WHERE id=$1',[id]);
  const emptyProfile={city:'',address:'',breeds:'',email:''};

  await t.test('Менеджер заполняет и очищает профиль клиента коллеги. Подробности профиля доступны только в карточке',async()=>{
    const account=await user('+79000000075','Борисова Елена');
    const duplicate=await archived(account.phone,'Отдельный контакт');
    const subject='u'+account.id;
    await assign(subject,other);
    await assign('c'+duplicate.id,manager);
    await db.query("UPDATE users SET kennel='Лунный свет' WHERE id=$1",[account.id]);
    const query='?team=1&owner='+other.id+'&q=0075&page=2&history=3';
    const path='/manager/'+subject;
    const {action,body}=await profileForm(path+query);
    assert.equal(action,path+'/profile'+query);
    const expected={city:'Коломна',address:'Сиреневая аллея, 71',breeds:'Леонбергер',email:'elena75@example.org'};
    const valid={...body,...expected,email:'ELENA75@EXAMPLE.ORG'};
    assert.equal((await get(action,{...valid,token:'invalid'})).status,403);
    const outside=await archived('+79000000076','Вне отдела');
    assert.equal((await get('/manager/c'+outside.id+'/profile',valid)).status,404);
    for (const field of Object.keys(expected)){
      const missing={...valid};
      delete missing[field];
      assert.equal((await get(action,missing)).status,400);
      const repeated=new URLSearchParams(valid);
      repeated.append(field,valid[field]);
      assert.equal((await get(action,repeated)).status,400);
    }
    for (const bad of [{city:'Я'.repeat(101)},{address:'Я'.repeat(501)},{breeds:'Я'.repeat(201)},
      {email:'a'.repeat(195)+'@ex.ru'},{email:'почта@без-домена'}]){
      assert.equal((await get(action,{...valid,...bad})).status,400);
    }
    assert.deepEqual(await userProfile(account.id),emptyProfile);
    const result=await get(action,valid);
    assert.equal(result.status,303);
    assert.equal(result.to,path+query);
    assert.equal((await get(action,{...body,...emptyProfile})).status,409);
    assert.deepEqual(await userProfile(account.id),expected);
    assert.deepEqual(await archiveProfile(duplicate.id),emptyProfile);
    const card=await page(path);
    for (const value of Object.values(expected))assert.ok(card.includes(value));
    const directory=await page('/manager?team=1&q=0075');
    assert.match(directory,/Борисова Елена →/);
    const selected=(await desk.clients(db,employee,'Борисова')).find(c=>c.subject===subject);
    assert.deepEqual(selected.kennelNames,['Лунный свет']);
    for (const value of [expected.address,expected.breeds,expected.email]){
      assert.ok(!directory.includes(value));
      assert.ok(!JSON.stringify(selected).includes(value));
      assert.ok(!(await page('/manager?team=1&q='+encodeURIComponent(value))).includes('mc-'+subject+'"'));
    }
    const fresh=await profileForm(path);
    assert.equal((await get(fresh.action,{...fresh.body,...emptyProfile})).status,303);
    assert.deepEqual(await userProfile(account.id),emptyProfile);
    assert.deepEqual(await person(account.id),{phone:account.phone,name:'Борисова Елена'});
    assert.deepEqual(await assignment(subject),{manager:other.id,result:'assigned'});
    assert.deepEqual(await saved(duplicate),{display_name:'Отдельный контакт',kennel:''});
  });

  await t.test('Главный менеджер сохраняет профиль архивного клиента и связанного гостя, сохраняя запрет связи',async()=>{
    const lead=await user('+79000000077','Старший менеджер','lead_manager');
    const c=await archived('+79000000078','Павлова Анна');
    const account=await user(c.phone,'Отдельный покупатель');
    const guest=await one('INSERT INTO users(phone,name,kennel,password_hash,referral_code,desk_guest,desk_contact_id) '+
      "SELECT $1,'Павлова Анна','Зимний лес',password_hash,$2,true,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id,phone",
      [c.phone.slice(1),randomUUID(),c.id]);
    const subject='c'+c.id;
    await assign(subject,other,null,'Без звонков','stop');
    await assign('u'+account.id,manager);
    const stopped=await page('/manager/'+subject+'?team=1');
    assert.match(stopped,/mc-top[\s\S]*?class="ds-warn">Не связываться/);
    assert.doesNotMatch(stopped,/href="tel:/);
    const before=cookie;
    cookie='';
    try {
      assert.equal((await get('/login',{phone:lead.phone,password})).status,302);
      const path='/manager/'+subject+'?team=1';
      const {action,body}=await profileForm(path);
      assert.equal(action,'/manager/'+subject+'/profile?team=1');
      const expected={city:'Калуга',address:'Еловый переулок, 78',breeds:'Самоед',email:'anna78@example.org'};
      const result=await get(action,{...body,...expected,email:'Anna78@Example.org'});
      assert.equal(result.status,303);
      assert.equal(result.to,path);
      assert.equal((await get(action,{...body,...emptyProfile})).status,409);
      assert.deepEqual(await archiveProfile(c.id),expected);
      assert.deepEqual(await userProfile(guest.id),expected);
      assert.deepEqual(await userProfile(account.id),emptyProfile);
      const card=await page(path);
      for (const value of Object.values(expected))assert.ok(card.includes(value));
      assert.doesNotMatch(card,/href="tel:/);
      const fresh=await profileForm(path);
      assert.equal((await get(fresh.action,{...fresh.body,...emptyProfile})).status,303);
      assert.deepEqual(await archiveProfile(c.id),emptyProfile);
      assert.deepEqual(await userProfile(guest.id),emptyProfile);
      assert.deepEqual(await person(guest.id),{name:'Павлова Анна',phone:guest.phone});
      assert.deepEqual(await person(account.id),{name:'Отдельный покупатель',phone:c.phone});
      assert.deepEqual(await saved(c),{display_name:'Павлова Анна',kennel:''});
      assert.deepEqual(await assignment(subject),{manager:other.id,result:'stop'});
      assert.deepEqual(await assignment('u'+account.id),{manager:manager.id,result:'assigned'});
      const found=await desk.client(db,{...lead,role:'lead_manager'},subject);
      assert.deepEqual(found.kennelNames,['Зимний лес']);
    } finally {cookie=before}
  });

  await t.test('Имя и несколько питомников берутся из архива один раз. Новые заказы и повторный запуск их не меняют',async()=>{
    await resetFill();
    const c=await archived('+79000000042','');
    const subject='c'+c.id;
    await assign(subject,manager);
    await old(c,'Иванова Анна','Чужие','Получатель: Иванова Анна');
    await old(c,'Тестова Вера','Другие','Менеджер Тестова Вера');
    await old(c,'Смирнова Катя','Закрытые','',{redacted:true});
    await old(c,'Волкова Ева','Служебные','',{service:[c.phone]});
    await old(c,'Сидорова Инна','Отменённые','',{},'Отменён');
    await old(c,'Московская Область','','Московская Область');
    await old(c,'Семёнова Алёна','Белый Лотос','Заводчик Семёнова Алёна\nПитомник «Белый Лотос»');
    await old(c,'Семенова Алена Юрьевна','','Питомник Горная Заря\nСеменова Алена Юрьевна');
    assert.ok((await list(c.phone)).includes('Контакт № '+c.id));
    assert.deepEqual(await desk.clients(db,employee,'горная заря'),[]);
    await fillOnce(db);
    const initial=await saved(c);
    assert.equal(initial.display_name,'Семенова Алена Юрьевна');
    assert.deepEqual(initial.kennel.split(';').map(s=>s.trim()).sort(),['Белый Лотос','Горная Заря']);
    for(const q of ['семёнова','ГОРНАЯ ЗАРЯ','лотос',c.phone]){
      const result=await list(q);
      assert.match(result,/Семенова Алена Юрьевна →/);
      assert.match(result,/Белый Лотос/);
      assert.match(result,/Горная Заря/);
      assert.doesNotMatch(result,/Чужие|Другие|Закрытые|Служебные|Отменённые/);
    }
    const card=await page('/manager/'+subject);
    assert.match(card,/<h1>Семенова Алена Юрьевна<\/h1>/);
    assert.doesNotMatch(card,/Имя из архива 1С/);
    const found=await desk.clients(db,employee,'горная заря');
    assert.equal(found.length,1);
    assert.equal(found[0].name,initial.display_name);
    assert.ok(!Object.hasOwn(found[0],'hint'));
    assert.deepEqual(found[0].kennelNames.sort(),['Белый Лотос','Горная Заря']);
    await old(c,'Семенова Инна','Другая семья');
    await fillOnce(db);
    assert.deepEqual(await saved(c),initial);
    assert.equal((await desk.client(db,employee,subject)).name,initial.display_name);
    assert.deepEqual(await desk.clients(db,employee,'Другая семья'),[]);
    await db.query("UPDATE archive_contacts SET display_name='Проверенное имя',kennel='Своя запись' WHERE id=$1",[c.id]);
    const result=await list('своя запись');
    assert.match(result,/Проверенное имя →/);
    assert.doesNotMatch(result,/Чужие|Горная Заря|Другая семья/);
  });

  await t.test('Город, питомник и чужой телефон не становятся именем. Пустое после ручной очистки поле остаётся пустым',async()=>{
    await resetFill();
    const c=await archived('+79000000043','');
    const subject='c'+c.id;
    await assign(subject,manager);
    await old(c,'Павловский Посад','','Питомник Вива Стич\r\nОльга\r\n8 (900) 000-00-43\r\nПавловский Посад',{address:'г Павловский Посад'});
    const city=await archived('+79000000044','');
    await old(city,'Нижний Новгород','','Курьер:\nОльга\n'+city.phone,{address:'Нижний Новгород, Лесная улица, 5'});
    await old(city,'Старый Оскол','','г. Старый Оскол\nИрина\n+7 900 000-00-42');
    await old(city,'Вива Стич','Вива Стич','Наличные\n'+city.phone);
    const full=await archived('+79000000045','');
    await old(full,'Петрова Ольга');
    await old(full,'','','Ольга\n'+full.phone);
    const ambiguous=await archived('+79000000046','');
    await old(ambiguous,'Петрова Ольга','Белый луг');
    await old(ambiguous,'','Другая семья','Ирина\n'+ambiguous.phone);
    await fillOnce(db);
    assert.equal((await saved(city)).display_name,'');
    assert.equal((await saved(full)).display_name,'Петрова Ольга');
    assert.deepEqual(await saved(ambiguous),{display_name:'',kennel:''});
    const buyer=await desk.client(db,employee,subject);
    assert.equal(buyer.name,'Ольга');
    assert.deepEqual(buyer.kennelNames,['Вива Стич']);
    assert.match(await page('/manager/'+subject),/<h1>Ольга<\/h1>/);
    assert.match(await list('ольга'),/Ольга →/);
    assert.match(await list('Вива Стич'),/Ольга →/);
    assert.doesNotMatch(await list('Посад'),/Павловский Посад →/);
    await db.query("UPDATE archive_contacts SET display_name='',kennel='' WHERE id=$1",[c.id]);
    const later=await archived('+79000000047','');
    await old(later,'Петрова Нина','Новый питомник');
    await fillOnce(db);
    assert.deepEqual(await saved(c),{display_name:'',kennel:''});
    assert.deepEqual(await saved(later),{display_name:'',kennel:''});
    assert.ok((await list(c.phone)).includes('Контакт № '+c.id));
    assert.ok(!(await desk.clients(db,employee,'Вива Стич')).some(r=>r.subject===subject));
  });

  await t.test('Заполняются только пустые поля контакта, включая проверку связанного профиля',async()=>{
    await resetFill();
    const manual=await archived('+79000000048','Своё имя');
    await db.query("UPDATE archive_contacts SET kennel='Свой питомник' WHERE id=$1",[manual.id]);
    await old(manual,'Петрова Ольга','Название из архива');
    const partial=await archived('+79000000049','');
    await db.query("UPDATE archive_contacts SET kennel='Уже заполнено' WHERE id=$1",[partial.id]);
    await old(partial,'Смирнова Светлана','Другой питомник');
    const linked=await archived('+79000000050','');
    const guest=await one(`INSERT INTO users(phone,name,kennel,password_hash,referral_code,desk_guest,desk_contact_id)
      SELECT $1,'Имя гостя','Питомник гостя',password_hash,$2,true,$3 FROM users WHERE is_admin LIMIT 1 RETURNING id`,
      [linked.phone.slice(1),randomUUID(),linked.id]);
    await old(linked,'Лапина Ольга','Архивный питомник');
    await fillOnce(db);
    assert.deepEqual(await saved(manual),{display_name:'Своё имя',kennel:'Свой питомник'});
    assert.deepEqual(await saved(partial),{display_name:'Смирнова Светлана',kennel:'Уже заполнено'});
    assert.deepEqual(await saved(linked),{display_name:'',kennel:''});
    assert.deepEqual(await one('SELECT name,kennel FROM users WHERE id=$1',[guest.id]),{name:'Имя гостя',kennel:'Питомник гостя'});
  });
});
