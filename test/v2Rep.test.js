const test=require('node:test');
const assert=require('node:assert/strict');
const {startLocal}=require('../scripts/local-test');
const bcrypt=require('bcryptjs');
const {moscowDay}=require('../src/delivery/runs');
const rep=()=>require('../src/services/v2/rep');
for(const [id,name,data,key,value] of [
  ['01','profile',{kg90:30,returnsKg:3},'monthly',9],
  ['02','terms',{dueToExpire:100,regular:30},'expiring',100],
  ['03','repeat',{units:10,returned:1,existing:2,choice:'add'},'qty',11],
  ['03','repeat',{units:10,returned:1,existing:2,choice:'target'},'qty',9],
  ['04','forecast',{intervals:[28,28],consent:false,last:'2026-03-12'},'notify',false],
  ['04','forecast',{intervals:[28,28],last:'2026-03-12'},'day','2026-04-09'],
  ['05','supersede',{match:true,cancelledLater:true},'restartReminder',false],
  ['06','results',{owner:'Илья',actor:'Анна',paid:true,shipped:true},'salesOwner','Илья']
]) test('REP-'+id+' · '+name+' · '+key+' '+value,async()=>assert.equal((await rep()[name]({},data))[key],value));
async function setup(t){
  const {base,password,adminPhone,db,close}=await startLocal({iam:true,onBlocked(){assert.fail('external call')}});
  t.after(close);
  const one=async(query,args)=>(await db.query(query,args)).rows[0];
  const session=async(phone)=>{
    let cookie='';
    const visit=async(path,payload)=>{
      const r=await fetch(base+path,{redirect:'manual',headers:{cookie,origin:base},
        ...(payload&&{method:'POST',body:payload instanceof FormData?payload:new URLSearchParams(payload)})});
      cookie=r.headers.get('set-cookie')?.split(';')[0]||cookie;
      return {status:r.status,location:r.headers.get('location'),body:await r.text()};
    };
    if(phone) assert.equal((await visit('/login',{phone,password})).status,302);
    return visit;
  };
  const hash=await bcrypt.hash(password,4);
  async function person(phone,kind){
    const user=await one(`INSERT INTO users(phone,password_hash,name,referral_code,city)
      VALUES($1,$2,'Анна Частная',$3,'Тула') RETURNING *`,[phone,hash,phone.slice(-3)]);
    await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES ($1,$2,'approved','application')",[user.id,kind]);
    await db.query("INSERT INTO iam_active(user_id,kind) VALUES($1,$2)",[user.id,kind]);
    return {user,iam:{kind,status:'approved',user_id:user.id},visit:await session(phone)};
  }
  const breeder=await person('+79000004123','breeder'),owner=await person('+79000004124','owner'),other=await person('+79000004125','owner');
  const manager=await one("INSERT INTO users(name,phone,password_hash,referral_code,role) VALUES('Андрей','+79000004126',$1,'m126','manager') RETURNING *",[hash]);
  await db.query('INSERT INTO verified_phones(uid,phone,main) VALUES($1,$2,true)',[manager.id,manager.phone]);
  return {db,one,owner,other,breeder,manager,session,admin:await session(adminPhone)};
}
const hidden=body=>Object.fromEntries([...body.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)].map(x=>[x[1],x[2]]));
test('REP-01..06 · карточка, повтор, контакт и работа отдела',async t=>{
 const {db,one,owner,other,admin,breeder,session,manager}=await setup(t);
 const uid=owner.user.id,visit=owner.visit,subject='u'+uid;
 const adminId=(await one('SELECT id FROM users WHERE is_admin ORDER BY id LIMIT 1')).id;
 const [pid,gift,hiddenId,foreign]=(await db.query('SELECT id FROM products ORDER BY id LIMIT 4')).rows.map(x=>x.id);

 await db.query("UPDATE products SET weight=3,category='Сухой корм' WHERE id=$1",[pid]);
 await db.query("UPDATE products SET active=false,category='Лакомства' WHERE id=$1",[hiddenId]);
 const buy=async days=>{
   const id=(await one(`INSERT INTO orders(user_id,total,status,address,details,items,edit_revision,created_at)
     VALUES($1,100,'confirmed','Москва','{"kind":"owner","version":2}','[]',1,now()-$2::int*interval '1 day') RETURNING id`,[uid,days])).id;
   const ref='rep-'+id;
   const lines=[{id:pid,qty:days===1?10:1,gift:0,cash:9000},{id:gift,qty:1,gift:1,cash:0},{id:hiddenId,qty:1,gift:0,cash:1000}];
   await db.query(`INSERT INTO level_spending(order_id,user_id,kind,version_id,snapshot)
     SELECT $1,$2,'owner',id,$3 FROM level_versions WHERE kind='owner' LIMIT 1`,[id,uid,{lines}]);
   await db.query(`INSERT INTO level_purchases(ref,user_id,kind,revision,credited_at,archive,cash,returned)
     VALUES($1,$2,'owner',1,now()-$3::int*interval '1 day',false,10000,0)`,[ref,uid,days]);
   await db.query(`INSERT INTO led_credits(order_id,ref,credited_at,earned) VALUES($1,$2,now(),100)`,[id,ref]);
   return id;
 };
 await buy(57);await buy(29);const id=await buy(1);
 await db.query('INSERT INTO led_refunds(order_id,ref,lines,cash,restored,reversed) VALUES($1,$2,$3,900,0,9)',[id,'test',{[pid]:1}]);
 await db.query("UPDATE level_purchases SET returned=900 WHERE ref=$1",['rep-'+id]);
 const desk='/manager/repeat/'+subject;
 const path='/app/repeat?id='+id;
 await t.test('REP-01 AC-30-01 AC-30-02 AC-30-03 AC-30-04 AC-31-01 AC-31-02 AC-31-07 · частота, общая правка и границы доступа',async()=>{
   const pet=await one(`INSERT INTO iam_pets(owner_id,pet,species) VALUES($1,'Малыш','cat') RETURNING id`,[uid]);
   const otherPet=await one(`INSERT INTO iam_pets(owner_id,pet,species) VALUES($1,'Другой','cat') RETURNING id`,[other.user.id]);
   assert.equal((await other.visit(desk)).status,403);
   const outsider=await session(manager.phone);
   assert.equal((await outsider(desk)).status,403);
   await db.query("INSERT INTO analytics_actions(subject,actor,manager,owner_change,result,note) VALUES($1,$2,$3,true,'owner','Закреплён')",[subject,adminId,manager.id]);
   assert.equal((await outsider(desk)).status,200);
   const d=await admin(desk);
   assert.equal(d.status,200);
   assert.match(d.body,/Малыш/);
   assert.doesNotMatch(d.body,/Другой/);
   assert.match(d.body,/11 кг/);
   const fields={action:'pin',kind:'owner',pid,pet:pet.id,profileStamp:hidden(d.body).profileStamp,diet:'Без злаков',weight:'4.2'};
   assert.equal((await admin(desk,{...fields,pet:otherPet.id})).status,404);
   assert.equal((await admin(desk,fields)).status,303);
   assert.match((await visit('/app/home/pets')).body,/Без злаков/);
   assert.equal((await one("SELECT actor FROM crm_events WHERE subject=$1 AND action='pin'",[subject])).actor,adminId);
 });
 await t.test('REP-02 AC-32-01 AC-32-02 AC-32-03 AC-32-04 · текущая цена и лимит группы',async()=>{
   const {sku}=await one('SELECT sku FROM products WHERE id=$1',[pid]);
   const until=moscowDay(7);
   const sale={kind:'owner',mode:'percent',bps:1000,skus:[sku]};
   await db.query(`INSERT INTO v2_campaigns (title,params,starts,ends,actor)
    VALUES('Для семьи',$1,$2,$3,$4),('Только для питомника',$5,$2,$3,$4)`,
    [sale,moscowDay(-1),until,adminId,{...sale,kind:'breeder'}]);
   const page=await admin(desk);
   assert.match(page.body,/Серебро/);
   assert.match(page.body,/Доступно к списанию/);
   assert.match(page.body,/Для семьи/);
   assert.doesNotMatch(page.body,/Только для питомника/);
   assert.ok(page.body.includes('до '+until.split('-').reverse().join('.')+' включительно'));
   await db.query('UPDATE v2_campaigns SET enabled=false WHERE actor=$1',[adminId]);
 });
 await t.test('REP-03 AC-03-06 AC-07-36 AC-14-01 AC-14-02 AC-14-03 AC-14-04 AC-14-05 AC-30-05 AC-30-06 AC-30-07 AC-39-07 · нет задвоения и переноса подарков',async()=>{
   await db.query("INSERT INTO iam_cart_items(user_id,kind,product_id,qty) VALUES($1,'owner',$2,2),($1,'owner',$3,3)",[uid,pid,foreign]);
   assert.equal((await other.visit(path)).status,404);
   const r=await visit(path);
   assert.equal(r.status,200);
   assert.match(r.body,/Довести до 9/);assert.match(r.body,/Временно недоступен/);
   const fields={...hidden(r.body),action:'merge'};
   assert.equal((await visit(path,fields)).status,422);
   fields['choice_'+pid]='add';
   const saved=await visit(path,fields);
   assert.equal(saved.status,303);assert.equal(saved.location,'/app/cart');
   assert.equal((await visit(path,fields)).status,409);
   const rows=(await db.query("SELECT product_id,qty FROM iam_cart_items WHERE user_id=$1",[uid])).rows;
   assert.deepEqual(Object.fromEntries(rows.map(r=>[r.product_id,r.qty])),{[pid]:11,[hiddenId]:1,[foreign]:3});
   assert.equal((await one('SELECT count(*)::int n FROM orders WHERE user_id=$1',[uid])).n,3);
   const fields2=await rep().prefill(db,owner,{repeat:String(id)});
   assert.equal(fields2['qty_'+pid],'9');assert.ok(!fields2['qty_'+hiddenId]);
 });
 await t.test('REP-04 AC-14-06 AC-14-07 AC-28-01 AC-28-02 AC-28-03 AC-28-04 AC-28-05 AC-42-03 AC-55-01 AC-55-02 AC-55-03 · отдельно на каждом канале по согласию',async()=>{
   await db.query(`INSERT INTO msg_contacts(user_id,email,email_verified_at,repeat_email,sandbox_tg,repeat_tg)
    VALUES($1,'local@example.test',now(),true,true,true)`,[uid]);
   const r=await visit(path);assert.match(r.body,/28 дн/);
   const fields={...hidden(r.body),action:'remind',pid,day:moscowDay(3)};
   assert.equal((await visit(path,fields)).status,422);
   assert.equal((await visit(path,{...fields,email:'1',telegram:'1'})).status,303);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='repeat' AND status='queued'")).n,2);
   const update=async(days,channel)=>visit(path,{...hidden((await visit(path)).body),action:'remind',pid,day:moscowDay(days),[channel]:'1'});
   assert.equal((await update(4,'email')).status,303);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='repeat' AND status='queued'")).n,1);
   const processQueue=require('../src/services/v2/msg').processQueue;
   const sent=[];
   await db.query("UPDATE v2_controls SET enabled=true WHERE name='notifications'");
   const send=async r=>{sent.push(r.channel);return 'sent';};
   for(let i=0;i<2;i++)await processQueue(db,{at:new Date(moscowDay(4)+'T11:00:00+03:00'),send});
   assert.deepEqual(sent,['email']);
   assert.equal((await update(5,'telegram')).status,303);
   await processQueue(db,{at:new Date(moscowDay(6)+'T10:00:00+03:00'),send});
   assert.deepEqual(sent,['email']);
   assert.equal((await update(7,'telegram')).status,303);
   const contact={action:'task',kind:'owner',pid,due:moscowDay(1)+'T12:00',allowed:'1'};
   assert.equal((await admin(desk,contact)).status,303);
   assert.equal((await admin(desk,contact)).status,303);
   assert.equal((await one('SELECT count(*)::int n FROM crm_tasks WHERE repeat_product=$1',[pid])).n,1);
 });
 await t.test('REP-05 AC-28-06 AC-55-04 AC-55-05 · только совпавшая фасовка закрывает связанное дело',async()=>{
   await db.query("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Другой вопрос',now(),$2)",[subject,adminId]);
   await rep().matchOrder(db,{userId:uid,kind:'owner',items:[{id:gift,qty:1}],orderId:id});
   assert.equal((await one('SELECT count(*)::int n FROM crm_tasks WHERE done_at IS NULL AND subject=$1',[subject])).n,2);
   const newId=(await one("INSERT INTO orders(user_id,total,status,address,items) VALUES($1,100,'new','Москва','[]') RETURNING id",[uid])).id;
   await rep().matchOrder(db,{userId:uid,kind:'owner',items:[{id:pid,qty:1}],orderId:newId});
   await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[newId]);
   assert.equal((await one("SELECT count(*)::int n FROM crm_tasks WHERE done_at IS NULL AND subject=$1",[subject])).n,1);
   assert.equal((await one("SELECT count(*)::int n FROM msg_outbox WHERE kind='repeat' AND status='queued'")).n,0);
 });
 await t.test('REP-06 AC-28-07 AC-29-01 AC-29-03 AC-29-05 AC-29-06 AC-29-07 · подтверждение и повтор отдельно',async()=>{
   await db.query('UPDATE rep_matches SET manager=$1 WHERE order_id=$2',[adminId,id]);
   await db.query("INSERT INTO ord_approval(order_id,revision,actor,name,agreed,snapshot) VALUES($1,1,$2,'Анна',true,'{}')",[id,adminId]);
   const data=await rep().report(db);
   const staff=data.people.find(p=>p.id===adminId);
   assert.equal(staff.confirmed,1);assert.equal(staff.done,0);
   assert.equal(staff.revenue,9100);assert.equal(staff.repeats,1);
   assert.match((await admin('/manager/repeat')).body,/Повторные покупки/);
   await db.query("UPDATE level_purchases SET returned=cash WHERE ref=$1",['rep-'+id]);
   assert.equal((await rep().report(db)).people.find(p=>p.id===adminId).repeats,0);
 });
 await t.test('REP-01 AC-31-01 AC-31-02 · две карточки, архив и проверка адреса',async()=>{
   const uid=breeder.user.id;
   const row=await one("INSERT INTO kennel_sites(user_id,title,slug) VALUES($1,'Север','north-rep') RETURNING id",[uid]);
   await db.query("INSERT INTO kennel_sites(user_id,title,slug) VALUES($1,'Восток','east-rep')",[uid]);
   const ad=await one("INSERT INTO user_addresses(user_id,city,street) VALUES($1,'Тула','Тестовый проезд') RETURNING id",[uid]);
   const url='/manager/repeat/u'+uid;
   const profileStamp=hidden((await admin(url)).body.split('name="kennel" value="'+row.id+'"')[1].split('</form>')[0]).profileStamp;
   const fields={kind:'breeder',action:'pin',kennel:row.id,profileStamp,pid,city:'Тула',breeds:'Пудели',adults:2,babies:4,address:ad.id};
   assert.equal((await admin(url,fields)).status,303);
   assert.match((await breeder.visit('/app/home/kennels?id='+row.id)).body,/Пудели/);
   const archive={ref:'archived',archive:true,buyerVerified:true,fullyPaid:true,fullyShipped:true,revision:1,
     goods:15000,paid:15000,at:new Date(),kind:'breeder',userId:uid,lines:[{id:pid,qty:8,returned:1,gift:1}]};
   assert.equal(await rep().importArchive(db,{...archive,buyerVerified:false}),false);
   assert.equal(await rep().importArchive(db,archive),true);
   assert.equal(await rep().importArchive(db,archive),false);
   const page=await admin(url);
   assert.match(page.body,/6 кг в месяц/);
   assert.match(page.body,/Выберите питомник/);
   assert.match(page.body,/Пока мало покупок/);
   assert.match(page.body,/Запланировать обычный контакт/);
   assert.equal((await admin(url,{action:'task',kind:'breeder',pid,allowed:'1',due:moscowDay(1)+'T10:00'})).status,409);
   const token=(await rep().history(db,breeder)).last.token;
   await assert.rejects(rep().prefill(db,breeder,{repeat:token}),/Выберите питомник/);
   assert.equal((await rep().prefill(db,breeder,{repeat:token,kennelId:String(row.id)}))['qty_'+pid],'6');
   await db.query("UPDATE level_purchases SET revision=2 WHERE ref='archived'");
   assert.equal((await rep().history(db,breeder)).last,undefined);
 });
 await t.test('REP-04 AC-55-03 · нет контакта при запрете',async()=>{
   await db.query("INSERT INTO analytics_actions(subject,actor,manager,result,note) VALUES($1,$2,$3,'stop','Не связываться')",[subject,adminId,manager.id]);
   const fields={...hidden((await visit('/app/repeat')).body),pid,action:'remind',day:moscowDay(1),telegram:'1'};
   assert.equal((await visit('/app/repeat',fields)).status,403);
   assert.equal((await admin(desk,{action:'task',kind:'owner',pid,due:moscowDay(1)+'T12:00',allowed:'1'})).status,403);
 });
});

test('REP-04 AC-14-07 AC-55-02 AC-55-03 · календарь показывает только доступные отправки, повторный запрос и отключение',async t=>{
  const {db,one,owner,other,breeder,admin}=await setup(t);
  const url='/app/repeat?reminders=1';
  const visit=owner.visit,uid=owner.user.id;
  const [pid,extra]=(await db.query('SELECT id FROM products ORDER BY id LIMIT 2')).rows.map(x=>x.id);
  const current=async()=> (await visit(url)).body;
  const entry=(body,id)=>body.match(new RegExp('<article id="reminder-'+id+'"[\\s\\S]*?</article>'))?.[0]||'';
  const fields=async(id=pid)=>hidden(entry(await current(),id));
  const count=async()=>Number((await one("SELECT count(*) FROM msg_outbox WHERE kind='repeat' AND status='queued'")).count);
  assert.match(await current(),/Пока нет покупок корма/);
  await db.query("UPDATE products SET name='Мой корм',pack='5 кг',category='Корм' WHERE id=$1",[pid]);
  await db.query("UPDATE products SET name='Второй',pack='850 г',category='wet' WHERE id=$1",[extra]);
  const h={ref:'food-reminder',archive:true,buyerVerified:true,fullyPaid:true,fullyShipped:true,revision:1,
    goods:15000,paid:15000,at:new Date(),kind:'owner',userId:uid,lines:[{id:pid,qty:3},{id:extra,qty:1}]};
  assert.equal(await rep().importArchive(db,h),true);
  const initial=await current();
  assert.match(initial,/Второй · 850 г/);
  assert.match(initial,/href="\/app\/orders\/notifications"/);
  assert.match(initial,/Включите/);
  assert.doesNotMatch(initial,/value="merge"|value="remind"/);
  assert.doesNotMatch((await other.visit(url)).body,/Мой корм/);
  await db.query(`INSERT INTO msg_contacts(user_id,email,email_verified_at,repeat_email,sandbox_tg,repeat_tg)
     VALUES($1,'first@example.test',now(),true,true,true)`,[uid]);
  await db.query('UPDATE users SET home_opt_out=true WHERE id=$1',[uid]);
  const stopped=await current();
  assert.doesNotMatch(stopped,/value="remind"/);
  await db.query('UPDATE users SET home_opt_out=false WHERE id=$1',[uid]);
  const start=await current();
  assert.doesNotMatch(start,/first@example.test|test-\d+/);
  assert.match(entry(start,pid),/Выберите дату вручную/);
  assert.doesNotMatch(entry(start,pid),/checked|value="off"/);
  const payload={...hidden(entry(start,pid)),action:'remind',day:moscowDay(5),telegram:'1',email:'1'};
  await db.query('UPDATE users SET home_opt_out=true WHERE id=$1',[uid]);
  assert.equal((await visit(url,payload)).status,403);
  assert.equal((await admin('/manager/repeat/u'+uid,{action:'task',pid,kind:'owner',allowed:'1',due:moscowDay(2)+'T10:00'})).status,403);
  await db.query('UPDATE users SET home_opt_out=false WHERE id=$1',[uid]);
  assert.equal((await visit(url,payload)).location,url+'#reminder-'+pid);
  assert.equal(await count(),2);
  const scheduled=entry(await current(),pid);
  assert.match(scheduled,/Telegram/);
  assert.match(scheduled,/Электронная почта/);
  assert.match(scheduled,/Изменить напоминание/);
  assert.doesNotMatch(scheduled,/email, telegram/);
  assert.equal((await visit(url,payload)).status,409);
  const before=await fields();
  assert.equal((await visit(url,{...before,day:moscowDay(2),action:'remind',email:'1'})).status,303);
  assert.equal((await visit(url,{...before,action:'off'})).status,409);
  assert.equal(await count(),1);
  const notificationPage='/app/orders/notifications';
  const version=async()=> (await visit(notificationPage)).body.match(/name="noticeVersion" value="([^"]+)"/)[1];
  await visit(notificationPage,{action:'preferences',noticeVersion:await version(),repeat_tg:'1'});
  assert.equal(await count(),0);
  const removed=entry(await current(),pid);
  assert.doesNotMatch(removed,/Изменить напоминание|checked/);
  assert.match(removed,/Отключено/);
  await visit(notificationPage,{action:'preferences',noticeVersion:await version(),repeat_tg:'1',repeat_email:'1'});
  assert.equal(await count(),0);
  assert.equal((await visit(url,{...await fields(),day:moscowDay(1),action:'remind',telegram:'1'})).status,303);
  assert.equal((await visit(url,{...await fields(extra),day:moscowDay(3),action:'remind',email:'1'})).status,303);
  assert.equal(await count(),2);
  const stale=await fields();
  const order=(await one("INSERT INTO orders(user_id,total,status,address,items) VALUES($1,100,'new','Москва','[]') RETURNING id",[uid])).id;
  await rep().matchOrder(db,{userId:uid,kind:'owner',items:[{id:pid,qty:1}],orderId:order});
  await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[order]);
  assert.equal(await count(),1);
  assert.equal((await visit(url,{...stale,day:moscowDay(5),action:'remind',email:'1'})).status,409);
  assert.doesNotMatch(entry(await current(),pid),/checked|value="off"/);
  assert.match(entry(await current(),extra),/value="off"/);
  assert.equal((await visit(url,{...await fields(extra),action:'off'})).status,303);
  assert.equal(await count(),0);
  assert.equal((await visit(url,{...await fields(),day:moscowDay(2),action:'remind',email:'1'})).status,303);
  await db.query("UPDATE level_purchases SET returned=cash WHERE ref=$1",[h.ref]);
  const archived=entry(await current(),pid);
  assert.match(archived,/value="off"/);
  assert.equal((await visit(url,{...hidden(archived),action:'off'})).status,303);
  assert.equal(await count(),0);
  assert.doesNotMatch((await breeder.visit(url)).body,/Мой корм|Второй/);
});

test('REP-04 AC-55-03 · старая форма не возвращает отключённый канал второй доставки',async t=>{
  const {db,one,owner}=await setup(t);
  const {visit,user:{id:uid}}=owner;
  const path='/app/repeat?reminders=1';
  const {id:pid}=await one('SELECT id FROM products ORDER BY id LIMIT 1');
  await db.query(`INSERT INTO msg_contacts(user_id,email,email_verified_at,repeat_email,sandbox_tg,repeat_tg)
    VALUES($1,'old@example.invalid',now(),true,true,true)`,[uid]);
  const {id}=await one("INSERT INTO rep_reminders(user_id,kind,pid) VALUES($1,'owner',$2) RETURNING id",[uid,pid]);
  const fields=async()=>hidden((await visit(path)).body);
  const schedule=async f=>visit(path,{...f,action:'remind',day:moscowDay(4),telegram:'1',email:'1'});
  assert.equal((await schedule(await fields())).status,303);
  const old=await fields();
  const queued=async()=>(await db.query("SELECT id,channel,event_key FROM msg_outbox WHERE kind='repeat' AND user_id=$1 AND status='queued' ORDER BY channel",[uid])).rows;
  const [email,tg]=await queued();
  assert.equal(email.channel,'email');
  assert.equal(tg.channel,'telegram');
  // Notification settings remove only the disabled channel. Keep the revision
  // and event key of the surviving delivery, even after global opt-in again.
  await db.query("UPDATE msg_outbox SET status='cancelled' WHERE id=$1",[email.id]);
  await db.query("UPDATE rep_reminders SET channels='{telegram}' WHERE id=$1",[id]);
  const current=await fields();
  assert.equal(current.reminderRevision,old.reminderRevision);
  assert.equal((await schedule(old)).status,409);
  assert.equal((await visit(path,{...old,action:'off'})).status,409);
  assert.deepEqual(await queued(),[tg]);
  await db.query("UPDATE msg_contacts SET email='new@example.invalid' WHERE user_id=$1",[uid]);
  assert.equal((await schedule(current)).status,409);
  assert.deepEqual(await queued(),[tg]);
  const fresh=await visit(path);
  assert.doesNotMatch(fresh.body,/old@example|new@example|test-\d+/);
  assert.equal((await schedule(hidden(fresh.body))).status,303);
  assert.deepEqual((await queued()).map(r=>r.channel),['email','telegram']);
});
test('REP-04 REP-05 AC-28-05 AC-28-06 AC-55-04 · правка состава, закрытие точной фасовки и старые вкладки',async t=>{
 const {db,one,owner,manager,admin}=await setup(t);
 const uid=owner.user.id,subject='u'+uid;
 const [small,big,other]=(await db.query('SELECT id FROM products ORDER BY id LIMIT 3')).rows.map(x=>x.id);
 await db.query("UPDATE products SET category='dry',name='Север',pack=CASE id WHEN $1 THEN '2 кг' WHEN $2 THEN '8 кг' ELSE '15 кг' END WHERE id IN ($1,$2,$3)",[small,big,other]);
 await db.query("INSERT INTO msg_contacts(user_id,sandbox_tg,repeat_tg) VALUES($1,true,true)",[uid]);
 await db.query("INSERT INTO analytics_actions(subject,actor,manager,owner_change,result,note) VALUES($1,$2,$2,true,'owner','Закреплён')",[subject,manager.id]);
 const archive={archive:true,buyerVerified:true,fullyPaid:true,fullyShipped:true,revision:1,
    goods:9000,paid:9000,kind:'owner',userId:uid,lines:[small,big,other].map(id=>({id,qty:1}))};
 for(const days of [27,18,9])assert.ok(await rep().importArchive(db,{...archive,ref:'change-'+days,at:new Date(moscowDay(-days)+'T10:00:00+03:00')}));
 const desk='/manager/repeat/'+subject,url='/app/repeat?reminders=1';
 const card=async pid=>(await owner.visit(url)).body.split('<article id="reminder-'+pid+'"')[1].split('</article>')[0];
 const schedule=async(pid,source)=>owner.visit(url,{...hidden(source||await card(pid)),day:moscowDay(2),action:'remind',telegram:'1'});
 const task=async pid=>admin(desk,{action:'task',kind:'owner',pid,allowed:'1',due:moscowDay(1)+'T10:00'});
 const queue=async()=>(await admin('/manager/repeat')).body;
 const scheduled=async()=>Number((await one("SELECT count(*) n FROM msg_outbox WHERE user_id=$1 AND kind='repeat' AND status='queued'",[uid])).n);
 const open=async()=>(await db.query("SELECT repeat_product FROM crm_tasks WHERE subject=$1 AND done_at IS NULL ORDER BY id",[subject])).rows.map(x=>x.repeat_product);
 for(const id of [small,big]){
   assert.equal((await task(id)).status,303);
   assert.equal((await schedule(id)).status,303);
 }
 assert.match(await queue(),/Дни покупок/);
 const first=await one('SELECT id FROM crm_tasks WHERE subject=$1 AND repeat_product=$2',[subject,small]);
 await db.query("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Уточнить адрес',now(),$2)",[subject,manager.id]);
 await db.query("INSERT INTO msg_outbox(user_id,channel,kind,event_key,body,attrs) VALUES($1,'telegram','task','staff-first','Повтор',$2)",[manager.id,{task_id:first.id}]);
 const old=await card(other);
 assert.match(await queue(),/Север 2 кг/);
 const original=[{id:small,qty:1,gift:1}];
 const {id:orderId}=await one(`INSERT INTO orders(user_id,total,status,address,details,items,edit_revision)
   VALUES($1,100,'new','Тула','{"kind":"owner","version":2}',$2,1) RETURNING id`,[uid,JSON.stringify(original)]);
 const match=async(items,previousItems)=>rep().matchOrder(db,{userId:uid,kind:'owner',items,previousItems,orderId});
 await match(original);
 assert.deepEqual(await open(),[small,big,null]);
 assert.equal(await scheduled(),2);
 const changed=[{id:small,qty:3,gift:1},{id:other,qty:1}];
 await db.query('UPDATE orders SET items=$1,edit_revision=2 WHERE id=$2',[JSON.stringify(changed),orderId]);
 await match(changed,original);
 assert.deepEqual(await open(),[big,null]);
 assert.equal(await scheduled(),1);
 assert.equal((await one("SELECT status FROM msg_outbox WHERE event_key='staff-first'")).status,'cancelled');
 assert.equal((await one("SELECT done_by FROM crm_tasks WHERE id=$1",[first.id])).done_by,null);
 assert.equal((await schedule(other,old)).status,409);
 assert.equal((await task(small)).status,409);
 assert.doesNotMatch(await queue(),/Север 2 кг|Север 15 кг/);
 assert.match(await queue(),/Север 8 кг/);
 assert.match(await card(other),new RegExp('href="/app/orders/'+orderId+'"'));
 const active=(await admin(desk)).body;
 assert.match(active,/Уже назначено/);
 assert.doesNotMatch(active,new RegExp('name="pid" value="'+small+'"'));
 // An explicit new date remains possible. A replay of revision 2 or a change
 // to the same pack quantity must not revoke that separate decision.
 assert.equal((await schedule(small)).status,303);
 await match(changed,original);
 const more=[{id:small,qty:4,gift:1},{id:other,qty:1}];
 await db.query("UPDATE orders SET items=$1,edit_revision=3 WHERE id=$2",[JSON.stringify(more),orderId]);
 await match(more,changed);
 assert.equal(await scheduled(),2);
 await db.query("UPDATE orders SET status='cancelled' WHERE id=$1",[orderId]);
 assert.match(await queue(),/Север 2 кг/);
 assert.deepEqual(await open(),[big,null]);
 assert.equal((await one('SELECT manager FROM rep_matches WHERE order_id=$1',[orderId])).manager,manager.id);
});
test('REP-06 AC-29-01 AC-29-03 AC-29-05 · дела отдела, просрочка и текущий исполнитель',async t=>{
 const {db,one,owner,manager,admin,session,other}=await setup(t);
 const uid=owner.user.id,subject='u'+uid;
 const {id:order}=await one(`INSERT INTO orders(user_id,total,status,address,details,items,edit_revision)
   VALUES($1,100,'new','Тула','{"kind":"owner","version":2}','[]',1) RETURNING id`,[other.user.id]);
 await db.query("UPDATE crm_order_work SET deadline=now()-interval '1 hour' WHERE order_id=$1",[order]);
 await db.query("INSERT INTO analytics_actions(subject,actor,manager,owner_change,result,note) VALUES($1,$2,$2,true,'owner','Закреплён')",[subject,manager.id]);
 const {id:task}=await one("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Позвонить по доставке',now()-interval '1 hour',$2) RETURNING id",[subject,manager.id]);
 const {id:future}=await one("INSERT INTO crm_tasks(subject,title,due_at,creator) VALUES($1,'Обсудить замену',now()+interval '5 days',$2) RETURNING id",[subject,manager.id]);
 await db.query("INSERT INTO iam_memberships(user_id,kind,status,basis) VALUES($1,'breeder','pending','application')",[uid]);
 const {id:app}=await one("INSERT INTO iam_applications(user_id,kind,details,due_at) VALUES($1,'breeder','{}',now()-interval '1 hour') RETURNING id",[uid]);
 const model=()=>rep().report(db);
 const report=await model();
 assert.equal(report.work.length,3);
 assert.equal(report.work.filter(x=>x.type==='order'&&x.unassigned&&x.overdue&&x.id===order).length,1);
 const byManager=r=>r.people.find(p=>p.id===manager.id);
 assert.deepEqual(byManager(report).open.map(x=>x.id),[task,future]);
 const body=(await admin('/manager/repeat')).body;
 assert.match(body,new RegExp('/manager/applications#application-'+app+'"'));
 assert.match(body,new RegExp('/manager/crm/tasks/'+task+'"'));
 assert.match(body,new RegExp('/manager/crm/orders/'+order+'"'));
 assert.match(body,/Нуждаются во внимании · 3/);
 assert.match(body,/Обсудить замену/);
 const worker=await session(manager.phone);
 assert.doesNotMatch((await worker('/manager/repeat')).body,/Работа отдела|Позвонить по доставке|Обсудить замену/);
 await db.query("UPDATE crm_tasks SET done_at=now(),done_by=$1 WHERE id=$2",[manager.id,task]);
 await db.query("INSERT INTO analytics_actions(subject,actor,manager,owner_change,result,note) VALUES($1,$2,$2,true,'owner','Закреплён')",['u'+other.user.id,manager.id]);
 await db.query("UPDATE crm_order_work SET response_at=now() WHERE order_id=$1",[order]);
 await db.query("UPDATE iam_memberships SET status='approved' WHERE user_id=$1 AND kind='breeder'",[uid]);
 const updated=await model();
 assert.equal(updated.work.length,0);
 assert.equal(byManager(updated).done,1);
 assert.deepEqual(byManager(updated).open.filter(x=>x.type==='task').map(x=>x.id),[future]);
 const done=(await admin('/manager/repeat')).body;
 assert.match(done,/Выполнено задач · 1/);
 assert.match(done,/Позвонить по доставке/);
 assert.doesNotMatch(done,new RegExp('href="/manager/crm/tasks/'+task+'"'));
});
test('REP-01 CRM-07 AC-31-07 · несохранённая вкладка не стирает правки общего профиля',async t=>{
 const {db,one,admin,owner,breeder,session,manager}=await setup(t);
 const uid=owner.user.id,path='/manager/repeat/u'+uid;
 const {id:pid}=await one("SELECT id FROM products WHERE active ORDER BY id LIMIT 1");
 const {id:pet}=await one("INSERT INTO iam_pets(owner_id,pet,species,diet,food_id) VALUES($1,'Барсик','cat','Без злаков',$2) RETURNING id",[uid,pid]);
 const form=async(url,key,id)=>{
   const body=(await admin(url)).body;
   const section=body.split('name="'+key+'" value="'+id+'"')[1].split('</form>')[0];
   return {action:'pin',[key]:id,pid,...hidden(section)};
 };
 const before={...await form(path,'pet',pet),kind:'owner',diet:'Уточнить корм',weight:'4.5'};
 assert.equal((await owner.visit('/app/home/pets',{action:'pet',petId:pet,species:'cat',pet:'Барсик',diet:'Только индейка',food:pid})).status,303);
 assert.equal((await admin(path,before)).status,409);
 assert.equal((await one('SELECT diet FROM iam_pets WHERE id=$1',[pet])).diet,'Только индейка');
 await db.query("UPDATE products SET active=false WHERE id=$1",[pid]);
 const page=(await admin(path)).body;
 assert.match(page,/Временно недоступна/);
 assert.doesNotMatch(page,/Барсик ·\s*·/);
 const latest={...before,...await form(path,'pet',pet)};
 assert.equal((await admin(path,latest)).status,303);
 const saved=await one('SELECT diet,food_id FROM iam_pets WHERE id=$1',[pet]);
 assert.equal(saved.diet,'Уточнить корм');
 assert.equal(saved.food_id,pid);
 const history='/manager/crm/clients/u'+uid+'?filter=profile';
 const body=(await admin(history)).body;
 assert.match(body,/Только индейка/);
 assert.match(body,/Уточнить корм/);
 const outsider=await session(manager.phone);
 assert.doesNotMatch((await outsider(history)).body,/Только индейка|Уточнить корм/);
 assert.equal((await outsider(path,latest)).status,403);
 const {id:kennel}=await one("INSERT INTO kennel_sites(user_id,title,slug,city) VALUES($1,'Луч','light','Клин') RETURNING id",[breeder.user.id]);
 const nursery='/manager/repeat/u'+breeder.user.id;
 const first={...await form(nursery,'kennel',kennel),pid:'',kind:'breeder',city:'Тула',adults:2,babies:3};
 assert.equal((await admin(nursery,first)).status,303);
 assert.equal((await admin(nursery,{...first,city:'Калуга'})).status,409);
 assert.equal((await one('SELECT city FROM kennel_sites WHERE id=$1',[kennel])).city,'Тула');
});
