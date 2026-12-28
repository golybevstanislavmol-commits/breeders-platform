const {test} = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcryptjs');
const {startLocal}=require('../scripts/local-test');
const base='/manager/crm';
const queue='/manager/applications';
const crm=()=>require('../src/services/v2/crm');
const ownerForm={name:'Тест',city:'Сочи',species:'cat',breed:'Метис',age:'месяц',kennel:'Василёк'};
const breederForm={name:'Тест',city:'Казань',breeds:'Лабрадор',kennel:'Спутник'};

test('CRM-01..07 контракты плана, AC-45-01 AC-29-02',async()=>{
  const {review,decision,assign,transfer,notes,clock,worklist}=crm();
  assert.equal((await review({}, {reviewers:2,orders:0})).owners,0);
  assert.equal((await decision({}, {decision:'clarify',reason:''})).accepted,false);
  assert.equal((await assign({}, {source:'archive',assignee:null,actor:'manager'})).canAssign,false);
  assert.equal((await transfer({}, {returned:true,temporary:true})).canEdit,false);
  assert.equal((await notes({}, {team:true,assigned:false,lead:false})).showNotes,false);
  const h={weekday:5,at:'17:50',minutes:60,weekdays:'09:00-18:00',holidays:[]};
  assert.equal((await clock({},h)).deadline,'Пн 09:50');
  assert.equal((await worklist({}, {failedContact:true,retry:'15:00'})).cancelled,false);
  const {deadline,policy}=require('../src/services/v2/applications');
  assert.equal(deadline(new Date('2026-12-25T14:50Z'),policy({hours:'1',from:'9',to:'18',days:'1,2,3,4,5',holidays:'2026-12-28'})).toISOString(),'2026-12-29T06:50:00.000Z');
});

test('CRM · изолированные роли отдела',async t=>{
  const {db,base:url,close,password}=await startLocal({iam:true,onBlocked(){assert.fail('external request')}});
  t.after(close);
  const one=async(q,...params)=>(await db.query(q,params)).rows[0];
  const hash=await bcrypt.hash(password,4);
  async function account(i,role='breeder'){
    const phone='+7900111000'+i,name='Сотрудник'+i;
    const {id}=await one('INSERT INTO users(name,phone,password_hash,referral_code,role) VALUES($1,$2,$3,$4,$5) RETURNING id',name,phone,hash,'crm'+i,role);
    await one('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',id,phone);
    let cookie='';
    async function visit(path=base,b) {
      const r=await fetch(url+path,{headers:{cookie,origin:url},redirect:'manual',...(b&&{method:'POST',body:new URLSearchParams(b)})});
      if(r.headers.has('set-cookie')) cookie=r.headers.get('set-cookie').split(';')[0];
      return {status:r.status,html:await r.text(),to:r.headers.get('location')};
    }
    const login=()=>visit('/login',{phone,password});
    await login();
    return {id,phone,name,visit,login};
  }
  const m=await account(1,'manager'), n=await account(2,'manager'), l=await account(3,'lead_manager');
  const a=await account(4), b=await account(5), old=await account(6), c=await account(7);
  const request=async (user,path,data,expected=302)=>{
    const r=await user.visit(path,data);
    assert.equal(r.status,expected,path+' '+r.status+' '+r.html.slice(-350));
    return r;
  };
  const mark=async (staff,worker,absent)=>request(staff,base+'/absence',{employee:worker.id,until:absent?'2099-01-01T12:00':'',reason:'Отпуск'});
  const addOrder=async (customer,author=null,details={version:2})=> (await one("INSERT INTO orders(user_id,items,address,total,created_by,details) VALUES($1,'[]','Скрытая улица',110,$2,$3) RETURNING id",customer.id,author?.id,details)).id;
  const card=id=>base+'/orders/'+id;
  const job=id=>base+'/tasks/'+id;
  const fromDb=uid=>one("SELECT * FROM analytics_actions WHERE subject='u'||$1::text ORDER BY id DESC LIMIT 1",uid);
  const form=async (u,path)=>{
    const {html}=await request(u,path,null,200);
    const version=html.match(/name="version" value="([^"]+)"/)?.[1];
    assert.ok(version);return {version};
  };

  await t.test('CRM-01 AC-24-01 AC-24-02 AC-24-03 AC-25-01 AC-46-01 · занятость и подтверждённый номер',async()=>{
    await a.visit('/app/application/breeder',breederForm);
    await b.visit('/app/application/owner',ownerForm);
    const summary=(await m.visit(queue)).html;
    assert.match(summary,/Казань/);assert.match(summary,/Сочи/);
    assert.doesNotMatch(summary,/Спутник|Василёк|79001110004/);
    await request(m,queue+'/1',{action:'take',revision:1});
    const colleague=await request(n,queue+'/1',{action:'take',revision:1},409);
    assert.match(colleague.html,/Сотрудник1/);
    assert.match((await m.visit(queue)).html,/79001110004/);
    assert.doesNotMatch((await n.visit(queue)).html,/79001110004|Спутник/);
    assert.equal(await fromDb(a.id),undefined);
  });
  await t.test('CRM-02 AC-24-04 AC-24-05 AC-24-06 AC-24-07 AC-45-04 AC-45-03 · пауза, возврат, решение',async()=>{
    const follow='2099-02-04T10:15';
    await request(m,queue+'/1',{action:'ask',revision:2,reason:'Нужна ссылка',internal:'внутреннее',follow});
    const initial=await one('SELECT * FROM iam_applications WHERE id=1');
    assert.ok(initial.follow_at);assert.ok(initial.remaining_ms>0);assert.equal(initial.due_at,null);
    const reply=(await a.visit('/app/application/breeder')).html;
    assert.match(reply,/Нужна ссылка/);assert.doesNotMatch(reply,/внутреннее/);
    await request(a,'/app/application/breeder',{...breederForm,revision:3,answer:'Вот ссылка',url:'https://example.invalid'});
    const current=await one('SELECT * FROM iam_applications WHERE id=1');
    assert.equal(current.assigned_to,m.id);assert.equal(current.follow_at,null);assert.ok(current.due_at);
    const page=(await m.visit(queue)).html;assert.match(page,/Нужна ссылка/);assert.match(page,/Вот ссылка/);
    await request(m,queue+'/1',{action:'approve',revision:4});
    assert.ok((await one("SELECT response_at FROM iam_applications WHERE id=1")).response_at);
    assert.match((await m.visit(queue)).html,/СМС/);
    assert.equal(await fromDb(a.id),undefined);
    await request(m,queue+'/2',{action:'take',revision:1});
    await mark(l,m,true);
    await request(n,queue+'/2',{action:'take',revision:2});
    await mark(l,m,false);
    await request(n,queue+'/2',{action:'approve',revision:3},403);
    await request(m,queue+'/2',{action:'deny',revision:3,reason:'Проверьте имя',internal:'секрет отказа'});
    assert.doesNotMatch((await b.visit('/app/application/owner')).html,/секрет отказа/);
    assert.equal((await one("SELECT count(*)::int n FROM crm_notices WHERE channel='staff' AND source='application'")).n,2);
  });

  await t.test('CRM-02 AC-45-04 · контакт отдела после отказа, недоступность другому сотруднику',async()=>{
    assert.match((await m.visit(base)).html,/Сообщить решение/);
    assert.doesNotMatch((await n.visit(base)).html,/Сообщить решение/);
    await request(n,queue+'/2/contact',{revision:4},403);
    await request(m,queue+'/2/contact',{revision:4});
    assert.doesNotMatch((await m.visit(base)).html,/Сообщить решение/);
    await request(m,queue+'/2/contact',{revision:4},409);
  });
  let id,id2,owner,other,task;
  await t.test('CRM-03 AC-08-01 AC-25-02 AC-25-03 AC-25-04 AC-46-02 AC-46-03 · право брать первого, назначение архива',async()=>{
    id=await addOrder(a);id2=await addOrder(a);
    const wins=await Promise.all([m,n].map(u=>u.visit(card(id),{action:'claim'})));
    assert.deepEqual(wins.map(x=>x.status).sort(),[302,409]);
    [owner,other]=wins[0].status===302?[m,n]:[n,m];
    assert.equal((await fromDb(a.id)).manager,owner.id);
    assert.equal((await owner.visit(card(id2))).status,200);
    await request(other,card(id2),null,403);
    const next=await addOrder(a,other);
    assert.equal((await fromDb(a.id)).manager,owner.id);
    assert.match((await owner.visit(card(next))).html,new RegExp(other.name));
    await one("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','approved','archive')",old.id);
    const prev=await addOrder(old,other);
    assert.equal(await fromDb(old.id),undefined);
    await request(other,card(prev),{action:'claim'},403);
    const lookup=(await m.visit(base+'/clients?q=1110006')).html;
    assert.match(lookup,/Сотрудник6/);assert.doesNotMatch(lookup,/Скрытая улица|79001110006/);
    await request(l,card(prev),{action:'claim',target:n.id});
    assert.equal((await fromDb(old.id)).manager,n.id);
    await db.query('BEGIN');
    try{
      const legacy=await addOrder(c,other,{});
      assert.equal(await fromDb(c.id),undefined,'legacy order must not assign its author in v2');
      assert.equal(await one('SELECT * FROM crm_order_work WHERE order_id=$1',legacy),undefined);
      await addOrder(c,other);
      assert.equal((await fromDb(c.id)).manager,other.id);
    }finally{await db.query('ROLLBACK');}
    assert.equal(await fromDb(c.id),undefined);
  });

  await t.test('CRM-05 AC-29-04 AC-32-05 AC-32-06 AC-32-07 AC-46-05 · история, коррекция и право читать',async()=>{
    await request(a,base,null,403);
    const attempt={...await form(owner,card(id)),action:'contact',channel:'phone',note:'Не менять вкус',result:'Не ответил',due:'2099-02-01T15:00'};
    await request(owner,card(id),attempt);
    await request(owner,card(id),attempt,409);
    const row=await one('SELECT * FROM crm_tasks WHERE order_id=$1',id);
    task=row.id;
    assert.equal((await one('SELECT count(*)::int n FROM crm_tasks WHERE order_id=$1',id)).n,1);
    assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,'new');
    assert.doesNotMatch(JSON.stringify(await one('SELECT * FROM orders WHERE id=$1',id)),/Не менять вкус/);
    assert.match((await owner.visit(card(id))).html,/Не менять вкус/);
    await request(other,card(id)+'/export',null,403);
    assert.doesNotMatch((await other.visit(base+'?team=1')).html,/Не менять вкус/);
    const event=(await one("SELECT id FROM crm_events WHERE order_id=$1 AND action='contact'",id)).id;
    const correction={action:'correct',event,note:'Проверить вкус',reason:'Описка'};
    await request(owner,card(id),{...await form(owner,card(id)),...correction},403);
    await request(l,card(id),{...await form(l,card(id)),...correction});
    const history=(await owner.visit(card(id))).html;
    assert.match(history,/Не менять вкус/);assert.match(history,/Проверить вкус/);assert.match(history,/Описка/);
  });

  await t.test('CRM-04 AC-25-05 AC-25-06 AC-25-07 AC-46-04 · замена и постоянная передача',async()=>{
    await mark(l,owner,true);
    await request(other,card(id),{action:'claim'});
    await request(other,card(id2),null,403);
    await request(other,job(task),null,403);
    const formOnLeave=await form(other,card(id));
    await request(other,card(id),{...formOnLeave,action:'transfer',target:other.id,reason:'Тест'},403);
    await mark(l,owner,false);
    await request(other,card(id),{...formOnLeave,action:'contact',note:'Тест'},403);
    const v=await form(owner,card(id));
    await request(owner,card(id),{...v,action:'transfer',target:other.id},422);
    await request(owner,card(id),{...v,action:'transfer',target:other.id,reason:'Просьба клиента'});
    assert.equal((await fromDb(a.id)).manager,other.id);
    await request(owner,job(task),null,403);
    assert.match((await other.visit(job(task))).html,/Не менять вкус/);
    await request(other,card(id2),null,200);
  });

  await t.test('CRM-06 AC-26-07 AC-29-02 AC-45-02 AC-45-05 · просрочка до взятия, без смены владельца',async()=>{
    const fresh=await addOrder(c);
    await request(other,'/manager/orders/'+fresh,null,403);
    await request(other,queue+'/settings',{order:15},403);
    await request(l,queue+'/settings',{order:99999},422);
    const client=base+'/clients/u'+a.id,agreement={action:'agreement',note:'Приём после 15',...await form(other,client)};
    await request(other,client,agreement);
    await request(other,client,agreement,409);
    assert.match((await other.visit(card(id))).html,/Приём после 15/);
    const directory=await request(owner,client,null,200);
    assert.doesNotMatch(directory.html,/Приём после 15|Не менять вкус|name="version"/);
    await request(owner,client,agreement,403);
    await request(other,card(id),{action:'contact',failed:1,result:'Не отвечает',channel:'chat',note:'Попытка',...await form(other,card(id))},422);
    await one("UPDATE orders SET created_at=now()-interval '14 days' WHERE id=$1",fresh);
    await l.visit(base);await l.visit(base);
    assert.equal((await one("SELECT count(*)::int n FROM crm_alerts WHERE source='order' AND item=$1",fresh)).n,1);
    assert.equal(await fromDb(c.id),undefined);
    assert.match((await l.visit(base)).html,/Превышен срок/);
    await request(l,card(fresh),{action:'claim',target:other.id});
    assert.equal((await one('SELECT taken_by FROM crm_order_work WHERE order_id=$1',fresh)).taken_by,null);
    await request(other,card(fresh),{...await form(other,card(fresh)),action:'start'});
    assert.equal((await one('SELECT response_at FROM crm_order_work WHERE order_id=$1',fresh)).response_at,null);
    await request(other,card(fresh),{...await form(other,card(fresh)),action:'review',note:'Согласуем наличие'});
    assert.ok((await one('SELECT response_at FROM crm_order_work WHERE order_id=$1',fresh)).response_at);
  });

  await t.test('CRM-08 LL39-30-08 AC-30-08 · любой питомник и клиент коллеги без смены ответственного',async()=>{
    const search=async (u,q)=>(await request(u,base+'/clients?q='+encodeURIComponent(q),null,200)).html;
    const url=base+'/clients/u'+a.id;
    const created='/manager/v2-orders/create/'+a.id;
    assert.ok((await search(owner,'СПУТ')).includes(url),'одобренная заявка заводчика');
    assert.doesNotMatch(await search(owner,'Василек'),/79001110005/);
    await db.query("UPDATE users SET kennel='Берёзка; Старый дом' WHERE id=$1",[a.id]);
    await db.query(`INSERT INTO kennel_sites(user_id,title,slug) VALUES
      ($1,'Белый  Мёд','honey'),($1,'Белый север','northcrm'),($1,'Березка','bcrm')`,[a.id]);
    const out=await search(owner,'  бЕЛый  ');
    assert.match(out,/Имя, телефон или название питомника/);
    assert.equal(out.split('href="'+url+'"').length,2);
    assert.ok(out.includes(a.phone)&&out.includes(other.name));
    assert.ok(!out.includes(created));
    assert.ok((await search(other,'Белый мед')).includes(created));
    assert.ok((await search(owner,'МЁ')).includes(url));
    assert.ok((await search(owner,'СТАРЫЙ')).includes(url));
    assert.ok(!(await search(owner,'%_')).includes(url));
    const readOnly=(await request(owner,url,null,200)).html;
    assert.match(readOnly,/Белый север/);
    assert.equal(readOnly.match(/Бер[её]зка/gi)?.length,1);
    assert.ok(readOnly.includes(a.phone)&&readOnly.includes(other.name));
    assert.doesNotMatch(readOnly,/Приём после 15|Не менять вкус|name="version"|Передать клиента/);
    assert.equal((await fromDb(a.id)).manager,other.id);
    const archive=await one(`INSERT INTO archive_contacts(phone,disposition,display_name,kennel)
      VALUES('+79001110061','customer','Архивный клиент','Мороз; Зелёный остров') RETURNING id`);
    const found=await search(owner,'ЗЕЛЕНЫЙ');
    assert.match(found,/Архивный клиент/);
    assert.doesNotMatch(found,/79001110061/);
    assert.ok((await search(l,'остров')).includes('/clients/c'+archive.id));
    await db.query('UPDATE archive_contacts SET suspect=true WHERE id=$1',[archive.id]);
    assert.doesNotMatch(await search(l,'Мороз'),/Архивный клиент/);
    await request(a,base+'/clients?q=white',null,403);
  });

  await t.test('CRM-07 AC-26-01 AC-26-02 AC-26-03 AC-26-04 AC-26-05 AC-26-06 AC-08-06 AC-27-03 AC-27-07 · мой день',async()=>{
    await request(other,base+'/preferences',{start:'today',minutes:'15'});
    assert.match((await other.login()).to,/\/manager\/crm/);
    const reminder=()=>one('SELECT * FROM crm_reminders WHERE task_id=$1',task);
    const first=await reminder();
    assert.equal(first.manager,other.id);
    assert.equal(first.notify_at.toISOString(),'2099-02-01T11:45:00.000Z');
    await request(other,job(task),{...await form(other,job(task)),action:'reschedule',due:'2099-02-02T15:00',reason:'Перенесли'});
    assert.equal((await reminder()).notify_at.toISOString(),'2099-02-02T11:45:00.000Z');
    await request(other,card(id),{...await form(other,card(id)),action:'task',note:'Проверить склад',due:'2099-02-02T16:00'});
    await request(other,job(task),{...await form(other,job(task)),action:'done',result:'Договорились'});
    assert.equal(await reminder(),undefined);
    assert.match((await other.visit(base)).html,/Проверить склад/);
    assert.equal((await one('SELECT status FROM orders WHERE id=$1',id)).status,'new');
    assert.equal(await one('SELECT FROM ut_orders WHERE order_id=$1',id),undefined);
  });
});
