'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {openMemory}=require('../v2Memory.cts');
const ledger=require('../v2Ledger.cts');
const tasks=require('../staffTasks.cts');
const access=require('../liveAccess.cts');

test('Задачи после одобрения, замещения и конверсия по первому заказу',async t=>{
  const db=await openMemory();
  t.after(()=>db.close());
  const connect=work=>work(db),one=async(sql,args)=>(await db.query(sql,args)).rows[0];
  const url='postgresql://test:dummy@postgres-gegq.railway.internal:5432/ligalap_v2';
  const phone=id=>'+7900000'+String(id).padStart(4,'0');
  const env={SHADOW_SOURCE_URL:url,SHADOW_LIVE_URL:url,SHADOW_MODE:'mirror',SHADOW_PHONE:phone(1)};
  const auth=access.create(env,{read:connect});
  await db.exec('CREATE SCHEMA v2');
  await ledger.install(db);
  await tasks.install(db);
  const password=randomUUID(),hash=bcrypt.hashSync(password,4);
  const session={};
  for(const [id,r] of [[1,'breeder'],[2,'manager'],[3,'manager'],[4,'lead_manager'],[5,'breeder'],[6,'breeder']]){
    await db.query(`INSERT INTO public.users(id,phone,name,role,password_hash,referral_code,is_admin)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[id,phone(id),'Имя '+id,r,hash,'ref'+id,id===1]);
    const identity=id===1?{role:'admin',epoch:'0',id:'1'}:await auth.login(phone(id),password);
    if(identity)session[id]={token:randomUUID(),role:identity.role,identity};
  }
  let now=new Date('2026-02-13T14:30:00Z'); // Friday, 17:30 Moscow.
  const trials=[];
  const service=tasks.create({connect,env,clock:()=>now,store:{customerTrials:subject=>trials.filter(r=>subject===r.buyerSubject)}});
  await t.test('Контакт следует назначению и снятию, запрет приоритетнее явного назначения',async()=>{
    await db.exec(`INSERT INTO v2.desk_clients(id,phone,name,city,kennel,kind,manager,actor,creation_key)
      VALUES(90,'+79000000090','Гость','','','owner',2,1,gen_random_uuid())`);
    assert.equal((await service.contact('u90')).name,'Имя 2');
    const assign=(id,result='owner')=>db.query(`INSERT INTO public.analytics_actions(subject,manager,result,note)
      VALUES('u90',$1,$2,'')`,[id,result]);
    await assign(3);
    assert.equal((await service.contact('u90')).name,'Имя 3');
    await assign(null);
    assert.equal(await service.contact('u90'),null);
    await db.query("INSERT INTO v2.client_assignments(subject,manager,actor) VALUES('u90',4,1)");
    assert.equal((await service.contact('u90')).name,'Имя 4');
    await assign(2,'stop');
    assert.equal(await service.contact('u90'),null);
  });
  async function activate(id){
    const applicationId=randomUUID(),subject='u'+id;
    await db.query(`INSERT INTO v2.client_applications(id,user_id,epoch,identity_version,phone,name,city,kennel,
      kind,breeds,pet,email,status,decided_at,subject,manager,question)
      VALUES($1,$2,0,'one',$3,$4,'Город','','owner','','','','approved',$5,$6,2,'<img>')`,
      [applicationId,id,phone(id),'Клиент '+id,now,subject]);
    const run=()=>ledger.transaction(db,()=>tasks.activated(db,{subject,applicationId,manager:2,actor:4}));
    await run();await run();
    return applicationId;
  }
  const get=async(id,b)=>service.handle({session:session[id],post:!!b,b,send:(status,page)=>({status,page}),
    redirect:path=>({status:303,path})});
  const post=async(id,b,status=303)=>{
    const result=await get(id,b);
    assert.equal(result.status,status,result.page?.match(/role="alert">([^<]*)/)?.[1]);
    if(status===303)assert.equal(result.path,'/tasks');
  };
  const task=await activate(5);
  const state=()=>one('SELECT * FROM v2.first_contacts WHERE application_id=$1',[task]);
  const result=(revision,name,args={})=>({action:'result',result:name,task,revision:String(revision),...args});
  await t.test('Ровно одна задача на анкету с учётом выходных. Чужой менеджер не видит и не меняет',async()=>{
    assert.equal(new Date((await state()).due_at).toISOString(),'2026-02-16T07:30:00.000Z');
    for(const id of [1,2,4])assert.equal(await service.count(session[id]),1);
    const args={applications:true,access:true};
    assert.deepEqual(await service.counters(session[1],args),{taskCount:1,applicationCount:0,accessReviews:0});
    assert.deepEqual(await service.counters(session[4],args),{taskCount:1,applicationCount:0});
    assert.deepEqual(await service.counters(session[2],args),{taskCount:1});
    assert.equal(await service.counters(session[5],args),null);
    assert.equal(await service.count(session[3]),0);
    assert.equal((await get(5)).status,403);
    assert.doesNotMatch((await get(3)).page,/Клиент 5/);
    const page=(await get(2)).page;
    assert.match(page,/Клиент 5/);
    assert.match(page,/&lt;img&gt;/);
    assert.doesNotMatch(page,/Конверсия|Кто отсутствует|Сменить ответственного|value="ordered"/);
    assert.match(page,/Связаться до · 16\.02\.2026, 10:30/);
    const admin=(await get(1)).page;
    assert.match(admin,/Конверсия/);
    const forms=admin.match(/<form [^>]*action="\/tasks"[^>]*>.*?<\/form>/gs);
    assert.ok(forms.some(form=>form.includes('value="cover"')));
    for(const action of ['result','reassign']){
      const form=forms.find(form=>form.includes('value="'+action+'"'));
      assert.ok(form.includes('name="token" value="'+session[1].token+'"'));
      assert.ok(form.includes('name="task" value="'+task+'"'));
      assert.match(form,/name="revision" value="0"/);
    }
    await post(3,result(0,'consulted'),403);
    await post(2,result(0,'ordered'),409);
    await post(2,{action:'reassign',manager:'3',task,revision:'0'},403);
    assert.deepEqual(await service.contact('u5'),{name:'Имя 2',phone:null});
  });
  await t.test('Срочное, плановое и досрочное замещение. Проверка циклов и возврат задач',async()=>{
    await post(3,{action:'phone',phone:'8 (999) 000-55-55'});
    const cover={action:'cover',manager:'2',substitute:'3',until:'2026-02-17T10:00'};
    await post(2,cover,403);
    await post(4,{...cover,starts:'2026-02-16T10:00'});
    assert.equal(await service.count(session[2]),1);
    await post(1,{...cover,manager:'3',substitute:'2'},409);
    await post(4,{action:'end',cover:(await one('SELECT id FROM v2.staff_absences')).id});
    await post(1,cover);
    assert.equal(await service.count(session[2]),0);
    assert.equal(await service.count(session[3]),1);
    const substitute=(await get(3)).page;
    assert.match(substitute,/Менеджер · Имя 2 · заменяет Имя 3/);
    assert.match(substitute,/Действует · /);
    assert.doesNotMatch(substitute,/value="end"|value="cover"|value="reassign"/);
    assert.deepEqual(await service.contact('u5'),{name:'Имя 3',phone:'+79990005555'});
    await post(2,result(0,'consulted'),403);
    await post(3,result(0,'missed'));
    await post(3,result(0,'consulted'),409);
    await post(3,result(1,'missed'),409);
    now=new Date('2026-02-14T08:00:00Z');
    await post(3,result(1,'missed'),422);
    now=new Date('2026-02-16T08:00:00Z');
    await post(3,result(1,'missed'));
    now=new Date('2026-02-17T07:00:00Z');
    assert.deepEqual(await service.contact('u5'),{name:'Имя 2',phone:null});
    assert.equal(await service.count(session[3]),0);
    assert.equal(await service.count(session[2]),1);
    await post(2,result(2,'missed'));
    assert.ok((await state()).done_at);
    assert.equal(await service.count(session[2]),0);
    assert.match((await get(4)).page,/Не дозвонились · 3 из 3/);
    assert.doesNotMatch((await get(4)).page,/Исключить из статистики|Сохранить результат/);
    assert.match((await get(1)).page,/Исключить из статистики/);
    const amend={action:'exclude',task,revision:'3',note:'Внутренняя проверка'};
    await post(4,amend,403);
    await post(1,{...amend,note:''},422);
    await post(1,amend);
    await post(1,amend,409);
    assert.match((await get(4)).page,/—<\/b>Конверсия/);
    assert.match((await get(1)).page,/Вернуть в статистику/);
    await post(1,{...amend,revision:'4',action:'include',note:'Повторно проверено'});
    assert.match((await get(4)).page,/0 %<\/b>Конверсия/);
  });
  await t.test('Перенос по желанию клиента, передача и привязка заказа с пересчётом при отмене',async()=>{
    const id=await activate(6);
    await post(4,{action:'reassign',manager:'3',task:id,revision:'0'});
    assert.equal(await service.count(session[3]),1);
    await post(3,result(1,'later',{task:id,next:'2026-02-17T09:00'}),422);
    await post(3,result(1,'later',{task:id,next:'2026-02-20T19:00'}));
    const order={created:now.toISOString(),reviewRole:'manager',buyerSubject:'u6',details:{buyer_phone:phone(6)}};
    const pricing=randomUUID();
    trials.push({...order,id:pricing,shopPricing:{actor:6}});
    assert.doesNotMatch((await get(1)).page,new RegExp(pricing+'|Черновик заказа'));
    trials.push({...order,id:randomUUID()});
    assert.match((await get(1)).page,/Черновик заказа/);
    assert.match((await get(1)).page,/0 %<\/b>Конверсия/);
    const key=randomUUID();
    await db.query(`INSERT INTO v2.orders(id,number,checkout_key,request_hash,channel,actor_id,actor_role,acting,
      user_id,kind,items,details,goods_cents,total_cents,created_at)
      VALUES(17,'KM-000017',$1,repeat('1',64),'shop',6,'owner',false,6,'owner','[{}]','{}',100,100,$2)`,[key,now]);
    await ledger.transaction(db,()=>tasks.orderPlaced(db,'u6',17));
    assert.equal(await service.count(session[3]),1);
    assert.match((await get(3)).page,new RegExp('/v2/orders/'+key));
    assert.match((await get(4)).page,/50 %<\/b>Конверсия/);
    await post(3,result(3,'ordered',{task:id,note:'<b>доставить</b>'}));
    assert.equal(await service.count(session[3]),0);
    assert.match((await get(3)).page,/&lt;b&gt;доставить/);
    await db.query("UPDATE v2.orders SET status='cancelled' WHERE id=17");
    assert.match((await get(4)).page,/0 %<\/b>Конверсия/);
  });
  await t.test('«Войти как» работает с задачами и телефоном сотрудника, в журнале остаётся администратор',async()=>{
    const task=await activate(7);
    for(const id of [2,3,4]){
      const admin=session[1].identity,{role,identity:employee}=session[id];
      session['as'+id]={role,admin,employee,identity:{role,owner:admin,id:'acting.'+role},token:randomUUID()};
      assert.equal(await service.count(session['as'+id]),await service.count(session[id]));
    }
    await post('as2',{action:'phone',phone:phone(99)});
    assert.deepEqual(await service.contact('u7'),{name:'Имя 2',phone:phone(99)});
    await post('as3',result(0,'consulted',{task}),403);
    await post('as2',result(0,'consulted',{task}));
    assert.equal(await service.count(session[2]),0);
    assert.equal((await one('SELECT actor FROM v2.contact_events WHERE application_id=$1',[task])).actor,1);
    await db.query('UPDATE users SET staff_epoch=staff_epoch+1 WHERE id=2');
    await post('as2',{action:'phone',phone:''},403);
    assert.equal((await service.contact('u7')).phone,phone(99));
  });
});
